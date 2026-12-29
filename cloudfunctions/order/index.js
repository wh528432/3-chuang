// cloudfunctions/order/index.js
// 交易域：购物车 / 下单 / 订单列表与详情 / 取消 / 确认收货 / 售后
//
// 约定（见 docs/开发约定.md）：
//   - 统一返回 { ok:true, data } / { ok:false, msg }，不 throw
//   - 身份只认 cloud.getWXContext().OPENID，绝不信任前端传的 openid
//   - 金额、折扣、库存只在服务端算；前端传 $ 一律丢弃
//
// 收款口径（重要）：
//   - 下单后订单就是 PENDING + payStatus:'unpaid'，语义是「待客服确认收款」。
//   - 用户侧没有任何能把自己订单变成 PAID 的路径：requestPay 只打一个
//     payRequestedAt 时间戳提醒客服，不碰金额、不改状态。
//   - PENDING → PAID 只发生在 admin 云函数的 confirmReceipt（线下收款后由
//     admin/ops 人工确认）。真实微信支付接入时，同样只由支付回调云函数推进。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const USERS = 'users'
const PRODUCTS = 'products'
const ORDERS = 'orders'
const ORDER_ITEMS = 'order_items'
const CARTS = 'carts'
const REFUNDS = 'refunds'
const USER_COUPONS = 'user_coupons'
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


// 会员折扣（users.levelKey → 折扣率）
const DISCOUNT = { normal: 1, silver: 0.95, gold: 0.9, core: 0.9 }
const LEVEL_NAME = { normal: '普通会员', silver: '银卡会员', gold: '金卡会员', core: '核心会员' }

// 运费规则：满 99 免运费，否则 10 元
const FREE_FREIGHT_AT = 99
const FREIGHT_FEE = 10

const STATUS_TEXT = {
  PENDING: '待付款',
  PAID: '待发货',
  SHIPPED: '待收货',
  DONE: '已完成',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}

const ok = (data) => ({ ok: true, data })
const fail = (msg) => ({ ok: false, msg })
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)

// 订单号：JQ + 年月日 + 6 位随机（北京时间）
function makeOrderNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const day = `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}`
  const rand = String(Math.floor(Math.random() * 900000) + 100000)
  return 'JQ' + day + rand
}

