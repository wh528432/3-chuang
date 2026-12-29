// cloudfunctions/tree/index.js
// 茶树认养：档案 / 多树列表 / 认养下单（生成真实订单）/ 我的认养 / 生长日志
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
// 优惠券适用范围：mall 商城 / booking 茶园预约 / adopt 认养（老数据没有 scope 时按券 ID / 名称兜底）
function couponScope(c) {
  const s = String((c && c.scope) || '')
  if (s === 'mall' || s === 'booking' || s === 'adopt') return s
  const id = String((c && (c.couponId || c._id)) || '')
  const name = String((c && c.name) || '')
  if (id.indexOf('bk-') === 0) return 'booking'
  if (id === 'pm-adopt' || id.indexOf('adopt') >= 0 || name.indexOf('认养') >= 0) return 'adopt'
  if (id === 'cp-exp95' || name.indexOf('体验') >= 0 || name.indexOf('茶园') >= 0) return 'booking'
  return 'mall'
}
const COUPON_SCOPE_TEXT = { mall: '商城通用', booking: '茶园预约', adopt: '认养' }


// 集合未创建时给一句能照做的提示，而不是「服务异常」
function isNoCollection(err) {
  const code = err && (err.errCode || err.code)
  const msg = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || /collection.*not exist|Db or Table not exist/i.test(msg)
}
const NO_DB_TIP = '数据库集合尚未创建：请打开「我的 → 连接诊断」点「一键初始化」'

const TREES = 'trees'
const ADOPTIONS = 'adoptions'
const LOGS = 'tree_logs'
const ORDERS = 'orders'

const PLANS = {
  year: { key: 'year', name: '一年期认养', price: 599, days: 365 }
}

// 占用中：已下单待收款，或已生效
const LIVE_STATUS = ['PENDING', 'ACTIVE', 'PAID']
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

function genCertNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const ymd = `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}`
  return `JQ-C-${ymd}-${Math.floor(1000 + Math.random() * 9000)}`
}

function makeOrderNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const day = `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}`
  return 'JQ' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

/**
 * 认养单是否算「已支付」：
 *   认养单本身 ACTIVE/PAID，或它关联的订单已经收款（客服确认），
 *   或者用户已经完成支付动作（演示支付 claimedPaid / 已提醒收款 payRequestedAt）。
 */
async function orderPaid(adoption) {
  if (!adoption) return { confirmed: false, waiting: false, order: null }

  const byAdoption = adoption.status === 'ACTIVE' || adoption.status === 'PAID'

  let order = null
  if (adoption.orderId) {
    try {
      const res = await db.collection(ORDERS).doc(adoption.orderId).get()
      order = res && res.data
    } catch (e) {
      order = null
    }
  }

  // 客服确认收款（订单已收款/已发货/已完成，或认养单已生效）= 真正认养成功
  const byOrder = !!order && (order.status === 'PAID' || order.status === 'SHIPPED' || order.status === 'DONE')
  const confirmed = byAdoption || byOrder

  // 用户已完成支付动作（演示支付 / 已通知转账），但客服还没确认
  const waiting = !confirmed && !!order && (!!order.claimedPaid || !!order.payRequestedAt)

  return { confirmed, waiting, order }
}

function shapeTree(t, mineMap, liveMap) {
  const live = liveMap[t.code] || null
  const mine = mineMap[t.code] || null
  // 只有「真正确认过的认养」才算我已认养；
  // 自己那张还没付钱的单子不该把树标成「待支付」，对用户来说它就是没认养
  const minePaid = !!mine && (mine.status === 'ACTIVE' || mine.status === 'PAID')

  return {
    code: t.code,
    plot: t.plot || '',
    age: Number(t.age) || 0,
    altitude: Number(t.altitude) || 0,
    yieldKg: Number(t.yieldKg) || 0,
    liveUrl: t.liveUrl || '',
    ownerCount: Number(t.ownerCount) || 0,
    // available 可认养 / mine 我已认养 / taken 被别人占用
    // 有生效认养（含历史上已确认过的，ownerCount>0）就不能再算「可认养」
    state: minePaid ? 'mine' : (live && !mine) || Number(t.ownerCount) > 0 ? 'taken' : 'available',
    stateText: minePaid ? '我已认养' : (live && !mine) || Number(t.ownerCount) > 0 ? '已被认养' : '去认养',
    adoptionId: mine ? mine._id : '',
    certNo: mine ? mine.certNo || '' : '',
    // 认养单已生效（客服确认或演示支付）就是已支付，不用再去付
    paid: mine ? mine.status === 'ACTIVE' || mine.status === 'PAID' : false,
    waiting: mine ? mine.status === 'PENDING' : false,
    orderId: mine ? mine.orderId || '' : '',
    orderNo: mine ? mine.orderNo || '' : ''
  }
}

