// cloudfunctions/admin/index.js
// 管理端：数据看板 / 订单 / 商品 / 档期 / 预约 / 溯源 / 茶树 / 内容审核 / B 端询价 / 优惠券
//
// 约定（见 docs/开发约定.md）：
//   - 统一返回 { ok:true, data } / { ok:false, msg }，不 throw
//   - 身份只认 cloud.getWXContext().OPENID；白名单在 admins 集合，前端说自己是管理员不算数
//   - 金额、库存、状态流转只在服务端算，前端传的金额丢弃重算
//   - 所有写操作落 op_logs（openid / action / target / payload / createdAt）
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


const ADMINS = 'admins'
const OP_LOGS = 'op_logs'
const ORDERS = 'orders'
const PRODUCTS = 'products'
const SESSIONS = 'exp_sessions'
const BOOKINGS = 'bookings'
const TRACES = 'traces'
const TREES = 'trees'
const TREE_LOGS = 'tree_logs'
const B2B = 'b2b_inquiries'
const VIP_CARDS = 'vip_cards'
const POSTS = 'posts'
const COUPONS = 'coupons'
const REFUNDS = 'refunds'
const USERS = 'users'
const POINTS_LOG = 'points_log'
const TOPICS = 'topics'
const POST_POINTS = 20

const TZ = 8 * 3600 * 1000
const DAY = 86400000

const ROLE_TEXT = { admin: '管理员', ops: '运营' }

// 只有 admin 能做的动作（改价改库存 / 退款 / 审核 / 券），ops 只能做日常运营
const ADMIN_ONLY = ['orderRefund', 'productSave', 'traceSave', 'treeSave', 'postReview', 'couponSave']

const PAID_STATUS = ['PAID', 'SHIPPED', 'DONE']

const ORDER_STATUS_TEXT = {
  PENDING: '待付款',
  PAID: '待发货',
  SHIPPED: '待收货',
  DONE: '已完成',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}

const BOOKING_STATUS_TEXT = {
  PENDING: '待支付',
  PAID: '待核销',
  USED: '已核销',
  CANCELLED: '已取消',
  EXPIRED: '已过期'
}

const ok = (data) => ({ ok: true, data })
const fail = (msg) => ({ ok: false, msg })
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)
const toNum = (v, d) => {
  const n = Number(v)
  return isFinite(n) ? n : d === undefined ? 0 : d
}
const toStr = (v, max) => String(v === undefined || v === null ? '' : v).slice(0, max || 60)