// 时间戳 → 'YYYY-MM-DD HH:mm'（北京时间，服务端统一格式化，前端不用再算）
function fmtTime(ts) {
  if (!ts) return ''
  const d = new Date(Number(ts) + 8 * 3600 * 1000)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

async function getUser(openid) {
  const res = await db.collection(USERS).where({ openid }).limit(1).get()
  if (res.data && res.data.length) return res.data[0]
  const now = Date.now()
  const doc = {
    openid,
    nickName: '',
    avatarUrl: '',
    phone: '',
    totalSpent: 0,
    points: 0,
    growth: 0,
    levelKey: 'normal',
    inviteBy: '',
    signInDate: '',
    signInStreak: 0,
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(USERS).add({ data: doc })
  return Object.assign({ _id: add._id }, doc)
}

// 按 _id 或 orderNo 取「本人」的订单
async function findOrder(openid, event) {
  const where = { openid }
  const key = String(event.orderId || event.id || event.orderNo || '')
  if (!key) return null

  // 先按订单号查
  try {
    const res = await db.collection(ORDERS).where(Object.assign({}, where, { orderNo: key })).limit(1).get()
    const hit = (res.data || [])[0]
    if (hit) return hit
  } catch (e) {
    // 继续尝试其它口径
  }

  // 兼容把 _id 当订单号传进来的调用
  try {
    const res = await db.collection(ORDERS).where(Object.assign({}, where, { _id: key })).limit(1).get()
    return (res.data || [])[0] || null
  } catch (e) {
    return null
  }
}

// 商品快照 + 当前规格单价 / 库存
function resolveSku(product, specName) {
  const specs = Array.isArray(product.specs) ? product.specs : []
  const spec = specs.find((s) => s && s.name === specName) || specs[0] || null
  const price = round2(spec && spec.price != null ? spec.price : product.price)
  const stock =
    typeof product.stock === 'number'
      ? product.stock
      : spec && typeof spec.stock === 'number'
        ? spec.stock
        : 0
  return { spec, price, stock, specName: (spec && spec.name) || specName || '默认规格' }
}

/**
 * 订单状态文案：
 *   PENDING 且没提醒过 → 待付款
 *   PENDING 且已提醒/已支付待确认 → 等待客服确认收款
 *   PAID → 待发货（客服已确认）
 *   SHIPPED → 待收货，DONE → 已完成
 */
function statusTextOf(order) {
  if (!order) return ''
  if (order.status === 'PENDING') {
    return order.payRequestedAt || order.claimedPaid ? '等待客服确认收款' : '待付款'
  }
  if (order.status === 'PAID') return '待发货'
  return STATUS_TEXT[order.status] || order.status
}

function decorate(order) {
  const items = Array.isArray(order.items) ? order.items : []
  const qty = items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
  const payAmount = round2(order.payAmount != null ? order.payAmount : order.amount)
  return Object.assign({}, order, {
    items,
    itemCount: items.length,
    qty,
    payAmount,
    payAmountText: payAmount.toFixed(2),
    amountText: round2(order.amount).toFixed(2),
    freightText: round2(order.freight).toFixed(2),
    discountText: round2(order.discount).toFixed(2),
    statusText: statusTextOf(order),
    createdAtText: fmtTime(order.createdAt),
    paidAtText: fmtTime(order.paidAt),
    shippedAtText: fmtTime(order.shippedAt),
    doneAtText: fmtTime(order.doneAt),
    payRequested: !!order.payRequestedAt,
    payRequestedAtText: fmtTime(order.payRequestedAt),
    // 待付款：还没支付过 → 可以「去支付」
    // 已支付待确认：只保留「再提醒客服」
    canGoPay: order.status === 'PENDING' && !order.payRequestedAt && !order.claimedPaid,
    canRequestPay: order.status === 'PENDING' && !!(order.payRequestedAt || order.claimedPaid),
    canPay: order.status === 'PENDING',
    canCancel: order.status === 'PENDING',
    canConfirm: order.status === 'SHIPPED',
    canRefund: ['PAID', 'SHIPPED', 'DONE'].indexOf(order.status) >= 0
  })
}

// 回补库存（取消 / 关单）
async function restoreStock(items) {
  for (const it of items || []) {
    try {
      await db
        .collection(PRODUCTS)
        .doc(it.productId)
        .update({ data: { stock: _.inc(Number(it.qty) || 0), sold: _.inc(-(Number(it.qty) || 0)) } })
    } catch (e) {
      console.warn('[order] 回补库存失败', it.productId, e.message)
    }
  }
}

// A. 购物车
async function cartAdd(openid, event) {
  const productId = String(event.productId || '')
  if (!productId) return fail('缺少商品 ID')
  const qty = Math.max(1, Math.min(99, Number(event.qty) || 1))

  let product = null
  try {
    const res = await db.collection(PRODUCTS).doc(productId).get()
    product = res.data
  } catch (e) {
    return fail('商品不存在')
  }
  if (!product) return fail('商品不存在')
  if (product.onSale === false) return fail('该商品已下架')

  const sku = resolveSku(product, String(event.specName || ''))

  const cur = await db
    .collection(CARTS)
    .where({ openid, productId, specName: sku.specName })
    .limit(1)
    .get()
  const now = Date.now()

  if (cur.data && cur.data.length) {
    const line = cur.data[0]
    const nextQty = Math.min(99, (Number(line.qty) || 0) + qty)
    await db
      .collection(CARTS)
      .doc(line._id)
      .update({ data: { qty: nextQty, checked: true, updatedAt: now } })
    return ok({ id: line._id, qty: nextQty, specName: sku.specName })
  }

  const add = await db.collection(CARTS).add({
    data: {
      openid,
      productId,
      specName: sku.specName,
      qty,
      checked: true,
      // 快照兜底：商品下架后购物车仍能显示
      name: product.name,
      image: product.image,
      price: sku.price,
      unit: product.unit || '',
      createdAt: now,
      updatedAt: now
    }
  })
  return ok({ id: add._id, qty, specName: sku.specName })
}

async function cartList(openid) {
  const res = await db.collection(CARTS).where({ openid }).orderBy('createdAt', 'desc').limit(100).get()
  const rows = res.data || []

  const ids = []
  rows.forEach((r) => {
    if (ids.indexOf(r.productId) < 0) ids.push(r.productId)
  })
  const pmap = {}
  if (ids.length) {
    const pres = await db.collection(PRODUCTS).where({ _id: _.in(ids) }).limit(100).get()
    ;(pres.data || []).forEach((p) => {
      pmap[p._id] = p
    })
  }

  let total = 0
  let count = 0
  let allChecked = rows.length > 0
  const list = rows.map((r) => {
    const p = pmap[r.productId] || null
    const sku = p
      ? resolveSku(p, r.specName)
      : { price: round2(r.price), stock: 0, specName: r.specName || '默认规格' }
    const checked = r.checked !== false
    const qty = Math.max(1, Number(r.qty) || 1)
    const price = sku.price
    if (checked) {
      total += price * qty
      count++
    } else {
      allChecked = false
    }
    return {
      _id: r._id,
      productId: r.productId,
      specName: sku.specName,
      qty,
      checked,
      name: p ? p.name : r.name || '商品已下架',
      image: p ? p.image : r.image || '',
      sub: p ? p.sub || '' : '',
      unit: p ? p.unit || '' : r.unit || '',
      price,
      priceText: price.toFixed(2),
      lineTotalText: round2(price * qty).toFixed(2),
      stock: sku.stock,
      offSale: p ? p.onSale === false : true
    }
  })

  total = round2(total)
  return ok({ list, total, totalText: total.toFixed(2), count, allChecked })
}

async function cartUpdate(openid, event) {
  const id = String(event.id || '')
  if (!id) return fail('缺少购物车条目')

  const line = await db
    .collection(CARTS)
    .where({ _id: id, openid })
    .limit(1)
    .get()
  if (!line.data || !line.data.length) return fail('购物车条目不存在')

  const data = { updatedAt: Date.now() }
  if (event.qty !== undefined) data.qty = Math.max(1, Math.min(99, Number(event.qty) || 1))
  if (event.checked !== undefined) data.checked = !!event.checked
  if (data.qty === undefined && data.checked === undefined) return fail('没有要修改的内容')

  await db.collection(CARTS).doc(id).update({ data })
  return ok({ id, qty: data.qty, checked: data.checked })
}

async function cartRemove(openid, event) {
  const ids = Array.isArray(event.ids) ? event.ids.map(String).filter(Boolean) : []
  if (!ids.length) return fail('没有要删除的条目')
  const res = await db
    .collection(CARTS)
    .where({ openid, _id: _.in(ids) })
    .remove()
  return ok({ removed: (res.stats && res.stats.removed) || 0 })
}

// B. 下单（服务端算钱 + 原子扣库存）
async function createOrder(openid, event) {
  const raw = Array.isArray(event.items) ? event.items : []
  if (!raw.length) return fail('还没有选中的商品')

  const addr = event.address || null
  if (!addr || !addr.name || !addr.phone) return fail('请先填写收货人姓名与手机号')

  // 合并同商品同规格
  const merged = []
  raw.forEach((it) => {
    const productId = String(it.productId || '')
    if (!productId) return
    const specName = String(it.specName || '')
    const qty = Math.max(1, Math.min(99, Number(it.qty) || 1))
    const hit = merged.filter((m) => m.productId === productId && m.specName === specName)[0]
    if (hit) hit.qty = Math.min(99, hit.qty + qty)
    else merged.push({ productId, specName, qty })
  })
  if (!merged.length) return fail('还没有选中的商品')

  const ids = []
  merged.forEach((m) => {
    if (ids.indexOf(m.productId) < 0) ids.push(m.productId)
  })
  const pres = await db.collection(PRODUCTS).where({ _id: _.in(ids) }).limit(100).get()
  const pmap = {}
  ;(pres.data || []).forEach((p) => {
    pmap[p._id] = p
  })

  const items = []
  let goodsAmount = 0
  for (const m of merged) {
    const p = pmap[m.productId]
    if (!p) return fail('部分商品已下架，请回到购物车重新选择')
    if (p.onSale === false) return fail(`「${p.name}」已下架`)
    const sku = resolveSku(p, m.specName)
    if (sku.price <= 0) return fail(`「${p.name}」价格异常`)
    items.push({
      productId: p._id,
      specName: sku.specName,
      price: sku.price, // 服务端价格，忽略前端传的金额
      qty: m.qty,
      name: p.name,
      image: p.image,
      unit: p.unit || '',
      sub: p.sub || ''
    })
    goodsAmount += sku.price * m.qty
  }
  goodsAmount = round2(goodsAmount)

  // 会员折扣：只用 users.levelKey 决定，前端传的折扣一概不信
  const user = await getUser(openid)
  const levelKey = DISCOUNT[user.levelKey] ? user.levelKey : 'normal'
  const rate = DISCOUNT[levelKey]
  const payGoods = round2(goodsAmount * rate)
  const discount = round2(goodsAmount - payGoods)
  const freight = goodsAmount >= FREE_FREIGHT_AT ? 0 : FREIGHT_FEE

  // ---- 优惠券：只用服务端校验，前端传的金额一概不信 ----
  let couponDoc = null
  let couponDiscount = 0
  const couponId = String(event.couponId || '').trim()
  if (couponId) {
    try {
      const cres = await db.collection(USER_COUPONS).doc(couponId).get()
      couponDoc = cres && cres.data
    } catch (e) {
      couponDoc = null
    }
    if (!couponDoc) return fail('优惠券不存在，请重新选择')
    if (couponDoc.openid !== openid) return fail('这张券不属于当前账号')
    if ((couponDoc.status || 'unused') !== 'unused') return fail('这张券已经用过了')
    if (couponDoc.endAt && Number(couponDoc.endAt) < Date.now()) return fail('这张券已过期')
    const cscope = couponScope(couponDoc)
    if (cscope !== 'mall') {
      return fail(cscope === 'booking' ? '这张券只能用于茶园预约' : '这张券只能用于认养')
    }

    const minSpend = Number(couponDoc.minSpend) || 0
    if (payGoods < minSpend) return fail(`还差 ¥${round2(minSpend - payGoods).toFixed(2)} 才能用这张券`)

    if (couponDoc.type === 'discount') {
      couponDiscount = round2(payGoods - round2(payGoods * Number(couponDoc.value || 1)))
    } else {
      couponDiscount = round2(Number(couponDoc.value) || 0)
    }
    if (couponDiscount > payGoods) couponDiscount = payGoods
  }

  const payAmount = round2(payGoods - couponDiscount + freight)

  // ---- 原子扣库存：条件更新，updated===0 即库存不足 ----
  const deducted = []
  for (const it of items) {
    let res = null
    try {
      res = await db
        .collection(PRODUCTS)
        .where({ _id: it.productId, stock: _.gte(it.qty) })
        .update({ data: { stock: _.inc(-it.qty), sold: _.inc(it.qty), updatedAt: Date.now() } })
    } catch (e) {
      res = null
    }
    const updated = res && res.stats ? res.stats.updated : 0
    if (!updated) {
      // 回滚已扣的，整单失败
      for (const d of deducted) {
        try {
          await db
            .collection(PRODUCTS)
            .doc(d.productId)
            .update({ data: { stock: _.inc(d.qty), sold: _.inc(-d.qty) } })
        } catch (e) {
          console.error('[order] 回滚库存失败', d.productId, e.message)
        }
      }
      return fail(`「${it.name}」库存不足，请调整数量`)
    }
    deducted.push(it)
  }

  // ---- 写订单 ----
  let orderNo = makeOrderNo()
  for (let i = 0; i < 4; i++) {
    const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
    if (!dup.data || !dup.data.length) break
    orderNo = makeOrderNo()
  }

  const now = Date.now()
  const address = {
    name: String(addr.name).slice(0, 24),
    phone: String(addr.phone).slice(0, 20),
    province: addr.province || '',
    city: addr.city || '',
    district: addr.district || '',
    detail: String(addr.detail || '').slice(0, 120),
    full:
      addr.full ||
      [addr.province, addr.city, addr.district, addr.detail].filter(Boolean).join(' ')
  }

  const doc = {
    openid,
    orderNo,
    items,
    amount: goodsAmount, // 商品金额（原价）
    goodsAmount,
    freight,
    discount,
    couponId: couponDoc ? couponId : '',
    couponName: couponDoc ? couponDoc.name || '优惠券' : '',
    couponDiscount,
    payAmount,
    rate,
    levelKey,
    levelName: LEVEL_NAME[levelKey],
    status: 'PENDING',
    payStatus: 'unpaid',
    address,
    remark: String(event.remark || '').slice(0, 200),
    createdAt: now,
    updatedAt: now
  }

  const add = await db.collection(ORDERS).add({ data: doc })
  const orderId = add._id

  // 券核销：条件更新，防止并发重复使用同一张券
  if (couponDoc) {
    try {
      const cused = await db
        .collection(USER_COUPONS)
        .where({ _id: couponId, status: _.in(['unused']) })
        .update({ data: { status: 'used', usedAt: now, orderNo, orderId, updatedAt: now } })
      if (!cused || !cused.stats || !cused.stats.updated) {
        // 券被抢先用掉：撤单，回滚库存
        for (const d of deducted) {
          try {
            await db
              .collection(PRODUCTS)
              .doc(d.productId)
              .update({ data: { stock: _.inc(d.qty), sold: _.inc(-d.qty) } })
          } catch (e) {
            console.error('[order] 回滚库存失败', d.productId, e.message)
          }
        }
        try {
          await db.collection(ORDERS).doc(orderId).remove()
        } catch (e) {
          console.error('[order] 撤销订单失败', e.message)
        }
        return fail('这张券刚好被使用了，请重新选择')
      }
    } catch (e) {
      console.warn('[order] 券核销失败', e.message)
    }
  }

  // order_items 明细表（失败了不影响主单，详情页会退回 orders.items 快照）
  for (const it of items) {
    try {
      await db.collection(ORDER_ITEMS).add({
        data: {
          orderId,
          orderNo,
          openid,
          productId: it.productId,
          specName: it.specName,
          price: it.price,
          qty: it.qty,
          name: it.name,
          image: it.image,
          createdAt: now
        }
      })
    } catch (e) {
      console.warn('[order] 写 order_items 失败', e.message)
    }
  }

  // 已下单的购物车条目顺手清掉
  for (const it of items) {
    try {
      await db
        .collection(CARTS)
        .where({ openid, productId: it.productId, specName: it.specName })
        .remove()
    } catch (e) {
      console.warn('[order] 清理购物车失败', e.message)
    }
  }

  return ok(
    decorate(Object.assign({ _id: orderId }, doc))
  )
}

// C. 列表 / 详情
async function listOrders(openid, event) {
  const status = String(event.status || 'all')
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))

  const where = { openid }
  // 预约产生的账单只在「我的预约」里看，不进「我的订单」
  where.orderType = _.neq('booking')
  if (status === 'aftersale') where.status = _.in(['REFUNDING', 'REFUNDED'])
  else if (status !== 'all') where.status = status

  const res = await db
    .collection(ORDERS)
    .where(where)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * size)
    .limit(size)
    .get()

  const list = (res.data || []).map(decorate)
  return ok({ list, page, status, hasMore: list.length >= size })
}