/** 取某棵树当前占用情况：我的、别人的 */
async function loadLiveAdoptions(codes) {
  const liveMap = {}
  if (!codes.length) return liveMap
  try {
    const res = await db
      .collection(ADOPTIONS)
      .where({ treeCode: _.in(codes), status: _.in(LIVE_STATUS) })
      .limit(100)
      .get()
    ;(res.data || []).forEach((a) => {
      liveMap[a.treeCode] = a
    })
  } catch (e) {
    // 集合未初始化时不阻塞列表
  }
  return liveMap
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'detail'

  try {
    // ---------------- 茶树列表（支持多棵同时存在） ----------------
    if (action === 'list') {
      let rows = []
      try {
        const res = await db.collection(TREES).orderBy('createdAt', 'asc').limit(50).get()
        rows = res.data || []
      } catch (e) {
        return { ok: false, msg: '茶树集合未初始化，请先执行 initDB' }
      }
      if (!rows.length) return { ok: true, data: { list: [], total: 0 } }

      const codes = rows.map((t) => t.code)
      const liveMap = await loadLiveAdoptions(codes)
      const mineMap = {}
      Object.keys(liveMap).forEach((code) => {
        if (OPENID && liveMap[code].openid === OPENID) mineMap[code] = liveMap[code]
      })

      // 过滤掉早于建档时间的残留认养单
      const cleanLive = {}
      Object.keys(liveMap).forEach((k) => {
        const t = rows.filter((x) => x.code === k)[0]
        const a = liveMap[k]
        if (!t || !t.createdAt || !a.createdAt || a.createdAt >= t.createdAt) cleanLive[k] = a
      })
      const cleanMine = {}
      Object.keys(cleanLive).forEach((k) => {
        if (OPENID && cleanLive[k].openid === OPENID) cleanMine[k] = cleanLive[k]
      })
      // 查这些认养单对应订单是否已收款，已收款的视为已认养（与详情同一口径）
      const paidCodes = {}
      const mineCodes = Object.keys(cleanMine)
      for (const code of mineCodes) {
        const a = cleanMine[code]
        if (a.status === 'ACTIVE' || a.status === 'PAID') {
          paidCodes[code] = true
          continue
        }
        if (a.orderId) {
          try {
            const ores = await db.collection(ORDERS).doc(a.orderId).get()
            const o = ores && ores.data
            if (o && (o.status === 'PAID' || o.status === 'SHIPPED' || o.status === 'DONE')) {
              paidCodes[code] = true
            }
          } catch (e) {
            // 忽略
          }
        }
      }

      const list = rows.map((t) => {
        const shaped = shapeTree(t, cleanMine, cleanLive)
        if (paidCodes[t.code]) {
          shaped.state = 'mine'
          shaped.stateText = '我已认养'
          shaped.paid = true
        }
        return shaped
      })
      return {
        ok: true,
        data: {
          list,
          total: list.length,
          availableCount: list.filter((t) => t.state === 'available').length,
          mineCount: list.filter((t) => t.state === 'mine').length
        }
      }
    }

    // ---------------- 单棵档案 ----------------
    if (action === 'detail') {
      // 没传编号就取第一棵可认养的树，其次第一棵
      let code = String(event.code || '').trim().toUpperCase()
      let rows = []
      try {
        const all = await db.collection(TREES).orderBy('createdAt', 'asc').limit(50).get()
        rows = all.data || []
      } catch (e) {
        return { ok: false, msg: '茶树集合未初始化，请先执行 initDB' }
      }
      if (!rows.length) return { ok: false, msg: '茶园还没有建档的茶树' }

      const codes = rows.map((t) => t.code)
      const liveMap = await loadLiveAdoptions(codes)

      if (!code) {
        const free = rows.filter((t) => !liveMap[t.code])[0]
        code = (free || rows[0]).code
      }
      const tree = rows.filter((t) => t.code === code)[0]
      if (!tree) return { ok: false, msg: '这棵茶树还没有建档' }

      let logs = []
      try {
        const r = await db.collection(LOGS).where({ treeCode: code }).orderBy('createdAt', 'desc').limit(7).get()
        logs = r.data || []
      } catch (e) {
        logs = []
      }

      // 认养单比茶树建档还早 → 上一棵树的残留，忽略
      let live = liveMap[code] || null
      if (live && tree.createdAt && live.createdAt && live.createdAt < tree.createdAt) {
        live = null
      }
      const mineMap = {}
      const mine = live && OPENID && live.openid === OPENID ? live : null
      if (mine) mineMap[code] = mine
      const shaped = shapeTree(tree, mineMap, liveMap)

      // 我的认养：把关联账单一起拉出来，前端直接展示「已认养 + 订单号/金额」
      let bill = null
      if (mine) {
        // 已生效/待付但还没订单的旧认养单，进详情时补一张，保证「我的订单」里有账单
        if (!mine.orderId) {
          try {
            const bNow = Date.now()
            const bAmount = Math.round(Number(mine.amount) * 100) / 100
            const bActive = mine.status === 'ACTIVE' || mine.status === 'PAID'
            let bNo = makeOrderNo()
            for (let i = 0; i < 3; i++) {
              const dup = await db.collection(ORDERS).where({ orderNo: bNo }).limit(1).get()
              if (!(dup.data || []).length) break
              bNo = makeOrderNo()
            }
            const bAdd = await db.collection(ORDERS).add({
              data: {
                openid: OPENID,
                orderNo: bNo,
                orderType: 'adopt',
                items: [
                  {
                    productId: 'adopt-' + mine.treeCode,
                    name: '茶树认养 · ' + mine.treeCode,
                    specName: '一年期认养',
                    price: bAmount,
                    qty: 1,
                    image: '/images/field-worker.jpg',
                    treeCode: mine.treeCode
                  }
                ],
                amount: bAmount,
                goodsAmount: bAmount,
                freight: 0,
                discount: 0,
                payAmount: bAmount,
                rate: 1,
                levelKey: 'normal',
                levelName: '普通会员',
                status: bActive ? 'PAID' : 'PENDING',
                payStatus: bActive ? 'paid' : 'unpaid',
                channel: bActive ? 'offline' : '',
                paidAt: bActive ? bNow : 0,
                remark: '茶树认养 ' + mine.treeCode,
                createdAt: bNow,
                updatedAt: bNow
              }
            })
            await db
              .collection(ADOPTIONS)
              .doc(mine._id)
              .update({ data: { orderId: bAdd._id, orderNo: bNo, updatedAt: bNow } })
            mine.orderId = bAdd._id
            mine.orderNo = bNo
          } catch (e) {
            console.warn('[tree] 详情补账单失败', e && e.message)
          }
        }

        const chk = await orderPaid(mine)
        shaped.paid = chk.confirmed
        shaped.waiting = chk.waiting

        // 订单已收款但认养单还停在 PENDING（历史数据/确认后没回写）：
        // 这里补一次激活，保证「绿色小字」和「红色按钮」永远一致
        if (chk.confirmed && mine.status === 'PENDING') {
          try {
            const nowAct = Date.now()
            await db
              .collection(ADOPTIONS)
              .doc(mine._id)
              .update({ data: { status: 'ACTIVE', activeAt: nowAct, updatedAt: nowAct } })
            await db
              .collection(TREES)
              .where({ code })
              .update({ data: { ownerCount: _.inc(1), updatedAt: nowAct } })
            mine.status = 'ACTIVE'
            shaped.state = 'mine'
            shaped.stateText = '我已认养'
          } catch (e) {
            console.warn('[tree] 认养状态补激活失败', e && e.message)
          }
        }
        // 没付钱的单子不算「我已认养」，保持可认养
        if (!chk.paid) {
          shaped.state = 'available'
          shaped.stateText = '去认养'
        }
        if (chk.order) {
          bill = {
            orderNo: chk.order.orderNo || '',
            orderId: chk.order._id || '',
            amount: Number(chk.order.payAmount != null ? chk.order.payAmount : chk.order.amount) || 0,
            status: chk.order.status || '',
            statusText:
              chk.order.status === 'PENDING'
                ? (chk.order.claimedPaid || chk.order.payRequestedAt ? '等待客服确认收款' : '待付款')
                : chk.order.status === 'PAID'
                  ? '待发货'
                  : chk.order.status === 'SHIPPED'
                    ? '待收货'
                    : chk.order.status === 'DONE'
                      ? '已完成'
                      : chk.order.status || ''
          }
        }
      }

      return {
        ok: true,
        data: {
          code: tree.code,
          plot: tree.plot,
          age: tree.age,
          altitude: tree.altitude,
          yieldKg: tree.yieldKg,
          ownerCount: Number(tree.ownerCount) || 0,
          latest: logs[0] || null,
          logs,
          liveUrl: tree.liveUrl || '',
          adoptState: {
            state: shaped.state,
            text: shaped.stateText,
            adoptionId: shaped.adoptionId,
            certNo: shaped.certNo,
            paid: shaped.paid,
            waiting: shaped.waiting,
            orderId: shaped.orderId,
            orderNo: shaped.orderNo
          },
          bill,
          total: rows.length,
          availableCount: rows.filter((t) => !liveMap[t.code]).length
        }
      }
    }

    // ---------------- 认养下单：既写认养单，也生成真实订单 ----------------
    if (action === 'adopt') {
      if (!OPENID) return { ok: false, msg: '请先登录' }

      const plan = PLANS[event.plan] || PLANS.year
      const treeCode = String(event.treeCode || '').trim().toUpperCase()
      if (!treeCode) return { ok: false, msg: '请选择要认养的茶树' }

      let tree = null
      try {
        const res = await db.collection(TREES).where({ code: treeCode }).limit(1).get()
        tree = (res.data || [])[0] || null
      } catch (e) {
        tree = null
      }
      if (!tree) return { ok: false, msg: '这棵茶树还没有建档' }

      // 同一棵树只能有一张进行中的认养单（自己的重复下单直接复用）
      let live = null
      try {
        const res = await db
          .collection(ADOPTIONS)
          .where({ treeCode, status: _.in(LIVE_STATUS) })
          .limit(1)
          .get()
        live = (res.data || [])[0] || null
      } catch (e) {
        live = null
      }

      if (live) {
        if (live.openid === OPENID) {
          // 老认养单可能没关联订单：已生效的补成已收款，未付的补成待付款
          if (!live.orderId) {
            try {
              const now = Date.now()
              const amount = Math.round(Number(live.amount) * 100) / 100
              let orderNo = makeOrderNo()
              for (let i = 0; i < 3; i++) {
                const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
                if (!(dup.data || []).length) break
                orderNo = makeOrderNo()
              }
              const oadd = await db.collection(ORDERS).add({
                data: {
                  openid: OPENID,
                  orderNo,
                  orderType: 'adopt',
                  items: [
                    {
                      productId: 'adopt-' + live.treeCode,
                      name: '茶树认养 · ' + live.treeCode,
                      specName: '一年期认养',
                      price: amount,
                      qty: 1,
                      image: '/images/field-worker.jpg',
                      treeCode: live.treeCode
                    }
                  ],
                  amount,
                  goodsAmount: amount,
                  freight: 0,
                  discount: 0,
                  payAmount: amount,
                  rate: 1,
                  levelKey: 'normal',
                  levelName: '普通会员',
                  status: live.status === 'ACTIVE' || live.status === 'PAID' ? 'PAID' : 'PENDING',
                  payStatus: live.status === 'ACTIVE' || live.status === 'PAID' ? 'paid' : 'unpaid',
                  channel: live.status === 'ACTIVE' || live.status === 'PAID' ? 'offline' : '',
                  paidAt: live.status === 'ACTIVE' || live.status === 'PAID' ? now : 0,
                  remark: '茶树认养 ' + live.treeCode,
                  createdAt: now,
                  updatedAt: now
                }
              })
              await db
                .collection(ADOPTIONS)
                .doc(live._id)
                .update({ data: { orderId: oadd._id, orderNo, updatedAt: now } })
              live.orderId = oadd._id
              live.orderNo = orderNo
            } catch (e) {
              console.warn('[tree] 补认养账单失败', e && e.message)
            }
          }

          const chk = await orderPaid(live)
          const paid = chk.confirmed
          // 自己已经认养：已支付就只读，未支付才引导去付
          return {
            ok: true,
            data: {
              id: live._id,
              certNo: live.certNo || '',
              orderId: live.orderId || '',
              orderNo: live.orderNo || '',
              paid,
              waiting: chk.waiting,
              reused: true,
              msg: paid
                ? '这棵树已经认养成功了'
                : chk.waiting
                  ? '已提交支付，等待客服确认收款'
                  : '你已提交过这棵树的认养，正在为你打开账单'
            }
          }
        }
        return { ok: false, msg: '这棵树已被认养，换一棵看看吧' }
      }

      const now = Date.now()
      const baseAmount = round2(plan.price)

      // ---- 优惠券：服务端校验，面额不信任前端 ----
      let couponDoc = null
      let couponDiscount = 0
      const couponId = String(event.couponId || '').trim()
      if (couponId) {
        try {
          const cres = await db.collection('user_coupons').doc(couponId).get()
          couponDoc = cres && cres.data
        } catch (e) {
          couponDoc = null
        }
        if (!couponDoc) return { ok: false, msg: '优惠券不存在，请重新选择' }
        if (couponDoc.openid !== OPENID) return { ok: false, msg: '这张券不属于当前账号' }
        if ((couponDoc.status || 'unused') !== 'unused') return { ok: false, msg: '这张券已经用过了' }
        if (couponDoc.endAt && Number(couponDoc.endAt) < Date.now()) {
          return { ok: false, msg: '这张券已过期' }
        }
        const cscope = couponScope(couponDoc)
        if (cscope !== 'adopt') {
          return { ok: false, msg: cscope === 'booking' ? '这张券只能用于茶园预约' : '这张券只能在商城使用' }
        }
        const minSpend = Number(couponDoc.minSpend) || 0
        if (baseAmount < minSpend) {
          return { ok: false, msg: '还差 ¥' + round2(minSpend - baseAmount).toFixed(2) + ' 才能用这张券' }
        }
        couponDiscount =
          couponDoc.type === 'discount'
            ? round2(baseAmount - round2(baseAmount * Number(couponDoc.value || 1)))
            : round2(Number(couponDoc.value) || 0)
        if (couponDiscount > baseAmount) couponDiscount = baseAmount
      }

      const amount = round2(baseAmount - couponDiscount)

      // 1) 先建真实订单（与商城订单同结构，我的订单里能看到、能支付、能开票）
      let orderNo = makeOrderNo()
      for (let i = 0; i < 4; i++) {
        const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
        if (!(dup.data || []).length) break
        orderNo = makeOrderNo()
      }

      const orderDoc = {
        openid: OPENID,
        orderNo,
        orderType: 'adopt',
        items: [
          {
            productId: 'adopt-' + treeCode,
            name: '茶树认养 · ' + treeCode,
            specName: plan.name,
            price: amount,
            qty: 1,
            image: '/images/field-worker.jpg',
            treeCode
          }
        ],
        amount,
        goodsAmount: baseAmount,
        couponId: couponDoc ? couponId : '',
        couponName: couponDoc ? couponDoc.name || '优惠券' : '',
        couponDiscount,
        freight: 0,
        discount: 0,
        payAmount: amount,
        rate: 1,
        levelKey: 'normal',
        levelName: '普通会员',
        status: 'PENDING',
        payStatus: 'unpaid',
        remark: '茶树认养 ' + treeCode + (tree.plot ? ' · ' + tree.plot : ''),
        createdAt: now,
        updatedAt: now
      }
      const orderAdd = await db.collection(ORDERS).add({ data: orderDoc })
      const orderId = orderAdd._id

      // 2) 再写认养单，并回链订单号
      const certNo = genCertNo()
      const doc = {
        openid: OPENID,
        treeCode,
        treePlot: tree.plot || '',
        plan: plan.key,
        planName: plan.name,
        baseAmount,
        couponId: couponDoc ? couponId : '',
        couponName: couponDoc ? couponDoc.name || '优惠券' : '',
        couponDiscount,
        amount,
        status: 'PENDING',
        certNo,
        orderId,
        orderNo,
        startAt: now,
        endAt: now + plan.days * 86400000,
        createdAt: now,
        updatedAt: now
      }
      const add = await db.collection(ADOPTIONS).add({ data: doc })

      // 券核销：条件更新，避免同一张券被重复使用
      if (couponDoc) {
        try {
          await db
            .collection('user_coupons')
            .where({ _id: couponId, status: _.in(['unused']) })
            .update({
              data: { status: 'used', usedAt: now, usedOn: 'adopt', orderNo, refId: add._id, updatedAt: now }
            })
        } catch (e) {
          console.warn('[tree] 券核销失败', e && e.message)
        }
      }

      return {
        ok: true,
        data: {
          id: add._id,
          certNo,
          orderId,
          orderNo,
          payAmount: amount,
          planName: plan.name,
          treeCode,
          msg: '认养单已生成，订单号 ' + orderNo
        }
      }
    }

    // 线下收款口径：用户端不能自己把认养单标成已付
    if (action === 'requestPay') {
      if (!OPENID) return { ok: false, msg: '请先登录' }
      const id = event.id
      if (!id) return { ok: false, msg: '缺少认养单号' }
      let doc = null
      try {
        const res = await db.collection(ADOPTIONS).doc(id).get()
        doc = res && res.data
      } catch (e) {
        return { ok: false, msg: '认养单不存在' }
      }
      if (!doc || doc.openid !== OPENID) return { ok: false, msg: '认养单不存在' }
      if (doc.status !== 'PENDING') return { ok: false, msg: '该认养单当前不需要确认收款' }

      const now = Date.now()
      await db.collection(ADOPTIONS).doc(id).update({ data: { payRequestedAt: now, updatedAt: now } })
      if (doc.orderId) {
        try {
          await db
            .collection(ORDERS)
            .doc(doc.orderId)
            .update({ data: { payRequestedAt: now, updatedAt: now } })
        } catch (e) {
          // 订单不在了也不影响提醒
        }
      }
      return {
        ok: true,
        data: {
          id,
          certNo: doc.certNo,
          payRequestedAt: now,
          orderId: doc.orderId || '',
          tip: '已提醒客服，确认收款后为你在树上挂认养牌'
        }
      }
    }

    // ---------------- 我的认养（带茶树信息） ----------------
    if (action === 'my') {
      if (!OPENID) return { ok: false, msg: '未登录' }
      // 只认「客服确认收款后生效」的认养（ACTIVE / PAID）；
      // 待支付、已取消的历史单一律不返回，避免我的页显示一堆没生效的记录
      const res = await db
        .collection(ADOPTIONS)
        .where({ openid: OPENID, status: _.in(['ACTIVE', 'PAID']) })
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get()
      const list = (res.data || []).map((a) => ({
        id: a._id,
        treeCode: a.treeCode,
        treePlot: a.treePlot || '',
        planName: a.planName || '一年期认养',
        amount: round2(a.amount),
        status: a.status,
        statusText: a.status === 'PENDING' ? '待确认收款' : a.status === 'ACTIVE' || a.status === 'PAID' ? '已生效' : a.status,
        certNo: a.certNo || '',
        orderId: a.orderId || '',
        orderNo: a.orderNo || '',
        createdAt: a.createdAt || 0,
        endAt: a.endAt || 0
      }))
      return { ok: true, data: { list } }
    }

    if (action === 'logs') {
      const code = String(event.treeCode || '').toUpperCase()
      if (!code) return { ok: false, msg: '缺少茶树编号' }
      const res = await db.collection(LOGS).where({ treeCode: code }).orderBy('createdAt', 'desc').limit(30).get()
      return { ok: true, data: { list: res.data || [] } }
    }

    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[tree] error', err)
    if (isNoCollection(err)) return { ok: false, msg: NO_DB_TIP }
    return { ok: false, msg: '认养服务异常，请稍后重试' }
  }
}
