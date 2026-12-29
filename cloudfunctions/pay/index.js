// cloudfunctions/pay/index.js
// 微信支付（JSAPI / 小程序）
//   - 商户信息放在 configs 集合里 _id = 'pay' 的那条文档，绝不写死在代码里，也不下发给前端
//   - 未配置时明确返回 NO_MCH，前端提示「未开通」，不伪造支付成功
const cloud = require('wx-server-sdk')
const https = require('https')
const crypto = require('crypto')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const ORDERS = 'orders'
const BOOKINGS = 'bookings'
const CONFIGS = 'configs'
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


function makeOrderNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`
  return 'JQ' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

/**
 * 老预约没有账单时补一张：把预约单的钱写成 orders 里的一笔待支付订单，
 * 并回写到 bookings.orderId / orderNo。幂等——已有 orderId 就直接返回。
 */
async function ensureBillForBooking(b) {
  if (b && b.orderId) return b.orderId

  const orderNo = makeOrderNo()
  const amount = Math.round(Number(b.amount) * 100) / 100
  const now = Date.now()
  const doc = {
    openid: b.openid,
    orderNo,
    orderType: 'booking',
    bookingId: b._id,
    bookingNo: b.bookingNo,
    items: [
      {
        productId: 'booking-' + b.bookingNo,
        name: '茶园体验 · ' + (b.expName || ''),
        specName: (b.date || '') + ' ' + (b.slotTime || ''),
        price: amount,
        qty: Number(b.people) || 1,
        image: '/images/tea-field.jpg'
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
    status: 'PENDING',
    payStatus: 'unpaid',
    remark: '体验预约 ' + (b.date || '') + ' ' + (b.slotTime || ''),
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(ORDERS).add({ data: doc })
  await db
    .collection(BOOKINGS)
    .doc(b._id)
    .update({ data: { orderId: add._id, orderNo, updatedAt: now } })
  return add._id
}

function fail(msg, code) {
  return { ok: false, msg, code: code || '' }
}

/**
 * 读取支付配置，并在这里决定「允不允许真的去调微信支付接口」。
 *
 * 默认一律不允许：只有 configs 里 _id='pay' 这条文档同时满足
 *   enabled === true 且 mode === 'jsapi' 且商户参数齐全
 * 才会真的调用微信下单接口。任何其它情况（含 mode 写成 virtual 之类）
 * 都直接拒绝，不会发出任何真实支付请求。
 */
async function getPayConfig() {
  try {
    const res = await db.collection(CONFIGS).doc('pay').get()
    const c = res && res.data
    if (!c) return { cfg: null, reason: '还没配置 pay 文档' }
    if (c.enabled !== true) return { cfg: null, reason: 'pay.enabled 不是 true，真实支付处于关闭状态' }
    if (c.mode !== 'jsapi') {
      return { cfg: null, reason: 'pay.mode 必须为 "jsapi"（实物/服务类）。其它模式一律不发起真实支付调用' }
    }
    if (!c.mchId || !c.serialNo || !c.privateKey || !c.appId) {
      return { cfg: null, reason: '商户参数不完整（appId / mchId / serialNo / privateKey）' }
    }
    return { cfg: c, reason: '' }
  } catch (e) {
    return { cfg: null, reason: '读取支付配置失败' }
  }
}

function httpsRequest(options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = ''
      res.on('data', (chunk) => {
        data += chunk
      })
      res.on('end', () => {
        let parsed = null
        try {
          parsed = data ? JSON.parse(data) : null
        } catch (e) {
          parsed = null
        }
        resolve({ status: res.statusCode, body: parsed, raw: data })
      })
    })
    req.on('error', reject)
    req.setTimeout(8000, () => {
      req.destroy(new Error('微信支付请求超时'))
    })
    if (body) req.write(body)
    req.end()
  })
}

/** 商户私钥签名（SHA256-RSA2048） */
function sign(privateKey, message) {
  return crypto.createSign('RSA-SHA256').update(message, 'utf8').sign(privateKey, 'base64')
}

function randomNonce() {
  return crypto.randomBytes(16).toString('hex')
}

/** 统一下单，拿 prepay_id */
async function createPrepay(cfg, { outTradeNo, amountFen, description, openid }) {
  const path = '/v3/pay/transactions/jsapi'
  const payload = JSON.stringify({
    appid: cfg.appId,
    mchid: cfg.mchId,
    description: String(description || '积庆新茶').slice(0, 40),
    out_trade_no: outTradeNo,
    notify_url: cfg.notifyUrl || 'https://cloudbase.example.com/pay/notify',
    amount: { total: amountFen, currency: 'CNY' },
    payer: { openid }
  })

  const ts = Math.floor(Date.now() / 1000)
  const nonce = randomNonce()
  const message = 'POST\n' + path + '\n' + ts + '\n' + nonce + '\n' + payload + '\n'
  const signature = sign(cfg.privateKey, message)
  const authorization =
    'WECHATPAY2-SHA256-RSA2048 ' +
    `mchid="${cfg.mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${ts}",serial_no="${cfg.serialNo}"`

  const res = await httpsRequest(
    {
      host: 'api.mch.weixin.qq.com',
      path,
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    },
    payload
  )

  if (res.status !== 200 || !res.body || !res.body.prepay_id) {
    const detail = (res.body && (res.body.message || res.body.code)) || res.raw || '下单失败'
    return { ok: false, msg: '微信下单失败：' + String(detail).slice(0, 120) }
  }
  return { ok: true, prepayId: res.body.prepay_id }
}

/** 小程序 wx.requestPayment 需要的参数 */
function buildPayParams(cfg, prepayId) {
  const ts = Math.floor(Date.now() / 1000)
  const nonce = randomNonce()
  const pkg = 'prepay_id=' + prepayId
  const message = cfg.appId + '\n' + ts + '\n' + nonce + '\n' + pkg + '\n'
  const paySign = sign(cfg.privateKey, message)
  return {
    timeStamp: String(ts),
    nonceStr: nonce,
    package: pkg,
    signType: 'RSA',
    paySign
  }
}

/** 按交易号查单 */
async function queryByOutTradeNo(cfg, outTradeNo) {
  const path =
    '/v3/pay/transactions/out-trade-no/' + encodeURIComponent(outTradeNo) + '?mchid=' + cfg.mchId
  const ts = Math.floor(Date.now() / 1000)
  const nonce = randomNonce()
  const message = 'GET\n' + path + '\n' + ts + '\n' + nonce + '\n\n'
  const signature = sign(cfg.privateKey, message)
  const authorization =
    'WECHATPAY2-SHA256-RSA2048 ' +
    `mchid="${cfg.mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${ts}",serial_no="${cfg.serialNo}"`

  const res = await httpsRequest(
    {
      host: 'api.mch.weixin.qq.com',
      path,
      method: 'GET',
      headers: { Authorization: authorization, Accept: 'application/json' }
    },
    null
  )
  if (res.status !== 200 || !res.body) return { ok: false, msg: '查单失败' }
  return { ok: true, trade: res.body }
}

/**
 * 取待支付对象：先按订单查，查不到再按预约查。
 * 页面可能只传了一个号，而且这个号既可能是订单号也可能是预约号，所以两边都要试。
 */
async function loadTarget(openid, event) {
  const orderKey = String(event.orderNo || event.orderId || '')
  const bookingKey = String(event.bookingNo || event.bookingId || '')
  // 单一 key 时两边都当候选
  const orderCandidates = orderKey ? [orderKey] : []
  const bookingCandidates = bookingKey ? [bookingKey] : orderKey ? [orderKey] : []

  for (const key of orderCandidates) {
    try {
      let res = await db.collection(ORDERS).where({ openid, orderNo: key }).limit(1).get()
      let order = (res.data || [])[0]
      if (!order) {
        res = await db.collection(ORDERS).where({ openid, _id: key }).limit(1).get()
        order = (res.data || [])[0]
      }
      if (order) {
        return {
          ok: true,
          kind: 'order',
          doc: order,
          outTradeNo: order.orderNo,
          amountFen: Math.round(Number(order.payAmount != null ? order.payAmount : order.amount) * 100),
          description: (order.items && order.items[0] && order.items[0].name) || '积庆新茶订单'
        }
      }
    } catch (e) {
      // 继续试预约
    }
  }

  for (const key of bookingCandidates) {
    try {
      let res = await db.collection(BOOKINGS).where({ openid, bookingNo: key }).limit(1).get()
      let b = (res.data || [])[0]
      if (!b) {
        res = await db.collection(BOOKINGS).where({ openid, _id: key }).limit(1).get()
        b = (res.data || [])[0]
      }
      if (b) {
        // 预约单可能早于「预约即生成账单」的版本，这里补一张并改成按订单付
        try {
          const orderId = await ensureBillForBooking(b)
          const ores = await db.collection(ORDERS).doc(orderId).get()
          const order = ores && ores.data
          if (order) {
            return {
              ok: true,
              kind: 'order',
              doc: order,
              outTradeNo: order.orderNo,
              amountFen: Math.round(Number(order.payAmount != null ? order.payAmount : order.amount) * 100),
              description: (order.items && order.items[0] && order.items[0].name) || '茶园体验预约'
            }
          }
        } catch (e) {
          console.warn('[pay] 补账单失败', e && e.message)
        }
        return {
          ok: true,
          kind: 'booking',
          doc: b,
          outTradeNo: b.bookingNo,
          amountFen: Math.round(Number(b.amount) * 100),
          description: '茶园体验预约 · ' + (b.expName || '')
        }
      }
    } catch (e) {
      // 忽略
    }
  }

  return { ok: false, msg: '没找到这笔单据（订单号或预约号都不匹配）' }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'preview'

  try {
    // 前端进来先问：支付开通了吗？金额多少？
    if (action === 'preview') {
      if (!OPENID) return fail('请先登录')
      const t = await loadTarget(OPENID, event)
      if (!t.ok) return fail(t.msg)
      const pc = await getPayConfig()
      return {
        ok: true,
        data: {
          kind: t.kind,
          orderType: t.kind === 'order' ? t.doc.orderType || '' : 'booking',
          couponId: (t.doc && t.doc.couponId) || '',
          couponName: (t.doc && t.doc.couponName) || '',
          couponDiscount: (t.doc && t.doc.couponDiscount) || 0,
          bookingNo: (t.kind === 'order' ? t.doc.bookingNo : t.doc.bookingNo) || '',
          id: t.doc._id,
          outTradeNo: t.outTradeNo,
          amount: t.amountFen / 100,
          amountText: (t.amountFen / 100).toFixed(2),
          description: t.description,
          status: t.doc.status,
          payConfigured: !!pc.cfg,
          // 未配置时说清楚为什么不发起真实支付，但不泄露任何密钥
          configTip: pc.reason || ''
        }
      }
    }

    // 发起支付：返回 wx.requestPayment 参数
    if (action === 'create') {
      if (!OPENID) return fail('请先登录')
      const pc = await getPayConfig()
      if (!pc.cfg) return fail('微信支付未开通（不会发起真实支付）：' + pc.reason, 'NO_MCH')
      const cfg = pc.cfg

      const t = await loadTarget(OPENID, event)
      if (!t.ok) return fail(t.msg)
      if (t.doc.status !== 'PENDING') return fail('这笔不需要再支付了')

      const prepay = await createPrepay(cfg, {
        outTradeNo: t.outTradeNo,
        amountFen: t.amountFen,
        description: t.description,
        openid: OPENID
      })
      if (!prepay.ok) return fail(prepay.msg)

      return {
        ok: true,
        data: {
          payParams: buildPayParams(cfg, prepay.prepayId),
          outTradeNo: t.outTradeNo,
          amountText: (t.amountFen / 100).toFixed(2)
        }
      }
    }

    // 支付后确认：主动查单，只有微信确认收款才改状态
    if (action === 'confirm') {
      if (!OPENID) return fail('请先登录')
      const pc = await getPayConfig()
      if (!pc.cfg) return fail('微信支付未开通：' + pc.reason, 'NO_MCH')
      const cfg = pc.cfg

      const t = await loadTarget(OPENID, event)
      if (!t.ok) return fail(t.msg)
      if (t.doc.status !== 'PENDING') return { ok: true, data: { paid: t.doc.status === 'PAID' } }

      const q = await queryByOutTradeNo(cfg, t.outTradeNo)
      if (!q.ok) return fail(q.msg)

      const paid = q.trade && q.trade.trade_state === 'SUCCESS'
      if (!paid) {
        return {
          ok: true,
          data: { paid: false, tradeState: (q.trade && q.trade.trade_state) || 'NOTPAY' }
        }
      }

      const now = Date.now()
      if (t.kind === 'order') {
        await db
          .collection(ORDERS)
          .doc(t.doc._id)
          .update({
            data: { status: 'PAID', payStatus: 'paid', channel: 'wechat', paidAt: now, updatedAt: now }
          })
      } else {
        await db
          .collection(BOOKINGS)
          .doc(t.doc._id)
          .update({ data: { status: 'PAID', payStatus: 'paid', paidAt: now, updatedAt: now } })
      }
      return { ok: true, data: { paid: true } }
    }

    /**
     * 演示支付：不调用任何真实支付接口，直接把单据标记为已支付。
     * 全部打上 demoPaid / channel='demo' 标记，后台一眼能看出是演示单，
     * 以后接真支付时按 channel 区分即可，不会和真钱混淆。
     */
    // 付款页换券：重算账单金额（只对未支付的账单生效）
    if (action === 'applyCoupon') {
      if (!OPENID) return fail('请先登录')
      const t = await loadTarget(OPENID, event)
      if (!t.ok) return fail(t.msg)
      if (t.kind !== 'order') return fail('这笔单据请在提交前选择优惠券')
      const order = t.doc
      if (order.status !== 'PENDING') return fail('订单已处理，不能再改优惠券')
      if (order.orderType === 'vip') return fail('会员卡账单不能使用优惠券')

      const now = Date.now()
      const base = Math.round(Number(order.goodsAmount != null ? order.goodsAmount : order.amount) * 100) / 100
      const oldCouponId = String(order.couponId || '')
      const couponId = String(event.couponId || '').trim()

      let couponDoc = null
      let couponDiscount = 0
      if (couponId) {
        try {
          const cres = await db.collection('user_coupons').doc(couponId).get()
          couponDoc = cres && cres.data
        } catch (e) {
          couponDoc = null
        }
        if (!couponDoc) return fail('优惠券不存在，请重新选择')
        if (couponDoc.openid !== OPENID) return fail('这张券不属于当前账号')
        if ((couponDoc.status || 'unused') !== 'unused') return fail('这张券已经用过了')
        if (couponDoc.endAt && Number(couponDoc.endAt) < now) return fail('这张券已过期')
        // 按订单类型限定券范围：认养单只认认养券、预约单只认茶园券、商城单只认商城券
        const requiredScope =
          order.orderType === 'booking' ? 'booking' : order.orderType === 'adopt' ? 'adopt' : 'mall'
        const cscope = couponScope(couponDoc)
        if (cscope !== requiredScope) {
          return fail(
            cscope === 'booking'
              ? '这张券只能用于茶园预约'
              : cscope === 'adopt'
                ? '这张券只能用于认养'
                : '这张券只能在商城使用'
          )
        }
        const minSpend = Number(couponDoc.minSpend) || 0
        if (base < minSpend) {
          return fail('还差 ¥' + (Math.round((minSpend - base) * 100) / 100).toFixed(2) + ' 才能用这张券')
        }
        couponDiscount =
          couponDoc.type === 'discount'
            ? Math.round((base - base * Number(couponDoc.value || 1)) * 100) / 100
            : Math.round((Number(couponDoc.value) || 0) * 100) / 100
        if (couponDiscount > base) couponDiscount = base
      }

      // 会员折扣 + 运费沿用原单，不在这里重新算等级
      const freight = Number(order.freight) || 0
      const memberDiscount = Number(order.discount) || 0
      const payAmount = Math.max(0, Math.round((base - memberDiscount - couponDiscount + freight) * 100) / 100)

      await db
        .collection(ORDERS)
        .doc(order._id)
        .update({
          data: {
            couponId: couponDoc ? couponId : '',
            couponName: couponDoc ? couponDoc.name || '优惠券' : '',
            couponDiscount,
            payAmount,
            updatedAt: now
          }
        })

      // 换券：把原来那张退回未使用；新券占用
      if (oldCouponId && oldCouponId !== couponId) {
        try {
          await db
            .collection('user_coupons')
            .where({ _id: oldCouponId, status: 'used' })
            .update({ data: { status: 'unused', usedAt: 0, orderNo: '', updatedAt: now } })
        } catch (e) {
          console.warn('[pay] 退回原券失败', e && e.message)
        }
      }
      if (couponDoc) {
        try {
          await db
            .collection('user_coupons')
            .where({ _id: couponId, status: 'unused' })
            .update({ data: { status: 'used', usedAt: now, usedOn: 'pay', orderNo: order.orderNo, updatedAt: now } })
        } catch (e) {
          console.warn('[pay] 占用券失败', e && e.message)
        }
      }

      return {
        ok: true,
        data: {
          payAmount,
          couponId: couponDoc ? couponId : '',
          couponName: couponDoc ? couponDoc.name || '' : '',
          couponDiscount
        }
      }
    }

    if (action === 'demoPay') {
      if (!OPENID) return fail('请先登录')
      const t = await loadTarget(OPENID, event)
      if (!t.ok) return fail(t.msg)
      if (t.doc.status !== 'PENDING') {
        return { ok: true, data: { paid: t.doc.status === 'PAID', already: true } }
      }

      const now = Date.now()
      if (t.kind === 'order') {
        // 演示支付不算「已收款」：只标记用户已完成支付动作，
        // 真正变已付要等客服在后台确认，和线下转账同一套口径。
        await db
          .collection(ORDERS)
          .doc(t.doc._id)
          .update({
            data: {
              claimedPaid: true,
              claimChannel: 'demo',
              payRequestedAt: now,
              updatedAt: now
            }
          })
        // 预约订单：只标记「已提交支付，等商家确认」，不直接置为已付
        if (t.doc.orderType === 'booking' && t.doc.bookingId) {
          try {
            await db
              .collection(BOOKINGS)
              .doc(t.doc.bookingId)
              .update({
                data: {
                  claimedPaid: true,
                  payRequestedAt: now,
                  channel: 'demo',
                  updatedAt: now
                }
              })
          } catch (e) {
            console.warn('[pay] 预约等待确认标记失败', e && e.message)
          }
        }

        // 认养订单：演示支付只标记「已提交支付，等客服确认」，
        // 不直接激活认养 —— 认养生效必须由客服确认收款（admin.confirmReceipt）触发
        if (t.doc.orderType === 'adopt') {
          try {
            const ares = await db.collection('adoptions').where({ orderId: t.doc._id }).limit(1).get()
            const a = (ares.data || [])[0]
            if (a && a.status === 'PENDING') {
              await db
                .collection('adoptions')
                .doc(a._id)
                .update({ data: { claimedPaid: true, payRequestedAt: now, updatedAt: now } })
            }
          } catch (e) {
            console.warn('[pay] 认养等待确认标记失败', e && e.message)
          }
        }
      } else {
        // 预约同理：只记「已支付待确认」，等客服确认收款才变待使用
        await db
          .collection(BOOKINGS)
          .doc(t.doc._id)
          .update({
            data: {
              claimedPaid: true,
              claimChannel: 'demo',
              payRequestedAt: now,
              updatedAt: now
            }
          })
      }

      // 兜底：不管命中的是账单还是预约，都按 bookingNo / bookingId 把预约侧标记上，
      // 避免结果页读到「还没付」的旧状态
      try {
        const bno = t.doc.bookingNo || (t.doc.orderNo ? '' : '')
        const bid = t.doc.bookingId || (t.kind === 'booking' ? t.doc._id : '')
        if (bid) {
          await db
            .collection(BOOKINGS)
            .where({ _id: bid, status: _.in(['PENDING', 'PAID']) })
            .update({ data: { claimedPaid: true, payRequestedAt: now, channel: 'demo', updatedAt: now } })
        } else if (bno) {
          await db
            .collection(BOOKINGS)
            .where({ bookingNo: bno, status: _.in(['PENDING', 'PAID']) })
            .update({ data: { claimedPaid: true, payRequestedAt: now, channel: 'demo', updatedAt: now } })
        }
      } catch (e) {
        console.warn('[pay] 预约标记兜底失败', e && e.message)
      }

      return { ok: true, data: { paid: true, demo: true, outTradeNo: t.outTradeNo } }
    }

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[pay] error', action, err)
    return fail('支付服务异常：' + String((err && err.message) || '').slice(0, 100))
  }
}