async function detailOrder(openid, event) {
  const order = await findOrder(openid, event)
  if (!order) return fail('订单不存在')

  // 明细以 order_items 为准，缺失时退回 orders.items 快照
  if (!order.items || !order.items.length) {
    try {
      const res = await db.collection(ORDER_ITEMS).where({ orderId: order._id }).limit(100).get()
      order.items = (res.data || []).map((it) => ({
        productId: it.productId,
        specName: it.specName,
        price: it.price,
        qty: it.qty,
        name: it.name,
        image: it.image
      }))
    } catch (e) {
      order.items = []
    }
  }
  return ok(decorate(order))
}

// D. 取消 / 确认收货 / 售后
// 预约订单取消时，把预约单置为已取消并把名额还回档期
async function releaseBooking(order) {
  if (!order || order.orderType !== 'booking' || !order.bookingId) return
  try {
    const res = await db.collection('bookings').doc(order.bookingId).get()
    const b = res && res.data
    if (!b || b.status !== 'PENDING') return
    const now = Date.now()
    await db
      .collection('bookings')
      .doc(order.bookingId)
      .update({ data: { status: 'CANCELLED', cancelledAt: now, updatedAt: now } })

    // 名额还回对应时段
    const sres = await db.collection('exp_sessions').where({ date: b.date }).limit(1).get()
    const session = (sres.data || [])[0]
    if (!session || !session.slots) return
    let idx = -1
    for (let i = 0; i < session.slots.length; i++) {
      if (session.slots[i].time === b.slotTime) idx = i
    }
    if (idx < 0) return
    const path = 'slots.' + idx + '.booked'
    await db
      .collection('exp_sessions')
      .where({ date: b.date, [path]: _.gte(b.people) })
      .update({ data: { [path]: _.inc(-b.people), updatedAt: now } })
  } catch (e) {
    console.warn('[order] 释放预约失败', e && e.message)
  }
}