// 北京时间（UTC+8）格式化，前端不用再算
function isoDay(ts) {
  const d = new Date((Number(ts) || Date.now()) + TZ)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
function fmtTime(ts) {
  if (!ts) return ''
  const d = new Date(Number(ts) + TZ)
  return `${isoDay(ts)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}
// 北京时间某天 00:00 的毫秒时间戳；offset 为相对今天的天数
function dayStartTs(offset) {
  const d = new Date(Date.now() + TZ + (offset || 0) * DAY)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - TZ
}

function isMissing(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return /collection.*not.*exist|-502005|DATABASE_COLLECTION_NOT_EXIST/i.test(msg)
}

// 集合缺失 / 超时 / 其它，统一兜成人话
function humanize(err, fallback) {
  if (isMissing(err)) return '数据集合未初始化，请先在云开发控制台创建'
  const msg = String((err && (err.errMsg || err.message)) || '')
  if (/permission|PERMISSION_DENIED|-502003/i.test(msg)) return '数据库权限不足，请检查集合权限'
  if (/timeout|ETIMEDOUT/i.test(msg)) return '数据库响应超时，请稍后重试'
  return fallback || '管理服务异常，请稍后重试'
}

async function countOf(coll, where) {
  try {
    const res = await db.collection(coll).where(where).count()
    return Number(res && res.total) || 0
  } catch (e) {
    // 集合未建时该指标记 0，不影响整块看板
    return 0
  }
}

async function findAdmin(openid) {
  try {
    const res = await db.collection(ADMINS).where({ openid }).limit(1).get()
    return (res.data && res.data[0]) || null
  } catch (e) {
    return null
  }
}

// 按 _id 更新：文档不存在时云数据库会抛错，这里统一收成 false，交给上层给人话
async function updateById(coll, id, data) {
  try {
    const res = await db.collection(coll).doc(id).update({ data })
    return !!(res && res.stats && res.stats.updated)
  } catch (e) {
    console.warn('[admin] 更新失败', coll, id, e && (e.errMsg || e.message))
    return false
  }
}

// 写操作留痕：失败不阻断业务
async function logOp(openid, action, target, payload) {
  try {
    await db.collection(OP_LOGS).add({
      data: {
        openid,
        action,
        target: toStr(target, 80),
        payload: payload || {},
        createdAt: Date.now()
      }
    })
  } catch (e) {
    console.warn('[admin] op_logs 写入失败', e && (e.errMsg || e.message))
  }
}

// 审核通过后才执行：和直接发帖时一致，给作者发积分、话题计数 +1
async function bumpPostTopic(name, step) {
  const topic = toStr(name, 30).replace(/^#+/, '').trim()
  if (!topic) return
  const now = Date.now()
  const delta = step || 1
  try {
    const res = await db.collection(TOPICS).where({ name: topic }).limit(1).get()
    const hit = res.data && res.data[0]
    if (hit) {
      if (delta < 0) {
        await db
          .collection(TOPICS)
          .where({ _id: hit._id, count: _.gt(0) })
          .update({ data: { count: _.inc(delta), updatedAt: now } })
      } else {
        await db.collection(TOPICS).doc(hit._id).update({ data: { count: _.inc(delta), updatedAt: now } })
      }
    } else if (delta > 0) {
      await db.collection(TOPICS).add({ data: { name: topic, count: 1, hot: false, createdAt: now, updatedAt: now } })
    }
  } catch (e) {
    // topics 集合未初始化：不影响审核结果
  }
}

async function awardApprovedPost(id, post) {
  if (!post || !post.openid) return
  const now = Date.now()
  try {
    // 老帖之前自动过审时已经发过积分，审核通过时不重复发
    const logs = await db.collection(POINTS_LOG).where({ refId: id }).limit(1).get()
    if (logs.data && logs.data.length) return
    const res = await db.collection(USERS).where({ openid: post.openid }).limit(1).get()
    const user = res.data && res.data[0]
    if (!user) return
    const upd = await updateById(USERS, user._id, { points: _.inc(POST_POINTS), updatedAt: now })
    if (!upd) return
    await db.collection(POINTS_LOG).add({
      data: {
        openid: post.openid,
        type: 'earn',
        amount: POST_POINTS,
        reason: '发布茶友动态（审核通过）',
        refId: id,
        createdAt: now
      }
    })
  } catch (e) {
    console.warn('[admin] 审核通过发积分失败', e && (e.errCode || e.message))
  }
}

// ---------------------------------------------------------------- 身份

async function actionWhoami(openid) {
  const me = await findAdmin(openid)
  if (!me) return ok({ isAdmin: false, role: '', roleText: '', name: '' })
  const role = me.role === 'admin' ? 'admin' : 'ops'
  return ok({
    isAdmin: true,
    role,
    roleText: ROLE_TEXT[role],
    name: me.name || ROLE_TEXT[role]
  })
}

// ---------------------------------------------------------------- 数据看板

// 取近 7 天已支付订单的金额/时间（只带两列，量级可控）
async function fetchPaidOrders(sinceTs) {
  const out = []
  const size = 500
  for (let round = 0; round < 4; round++) {
    const res = await db
      .collection(ORDERS)
      .where({ status: _.in(PAID_STATUS), paidAt: _.gte(sinceTs) })
      .field({ paidAt: true, payAmount: true })
      .skip(round * size)
      .limit(size)
      .get()
    const rows = res.data || []
    for (let i = 0; i < rows.length; i++) out.push(rows[i])
    if (rows.length < size) break
  }
  return out
}

async function actionOverview(openid) {
  const weekStart = dayStartTs(-6)
  const todayStart = dayStartTs(0)
  const today = isoDay(Date.now())

  let paid = []
  try {
    paid = await fetchPaidOrders(weekStart)
  } catch (e) {
    // 订单集合未建 / 超时：看板其余指标照常给
    console.warn('[admin] 近 7 天 GMV 读取失败', e && (e.errMsg || e.message))
    paid = []
  }

  const days = []
  const bucket = {}
  for (let i = -6; i <= 0; i++) {
    const date = isoDay(Date.now() + i * DAY)
    bucket[date] = 0
    days.push({ date, label: date.slice(5).replace('-', '/'), value: 0, valueText: '0.00' })
  }

  let gmvToday = 0
  let gmvWeek = 0
  for (let i = 0; i < paid.length; i++) {
    const row = paid[i]
    const date = isoDay(row.paidAt)
    if (bucket[date] === undefined) continue
    const amount = round2(row.payAmount)
    bucket[date] = round2(bucket[date] + amount)
    gmvWeek = round2(gmvWeek + amount)
    if (date === today) gmvToday = round2(gmvToday + amount)
  }
  for (let i = 0; i < days.length; i++) {
    days[i].value = bucket[days[i].date]
    days[i].valueText = days[i].value.toFixed(2)
  }

  const [ordersToday, pendingShip, pendingAfterSale, bookingsToday, pendingVerify, newUsersToday, pendingPosts] =
    await Promise.all([
      countOf(ORDERS, { createdAt: _.gte(todayStart) }),
      countOf(ORDERS, { status: 'PAID' }),
      countOf(ORDERS, { status: 'REFUNDING' }),
      countOf(BOOKINGS, { createdAt: _.gte(todayStart) }),
      countOf(BOOKINGS, { status: 'PAID' }),
      // 新增会员不含自己（管理员调试时自己也算“今天新增”，看着像没清干净）
      countOf(USERS, { createdAt: _.gte(todayStart), openid: _.neq(openid || '') }),
      countOf(POSTS, { status: 'review' })
    ])

  return ok({
    date: today,
    gmvToday,
    gmvTodayText: gmvToday.toFixed(2),
    gmvWeekText: gmvWeek.toFixed(2),
    ordersToday,
    pendingShip,
    pendingAfterSale,
    bookingsToday,
    pendingVerify,
    newUsersToday,
    pendingPosts,
    gmv7: days
  })
}

// ---------------------------------------------------------------- 订单

function decorateOrder(o) {
  const items = Array.isArray(o.items) ? o.items : []
  const qty = items.reduce((s, it) => s + toNum(it.qty), 0)
  const addr = o.address || {}
  return {
    _id: o._id,
    orderNo: o.orderNo || '',
    status: o.status || 'PENDING',
    // 与用户端同一套口径：待付款 / 等待客服确认收款 / 待发货 / 待收货 / 已完成
    statusText:
      o.status === 'PENDING'
        ? (o.payRequestedAt ? '等待客服确认收款' : '待付款')
        : ORDER_STATUS_TEXT[o.status] || o.status || '',
    payStatus: o.payStatus || (o.status === 'PENDING' ? 'unpaid' : ''),
    payRequestedText: o.payRequestedAt ? '客人已提醒收款 ' + fmtTime(o.payRequestedAt) : '',
    channel: o.channel || '',
    payAmountText: round2(o.payAmount).toFixed(2),
    refundAmountText: round2(o.refundAmount != null ? o.refundAmount : o.payAmount).toFixed(2),
    itemCount: items.length,
    qty,
    title: items.length ? toStr(items[0].name, 40) : '订单商品',
    items: items.map((it) => ({
      name: toStr(it.name, 40),
      specName: toStr(it.specName, 30),
      price: round2(it.price),
      qty: toNum(it.qty),
      image: toStr(it.image, 300)
    })),
    receiver: [addr.name, addr.phone].filter(Boolean).join(' · '),
    addressText: toStr(addr.full, 80),
    remark: toStr(o.remark, 60),
    expressText: o.express && o.express.no ? `${o.express.company || '快递'} ${o.express.no}` : '',
    createdAtText: fmtTime(o.createdAt),
    canShip: o.status === 'PAID',
    // 只有客人已表示「我付了/已转账」的待付款单才允许确认收款，
    // 纯待付款的单子没有确认入口，避免误点把没收到的钱标成已收。
    canConfirmReceipt: o.status === 'PENDING' && !!(o.payRequestedAt || o.claimedPaid),
    canRefund: o.status === 'REFUNDING'
  }
}

async function actionOrderList(event) {
  const status = String(event.status || 'all')
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))

  const where = {}
  // 预约账单归「预约管理」处理，这里只看商城订单，避免两个页面各显示一次
  where.orderType = _.neq('booking')
  if (status === 'aftersale') where.status = _.in(['REFUNDING', 'REFUNDED'])
  else if (status && status !== 'all') where.status = status

  const res = await db
    .collection(ORDERS)
    .where(where)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const list = (res.data || []).map(decorateOrder)
  return ok({ list, page, status, hasMore: list.length >= size })
}

async function actionOrderShip(openid, event) {
  const orderNo = toStr(event.orderNo, 40)
  const express = event.express || {}
  const company = toStr(express.company, 20)
  const no = toStr(express.no, 40)

  if (!orderNo) return fail('缺少订单号')
  if (!company) return fail('请填写快递公司')
  if (!no) return fail('请填写快递单号')

  const res = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
  const order = (res.data || [])[0]
  if (!order) return fail('订单不存在')
  if (order.status !== 'PAID') {
    return fail(`「${ORDER_STATUS_TEXT[order.status] || order.status}」的订单不能发货`)
  }

  const now = Date.now()
  // 条件更新：并发下只有一个管理员能推进状态
  const upd = await db
    .collection(ORDERS)
    .where({ _id: order._id, status: 'PAID' })
    .update({
      data: {
        status: 'SHIPPED',
        express: { company, no },
        shippedAt: now,
        updatedAt: now
      }
    })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('订单状态已变更，请刷新后重试')

  await logOp(openid, 'orderShip', orderNo, { company, no })
  return ok({ orderNo, status: 'SHIPPED', statusText: ORDER_STATUS_TEXT.SHIPPED, express: { company, no } })
}

// 线下收款确认：PENDING → PAID。这是全站唯一一条「订单变成已付款」的合规路径，
// 用户侧（order 云函数）没有任何可达入口。金额只认订单里的 payAmount。
async function actionConfirmReceipt(openid, event) {
  const orderNo = toStr(event.orderNo, 40)
  if (!orderNo) return fail('缺少订单号')

  const res = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
  const order = (res.data || [])[0]
  if (!order) return fail('订单不存在')
  if (order.status !== 'PENDING') {
    return fail(`「${ORDER_STATUS_TEXT[order.status] || order.status}」的订单不能确认收款`)
  }
  // 待付款且客人还没表示付款的，不允许确认收款（防止把没付的钱标成已收）
  if (!order.payRequestedAt && !order.claimedPaid) {
    return fail('客人还没付款，先等客人完成付款（或点「我已转账」）再确认收款')
  }

  const now = Date.now()
  const amount = round2(order.payAmount)
  // 生日月双倍积分：生日取会员卡（开卡时录入）或会员卡订单上的生日
  let birthdayDouble = false
  let birthdayMd = ''
  try {
    if (order.orderType === 'vip' && order.vipBirthday) birthdayMd = String(order.vipBirthday).slice(5, 10)
    if (!birthdayMd) {
      const cr = await db.collection(VIP_CARDS).where({ openid: order.openid }).limit(50).get()
      ;(cr.data || []).forEach((c) => {
        if (!birthdayMd && c.birthdayMd) birthdayMd = String(c.birthdayMd)
      })
    }
    const nd = new Date(now + TZ)
    if (birthdayMd && birthdayMd.slice(0, 2) === pad2(nd.getUTCMonth() + 1)) birthdayDouble = true
  } catch (e) {
    birthdayDouble = false
  }
  const points = Math.floor(amount) * (birthdayDouble ? 2 : 1) // 与支付口径一致：1 元 = 1 分，生日月双倍

  // 会员卡订单：确认收款后直接「已完成」（虚拟商品，没有发货环节）
  const isVip = order.orderType === 'vip'

  // 条件更新：并发下只有一个管理员能推进，避免重复累计消费与积分
  const upd = await db
    .collection(ORDERS)
    .where({ _id: order._id, status: 'PENDING' })
    .update({
      data: Object.assign(
        {
          payStatus: 'paid',
          channel: 'offline',
          paidAt: now,
          confirmBy: openid,
          updatedAt: now
        },
        isVip ? { status: 'DONE', doneAt: now } : { status: 'PAID' }
      )
    })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('订单状态已变更，请刷新后重试')

  // 预约订单：确认收款 = 预约可核销
  if (order.orderType === 'booking' && order.bookingId) {
    try {
      await db
        .collection('bookings')
        .doc(order.bookingId)
        .update({ data: { status: 'PAID', payStatus: 'paid', paidAt: now, confirmBy: openid, updatedAt: now } })
    } catch (e) {
      console.warn('[admin] 预约确认收款联动失败', e && (e.errMsg || e.message))
    }
  }

  // 认养订单：确认收款 = 认养生效，并把树上认养人数 +1
  if (order.orderType === 'adopt') {
    try {
      const ares = await db.collection(ADOPTIONS).where({ orderId: order._id }).limit(1).get()
      const adoption = (ares.data || [])[0]
      if (adoption && adoption.status === 'PENDING') {
        await db
          .collection(ADOPTIONS)
          .doc(adoption._id)
          .update({ data: { status: 'ACTIVE', activeAt: now, updatedAt: now } })
        await db
          .collection(TREES)
          .where({ code: adoption.treeCode })
          .update({ data: { ownerCount: _.inc(1), updatedAt: now } })
        await logOp(openid, 'adoptConfirm', adoption.treeCode, { certNo: adoption.certNo, orderNo })
      }
    } catch (e) {
      console.warn('[admin] 认养生效失败', e && (e.errMsg || e.message))
    }
  }

  // 会员卡：确认收款后才激活会员卡并发茶园体验券（月卡 1 张、季卡 3 张）
  if (isVip) {
    try {
      await activateVipCard(order, openid, now)
    } catch (e) {
      console.warn('[admin] 会员卡开卡发券失败', e && (e.errMsg || e.message))
    }
  }

  // B 端合作：报价账单确认收款 = 合作达成（客户端记录从「已跟进」变为「已合作」）
  if (order.b2bInquiryId) {
    try {
      await db
        .collection(B2B)
        .doc(order.b2bInquiryId)
        .update({ data: { status: 'COOPERATED', coopAt: now, updatedAt: now } })
    } catch (e) {
      console.warn('[admin] B 端合作状态联动失败', e && (e.errMsg || e.message))
    }
  }

  // 累计消费 + 积分：只在订单真的完成状态迁移后执行
  try {
    const ures = await db.collection(USERS).where({ openid: order.openid }).limit(1).get()
    const user = (ures.data || [])[0]
    if (user) {
      await db
        .collection(USERS)
        .doc(user._id)
        .update({ data: { totalSpent: _.inc(amount), points: _.inc(points), updatedAt: now } })
      await db.collection(POINTS_LOG).add({
        data: {
          openid: order.openid,
          type: 'earn',
          amount: points,
          reason: birthdayDouble ? '订单收款（线下）· 生日月双倍积分' : '订单收款（线下）',
          refId: orderNo,
          createdAt: now
        }
      })
    }
  } catch (e) {
    console.warn('[admin] 消费/积分累计失败（不影响收款结果）', e && (e.errMsg || e.message))
  }

  await logOp(openid, 'confirmReceipt', orderNo, { amount, channel: 'offline', points })
  return ok({
    orderNo,
    status: isVip ? 'DONE' : 'PAID',
    statusText: isVip ? ORDER_STATUS_TEXT.DONE : ORDER_STATUS_TEXT.PAID,
    payStatus: 'paid',
    channel: 'offline',
    amount,
    amountText: amount.toFixed(2),
    points
  })
}

// 售后：同意 → REFUNDED 并回补库存；拒绝 → 退回 PAID
async function actionOrderRefund(openid, event) {
  const orderNo = toStr(event.orderNo, 40)
  const agree = !!event.agree
  if (!orderNo) return fail('缺少订单号')

  const res = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
  const order = (res.data || [])[0]
  if (!order) return fail('订单不存在')
  if (order.status !== 'REFUNDING') {
    return fail(`「${ORDER_STATUS_TEXT[order.status] || order.status}」的订单没有待处理售后`)
  }

  // 金额只认服务端：前端传的 amount 仅记录，不参与计算
  const amount = round2(order.refundAmount != null ? order.refundAmount : order.payAmount)
  const now = Date.now()

  if (!agree) {
    const upd = await db
      .collection(ORDERS)
      .where({ _id: order._id, status: 'REFUNDING' })
      .update({ data: { status: 'PAID', refundRejectAt: now, refundRejectBy: openid, updatedAt: now } })
    if (!upd || !upd.stats || !upd.stats.updated) return fail('订单状态已变更，请刷新后重试')
    await logOp(openid, 'orderRefund', orderNo, { agree: false, amount })
    return ok({ orderNo, status: 'PAID', statusText: ORDER_STATUS_TEXT.PAID, amount, amountText: amount.toFixed(2) })
  }

  const upd = await db
    .collection(ORDERS)
    .where({ _id: order._id, status: 'REFUNDING' })
    .update({
      data: {
        status: 'REFUNDED',
        payStatus: 'refunded',
        refundAmount: amount,
        refundedAt: now,
        updatedAt: now
      }
    })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('订单状态已变更，请刷新后重试')

  // 回补库存与销量（退款后商品重新可售）
  const items = Array.isArray(order.items) ? order.items : []
  for (const it of items) {
    if (!it || !it.productId) continue
    const qty = toNum(it.qty)
    if (qty <= 0) continue
    try {
      await db
        .collection(PRODUCTS)
        .doc(it.productId)
        .update({ data: { stock: _.inc(qty), sold: _.inc(-qty), updatedAt: now } })
    } catch (e) {
      console.warn('[admin] 退款回补库存失败', it.productId, e && (e.errMsg || e.message))
    }
  }

  // 售后单状态同步（refunds 集合可能没建，失败不影响主流程）
  try {
    await db
      .collection(REFUNDS)
      .where({ orderNo })
      .update({ data: { status: 'done', handledBy: openid, handledAt: now } })
  } catch (e) {
    console.warn('[admin] refunds 更新失败', e && (e.errMsg || e.message))
  }

  await logOp(openid, 'orderRefund', orderNo, { agree: true, amount, items: items.length })
  return ok({ orderNo, status: 'REFUNDED', statusText: ORDER_STATUS_TEXT.REFUNDED, amount, amountText: amount.toFixed(2) })
}

// ---------------------------------------------------------------- 商品

const PRODUCT_DEFAULTS = {
  sub: '',
  image: '',
  images: [],
  unit: '份',
  badge: '',
  sold: 0,
  stock: 0,
  category: 'red',
  tags: [],
  specs: [],
  brew: {},
  desc: '',
  presale: false,
  onSale: true,
  sort: 100
}

function shapeProduct(p) {
  const price = round2(p.price)
  const stock = toNum(p.stock)
  return Object.assign({}, PRODUCT_DEFAULTS, p, {
    price,
    priceText: price.toFixed(2),
    marketPrice: round2(p.marketPrice),
    marketPriceText: round2(p.marketPrice).toFixed(2),
    stock,
    sold: toNum(p.sold),
    onSale: p.onSale !== false,
    sort: toNum(p.sort)
  })
}

async function actionProductList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(50, Math.max(1, Number(event.size) || 20))
  const keyword = toStr(event.keyword, 20)

  const where = {}
  if (keyword) where.name = db.RegExp({ regexp: keyword, options: 'i' })

  const res = await db
    .collection(PRODUCTS)
    .where(where)
    .orderBy('sort', 'asc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const list = (res.data || []).map(shapeProduct)
  return ok({ list, page, hasMore: list.length >= size })
}

async function actionProductSave(openid, event) {
  const id = toStr(event._id || event.id, 40)

  const data = {}
  if (event.name !== undefined) {
    const name = toStr(event.name, 40)
    if (!name) return fail('商品名不能为空')
    data.name = name
  }
  if (event.sub !== undefined) data.sub = toStr(event.sub, 60)
  if (event.image !== undefined) data.image = toStr(event.image, 300)
  if (event.unit !== undefined) data.unit = toStr(event.unit, 8)
  if (event.badge !== undefined) data.badge = toStr(event.badge, 12)
  if (event.category !== undefined) data.category = toStr(event.category, 20)
  if (event.desc !== undefined) data.desc = toStr(event.desc, 800)
  if (event.price !== undefined) {
    const price = round2(toNum(event.price))
    if (price < 0) return fail('价格不能为负')
    data.price = price
  }
  if (event.marketPrice !== undefined) data.marketPrice = Math.max(0, round2(toNum(event.marketPrice)))
  if (event.stock !== undefined) {
    const stock = Math.floor(toNum(event.stock))
    if (stock < 0) return fail('库存不能为负')
    data.stock = stock
  }
  if (event.sort !== undefined) data.sort = Math.floor(toNum(event.sort))
  if (event.onSale !== undefined) data.onSale = !!event.onSale
  if (Array.isArray(event.tags)) data.tags = event.tags.slice(0, 8).map((t) => toStr(t, 12))
  if (Array.isArray(event.images)) data.images = event.images.slice(0, 9).map((t) => toStr(t, 300))

  const now = Date.now()
  data.updatedAt = now

  if (id) {
    if (!Object.keys(data).length) return fail('没有要修改的内容')
    const updated = await updateById(PRODUCTS, id, data)
    if (!updated) return fail('商品不存在或没有变化')
    await logOp(openid, 'productSave', id, data)
    const res = await db.collection(PRODUCTS).doc(id).get()
    return ok(shapeProduct(res.data || Object.assign({ _id: id }, data)))
  }

  if (!data.name) return fail('请填写商品名')
  const doc = Object.assign({}, PRODUCT_DEFAULTS, data, { createdAt: now })
  const add = await db.collection(PRODUCTS).add({ data: doc })
  await logOp(openid, 'productSave', add._id, { created: doc.name })
  return ok(shapeProduct(Object.assign({ _id: add._id }, doc)))
}

// ---------------------------------------------------------------- 档期

const SLOT_TIMES = ['09:00', '13:30', '15:30']
const DEFAULT_CAPACITY = 12
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function weekOf(date) {
  return WEEK_CN[new Date(date + 'T00:00:00Z').getUTCDay()]
}

function shapeSession(doc, date) {
  const slots = Array.isArray(doc && doc.slots) ? doc.slots : []
  const out = SLOT_TIMES.map((time) => {
    const hit = slots.filter((s) => s && s.time === time)[0]
    const capacity = hit ? Math.max(0, toNum(hit.capacity, DEFAULT_CAPACITY)) : DEFAULT_CAPACITY
    const booked = hit ? Math.max(0, toNum(hit.booked)) : 0
    return { time, capacity, booked, left: Math.max(0, capacity - booked) }
  })
  return {
    _id: (doc && doc._id) || '',
    date,
    week: weekOf(date),
    closed: !!(doc && doc.closed),
    slots: out,
    bookedTotal: out.reduce((s, x) => s + x.booked, 0),
    capacityTotal: out.reduce((s, x) => s + x.capacity, 0)
  }
}

async function actionSessionList(event) {
  const days = Math.min(Math.max(Number(event.days) || 14, 1), 31)
  const dates = []
  for (let i = 0; i < days; i++) dates.push(isoDay(Date.now() + i * DAY))

  let rows = []
  try {
    const res = await db
      .collection(SESSIONS)
      .where({ date: _.in(dates) })
      .limit(100)
      .get()
    rows = res.data || []
  } catch (e) {
    // 档期集合未建：全部按默认容量出空表，页面不白屏
    console.warn('[admin] 档期集合未就绪', e && (e.errMsg || e.message))
    rows = []
  }

  const map = {}
  for (const r of rows) map[r.date] = r
  const list = dates.map((date) => shapeSession(map[date], date))
  return ok({ list, days })
}

async function actionSessionSave(openid, event) {
  const date = toStr(event.date, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail('日期格式不正确')

  let doc = null
  try {
    const res = await db.collection(SESSIONS).where({ date }).limit(1).get()
    doc = (res.data || [])[0] || null
  } catch (e) {
    doc = null
  }

  // 没传 slots 就沿用现有（闭园开关不该清空容量）
  let slots = Array.isArray(event.slots) ? event.slots : null
  if (slots) {
    const shaped = []
    for (const time of SLOT_TIMES) {
      const hit = slots.filter((s) => s && s.time === time)[0]
      const capacity = Math.max(0, Math.floor(toNum(hit && hit.capacity, DEFAULT_CAPACITY)))
      const booked = Math.max(0, Math.floor(toNum(hit && hit.booked, 0)))
      if (booked > capacity) return fail(`${time} 已订 ${booked} 人，容量不能小于已订数`)
      shaped.push({ time, capacity, booked })
    }
    slots = shaped
  } else if (doc) {
    slots = shapeSession(doc, date).slots
  } else {
    slots = SLOT_TIMES.map((time) => ({ time, capacity: DEFAULT_CAPACITY, booked: 0 }))
  }

  const now = Date.now()
  const data = { date, closed: event.closed !== undefined ? !!event.closed : !!(doc && doc.closed), slots, updatedAt: now }

  if (doc) {
    const upd = await db
      .collection(SESSIONS)
      .where({ _id: doc._id })
      .update({ data })
    if (!upd || !upd.stats || !upd.stats.updated) return fail('档期没有变化')
    await logOp(openid, 'sessionSave', date, { closed: data.closed, slots })
    return ok(shapeSession(Object.assign({}, doc, data), date))
  }

  const add = await db.collection(SESSIONS).add({ data: Object.assign({ createdAt: now }, data) })
  await logOp(openid, 'sessionSave', date, { created: true, closed: data.closed, slots })
  return ok(shapeSession(Object.assign({ _id: add._id }, data), date))
}

// ---------------------------------------------------------------- 预约

// 预约收款确认：个人主体没有微信支付，钱是线下收的，必须由管理员确认
async function actionBookingConfirm(openid, event) {
  const id = toStr(event.id || event.bookingId, 40)
  if (!id) return fail('缺少预约 ID')
  let b = null
  try {
    const res = await db.collection(BOOKINGS).doc(id).get()
    b = res && res.data
  } catch (e) {
    return fail('预约不存在')
  }
  if (!b) return fail('预约不存在')
  if (b.status === 'CANCELLED') return fail('这笔预约已取消')
  if (b.status === 'USED') return fail('这笔预约已核销')
  // 已经确认过收款（有 confirmBy）才拒绝重复确认；
  // 只置了 PAID 但没有 confirmBy 的历史数据允许补确认
  if (b.confirmBy) return fail('这笔预约已经确认收款了')

  const now = Date.now()
  const upd = await db
    .collection(BOOKINGS)
    .where({ _id: id, status: _.in(['PENDING', 'PAID']) })
    .update({ data: { status: 'PAID', payStatus: 'paid', paidAt: now, confirmBy: openid, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('状态已变更，请刷新后重试')

  const amount = round2(b.amount)
  const points = Math.floor(amount) // 与订单口径一致：1 元 = 1 分

  // 关联账单同步为已收款，避免「预约已付、账单还挂着待付款」
  // 老预约可能没有 orderId，按预约号反查一次
  if (!b.orderId && b.bookingNo) {
    try {
      const ores = await db.collection(ORDERS).where({ bookingNo: b.bookingNo }).limit(1).get()
      const hit = (ores.data || [])[0]
      if (hit) b.orderId = hit._id
    } catch (e) {
      // 忽略
    }
  }
  if (b.orderId) {
    try {
      await db
        .collection(ORDERS)
        .where({ _id: b.orderId, status: _.in(['PENDING']) })
        .update({
          data: {
            status: 'PAID',
            payStatus: 'paid',
            channel: 'offline',
            paidAt: now,
            confirmBy: openid,
            updatedAt: now
          }
        })
    } catch (e) {
      console.warn('[admin] 预约账单同步失败', e && (e.errMsg || e.message))
    }
  }

  // 累计消费 + 积分（和商城订单确认收款同一口径）
  try {
    const ures = await db.collection(USERS).where({ openid: b.openid }).limit(1).get()
    const user = (ures.data || [])[0]
    if (user) {
      await db
        .collection(USERS)
        .doc(user._id)
        .update({ data: { totalSpent: _.inc(amount), points: _.inc(points), updatedAt: now } })
      await db.collection(POINTS_LOG).add({
        data: {
          openid: b.openid,
          type: 'earn',
          amount: points,
          reason: '预约收款（线下）',
          refId: b.bookingNo || id,
          createdAt: now
        }
      })
    }
  } catch (e) {
    console.warn('[admin] 预约消费/积分累计失败（不影响收款结果）', e && (e.errMsg || e.message))
  }

  await logOp(openid, 'bookingConfirm', id, { bookingNo: b.bookingNo, amount: b.amount })
  return ok({ id, status: 'PAID', amount, points })
}

// 核销预约：按核销码把预约置为已核销
async function actionBookingVerify(openid, event) {
  const raw = toStr(event.code || event.ticketCode, 20).replace(/\s+/g, '').toUpperCase()
  if (!raw) return fail('请输入核销码')

  let b = null
  try {
    const res = await db.collection(BOOKINGS).where({ ticketCode: raw }).limit(1).get()
    b = (res.data || [])[0] || null
  } catch (e) {
    return fail('查询预约失败')
  }
  if (!b) {
    // 也允许直接输预约号
    try {
      const res2 = await db.collection(BOOKINGS).where({ bookingNo: raw }).limit(1).get()
      b = (res2.data || [])[0] || null
    } catch (e) {
      b = null
    }
  }
  if (!b) return fail('没有找到这个核销码')
  if (b.status === 'USED') return fail('这个码已经核销过了')
  if (b.status === 'CANCELLED') return fail('这笔预约已取消')
  if (b.status !== 'PAID' || !b.confirmBy) return fail('还没确认收款，确认后才能核销')

  const now = Date.now()
  const upd = await db
    .collection(BOOKINGS)
    .where({ _id: b._id, status: 'PAID' })
    .update({ data: { status: 'USED', usedAt: now, verifyBy: openid, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('状态已变更，请刷新后重试')

  await logOp(openid, 'bookingVerify', b.bookingNo, { ticketCode: b.ticketCode })
  return ok({ bookingNo: b.bookingNo, expName: b.expName, usedAtText: fmtTime(now) })
}

// ---------------- 售后工单 ----------------
// ---------------- 积分兑换单 ----------------
async function actionRedeemList(event) {
  const status = String(event.status || 'all')
  const where = {}
  if (status === 'aftersale') where.status = _.in(['refunding', 'refunded'])
  else if (status !== 'all') where.status = status
  let res = { data: [] }
  try {
    res = await db
      .collection('redeem_orders')
      .where(where)
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get()
  } catch (e) {
    res = { data: [] }
  }
  const TYPE_TEXT = { goods: '茶品', experience: '体验', coupon: '优惠券' }
  const STATUS_TEXT = {
    pending: '待发货',
    shipped: '待收货',
    done: '已完成',
    refunding: '售后中',
    refunded: '已退款',
    cancelled: '已取消'
  }
  const list = (res.data || []).map((r) => ({
    id: r._id,
    redeemNo: r.redeemNo || '',
    name: r.name || '积分好礼',
    type: r.type || 'goods',
    typeText: TYPE_TEXT[r.type] || '好礼',
    image: r.image || '',
    price: Number(r.price) || 0,
    expressNo: r.expressNo || '',
    itemId: r.itemId || '',
    needConfirm: !!r.needConfirm,
    status: r.status || 'pending',
    statusText: r.status === 'pending' && r.needConfirm ? '待客服确认' : STATUS_TEXT[r.status] || r.status || '',
    remark: r.remark || '',
    afterSaleReason: r.afterSaleReason || '',
    createdAtText: fmtTime(r.createdAt),
    afterSaleAtText: fmtTime(r.afterSaleAt)
  }))
  return ok({ list, status })
}

// 发货：待发货 → 待收货（可填快递单号），体验类为到店领取
async function actionRedeemShip(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少兑换单 ID')
  let rec = null
  try {
    const res = await db.collection('redeem_orders').doc(id).get()
    rec = res && res.data
  } catch (e) {
    rec = null
  }
  if (!rec) return fail('兑换单不存在')
  if (rec.needConfirm) return fail('线上茶艺课不用发货，请点「客服确认」')
  const now = Date.now()
  const upd = await db
    .collection('redeem_orders')
    .where({ _id: id, status: 'pending' })
    .update({
      data: {
        status: 'shipped',
        expressNo: toStr(event.expressNo, 60),
        shippedAt: now,
        updatedAt: now
      }
    })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('当前状态不能发货')
  await logOp(openid, 'redeemShip', id, {})
  return ok({ id })
}

// 售后工单里处理积分兑换售后：同意 → 已退款并退回积分、回补库存；拒绝 → 回到申请前的状态
async function actionTicketRedeemRefund(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少工单 ID')
  const agree = !(event.agree === false || event.agree === 'false')
  const me = await findAdmin(openid)
  if (!me || me.role !== 'admin') return fail('仅管理员可处理退款')

  let t = null
  try {
    const res = await db.collection('tickets').doc(id).get()
    t = res && res.data
  } catch (e) {
    t = null
  }
  if (!t) return fail('工单不存在')
  if (t.kind !== 'redeem' || !t.redeemId) return fail('这张工单不是积分兑换售后')

  let r = null
  try {
    const res = await db.collection('redeem_orders').doc(t.redeemId).get()
    r = res && res.data
  } catch (e) {
    r = null
  }
  if (!r) return fail('兑换单不存在')
  if (r.status !== 'refunding') return fail('该兑换单不在售后中')

  const now = Date.now()
  const price = Number(r.price) || 0

  if (!agree) {
    const back = r.prevStatus || 'pending'
    await db
      .collection('redeem_orders')
      .where({ _id: t.redeemId, status: 'refunding' })
      .update({ data: { status: back, refundRejectAt: now, refundRejectBy: openid, updatedAt: now } })
    await db.collection('ticket_msgs').add({
      data: { openid: t.openid, ticketId: id, role: 'admin', text: '售后申请未通过，兑换单已恢复原状态。', createdAt: now, by: openid }
    })
    await db.collection('tickets').doc(id).update({
      data: { status: 'closed', lastText: '售后申请未通过，兑换单已恢复原状态', unreadForUser: (Number(t.unreadForUser) || 0) + 1, replyBy: openid, updatedAt: now }
    })
    await logOp(openid, 'ticketRedeemRefund', r.redeemNo || t.redeemId, { agree: false })
    return ok({ id, status: back })
  }

  const upd = await db
    .collection('redeem_orders')
    .where({ _id: t.redeemId, status: 'refunding' })
    .update({ data: { status: 'refunded', refundedAt: now, refundedBy: openid, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('状态已变更，请刷新后重试')

  // 退回积分（写流水），失败不阻断退款状态
  try {
    await db
      .collection('users')
      .where({ openid: r.openid })
      .update({ data: { points: _.inc(price), updatedAt: now } })
    await db.collection('points_log').add({
      data: { openid: r.openid, type: 'earn', amount: price, reason: '兑换退款：' + (r.name || '积分好礼'), refId: t.redeemId, createdAt: now, updatedAt: now }
    })
  } catch (e) {
    console.error('[admin] redeem refund points fail', e)
  }

  // 回补库存（能找到对应商品才补）
  try {
    const cfg = await db.collection('configs').doc('pointsMall').get()
    const items = (cfg.data && cfg.data.items) || []
    const idx = items.findIndex((it, i) => (it.itemId || it.id || 'pm-' + i) === r.itemId)
    if (idx >= 0) {
      await db.collection('configs').doc('pointsMall').update({ data: { ['items.' + idx + '.stock']: _.inc(1) } })
    }
  } catch (e) {
    // 默认商品不落库，忽略
  }

  await db.collection('ticket_msgs').add({
    data: { openid: t.openid, ticketId: id, role: 'admin', text: '已同意退款，' + price + ' 积分已退回你的账户。', createdAt: now, by: openid }
  })
  await db.collection('tickets').doc(id).update({
    data: { status: 'closed', lastText: '已同意退款，' + price + ' 积分已退回', unreadForUser: (Number(t.unreadForUser) || 0) + 1, replyBy: openid, updatedAt: now }
  })
  await logOp(openid, 'ticketRedeemRefund', r.redeemNo || t.redeemId, { agree: true, price })
  return ok({ id, status: 'refunded' })
}

// 删除兑换单（仅管理员，连带删除它的售后工单与消息）
async function actionRedeemDelete(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少兑换单 ID')
  const me = await findAdmin(openid)
  if (!me || me.role !== 'admin') return fail('仅管理员可删除')
  let r = null
  try {
    const res = await db.collection('redeem_orders').doc(id).get()
    r = res && res.data
  } catch (e) {
    r = null
  }
  if (!r) return fail('兑换单不存在')

  // restore=true：连同积分、库存、已发的券一起还原（用于撤销测试单）
  if (event.restore === true || event.restore === 'true') {
    const price = Number(r.price) || 0
    try {
      await db
        .collection('users')
        .where({ openid: r.openid })
        .update({ data: { points: _.inc(price), updatedAt: Date.now() } })
      await db.collection('points_log').add({
        data: { openid: r.openid, type: 'earn', amount: price, reason: '撤销兑换：' + (r.name || '积分好礼'), refId: id, createdAt: Date.now(), updatedAt: Date.now() }
      })
    } catch (e) {
      console.error('[admin] redeemDelete restore points fail', e)
    }
    try {
      const cfg = await db.collection('configs').doc('pointsMall').get()
      const items = (cfg.data && cfg.data.items) || []
      const idx = items.findIndex((it, i) => (it.itemId || it.id || 'pm-' + i) === r.itemId)
      if (idx >= 0) {
        await db.collection('configs').doc('pointsMall').update({ data: { ['items.' + idx + '.stock']: _.inc(1) } })
      }
    } catch (e) {
      // 默认商品不落库，忽略
    }
    try {
      const cid = r.type === 'experience' ? 'bk-' + r.itemId : r.itemId
      const cres = await db
        .collection('user_coupons')
        .where({ openid: r.openid, couponId: cid, status: 'unused', createdAt: r.createdAt })
        .get()
      for (const c of cres.data || []) {
        await db.collection('user_coupons').doc(c._id).remove()
      }
    } catch (e) {
      console.error('[admin] redeemDelete restore coupon fail', e)
    }
  }

  if (r.ticketId) {
    try {
      await db.collection('ticket_msgs').where({ ticketId: r.ticketId }).remove()
    } catch (e) {}
    try {
      await db.collection('tickets').doc(r.ticketId).remove()
    } catch (e) {}
  }
  await db.collection('redeem_orders').doc(id).remove()
  await logOp(openid, 'redeemDelete', r.redeemNo || id, { restore: !!event.restore })
  return ok({ id })
}

// 线上茶艺课：客服确认后立刻完成
async function actionRedeemConfirmClass(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少兑换单 ID')
  const now = Date.now()
  const upd = await db
    .collection('redeem_orders')
    .where({ _id: id, status: 'pending', needConfirm: true })
    .update({ data: { status: 'done', doneAt: now, doneBy: openid, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('当前状态不能确认')
  await logOp(openid, 'redeemConfirmClass', id, {})
  return ok({ id })
}

async function actionTicketList(event) {
  const status = String(event.status || 'all')
  const where = {}
  if (status !== 'all') where.status = status
  const res = await db
    .collection('tickets')
    .where(where)
    .orderBy('updatedAt', 'desc')
    .limit(30)
    .get()
  const list = (res.data || []).map((t) => ({
    id: t._id,
    ticketNo: t.ticketNo,
    subject: t.subject || '售后咨询',
    orderNo: t.orderNo || '',
    status: t.status || 'open',
    statusText: t.status === 'open' ? '待回复' : t.status === 'replied' ? '已回复' : '已关闭',
    kind: t.kind || '',
    lastText: t.lastText || '',
    unread: Number(t.unreadForAdmin) || 0,
    updatedAtText: fmtTime(t.updatedAt)
  }))
  return ok({ list, status })
}

async function actionTicketDetail(event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少工单 ID')
  let t = null
  try {
    const res = await db.collection('tickets').doc(id).get()
    t = res && res.data
  } catch (e) {
    t = null
  }
  if (!t) return fail('工单不存在')
  const msgs = await db
    .collection('ticket_msgs')
    .where({ ticketId: id })
    .orderBy('createdAt', 'asc')
    .limit(100)
    .get()
  try {
    await db.collection('tickets').doc(id).update({ data: { unreadForAdmin: 0 } })
  } catch (e) {
    // 忽略
  }
  let redeem = null
  if (t.kind === 'redeem' && t.redeemId) {
    try {
      const rr = await db.collection('redeem_orders').doc(t.redeemId).get()
      const o = rr && rr.data
      if (o) {
        redeem = {
          id: t.redeemId,
          name: o.name || '积分好礼',
          redeemNo: o.redeemNo || '',
          price: Number(o.price) || 0,
          status: o.status || '',
          statusText:
            o.status === 'pending' ? '待发货' :
            o.status === 'shipped' ? '待收货' :
            o.status === 'done' ? '已完成' :
            o.status === 'refunding' ? '售后中' :
            o.status === 'refunded' ? '已退款' : o.status || '',
          canRefund: o.status === 'refunding'
        }
      }
    } catch (e) {
      redeem = null
    }
  }
  return ok({
    ticket: {
      id: t._id,
      ticketNo: t.ticketNo,
      subject: t.subject,
      orderNo: t.orderNo || '',
      kind: t.kind || '',
      status: t.status,
      statusText: t.status === 'open' ? '待回复' : t.status === 'replied' ? '已回复' : '已关闭',
      redeem
    },
    messages: (msgs.data || []).map((m) => ({ id: m._id, role: m.role, text: m.text, createdAt: m.createdAt }))
  })
}

async function actionTicketReply(openid, event) {
  const id = toStr(event.id, 40)
  const text = toStr(event.text, 500)
  if (!id || !text) return fail('请输入回复内容')
  let t = null
  try {
    const res = await db.collection('tickets').doc(id).get()
    t = res && res.data
  } catch (e) {
    t = null
  }
  if (!t) return fail('工单不存在')

  const now = Date.now()
  await db.collection('ticket_msgs').add({
    data: { openid: t.openid, ticketId: id, role: 'admin', text, createdAt: now, by: openid }
  })
  await db.collection('tickets').doc(id).update({
    data: {
      status: 'replied',
      lastText: text,
      unreadForUser: (Number(t.unreadForUser) || 0) + 1,
      replyBy: openid,
      updatedAt: now
    }
  })
  await logOp(openid, 'ticketReply', t.ticketNo || id, {})
  return ok({ id })
}

async function actionTicketClose(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少工单 ID')
  await db.collection('tickets').doc(id).update({ data: { status: 'closed', updatedAt: Date.now() } })
  await logOp(openid, 'ticketClose', id, {})
  return ok({ id })
}

async function actionBookingList(event) {
  const status = String(event.status || 'all')
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))

  const where = {}
  if (status === 'pending') where.status = 'PAID'
  else if (status === 'used') where.status = 'USED'
  else if (status && status !== 'all') where.status = status

  const res = await db
    .collection(BOOKINGS)
    .where(where)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const list = (res.data || []).map((b) => {
    const contact = b.contact || {}
    return {
      _id: b._id,
      bookingNo: toStr(b.bookingNo, 30),
      expName: toStr(b.expName, 30),
      date: toStr(b.date, 10),
      slotTime: toStr(b.slotTime, 8),
      people: Math.max(1, toNum(b.people, 1)),
      amountText: round2(b.amount).toFixed(2),
      status: b.status || 'PENDING',
      statusText:
        b.status === 'PENDING'
          ? (b.payRequestedAt || b.claimedPaid ? '等待确认收款' : '待支付')
          : b.status === 'PAID'
            ? (b.confirmBy ? '待核销' : '等待确认收款')
            : BOOKING_STATUS_TEXT[b.status] || b.status || '',
      confirmed: !!b.confirmBy,
      // 只有确认收款之后才给核销码与核销入口
      canVerify: b.status === 'PAID' && !!b.confirmBy,
      canConfirmPaid: b.status === 'PENDING' || (b.status === 'PAID' && !b.confirmBy),
      ticketCode: b.status === 'PAID' && b.confirmBy ? toStr(b.ticketCode, 12) : '',
      contactText: [toStr(contact.name, 16), toStr(contact.phone, 20)].filter(Boolean).join(' · '),
      remark: toStr(b.remark, 60),
      createdAtText: fmtTime(b.createdAt),
      usedAtText: fmtTime(b.usedAt)
    }
  })
  return ok({ list, page, status, hasMore: list.length >= size })
}

// ---------------------------------------------------------------- 溯源

function makeTraceCode() {
  let rand = ''
  for (let i = 0; i < 6; i++) rand += String(Math.floor(Math.random() * 10))
  return 'JQ' + isoDay(Date.now()).replace(/-/g, '') + rand
}

function shapeTrace(t) {
  return {
    _id: t._id,
    code: toStr(t.code, 20),
    batch: toStr(t.batch, 30),
    productId: toStr(t.productId, 40),
    productName: toStr(t.productName, 40),
    pickDate: toStr(t.pickDate, 10),
    plot: toStr(t.plot, 30),
    reportNo: toStr(t.reportNo, 40),
    // 检测结论只转录运营录入的真实值；没录入就留空，绝不默认「全项合格」
    checkResult: toStr(t.checkResult, 30),
    scanCount: toNum(t.scanCount),
    status: toStr(t.status, 12) || 'active',
    createdAtText: fmtTime(t.createdAt)
  }
}

async function actionTraceList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(50, Math.max(1, Number(event.size) || 20))
  const res = await db
    .collection(TRACES)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()
  const list = (res.data || []).map(shapeTrace)
  return ok({ list, page, hasMore: list.length >= size })
}

async function actionTraceSave(openid, event) {
  const pickDate = event.pickDate !== undefined ? toStr(event.pickDate, 10) : ''
  if (pickDate && !/^\d{4}-\d{2}-\d{2}$/.test(pickDate)) return fail('采摘日期格式不正确')

  const data = {}
  if (event.batch !== undefined) data.batch = toStr(event.batch, 30)
  if (event.pickDate !== undefined) data.pickDate = pickDate
  if (event.plot !== undefined) data.plot = toStr(event.plot, 30)
  if (event.reportNo !== undefined) data.reportNo = toStr(event.reportNo, 40)
  if (event.productName !== undefined) data.productName = toStr(event.productName, 40)
  if (event.productId !== undefined) data.productId = toStr(event.productId, 40)
  if (event.checkResult !== undefined) data.checkResult = toStr(event.checkResult, 30)
  if (event.status !== undefined) data.status = toStr(event.status, 12)

  const now = Date.now()
  data.updatedAt = now

  const id = toStr(event._id || event.id, 40)
  if (id) {
    const updated = await updateById(TRACES, id, data)
    if (!updated) return fail('溯源码不存在或没有变化')
    await logOp(openid, 'traceSave', id, data)
    const res = await db.collection(TRACES).doc(id).get()
    return ok(shapeTrace(res.data || Object.assign({ _id: id }, data)))
  }

  if (!data.batch) return fail('请填写批次号')
  if (!data.pickDate) return fail('请选择采摘日期')

  // 一物一码：code 唯一，重复就重试几次
  const code = toStr(event.code, 20) || makeTraceCode()
  const dup = await db.collection(TRACES).where({ code }).limit(1).get()
  if (dup.data && dup.data.length) return fail('该溯源码已存在，请换一个编码')

  const doc = Object.assign(
    {
      code,
      productId: '',
      productName: '',
      plot: '',
      reportNo: '',
      checkResult: '', // 由操作员按真实检测报告填写，不预填结论
      status: 'active',
      scanCount: 0,
      timeline: [],
      origin: {},
      checks: [],
      createdAt: now
    },
    data
  )
  const add = await db.collection(TRACES).add({ data: doc })
  await logOp(openid, 'traceSave', code, { created: true, batch: doc.batch, pickDate: doc.pickDate })
  return ok(shapeTrace(Object.assign({ _id: add._id }, doc)))
}

// ---------------------------------------------------------------- 茶树

async function actionTreeList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(50, Math.max(1, Number(event.size) || 20))

  const res = await db
    .collection(TREES)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()
  const rows = res.data || []

  let logs = []
  try {
    const lres = await db.collection(TREE_LOGS).orderBy('createdAt', 'desc').limit(50).get()
    logs = lres.data || []
  } catch (e) {
    logs = []
  }
  const logMap = {}
  for (const l of logs) {
    if (!logMap[l.treeCode]) logMap[l.treeCode] = l
  }

  const list = rows.map((t) => {
    const latest = logMap[t.code] || null
    return {
      _id: t._id,
      code: toStr(t.code, 20),
      plot: toStr(t.plot, 30),
      age: toNum(t.age),
      altitude: toNum(t.altitude),
      yieldKg: toNum(t.yieldKg),
      status: toStr(t.status, 12) || 'healthy',
      latestText: latest
        ? `土壤 ${toNum(latest.soilMoisture)}% · 气温 ${toNum(latest.temperature)}°C · 日照 ${toNum(latest.sunHours)}h`
        : '还没有生长日志',
      latestAt: latest ? fmtTime(latest.createdAt) : ''
    }
  })
  return ok({ list, page, hasMore: list.length >= size })
}

// 重置某棵树的认养：作废进行中的认养单，认养人数归零（用于录错/删档重来）
async function actionTreeReset(openid, event) {
  const code = toStr(event.code, 20)
  if (!code) return fail('请选择茶树')
  const now = Date.now()
  let cleared = 0
  try {
    const stale = await db
      .collection('adoptions')
      .where({ treeCode: code, status: _.in(['PENDING', 'ACTIVE', 'PAID']) })
      .limit(50)
      .get()
    for (const a of stale.data || []) {
      await db
        .collection('adoptions')
        .doc(a._id)
        .update({ data: { status: 'CANCELLED', cancelReason: 'admin_reset', updatedAt: now } })
      cleared += 1
    }
  } catch (e) {
    console.warn('[admin] 重置认养清理失败', e && (e.errMsg || e.message))
  }

  try {
    await db.collection(TREES).where({ code }).update({ data: { ownerCount: 0, updatedAt: now } })
  } catch (e) {
    // 忽略
  }
  await logOp(openid, 'treeReset', code, { cleared })
  return ok({ code, cleared })
}

async function actionTreeSave(openid, event) {
  const now = Date.now()

  // target: 'tree' 建档/改档；默认 'log' 记一条生长日志
  if (event.target === 'tree') {
    const code = toStr(event.code, 20)
    if (!code) return fail('请填写茶树编号')
    const data = { plot: toStr(event.plot, 30), age: toNum(event.age), altitude: toNum(event.altitude), yieldKg: toNum(event.yieldKg), updatedAt: now }
    if (event.status !== undefined) data.status = toStr(event.status, 12)

    const exist = await db.collection(TREES).where({ code }).limit(1).get()
    const hit = (exist.data || [])[0]
    if (hit) {
      await db.collection(TREES).doc(hit._id).update({ data })
      await logOp(openid, 'treeSave', code, { target: 'tree', updated: true })
      return ok({ code, updated: true })
    }
    // 新建档案：同编号的旧认养单是上一棵（可能已删除）留下的，一并作废，
    // 否则新树一建出来就被识别成「已认养」
    let cleared = 0
    try {
      const stale = await db
        .collection('adoptions')
        .where({ treeCode: code, status: _.in(['PENDING', 'ACTIVE', 'PAID']) })
        .limit(20)
        .get()
      for (const a of stale.data || []) {
        await db
          .collection('adoptions')
          .doc(a._id)
          .update({ data: { status: 'CANCELLED', cancelReason: 'tree_recreated', updatedAt: now } })
        cleared += 1
      }
    } catch (e) {
      console.warn('[admin] 清理旧认养失败', e && (e.errMsg || e.message))
    }

    const add = await db
      .collection(TREES)
      .add({ data: Object.assign({ code, createdAt: now, ownerCount: 0 }, data) })
    await logOp(openid, 'treeSave', code, { target: 'tree', created: true, clearedAdoptions: cleared })
    return ok({ _id: add._id, code, created: true, clearedAdoptions: cleared })
  }

  const treeCode = toStr(event.treeCode || event.code, 20)
  if (!treeCode) return fail('请填写茶树编号')
  const soilMoisture = toNum(event.soilMoisture)
  const temperature = toNum(event.temperature)
  const sunHours = toNum(event.sunHours)
  if (soilMoisture < 0 || soilMoisture > 100) return fail('土壤湿度需在 0–100 之间')
  if (temperature < -20 || temperature > 60) return fail('气温需在 -20–60 之间')

  const doc = {
    treeCode,
    soilMoisture,
    temperature,
    sunHours: Math.max(0, sunHours),
    note: toStr(event.note, 200),
    createdAt: now
  }
  const add = await db.collection(TREE_LOGS).add({ data: doc })
  await logOp(openid, 'treeSave', treeCode, { target: 'log', soilMoisture, temperature })
  return ok(Object.assign({ _id: add._id }, doc))
}

// ---------------------------------------------------------------- B 端询价

async function actionB2bList(event) {
  const status = String(event.status || 'all')
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))

  const where = {}
  if (status && status !== 'all') where.status = status

  const res = await db
    .collection(B2B)
    .where(where)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const rows = res.data || []
  // 账单（报价确认后生成的普通订单）状态
  const orderIds = []
  rows.forEach((q) => {
    if (q.orderId && orderIds.indexOf(q.orderId) < 0) orderIds.push(q.orderId)
  })
  const omap = {}
  if (orderIds.length) {
    try {
      const ores = await db
        .collection(ORDERS)
        .where({ _id: _.in(orderIds) })
        .limit(20)
        .get()
      ;(ores.data || []).forEach((o) => {
        omap[o._id] = o
      })
    } catch (e) {
      // 订单集合异常不影响看询价单
    }
  }
  const ORDER_ST = {
    PENDING: '待付款',
    PAID: '已付款',
    SHIPPED: '待收货',
    DONE: '已完成',
    CANCELLED: '已取消',
    CLOSED: '已关闭',
    REFUNDING: '售后中',
    REFUNDED: '已退款'
  }

  const list = rows.map((q) => {
    const quote = q.quote || null
    const o = q.orderId ? omap[q.orderId] : null
    let orderStatusText = ''
    if (o) {
      orderStatusText =
        o.status === 'PENDING' && (o.payRequestedAt || o.claimedPaid)
          ? '等待客服确认收款'
          : ORDER_ST[o.status] || o.status || ''
    }
    return {
      _id: q._id,
      inquiryNo: toStr(q.inquiryNo, 30),
      type: toStr(q.coopType, 20) || (q.type === 'sample' ? '样品申请' : '定制询价'),
      coopType: toStr(q.coopType, 20),
      city: toStr(q.city, 30),
      company: toStr(q.company, 60) || '未留公司名',
      contact: toStr(q.contact, 20),
      phone: toStr(q.phone, 20),
      followPhone: toStr(q.followPhone, 20),
      demand: toStr(q.demand, 200),
      qty: toStr(q.qty, 30),
      status: q.status || 'NEW',
      statusText: q.status === 'FOLLOWED' ? '已跟进' : q.status === 'COOPERATED' ? '已合作' : q.status === 'CLOSED' ? '已关闭' : '待跟进',
      quote: quote
        ? {
            productId: toStr(quote.productId, 60),
            name: toStr(quote.name, 60),
            specName: toStr(quote.specName, 30),
            unit: toStr(quote.unit, 10),
            qty: toNum(quote.qty, 0),
            unitPrice: round2(quote.unitPrice),
            amount: round2(quote.amount),
            note: toStr(quote.note, 100),
            by: quote.by === 'admin' ? 'admin' : 'user',
            atText: fmtTime(quote.at)
          }
        : null,
      orderId: toStr(q.orderId, 60),
      orderNo: toStr(q.orderNo, 40),
      orderStatus: o ? o.status || '' : '',
      orderStatusText,
      orderAmountText: o
        ? round2(o.payAmount).toFixed(2)
        : q.orderAmount
          ? round2(q.orderAmount).toFixed(2)
          : '',
      createdAtText: fmtTime(q.createdAt)
    }
  })
  return ok({ list, page, status, hasMore: list.length >= size })
}

async function actionB2bHandle(openid, event) {
  const id = toStr(event._id || event.id, 40)
  if (!id) return fail('缺少询价单 ID')
  const status = toStr(event.status, 12) || 'FOLLOWED'
  if (['NEW', 'FOLLOWED', 'COOPERATED', 'CLOSED'].indexOf(status) < 0) return fail('状态不正确')

  const now = Date.now()
  const patch = {
    status,
    note: toStr(event.note, 200),
    updatedAt: now
  }
  // 跟进时记下操作客服的登录手机号（即客服微信号），客户端会展示给客户
  if (status === 'FOLLOWED') {
    patch.followedBy = openid
    patch.followedAt = now
    patch.followPhone = toStr(event.followPhone, 20)
  }
  if (status === 'COOPERATED') {
    patch.coopBy = openid
    patch.coopAt = now
  }
  // 回到待跟进时清掉之前跟进/合作信息（便于撤回误操作）
  if (status === 'NEW') {
    patch.followedBy = ''
    patch.followedAt = 0
    patch.followPhone = ''
    patch.coopBy = ''
    patch.coopAt = 0
  }
  const updated = await updateById(B2B, id, patch)
  if (!updated) return fail('询价单不存在或没有变化')

  await logOp(openid, 'b2bHandle', id, { status, followPhone: patch.followPhone || '' })
  return ok({
    _id: id,
    status,
    followPhone: patch.followPhone || '',
    statusText: status === 'FOLLOWED' ? '已跟进' : status === 'COOPERATED' ? '已合作' : status === 'CLOSED' ? '已关闭' : '待跟进'
  })
}

// ---------------------------------------------------------------- B 端报价账单
// 与普通下单同一口径：生成待付款订单（PENDING + payStatus unpaid）、扣库存、
// 订单号 JQ 开头、运费满 99 免运费，其余流程（支付页 / 我的订单 / 客服确认收款）
// 完全复用普通订单。区别只是单价取客户报价（同意报价）或客服重新报的价格（提交报价），
// 不参与会员折扣与优惠券。
function makeB2bOrderNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const pad = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`
  return 'JQ' + day + String(Math.floor(100000 + Math.random() * 900000))
}

async function b2bCreateBill(openid, event, mode) {
  const id = toStr(event._id || event.id, 40)
  if (!id) return fail('缺少询价单 ID')
  let q = null
  try {
    const res = await db.collection(B2B).doc(id).get()
    q = res && res.data
  } catch (e) {
    q = null
  }
  if (!q) return fail('询价单不存在')
  if (q.status !== 'FOLLOWED') return fail('只有已跟进的询价单才能同意/提交报价')
  const quote = q.quote || null
  if (!quote || !quote.productId || !quote.qty) return fail('客户还没有提交报价')

  // 已有未结束的账单，禁止重复生成
  if (q.orderId) {
    let od = null
    try {
      const or = await db.collection(ORDERS).doc(q.orderId).get()
      od = or && or.data
    } catch (e) {
      od = null
    }
    if (
      od &&
      ['PENDING', 'PAID', 'SHIPPED', 'DONE', 'REFUNDING', 'REFUNDED'].indexOf(od.status) >= 0
    ) {
      return fail('该询价单已有账单，请勿重复生成')
    }
  }

  let unitPrice = round2(quote.unitPrice)
  if (mode === 'quote') {
    unitPrice = round2(event.price)
    if (!(unitPrice > 0)) return fail('请填写正确的报价单价')
    if (unitPrice > 1000000) return fail('报价单价过大')
  } else if (!(unitPrice > 0)) {
    return fail('客户报价金额异常')
  }

  const qty = Math.floor(Number(quote.qty) || 0)
  if (qty < 1 || qty > 9999) return fail('报价数量异常')

  let p = null
  try {
    const pr = await db.collection(PRODUCTS).doc(quote.productId).get()
    p = pr && pr.data
  } catch (e) {
    p = null
  }
  if (!p) return fail('报价商品已不存在')
  if (p.onSale === false) return fail('报价商品已下架')

  const items = [
    {
      productId: p._id,
      specName: toStr(quote.specName, 30) || '默认规格',
      price: unitPrice,
      qty,
      name: p.name,
      image: p.image,
      unit: p.unit || '',
      sub: p.sub || ''
    }
  ]
  const goodsAmount = round2(unitPrice * qty)
  const freight = goodsAmount >= 99 ? 0 : 10
  const payAmount = round2(goodsAmount + freight)

  // 扣库存：与 order.create 相同的条件更新
  let upd = null
  try {
    upd = await db
      .collection(PRODUCTS)
      .where({ _id: p._id, stock: _.gte(qty) })
      .update({ data: { stock: _.inc(-qty), sold: _.inc(qty), updatedAt: Date.now() } })
  } catch (e) {
    upd = null
  }
  if (!upd || !upd.stats || !upd.stats.updated) {
    return fail('「' + p.name + '」库存不足，无法生成账单')
  }

  let orderNo = makeB2bOrderNo()
  for (let i = 0; i < 4; i++) {
    const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
    if (!dup.data || !dup.data.length) break
    orderNo = makeB2bOrderNo()
  }

  const now = Date.now()
  const address = {
    name: toStr(q.contact, 24),
    phone: toStr(q.phone, 20),
    province: '',
    city: toStr(q.city, 30),
    district: '',
    detail: '',
    full: toStr(q.city, 30)
  }
  const doc = {
    openid: q.openid || '',
    orderNo,
    orderType: 'b2b',
    b2bInquiryId: id,
    b2bInquiryNo: toStr(q.inquiryNo, 30),
    items,
    amount: goodsAmount,
    goodsAmount,
    freight,
    discount: 0,
    couponId: '',
    couponName: '',
    couponDiscount: 0,
    payAmount,
    rate: 1,
    levelKey: 'normal',
    levelName: '',
    status: 'PENDING',
    payStatus: 'unpaid',
    address,
    remark:
      'B端合作报价 · ' + toStr(q.inquiryNo, 30) + (quote.note ? ' · ' + toStr(quote.note, 100) : ''),
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(ORDERS).add({ data: doc })
  const orderId = add._id

  // 明细表：与普通订单一致，失败不影响主单
  try {
    await db.collection('order_items').add({
      data: {
        orderId,
        orderNo,
        openid: q.openid || '',
        productId: p._id,
        specName: items[0].specName,
        price: unitPrice,
        qty,
        name: p.name,
        image: p.image,
        createdAt: now
      }
    })
  } catch (e) {
    console.warn('[admin] B 端账单写 order_items 失败', e && (e.errMsg || e.message))
  }

  const newQuote = Object.assign({}, quote, {
    unitPrice,
    amount: goodsAmount,
    by: mode === 'quote' ? 'admin' : quote.by === 'admin' ? 'admin' : 'user',
    at: mode === 'quote' ? now : quote.at || now,
    updatedAt: now
  })
  await updateById(B2B, id, {
    quote: newQuote,
    quoteStatus: 'billed',
    orderId,
    orderNo,
    orderAmount: payAmount,
    billAt: now,
    billBy: openid,
    updatedAt: now
  })
  await logOp(openid, mode === 'quote' ? 'b2bNewQuote' : 'b2bAcceptQuote', id, {
    orderNo,
    unitPrice,
    qty,
    payAmount
  })
  return ok({
    _id: id,
    orderId,
    orderNo,
    payAmount,
    payAmountText: payAmount.toFixed(2),
    quote: newQuote
  })
}

async function actionB2bAcceptQuote(openid, event) {
  return await b2bCreateBill(openid, event, 'accept')
}

async function actionB2bNewQuote(openid, event) {
  return await b2bCreateBill(openid, event, 'quote')
}



// ---------------------------------------------------------------- 会员卡（后台开卡）

// 按自然月顺延（北京时间）
function addMonthsTs(ts, months) {
  const TZ8 = 8 * 3600 * 1000
  const d = new Date(Number(ts) + TZ8)
  let y = d.getUTCFullYear()
  let m = d.getUTCMonth() + months
  y += Math.floor(m / 12)
  m = ((m % 12) + 12) % 12
  const day = d.getUTCDate()
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const dd = Math.min(day, last)
  return (
    Date.UTC(y, m, dd, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()) - TZ8
  )
}

// 按顾客手机号找工作台顾客：会员资料 / 订单收货 / 地址簿 / B端合作 / 预约
async function actionMemberFindByPhone(event) {
  const phone = toStr(event.phone, 20).trim()
  if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请输入 11 位手机号')

  const sources = {}
  const add = (openid, label) => {
    if (!openid) return
    if (!sources[openid]) sources[openid] = []
    if (sources[openid].indexOf(label) < 0) sources[openid].push(label)
  }
  const scan = async (coll, where, label) => {
    try {
      const r = await db.collection(coll).where(where).limit(20).get()
      ;(r.data || []).forEach((d) => add(d.openid, label))
    } catch (e) {
      // 集合或索引异常不影响其它来源
    }
  }
  await Promise.all([
    scan(USERS, { phone }, '本人绑定'),
    scan(ORDERS, { 'address.phone': phone }, '订单'),
    scan('addresses', { phone }, '收货地址'),
    scan(B2B, { phone }, 'B端合作'),
    scan(BOOKINGS, { 'contact.phone': phone }, '预约')
  ])
  const openids = Object.keys(sources)
  if (!openids.length) return ok({ list: [] })

  let users = []
  try {
    const r = await db.collection(USERS).where({ openid: _.in(openids) }).limit(20).get()
    users = r.data || []
  } catch (e) {
    users = []
  }
  const umap = {}
  users.forEach((u) => {
    umap[u.openid] = u
  })
  let cards = []
  try {
    const r = await db.collection(VIP_CARDS).where({ openid: _.in(openids) }).limit(50).get()
    cards = r.data || []
  } catch (e) {
    cards = []
  }
  const cmap = {}
  cards.forEach((c) => {
    if (!cmap[c.openid] || toNum(c.endAt) > toNum(cmap[c.openid].endAt)) cmap[c.openid] = c
  })
  const now = Date.now()
  const list = openids.map((openid) => {
    const u = umap[openid] || {}
    const c = cmap[openid] || null
    return {
      openid,
      name: toStr(u.nickName, 24) || '未留昵称',
      phone: toStr(u.phone, 20) || phone,
      sources: sources[openid].join(' / '),
      card: c
        ? {
            plan: c.plan === 'quarter' ? 'quarter' : 'month',
            planName: c.plan === 'quarter' ? '季卡' : '月卡',
            endText: fmtTime(c.endAt).slice(0, 10),
            active: toNum(c.endAt) > now
          }
        : null
    }
  })
  list.sort((a, b) => (b.card ? 1 : 0) - (a.card ? 1 : 0))
  return ok({ list })
}

// 开卡 / 续费：先把账单推到顾客「我的订单 → 待付款」，
// 客服确认收款后订单直接变已完成，此时才激活会员卡并发茶园体验券。
async function actionMemberOpenCard(openid, event) {
  const target = toStr(event.openid, 80)
  if (!target) return fail('请先选择顾客')
  const plan = event.plan === 'quarter' ? 'quarter' : 'month'
  const planName = plan === 'quarter' ? '季卡' : '月卡'
  const birthday = toStr(event.birthday, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return fail('请选择顾客生日')
  // 会员卡售价写死：月卡 199 元、季卡 499 元（不信任前端传的金额）
  const VIP_PRICES = { month: 199, quarter: 499 }
  const amount = VIP_PRICES[plan]

  let targetUser = null
  try {
    const r = await db.collection(USERS).where({ openid: target }).limit(1).get()
    targetUser = (r.data || [])[0] || null
  } catch (e) {
    targetUser = null
  }
  if (!targetUser) return fail('顾客还没登录过小程序，无法开卡')

  // 已有一笔待付款的会员卡账单：不重复生成
  try {
    const dup = await db
      .collection(ORDERS)
      .where({ openid: target, orderType: 'vip', status: 'PENDING' })
      .limit(1)
      .get()
    if (dup.data && dup.data.length) {
      return fail('这位顾客已有一笔待付款的会员卡账单，请先处理')
    }
  } catch (e) {
    // 忽略
  }

  const now = Date.now()
  let orderNo = makeB2bOrderNo()
  for (let i = 0; i < 4; i++) {
    const d = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
    if (!d.data || !d.data.length) break
    orderNo = makeB2bOrderNo()
  }

  const doc = {
    openid: target,
    orderNo,
    orderType: 'vip',
    vipPlan: plan,
    vipBirthday: birthday,
    items: [
      {
        productId: 'vip-' + plan,
        specName: planName,
        price: amount,
        qty: 1,
        name: '会员卡 · ' + planName,
        image: '',
        unit: '张',
        sub: plan === 'quarter' ? '一次办理 3 个月' : '按月续费'
      }
    ],
    amount,
    goodsAmount: amount,
    freight: 0,
    discount: 0,
    couponId: '',
    couponName: '',
    couponDiscount: 0,
    payAmount: amount,
    rate: 1,
    levelKey: 'normal',
    levelName: '',
    status: 'PENDING',
    payStatus: 'unpaid',
    remark: '会员卡开卡 · ' + planName,
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(ORDERS).add({ data: doc })
  const orderId = add._id

  try {
    await db.collection('order_items').add({
      data: {
        orderId,
        orderNo,
        openid: target,
        productId: 'vip-' + plan,
        specName: planName,
        price: amount,
        qty: 1,
        name: '会员卡 · ' + planName,
        image: '',
        createdAt: now
      }
    })
  } catch (e) {
    console.warn('[admin] 会员卡账单写 order_items 失败', e && (e.errMsg || e.message))
  }

  await logOp(openid, 'memberOpenCard', target, { plan, orderNo, amount })
  return ok({
    orderId,
    orderNo,
    name: toStr(targetUser.nickName, 24) || '',
    plan,
    planName,
    amount,
    amountText: amount.toFixed(2),
    birthday,
    tip: '账单已推到顾客「我的订单 → 待付款」；客服确认收款后订单直接完成并发券'
  })
}

// 确认收款时（订单直接 DONE）才激活会员卡、发茶园体验券
async function activateVipCard(order, adminOpenid, now) {
  const plan = order.vipPlan === 'quarter' ? 'quarter' : 'month'
  const planName = plan === 'quarter' ? '季卡' : '月卡'
  const birthday = toStr(order.vipBirthday, 10)

  let prev = null
  try {
    const r = await db.collection(VIP_CARDS).where({ openid: order.openid }).limit(50).get()
    ;(r.data || []).forEach((c) => {
      if (!prev || toNum(c.endAt) > toNum(prev.endAt)) prev = c
    })
  } catch (e) {
    prev = null
  }
  // 续费从旧卡到期日顺延，否则从今天开始
  const startAt = prev && toNum(prev.endAt) > now ? toNum(prev.endAt) : now
  const endAt = addMonthsTs(startAt, plan === 'quarter' ? 3 : 1)
  const cardDoc = {
    openid: order.openid,
    plan,
    planName,
    startAt,
    endAt,
    birthday,
    birthdayMd: birthday ? birthday.slice(5, 10) : '',
    amount: round2(order.payAmount),
    orderNo: order.orderNo,
    sourceOrderNo: order.orderNo,
    openedBy: adminOpenid,
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(VIP_CARDS).add({ data: cardDoc })
  const cardId = add._id

  const count = plan === 'quarter' ? 3 : 1
  let issued = 0
  for (let i = 0; i < count; i++) {
    try {
      await db.collection('user_coupons').add({
        data: {
          openid: order.openid,
          couponId: 'vip-bk-' + cardId + '-' + i,
          name: '茶园体验券（' + planName + '）',
          type: 'amount',
          value: 68,
          minSpend: 0,
          scope: 'booking',
          status: 'unused',
          source: 'vip',
          plan,
          cardId,
          startAt: now,
          endAt,
          createdAt: now,
          updatedAt: now
        }
      })
      issued++
    } catch (e) {
      console.warn('[admin] 发会员体验券失败', e && (e.errMsg || e.message))
    }
  }
  try {
    await db.collection(ORDERS).doc(order._id).update({
      data: { vipCardId: cardId, vipIssued: issued, updatedAt: now }
    })
  } catch (e) {
    // 忽略
  }
  return { cardId, issued, endAt }
}

// 开卡记录：后台查看所有会员的开卡记录（可按手机号查）
async function actionVipCardList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(50, Math.max(1, Number(event.size) || 20))
  const phone = toStr(event.phone, 20).trim()
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) return fail('请输入 11 位手机号')

  let cards = []
  try {
    const r = await db.collection(VIP_CARDS).limit(200).get()
    cards = r.data || []
  } catch (e) {
    cards = []
  }
  cards.sort((a, b) => toNum(b.createdAt) - toNum(a.createdAt))

  const ids = []
  cards.forEach((c) => {
    if (c.openid && ids.indexOf(c.openid) < 0) ids.push(c.openid)
  })
  let users = []
  if (ids.length) {
    try {
      const r = await db.collection(USERS).where({ openid: _.in(ids.slice(0, 100)) }).limit(100).get()
      users = r.data || []
    } catch (e) {
      users = []
    }
  }
  const umap = {}
  users.forEach((u) => {
    umap[u.openid] = u
  })

  const now = Date.now()
  let rows = cards.map((c) => {
    const u = umap[c.openid] || {}
    const plan = c.plan === 'quarter' ? 'quarter' : 'month'
    const endAt = toNum(c.endAt)
    const amount = toNum(c.amount) || (plan === 'quarter' ? 499 : 199)
    return {
      _id: c._id,
      name: toStr(u.nickName, 24) || '未留昵称',
      phone: toStr(u.phone, 20),
      plan,
      planName: plan === 'quarter' ? '季卡' : '月卡',
      amountText: round2(amount).toFixed(2),
      startText: fmtTime(c.startAt).slice(0, 10),
      endText: fmtTime(endAt).slice(0, 10),
      active: endAt > now,
      statusText: endAt > now ? '生效中' : '已过期',
      birthday: toStr(c.birthday, 10),
      orderNo: toStr(c.orderNo || c.sourceOrderNo, 40),
      createdAtText: fmtTime(c.createdAt)
    }
  })
  if (phone) rows = rows.filter((r) => r.phone === phone)
  const total = rows.length
  const list = rows.slice((page - 1) * size, page * size)
  return ok({ list, page, hasMore: page * size < total, total })
}

// ---------------------------------------------------------------- 内容审核


async function actionPostReviewList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))

  const res = await db
    .collection(POSTS)
    .where({ status: 'review' })
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const rows = res.data || []
  // 补作者昵称（users 未建时用发帖快照）
  const ids = []
  for (const p of rows) if (p.openid && ids.indexOf(p.openid) < 0) ids.push(p.openid)
  let users = []
  if (ids.length) {
    try {
      const ures = await db.collection(USERS).where({ openid: _.in(ids.slice(0, 100)) }).limit(100).get()
      users = ures.data || []
    } catch (e) {
      users = []
    }
  }
  const umap = {}
  for (const u of users) umap[u.openid] = u

  const list = rows.map((p) => {
    const u = umap[p.openid] || {}
    const snap = p.author || {}
    const images = Array.isArray(p.images) ? p.images.filter(Boolean).slice(0, 3) : []
    return {
      _id: p._id,
      text: toStr(p.text, 500),
      topic: toStr(p.topic, 30),
      images,
      author: toStr(u.nickName || snap.nickName, 20) || '茶友',
      createdAtText: fmtTime(p.createdAt)
    }
  })
  return ok({ list, page, hasMore: rows.length >= size })
}