// 认养订单取消/关闭时释放茶树占位，别人才能再认养
async function releaseAdoption(order) {
  if (!order || order.orderType !== 'adopt') return
  try {
    const res = await db.collection('adoptions').where({ orderId: order._id }).limit(1).get()
    const a = (res.data || [])[0]
    if (!a || a.status !== 'PENDING') return
    await db
      .collection('adoptions')
      .doc(a._id)
      .update({ data: { status: 'CANCELLED', updatedAt: Date.now() } })
  } catch (e) {
    // 释放失败不影响取消订单本身
  }
}

async function cancelOrder(openid, event) {
  const order = await findOrder(openid, event)
  if (!order) return fail('订单不存在')
  if (order.status !== 'PENDING') {
    return fail(`「${STATUS_TEXT[order.status] || order.status}」的订单不能取消`)
  }
  const now = Date.now()
  await db
    .collection(ORDERS)
    .doc(order._id)
    .update({ data: { status: 'CLOSED', payStatus: 'closed', closedAt: now, updatedAt: now } })
  await restoreStock(order.items)
  await releaseAdoption(order)
  await releaseBooking(order)
  return ok(decorate(Object.assign({}, order, { status: 'CLOSED', payStatus: 'closed', closedAt: now })))
}

async function confirmOrder(openid, event) {
  const order = await findOrder(openid, event)
  if (!order) return fail('订单不存在')
  if (order.status !== 'SHIPPED') return fail('只有待收货的订单可以确认收货')
  const now = Date.now()
  await db
    .collection(ORDERS)
    .doc(order._id)
    .update({ data: { status: 'DONE', doneAt: now, updatedAt: now } })
  return ok(decorate(Object.assign({}, order, { status: 'DONE', doneAt: now })))
}

async function refundOrder(openid, event) {
  const order = await findOrder(openid, event)
  if (!order) return fail('订单不存在')
  if (['PAID', 'SHIPPED', 'DONE'].indexOf(order.status) < 0) {
    return fail('当前状态不支持申请售后')
  }
  if (order.status === 'REFUNDING') return fail('售后已提交，请等待处理')

  const now = Date.now()
  const reason = String(event.reason || '七天无理由').slice(0, 100)
  const amount = round2(order.payAmount)
  try {
    await db.collection(REFUNDS).add({
      data: {
        orderId: order._id,
        orderNo: order.orderNo,
        openid,
        amount,
        reason,
        status: 'pending',
        createdAt: now,
        updatedAt: now
      }
    })
  } catch (e) {
    console.error('[order] 写 refunds 失败', e.message)
  }
  await db
    .collection(ORDERS)
    .doc(order._id)
    .update({ data: { status: 'REFUNDING', refundAt: now, refundAmount: amount, updatedAt: now } })
  return ok(decorate(Object.assign({}, order, { status: 'REFUNDING', refundAmount: amount })))
}

// E. 提醒客服收款
// ---------------------------------------------------------------------------
// 线下收款模式：用户下单后订单停在 PENDING / unpaid，文案是「待客服确认收款」。
// requestPay 只做一件事 —— 给订单打一个 payRequestedAt 时间戳，让客服知道客人
// 已经想付款了；它不改金额、不改状态，用户侧不存在「自己标成已付款」的路径。
// 「已付款」只能由 admin 云函数 confirmReceipt 在真实收到钱后确认。
//
// 将来接入真实微信支付时，也保持同一约束：
//   cloud.cloudPay.unifiedOrder({ outTradeNo: order.orderNo, totalFee: … })
//   → 支付回调云函数校验 resultCode 后再推进到 PAID，以 transactionId 唯一做幂等。
//   用户端只拿 payParams 去 wx.requestPayment，永远不能直接改订单状态。
// ---------------------------------------------------------------------------
async function requestPay(openid, event) {
  const order = await findOrder(openid, event)
  if (!order) return fail('订单不存在')
  if (order.status !== 'PENDING') {
    return fail(`订单「${STATUS_TEXT[order.status] || order.status}」，无需再提醒客服`)
  }

  const now = Date.now()
  try {
    await db
      .collection(ORDERS)
      .doc(order._id)
      .update({ data: { payRequestedAt: now, updatedAt: now } })
  } catch (e) {
    console.error('[order] 写 payRequestedAt 失败', e.message)
    return fail('提醒失败，请稍后重试')
  }

  return ok({
    orderNo: order.orderNo,
    payRequestedAt: now,
    kefuWechat: '',
    tip: '请联系客服确认收款'
  })
}