async function actionPostReview(openid, event) {
  const id = toStr(event._id || event.id, 40)
  if (!id) return fail('缺少帖子 ID')
  const pass = !!event.pass
  const now = Date.now()

  let post = null
  try {
    const pr = await db.collection(POSTS).doc(id).get()
    post = pr && pr.data
  } catch (e) {
    return fail('帖子不存在')
  }
  if (!post) return fail('帖子不存在')

  const upd = await db
    .collection(POSTS)
    .where({ _id: id, status: 'review' })
    .update({ data: { status: pass ? 'pass' : 'deleted', reviewedBy: openid, reviewedAt: now, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('该内容已被处理，请刷新后重试')

  if (pass) {
    await awardApprovedPost(id, post)
    if (post.topic) await bumpPostTopic(post.topic, 1)
  }

  await logOp(openid, 'postReview', id, { pass })
  return ok({ _id: id, status: pass ? 'pass' : 'deleted', statusText: pass ? '已通过' : '已拒绝' })
}

// ---------------------------------------------------------------- 优惠券

function shapeCoupon(c) {
  const now = Date.now()
  const endAt = toNum(c.endAt)
  const valid = c.valid !== false && (!endAt || endAt > now)
  return {
    _id: c._id,
    scope: couponScope(c),
    scopeText: COUPON_SCOPE_TEXT[couponScope(c)],
    name: toStr(c.name, 30),
    type: c.type === 'amount' ? 'amount' : 'discount',
    typeText: c.type === 'amount' ? '满减' : '折扣',
    valueText: c.type === 'amount' ? round2(c.value).toFixed(2) : round2(c.value * 10).toFixed(1) + ' 折',
    minSpendText: round2(c.minSpend).toFixed(0),
    total: toNum(c.total),
    taken: toNum(c.taken),
    left: Math.max(0, toNum(c.total) - toNum(c.taken)),
    startAtText: fmtTime(c.startAt).slice(0, 10),
    endAtText: fmtTime(c.endAt).slice(0, 10),
    valid,
    statusText: valid ? '生效中' : '已停用'
  }
}

async function actionCouponList(event) {
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(50, Math.max(1, Number(event.size) || 20))
  let rows = []
  try {
    const res = await db
      .collection(COUPONS)
      .orderBy('createdAt', 'desc')
      .skip((page - 1) * size)
      .limit(size)
      .get()
    rows = res.data || []
  } catch (e) {
    rows = []
  }
  return ok({ list: rows.map(shapeCoupon), page, hasMore: rows.length >= size })
}

async function actionCouponSave(openid, event) {
  const id = toStr(event._id || event.id, 40)
  const now = Date.now()

  // 停用 / 重新启用
  if (id && event.valid !== undefined && event.name === undefined) {
    const updated = await updateById(COUPONS, id, { valid: !!event.valid, updatedAt: now })
    if (!updated) return fail('优惠券不存在或没有变化')
    await logOp(openid, 'couponSave', id, { valid: !!event.valid })
    return ok({ _id: id, valid: !!event.valid, statusText: event.valid ? '生效中' : '已停用' })
  }

  const name = toStr(event.name, 30)
  if (!name) return fail('请填写优惠券名称')
  const type = event.type === 'amount' ? 'amount' : 'discount'
  const value = round2(toNum(event.value))
  if (value <= 0) return fail('请填写优惠力度')
  if (type === 'discount' && (value >= 1 || value < 0.1)) return fail('折扣力度需在 0.1–0.99 之间')

  const startAt = toNum(event.startAt, now)
  const endAt = toNum(event.endAt, now + 30 * DAY)
  if (endAt <= startAt) return fail('结束时间需晚于开始时间')

  const scope = ['mall', 'booking', 'adopt'].indexOf(event.scope) >= 0 ? event.scope : 'mall'
  const data = {
    name,
    scope,
    type,
    value,
    minSpend: Math.max(0, round2(toNum(event.minSpend))),
    startAt,
    endAt,
    total: Math.max(0, Math.floor(toNum(event.total, 100))),
    valid: event.valid !== undefined ? !!event.valid : true,
    updatedAt: now
  }

  if (id) {
    const updated = await updateById(COUPONS, id, data)
    if (!updated) return fail('优惠券不存在或没有变化')
    await logOp(openid, 'couponSave', id, { updated: true, name, type, value })
    const res = await db.collection(COUPONS).doc(id).get()
    return ok(shapeCoupon(res.data || Object.assign({ _id: id }, data)))
  }

  const doc = Object.assign({ taken: 0, createdAt: now }, data)
  const add = await db.collection(COUPONS).add({ data: doc })
  await logOp(openid, 'couponSave', add._id, { created: true, name, type, value })
  return ok(shapeCoupon(Object.assign({ _id: add._id }, doc)))
}

// ---------------------------------------------------------------- 入口

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = (event && event.action) || 'whoami'
  if (!OPENID) return fail('无法获取用户身份，请重新进入小程序')

  try {
    // 前端用它决定是否显示管理入口，所以必须先于白名单校验
    if (action === 'whoami') return await actionWhoami(OPENID)

    const me = await findAdmin(OPENID)
    if (!me) return fail('无权限')
    const role = me.role === 'admin' ? 'admin' : 'ops'
    if (ADMIN_ONLY.indexOf(action) >= 0 && role !== 'admin') {
      return fail('当前角色无此操作权限，请联系管理员')
    }

    if (action === 'overview') return await actionOverview(OPENID)

    if (action === 'orderList') return await actionOrderList(event)
    if (action === 'orderShip') return await actionOrderShip(OPENID, event)
    // admin / ops 都可确认收款（不放进 ADMIN_ONLY：日常收银是运营的活）
    if (action === 'confirmReceipt') return await actionConfirmReceipt(OPENID, event)
    if (action === 'orderRefund') return await actionOrderRefund(OPENID, event)

    if (action === 'productList') return await actionProductList(event)
    if (action === 'productSave') return await actionProductSave(OPENID, event)

    if (action === 'sessionList') return await actionSessionList(event)
    if (action === 'sessionSave') return await actionSessionSave(OPENID, event)

    if (action === 'bookingList') return await actionBookingList(event)
    if (action === 'ticketList') return await actionTicketList(event)
    if (action === 'redeemList') return await actionRedeemList(event)
    if (action === 'redeemShip') return await actionRedeemShip(OPENID, event)
    if (action === 'redeemConfirmClass') return await actionRedeemConfirmClass(OPENID, event)
    if (action === 'redeemDelete') return await actionRedeemDelete(OPENID, event)
    if (action === 'ticketDetail') return await actionTicketDetail(event)
    if (action === 'ticketReply') return await actionTicketReply(OPENID, event)
    if (action === 'ticketRedeemRefund') return await actionTicketRedeemRefund(OPENID, event)
    if (action === 'ticketClose') return await actionTicketClose(OPENID, event)
    if (action === 'bookingConfirm') return await actionBookingConfirm(OPENID, event)
    if (action === 'bookingVerify') return await actionBookingVerify(OPENID, event)

    if (action === 'traceList') return await actionTraceList(event)
    if (action === 'traceSave') return await actionTraceSave(OPENID, event)

    if (action === 'treeList') return await actionTreeList(event)
    if (action === 'treeSave') return await actionTreeSave(OPENID, event)
    if (action === 'treeReset') return await actionTreeReset(OPENID, event)

    if (action === 'b2bList') return await actionB2bList(event)
    if (action === 'b2bHandle') return await actionB2bHandle(OPENID, event)
    if (action === 'b2bAcceptQuote') return await actionB2bAcceptQuote(OPENID, event)
    if (action === 'b2bNewQuote') return await actionB2bNewQuote(OPENID, event)
    if (action === 'memberFindByPhone') return await actionMemberFindByPhone(event)
    if (action === 'memberOpenCard') return await actionMemberOpenCard(OPENID, event)
    if (action === 'vipCardList') return await actionVipCardList(event)

    if (action === 'postReviewList') return await actionPostReviewList(event)
    if (action === 'postReview') return await actionPostReview(OPENID, event)

    if (action === 'couponList') return await actionCouponList(event)
    if (action === 'couponSave') return await actionCouponSave(OPENID, event)

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[admin] error', action, err)
    return fail(humanize(err))
  }
}