// 订单角标：一次调用返回四个页签的数量（并行计数）
async function orderCounts(openid) {
  const base = { openid, orderType: _.neq('booking') }
  const safe = (p) => p.count().then((r) => Number(r && r.total) || 0).catch(() => 0)
  const [pending, paid, shipped, aftersale] = await Promise.all([
    safe(db.collection(ORDERS).where(Object.assign({}, base, { status: 'PENDING' }))),
    safe(db.collection(ORDERS).where(Object.assign({}, base, { status: 'PAID' }))),
    safe(db.collection(ORDERS).where(Object.assign({}, base, { status: 'SHIPPED' }))),
    safe(db.collection(ORDERS).where(Object.assign({}, base, { status: _.in(['REFUNDING', 'REFUNDED']) })))
  ])
  return ok({ PENDING: pending, PAID: paid, SHIPPED: shipped, aftersale })
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return fail('无法获取用户身份，请重新进入小程序')

  const action = event.action || 'cartList'

  try {
    if (action === 'cartAdd') return await cartAdd(OPENID, event)
    if (action === 'cartList') return await cartList(OPENID)
    if (action === 'cartUpdate') return await cartUpdate(OPENID, event)
    if (action === 'cartRemove') return await cartRemove(OPENID, event)

    if (action === 'create') return await createOrder(OPENID, event)
    if (action === 'list') return await listOrders(OPENID, event)
    if (action === 'counts') return await orderCounts(OPENID)
    if (action === 'detail') return await detailOrder(OPENID, event)
    if (action === 'cancel') return await cancelOrder(OPENID, event)
    if (action === 'confirm') return await confirmOrder(OPENID, event)
    if (action === 'refund') return await refundOrder(OPENID, event)
    if (action === 'requestPay') return await requestPay(OPENID, event)

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[order] error', action, err)
    // 集合未建 / 权限未配时给人话提示，不让整站崩
    const msg = String((err && err.message) || '')
    if (msg.indexOf('collection') >= 0 || msg.indexOf('not exist') >= 0) {
      return fail('数据集合未初始化，请先执行 initDB')
    }
    return fail('交易服务异常，请稍后重试')
  }
}
