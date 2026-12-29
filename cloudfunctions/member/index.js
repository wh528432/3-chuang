// cloudfunctions/member/index.js
// 会员权益域：积分（签到 / 流水 / 商城 / 兑换）、优惠券（可领 / 领取 / 我的）、邀请裂变
//
// 约定（docs/开发约定.md）：
//   - 统一返回 { ok:true, data } / { ok:false, msg }，不 throw
//   - 身份只认 cloud.getWXContext().OPENID，不信任前端传 openid
//   - 积分扣减一律条件更新（where points >= price），防负数、防并发超扣
//   - 不落库真实手机号 / 隐私字段
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const USERS = 'users'
const POINTS_LOG = 'points_log'
const COUPONS = 'coupons'
const USER_COUPONS = 'user_coupons'
const VIP_CARDS = 'vip_cards'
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

const REDEEM_ORDERS = 'redeem_orders'
const CONFIGS = 'configs'

const SIGNIN_BASE = 10 // 每日签到
const SIGNIN_WEEK_BONUS = 20 // 连续每满 7 天再加
const INVITE_POINTS = 100 // 邀请双方各得
const EXPERIENCE_DEDUCT = 68 // 体验券预约抵扣（限 1 人）
const LOG_PAGE = 20


// 积分页一次拿齐：签到信息 + 商城列表（并行），减少并发调用导致的超时
async function pointsHome(openid) {
  const [si, m] = await Promise.all([
    signinInfo(openid).catch(() => null),
    mallList().catch(() => null)
  ])
  return ok({
    signin: si && si.data ? si.data : null,
    mall: m && m.data ? m.data : null
  })
}

// 积分商城内置默认（与策划书 / initDB 的 pointsMall 一致）
const DEFAULT_MALL = [
  {
    itemId: 'pm-trial',
    name: '冷泡试用装 3 袋',
    price: 100,
    image: '/images/p-giftbox.jpg',
    type: 'goods',
    stock: 240,
    flag: '茶品'
  },
  {
    itemId: 'pm-tour',
    name: '茶园半日游体验券',
    price: 800,
    image: '/images/tea-field.jpg',
    type: 'experience',
    stock: 36,
    flag: '体验'
  },
  {
    itemId: 'pm-bag',
    name: '茶山纹样帆布袋',
    price: 600,
    image: '/images/p-teaset.jpg',
    type: 'goods',
    stock: 58,
    flag: '文创'
  },
  {
    itemId: 'pm-class',
    name: '线上茶艺课 · 1 对 4',
    price: 400,
    image: '/images/p-teacup.jpg',
    type: 'experience',
    stock: 20,
    flag: '体验'
  },
  {
    itemId: 'pm-cp30',
    name: '满 199 减 30 券',
    price: 300,
    image: '/images/p-midautumn.jpg',
    type: 'coupon',
    stock: 999,
    flag: '优惠券',
    coupon: { type: 'amount', value: 30, minSpend: 199, validDays: 60 }
  },
  {
    itemId: 'pm-adopt',
    name: '认养抵扣 100 元',
    price: 1000,
    image: '/images/field-worker.jpg',
    type: 'coupon',
    stock: 12,
    flag: '体验',
    coupon: { type: 'amount', value: 100, minSpend: 0, validDays: 90 }
  }
]

const CAT_BY_FLAG = { 茶品: 'tea', 文创: 'culture', 体验: 'exp', 优惠券: 'coupon' }
const MAX_MONTH_DAYS = 335 // 积分有效期 12 个月，剩 1 个月内视为「即将过期」

const ok = (data) => ({ ok: true, data })
const fail = (msg) => ({ ok: false, msg })
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)

// ---------- 时间（统一北京时间，服务端格式化好给前端） ----------
function bj(ts) {
  return new Date(Number(ts) + 8 * 3600 * 1000)
}
function keyOf(ts) {
  const d = bj(ts)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
function dayKey(offsetDays) {
  return keyOf(Date.now() + (offsetDays || 0) * 86400000)
}
function fmtTime(ts) {
  if (!ts) return ''
  const d = bj(ts)
  return `${keyOf(ts)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}
function fmtDate(ts) {
  if (!ts) return ''
  return keyOf(ts).replace(/-/g, '.')
}

// ---------- 用户 ----------
async function getOrCreateUser(openid) {
  const res = await db.collection(USERS).where({ openid }).limit(1).get()
  if (res.data && res.data.length) return res.data[0]

  const now = Date.now()
  const doc = {
    openid,
    nickName: '',
    avatarUrl: '',
    totalSpent: 0,
    points: 0,
    growth: 0,
    levelKey: 'normal',
    inviteBy: '',
    inviteCode: '',
    invitedCount: 0,
    signInDate: '',
    signInStreak: 0,
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(USERS).add({ data: doc })
  return Object.assign({ _id: add._id }, doc)
}

// 邀请码：openid 取后 6 位大写（不足补位）
function codeOf(openid) {
  const s = String(openid || '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase()
  const tail = s.slice(-6)
  return (tail + 'JQ2026').slice(0, 6)
}

// 从 signInDate / signInStreak 反推「已签到日期集合」
function signedDateSet(user) {
  const set = {}
  const streak = Number(user.signInStreak) || 0
  const last = String(user.signInDate || '')
  if (!streak || !/^\d{4}-\d{2}-\d{2}$/.test(last)) return set
  const base = Date.parse(last + 'T00:00:00Z')
  if (isNaN(base)) return set
  for (let i = 0; i < streak && i < 400; i++) {
    const d = new Date(base - i * 86400000)
    set[`${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`] = true
  }
  return set
}

// 有效连签天数：断签（最后签到早于昨天）显示 0
function liveStreak(user) {
  const today = dayKey(0)
  const yesterday = dayKey(-1)
  if (user.signInDate === today || user.signInDate === yesterday) {
    return Number(user.signInStreak) || 0
  }
  return 0
}

// 本周（周一起）签到情况
function weekDaysOf(user) {
  const set = signedDateSet(user)
  const now = bj(Date.now())
  const dow = now.getUTCDay() // 0 = 周日
  const mondayOffset = dow === 0 ? -6 : 1 - dow
  const labels = ['一', '二', '三', '四', '五', '六', '日']
  const today = dayKey(0)
  const out = []
  for (let i = 0; i < 7; i++) {
    const date = dayKey(mondayOffset + i)
    out.push({
      d: labels[i],
      date,
      signed: !!set[date],
      today: date === today,
      future: date > today
    })
  }
  return out
}

// 近 12 个月内到期（即将过期）的积分合计
async function expiringOf(openid) {
  try {
    const cut = Date.now() - MAX_MONTH_DAYS * 86400000
    const res = await db
      .collection(POINTS_LOG)
      .where({ openid, type: 'earn', createdAt: _.lt(cut) })
      .limit(100)
      .get()
    return (res.data || []).reduce((s, l) => s + (Number(l.amount) || 0), 0)
  } catch (e) {
    return 0
  }
}

// ---------- 积分流水 ----------
async function addLog(openid, type, amount, reason, refId, now) {
  await db.collection(POINTS_LOG).add({
    data: {
      openid,
      type,
      amount: Math.abs(Number(amount) || 0),
      reason: reason || '',
      refId: refId || '',
      createdAt: now || Date.now()
    }
  })
}

function logIcon(reason, type) {
  const r = String(reason || '')
  if (r.indexOf('签到') >= 0) return 'ic-calendar-outline'
  if (r.indexOf('邀请') >= 0 || r.indexOf('接受邀请') >= 0) return 'ic-users-outline'
  if (r.indexOf('兑换') >= 0) return 'ic-gift-outline'
  if (r.indexOf('订单') >= 0 || r.indexOf('消费') >= 0) return 'ic-shopping-cart-outline'
  if (r.indexOf('茶评') >= 0 || r.indexOf('晒单') >= 0) return 'ic-coffee-outline'
  if (r.indexOf('认养') >= 0 || r.indexOf('茶树') >= 0) return 'ic-plant-outline'
  return type === 'spend' ? 'ic-gift-outline' : 'ic-leaf-outline'
}

function decorateLog(l) {
  const type = l.type === 'spend' ? 'spend' : 'earn'
  const amount = Math.abs(Number(l.amount) || 0)
  return {
    _id: l._id,
    type,
    amount,
    amountText: String(amount),
    sign: type === 'earn' ? '+' : '-',
    reason: l.reason || (type === 'earn' ? '积分获得' : '积分消耗'),
    createdAt: l.createdAt || 0,
    timeText: fmtTime(l.createdAt),
    icon: logIcon(l.reason, type)
  }
}

// ---------- 积分商城 ----------
async function loadMall() {
  let items = null
  let fromConfig = false
  try {
    const res = await db.collection(CONFIGS).doc('pointsMall').get()
    if (res && res.data && Array.isArray(res.data.items) && res.data.items.length) {
      items = res.data.items
      fromConfig = true
    }
  } catch (e) {
    items = null
  }
  if (!items) items = DEFAULT_MALL.map((x) => JSON.parse(JSON.stringify(x)))
  return { items, fromConfig }
}

function decorateMall(items) {
  return items.map((it, idx) => {
    const itemId = it.itemId || it.id || 'pm-' + idx
    const price = Number(it.price) || 0
    const left = typeof it.stock === 'number' ? it.stock : 0
    return {
      id: itemId,
      itemId,
      name: it.name || '积分好礼',
      price,
      priceText: String(price),
      image: it.image || '/images/p-giftbox.jpg',
      type: it.type || 'goods',
      flag: it.flag || '茶品',
      cat: it.cat || CAT_BY_FLAG[it.flag] || 'tea',
      stock: typeof it.stock === 'number' ? it.stock : 0,
      left: Math.max(0, left),
      stockText: left > 999 ? '不限量' : left > 0 ? '余 ' + left : '已兑完',
      soldOut: left <= 0,
      coupon: it.coupon || null
    }
  })
}

// 扣库存：优先点路径 $inc（并发安全），不支持时整档回写
async function decStock(mall, idx) {
  const path = 'items.' + idx + '.stock'
  // 注意：内置默认商品不落库，只有 configs.pointsMall 存在时才真正扣库存
  try {
    await db
      .collection(CONFIGS)
      .doc('pointsMall')
      .update({ data: { [path]: _.inc(-1), updatedAt: Date.now() } })
    return
  } catch (e) {
    if (!mall.fromConfig) return
  }
  const items = mall.items.map((it, i) =>
    i === idx
      ? Object.assign({}, it, { stock: Math.max(0, (Number(it.stock) || 0) - 1) })
      : it
  )
  await db
    .collection(CONFIGS)
    .doc('pointsMall')
    .update({ data: { items, updatedAt: Date.now() } })
}

// ---------- 券面 ----------
async function ensureColl(name) {
  try {
    await db.createCollection(name)
  } catch (e) {
    // 已存在会报错，忽略
  }
}

function makeTicketNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`
  return 'TK' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

function makeRedeemNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`
  return 'EX' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

function couponFace(type, value) {
  if (type === 'discount') {
    const zhe = Math.round((Number(value) || 0) * 100) / 10
    return { faceValue: String(zhe), faceUnit: '折' }
  }
  return { faceValue: String(Math.round(Number(value) || 0)), faceUnit: '元' }
}

function condText(minSpend) {
  const m = Number(minSpend) || 0
  return m > 0 ? '满 ' + m + ' 元可用' : '无门槛'
}

function decorateCoupon(c) {
  const face = couponFace(c.type, c.value)
  const total = Number(c.total) || 0
  const taken = Number(c.taken) || 0
  const left = Math.max(0, total - taken)
  return {
    _id: c._id,
    couponId: c._id,
    name: c.name || '优惠券',
    desc: c.desc || '',
    scope: couponScope(c),
    scopeText: COUPON_SCOPE_TEXT[couponScope(c)],
    type: c.type || 'amount',
    value: Number(c.value) || 0,
    minSpend: Number(c.minSpend) || 0,
    faceValue: face.faceValue,
    faceUnit: face.faceUnit,
    condText: condText(c.minSpend),
    validText: c.endAt ? '有效期至 ' + fmtDate(c.endAt) : '长期有效',
    left,
    leftText: left > 999 ? '不限量' : '仅剩 ' + left + ' 张',
    soldOut: left <= 0
  }
}

// 兑换 / 领取后写入用户券（不落任何隐私字段）
async function grantCoupon(openid, item, now) {
  const c = item.coupon || {}
  const couponId = c.couponId || item.itemId
  const validDays = Number(c.validDays) || 60
  await db.collection(USER_COUPONS).add({
    data: {
      openid,
      couponId,
      scope: couponScope({ couponId, name: item.name }),
      name: item.name,
      type: c.type || 'amount',
      value: c.value != null ? Number(c.value) : 0,
      minSpend: Number(c.minSpend) || 0,
      status: 'unused',
      source: 'points',
      startAt: now,
      endAt: now + validDays * 86400000,
      createdAt: now,
      updatedAt: now
    }
  })
}

// 体验券：兑换后直接生成一张预约抵扣券，进「我的优惠券」，预约时抵 68 元（限 1 人）
async function grantBookingCoupon(openid, item, now) {
  await db.collection(USER_COUPONS).add({
    data: {
      openid,
      couponId: 'bk-' + (item.itemId || item.id || 'experience'),
      name: item.name || '体验券',
      type: 'amount',
      value: EXPERIENCE_DEDUCT,
      minSpend: 0,
      scope: 'booking',
      status: 'unused',
      source: 'points',
      startAt: now,
      endAt: now + 60 * 86400000,
      createdAt: now,
      updatedAt: now
    }
  })
}

// ================= 业务动作 =================

async function signinInfo(openid) {
  const user = await getOrCreateUser(openid)
  const today = dayKey(0)
  const expiring = await expiringOf(openid)
  return ok({
    signedToday: user.signInDate === today,
    streak: liveStreak(user),
    points: Number(user.points) || 0,
    weekDays: weekDaysOf(user),
    expiring
  })
}

async function signin(openid) {
  const user = await getOrCreateUser(openid)
  const today = dayKey(0)
  if (user.signInDate === today) return fail('今天已经签过了')

  const streak = user.signInDate === dayKey(-1) ? (Number(user.signInStreak) || 0) + 1 : 1
  const bonus = streak % 7 === 0 ? SIGNIN_WEEK_BONUS : 0
  const gift = SIGNIN_BASE + bonus
  const now = Date.now()

  // 条件更新：signInDate 仍为原值才写，防并发重复签到
  const upd = await db
    .collection(USERS)
    .where({ _id: user._id, signInDate: String(user.signInDate || '') })
    .update({
      data: {
        signInDate: today,
        signInStreak: streak,
        points: _.inc(gift),
        updatedAt: now
      }
    })
  if (!upd.stats || upd.stats.updated === 0) return fail('今天已经签过了')

  await addLog(openid, 'earn', gift, bonus ? '每日签到（连签 7 天加赠）' : '每日签到', today, now)
  return ok({
    gift,
    bonus,
    streak,
    points: (Number(user.points) || 0) + gift,
    signedToday: true
  })
}

async function pointsLog(openid, event) {
  const page = Math.max(1, Number(event.page) || 1)
  const type = event.type === 'earn' || event.type === 'spend' ? event.type : ''
  const where = { openid }
  if (type) where.type = type

  const res = await db
    .collection(POINTS_LOG)
    .where(where)
    .orderBy('createdAt', 'desc')
    .skip((page - 1) * LOG_PAGE)
    .limit(LOG_PAGE)
    .get()

  const list = (res.data || []).map(decorateLog)
  const user = await getOrCreateUser(openid)
  const expiring = page === 1 ? await expiringOf(openid) : 0
  return ok({
    list,
    page,
    size: LOG_PAGE,
    hasMore: list.length === LOG_PAGE,
    points: Number(user.points) || 0,
    expiring
  })
}

async function mallList() {
  const mall = await loadMall()
  return ok({ list: decorateMall(mall.items) })
}

async function redeem(openid, event) {
  const itemId = String(event.itemId || '')
  if (!itemId) return fail('缺少兑换项')

  const user = await getOrCreateUser(openid)
  const mall = await loadMall()
  const idx = mall.items.findIndex((it, i) => (it.itemId || it.id || 'pm-' + i) === itemId)
  if (idx < 0) return fail('该好礼不存在或已下架')

  const item = mall.items[idx]
  const price = Number(item.price) || 0
  if (price <= 0) return fail('该好礼积分异常')
  const left = typeof item.stock === 'number' ? item.stock : 0
  if (left <= 0) return fail('该好礼已兑完')

  const decorated = decorateMall([item])[0]

  // 券类：同款券不重复持有（先查后扣，避免扣了积分拿不到券）
  if (item.type === 'coupon') {
    const couponId = (item.coupon && item.coupon.couponId) || itemId
    const dup = await db
      .collection(USER_COUPONS)
      .where({ openid, couponId, status: 'unused' })
      .limit(1)
      .get()
    if (dup.data && dup.data.length) return fail('你已有一张同款券，用过再来兑')
  }

  // 条件更新扣积分：points >= price 才扣，stats.updated === 0 即积分不足
  const dec = await db
    .collection(USERS)
    .where({ _id: user._id, points: _.gte(price) })
    .update({ data: { points: _.inc(-price), updatedAt: Date.now() } })
  if (!dec.stats || dec.stats.updated === 0) {
    const gap = Math.max(0, price - (Number(user.points) || 0))
    return fail(gap > 0 ? '积分不足，还差 ' + gap + ' 分' : '积分不足')
  }

  const now = Date.now()
  let redeem = null
  try {
    await addLog(openid, 'spend', price, '兑换：' + decorated.name, itemId, now)
    await decStock(mall, idx)
    // 线上茶艺课单独处理：不发预约券，等客服确认后直接完成；其余体验券发预约抵扣券
    const isClass = item.type === 'experience' && (itemId === 'pm-class' || String(item.name || '').indexOf('茶艺课') >= 0)
    if (item.type === 'coupon') await grantCoupon(openid, item, now)
    if (item.type === 'experience' && !isClass) await grantBookingCoupon(openid, decorated, now)

    // 兑换记录：茶品 / 体验 / 文创 / 券 全部落一条，「我的 → 我的兑换」里能查到
    // 券和无门槛体验券是虚拟权益：兑换后直接算已完成；线上茶艺课等客服确认
    const isCoupon = item.type === 'coupon'
    const isExperience = item.type === 'experience'
    const doc = {
      openid,
      redeemNo: makeRedeemNo(),
      itemId,
      name: decorated.name,
      type: item.type || 'goods',
      flag: decorated.flag || '茶品',
      image: decorated.image || '',
      price,
      code: '',
      status: isCoupon || (isExperience && !isClass) ? 'done' : 'pending',
      needConfirm: isClass,
      remark: isExperience && !isClass ? '预约时可抵扣 ' + EXPERIENCE_DEDUCT + ' 元（限 1 人）' : '',
      source: 'points',
      createdAt: now,
      updatedAt: now
    }
    await ensureColl(REDEEM_ORDERS)
    const added = await db.collection(REDEEM_ORDERS).add({ data: doc })
    redeem = Object.assign({ id: added._id }, doc)
  } catch (e) {
    // 扣分后失败 → 原路退回，避免用户吃亏
    console.error('[member] redeem post-fail', e)
    try {
      await db
        .collection(USERS)
        .where({ _id: user._id })
        .update({ data: { points: _.inc(price), updatedAt: Date.now() } })
      await addLog(openid, 'earn', price, '兑换失败退回：' + decorated.name, itemId, Date.now())
    } catch (e2) {
      console.error('[member] redeem rollback fail', e2)
    }
    return fail('兑换没成功，积分已退回，请重试')
  }

  return ok({
    itemId,
    name: decorated.name,
    price,
    points: Math.max(0, (Number(user.points) || 0) - price),
    left: Math.max(0, left - 1),
    isCoupon: item.type === 'coupon',
    redeemNo: redeem ? redeem.redeemNo : '',
    redeemId: redeem ? redeem.id : ''
  })
}

async function myRedeems(openid, event) {
  const status = String(event.status || 'all')
  const where = { openid }
  if (status && status !== 'all') where.status = status
  let res = { data: [] }
  try {
    res = await db
      .collection(REDEEM_ORDERS)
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
    itemId: r.itemId || '',
    name: r.name || '积分好礼',
    type: r.type || 'goods',
    typeText: TYPE_TEXT[r.type] || '好礼',
    image: r.image || '',
    price: Number(r.price) || 0,
    code: r.code || '',
    status: r.status || 'pending',
    statusText: r.status === 'pending' && r.needConfirm ? '待客服确认' : STATUS_TEXT[r.status] || r.status || '',
    needConfirm: !!r.needConfirm,
    remark: r.remark || '',
    expressNo: r.expressNo || '',
    ticketId: r.ticketId || '',
    afterSaleReason: r.afterSaleReason || '',
    createdAt: r.createdAt || 0,
    shippedAt: r.shippedAt || 0,
    doneAt: r.doneAt || 0,
    afterSaleAt: r.afterSaleAt || 0
  }))
  return ok({ list, status })
}

async function couponList(openid) {
  const now = Date.now()
  const res = await db.collection(COUPONS).where({ valid: true }).limit(50).get()
  const list = (res.data || [])
    .filter((c) => (Number(c.taken) || 0) < (Number(c.total) || 0))
    .filter((c) => !c.endAt || Number(c.endAt) > now)
    .map(decorateCoupon)

  const mine = await db.collection(USER_COUPONS).where({ openid }).limit(100).get()
  const seen = {}
  const claimedIds = []
  ;(mine.data || []).forEach((u) => {
    if (u.couponId && !seen[u.couponId]) {
      seen[u.couponId] = true
      claimedIds.push(u.couponId)
    }
  })
  return ok({ list, claimedIds })
}

async function couponClaim(openid, event) {
  const couponId = String(event.couponId || '')
  if (!couponId) return fail('缺少优惠券 ID')

  // 防重复领：同一用户同一券只留一条
  const dup = await db
    .collection(USER_COUPONS)
    .where({ openid, couponId })
    .limit(1)
    .get()
  if (dup.data && dup.data.length) return fail('这张券你已经领过了')

  const got = await db.collection(COUPONS).doc(couponId).get()
  const c = got && got.data
  if (!c) return fail('这张券不存在')
  if (c.valid === false) return fail('这张券已下架')
  const now = Date.now()
  if (c.endAt && Number(c.endAt) <= now) return fail('这张券已过期')
  const taken = Number(c.taken) || 0
  const total = Number(c.total) || 0
  if (taken >= total) return fail('这张券已领完')

  // 库存 CAS：taken 仍为原值才 +1，被抢走则失败
  const upd = await db
    .collection(COUPONS)
    .where({ _id: couponId, taken })
    .update({ data: { taken: _.inc(1), updatedAt: now } })
  if (!upd.stats || upd.stats.updated === 0) return fail('这张券太抢手，刚被领完')

  try {
    await db.collection(USER_COUPONS).add({
      data: {
        openid,
        couponId,
        scope: couponScope(c),
        name: c.name || '优惠券',
        type: c.type || 'amount',
        value: Number(c.value) || 0,
        minSpend: Number(c.minSpend) || 0,
        status: 'unused',
        source: 'claim',
        startAt: Number(c.startAt) || now,
        endAt: Number(c.endAt) || 0,
        createdAt: now,
        updatedAt: now
      }
    })
  } catch (e) {
    // 写入失败把库存退回去
    try {
      await db
        .collection(COUPONS)
        .where({ _id: couponId })
        .update({ data: { taken: _.inc(-1), updatedAt: Date.now() } })
    } catch (e2) {
      console.error('[member] claim rollback fail', e2)
    }
    throw e
  }

  return ok({ couponId, name: c.name || '优惠券', left: Math.max(0, total - taken - 1) })
}

async function myCoupons(openid, event) {
  const now = Date.now()
  const res = await db
    .collection(USER_COUPONS)
    .where({ openid })
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get()

  const list = (res.data || []).map((u) => {
    const face = couponFace(u.type, u.value)
    let status = u.status || 'unused'
    // 定时任务会置 expired，这里兜一层，避免过期券还显示「去使用」
    if (status === 'unused' && u.endAt && Number(u.endAt) < now) status = 'expired'
    const STATUS_TEXT = { unused: '待使用', used: '已使用', expired: '已过期' }
    return {
      _id: u._id,
      couponId: u.couponId || '',
      name: u.name || '优惠券',
      type: u.type || 'amount',
      // 结算页要用原始面值算抵扣，这里一并返回
      value: Number(u.value) || 0,
      faceValue: face.faceValue,
      faceUnit: face.faceUnit,
      minSpend: Number(u.minSpend) || 0,
      scope: couponScope(u),
      scopeText: COUPON_SCOPE_TEXT[couponScope(u)],
      source: u.source || '',
      condText: condText(u.minSpend),
      status,
      statusText: STATUS_TEXT[status] || '待使用',
      usable: status === 'unused',
      validText: u.endAt ? '有效期至 ' + fmtDate(u.endAt) : '长期有效',
      createdAt: u.createdAt || 0
    }
  })

  const counts = { unused: 0, used: 0, expired: 0 }
  list.forEach((u) => {
    counts[u.status] = (counts[u.status] || 0) + 1
  })

  const st = event.status
  const filtered = st && st !== 'all' ? list.filter((u) => u.status === st) : list
  return ok({ list: filtered, counts, status: st || 'all' })
}

async function inviteInfo(openid) {
  // 每一步单独兜底：任何一个查询失败都不该让整个页面报「积分服务异常」
  const user = await getOrCreateUser(openid)

  let code = user.inviteCode || ''
  if (!code) {
    code = codeOf(openid)
    try {
      await db.collection(USERS).doc(user._id).update({ data: { inviteCode: code, updatedAt: Date.now() } })
    } catch (e) {
      // 写失败也先把码返回，页面不至于空白
    }
  }

  // 五个统计查询并行跑，省掉串行等待（3 秒超时下这点很关键）
  const safe = (p, fb) => p.then((r) => r).catch(() => fb)
  const [uCnt, inviterCnt, inviteeCnt, ires, logs] = await Promise.all([
    safe(db.collection(USERS).where({ inviteBy: openid }).count(), null),
    safe(db.collection('invites').where({ inviterOpenid: openid }).count(), null),
    safe(db.collection('invites').where({ inviteeOpenid: openid }).count(), null),
    safe(db.collection('invites').where({ inviterOpenid: openid }).limit(5).get(), null),
    safe(db.collection(POINTS_LOG).where({ openid }).limit(100).get(), null)
  ])

  const byQuery = (uCnt && uCnt.total) || 0
  const asInviter = (inviterCnt && inviterCnt.total) || 0
  const asInvitee = (inviteeCnt && inviteeCnt.total) || 0
  const boundCount = asInvitee
  const field = Number(user.invitedCount) || 0
  const invitedCount = Math.max(asInviter + asInvitee, byQuery, field)

  const recent = ((ires && ires.data) || []).map((x) => ({
    at: x.createdAt || 0,
    points: Number(x.points) || INVITE_POINTS
  }))

  let earnedPoints = 0
  ;((logs && logs.data) || []).forEach((l) => {
    if (l.type === 'earn' && String(l.reason || '').indexOf('邀请') >= 0) {
      earnedPoints += Number(l.amount) || 0
    }
  })
  if (!earnedPoints) earnedPoints = invitedCount * INVITE_POINTS

  return ok({
    inviteCode: code,
    invitedCount,
    earnedPoints,
    debug: { byQuery, asInviter, asInvitee, field },
    recent,
    boundCount,
    boundCode: user.inviteBy ? '已绑定' : '',
    rules: [
      { key: 'r1', t: '好友填写你的邀请码绑定成功，双方各得 100 积分' },
      { key: 'r2', t: '邀请人数不设上限，获得的积分与消费积分同权使用' },
      { key: 'r3', t: '绑定次数不限：你可以填写多个好友的邀请码，每绑一次双方各得 100 积分' }
    ]
  })
}

async function bindInvite(openid, event) {
  const raw = String(event.code || '').replace(/\s/g, '').toUpperCase()
  if (!raw) return fail('请填写邀请码')

  const user = await getOrCreateUser(openid)
  const mine = user.inviteCode || codeOf(openid)
  if (raw === mine) return fail('不能绑定自己的邀请码')

  const hit = await db.collection(USERS).where({ inviteCode: raw }).limit(1).get()
  const inviter = (hit.data && hit.data[0]) || null
  if (!inviter) return fail('邀请码不存在，请核对后重试')
  if (inviter.openid === openid) return fail('不能绑定自己的邀请码')

  // 不限次数：同一个账号可以绑定多个不同邀请人的码
  const dup = await db
    .collection('invites')
    .where({ inviterOpenid: inviter.openid, inviteeOpenid: openid })
    .count()
  if ((dup && dup.total) > 0) return fail('你已经绑定过这位好友的邀请码了')

  const now = Date.now()

  // 记录最近一次邀请人 + 追加历史数组，两者都不影响再次绑定
  try {
    await db
      .collection(USERS)
      .doc(user._id)
      .update({
        data: {
          inviteBy: inviter.openid,
          inviterOpenids: _.push([inviter.openid]),
          updatedAt: now
        }
      })
  } catch (e) {
    console.warn('[member] 写入邀请人失败', e && e.message)
  }

  try {
    await db
      .collection(USERS)
      .doc(inviter._id)
      .update({ data: { points: _.inc(INVITE_POINTS), invitedCount: _.inc(1), updatedAt: now } })
  } catch (e) {
    console.warn('[member] 给邀请人加分失败', e && e.message)
  }

  try {
    await db
      .collection(USERS)
      .doc(user._id)
      .update({ data: { points: _.inc(INVITE_POINTS), updatedAt: now } })
    await addLog(openid, 'earn', INVITE_POINTS, '接受邀请奖励', raw, now)
    await addLog(inviter.openid, 'earn', INVITE_POINTS, '邀请好友奖励', mine, now)
  } catch (e) {
    console.warn('[member] 加分流水失败', e && e.message)
  }

  // 关系记录：统计与追溯都靠它
  try {
    await db.collection('invites').add({
      data: {
        inviterOpenid: inviter.openid,
        inviteeOpenid: openid,
        code: raw,
        points: INVITE_POINTS,
        createdAt: now
      }
    })
  } catch (e) {
    console.warn('[member] 邀请关系写入失败', e && e.message)
  }

  return ok({
    points: (Number(user.points) || 0) + INVITE_POINTS,
    gift: INVITE_POINTS,
    inviterName: inviter.nickName || '茶友'
  })
}


// 「我的」页汇总：优惠券可用数 / 邀请人数 / 兑换单，并行查完一次返回
async function homeExtras(openid) {
  const safe = (p, fallback) => p.catch(() => fallback)
  const [c, i, r] = await Promise.all([
    safe(myCoupons(openid, { status: 'unused' }), null),
    safe(inviteInfo(openid), null),
    safe(myRedeems(openid, { status: 'all' }), null)
  ])
  return ok({
    couponCount: c && c.data && c.data.counts ? Number(c.data.counts.unused) || 0 : 0,
    invitedCount: i && i.data ? Number(i.data.invitedCount) || 0 : 0,
    redeems: r && r.data ? r.data.list || [] : []
  })
}


// 确认收货：待收货 → 已完成
async function redeemConfirm(openid, event) {
  const id = String(event.id || '')
  if (!id) return fail('缺少兑换单 ID')
  const now = Date.now()
  const upd = await db
    .collection(REDEEM_ORDERS)
    .where({ _id: id, openid, status: 'shipped' })
    .update({ data: { status: 'done', doneAt: now, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('当前状态不能确认收货')
  return ok({ id })
}

// 申请售后：创建一张售后工单（售后统一在「售后工单」处理），兑换单同时标记为售后中
async function redeemAfterSale(openid, event) {
  const id = String(event.id || '')
  if (!id) return fail('缺少兑换单 ID')
  let r = null
  try {
    const res = await db.collection(REDEEM_ORDERS).doc(id).get()
    r = res && res.data
  } catch (e) {
    r = null
  }
  if (!r) return fail('兑换单不存在')
  if (r.openid !== openid) return fail('无权操作该兑换单')
  if (['pending', 'shipped', 'done'].indexOf(r.status) < 0) {
    return fail(r.status === 'refunding' ? '售后已提交，请等待处理' : '当前状态不能申请售后')
  }
  const isClass = r.type === 'experience' && (r.itemId === 'pm-class' || String(r.name || '').indexOf('茶艺课') >= 0)
  if (r.type === 'coupon' || (r.type === 'experience' && !isClass)) return fail('券类兑换不支持售后，可到「我的优惠券」查看')

  const now = Date.now()
  const reason = String(event.reason || '用户申请售后').slice(0, 100)

  let ticketId = ''
  try {
    await ensureColl('tickets')
    await ensureColl('ticket_msgs')
    let ticketNo = makeTicketNo()
    for (let i = 0; i < 3; i++) {
      const dup = await db.collection('tickets').where({ ticketNo }).limit(1).get()
      if (!(dup.data || []).length) break
      ticketNo = makeTicketNo()
    }
    const first = '积分兑换售后：' + (r.name || '积分好礼') + '（' + (r.redeemNo || '') + '）\n原因：' + reason
    const add = await db.collection('tickets').add({
      data: {
        openid,
        ticketNo,
        subject: '积分兑换售后 · ' + (r.name || '积分好礼'),
        orderNo: r.redeemNo || '',
        kind: 'redeem',
        redeemId: id,
        status: 'open',
        lastText: first,
        unreadForAdmin: 1,
        unreadForUser: 0,
        createdAt: now,
        updatedAt: now
      }
    })
    ticketId = add._id
    await db.collection('ticket_msgs').add({
      data: { openid, ticketId, role: 'user', text: first, createdAt: now }
    })
  } catch (e) {
    console.error('[member] redeemAfterSale ticket fail', e)
    return fail('提交售后失败，请稍后重试')
  }

  const upd = await db
    .collection(REDEEM_ORDERS)
    .where({ _id: id, openid, status: _.in(['pending', 'shipped', 'done']) })
    .update({
      data: {
        prevStatus: r.status,
        status: 'refunding',
        afterSaleReason: reason,
        afterSaleAt: now,
        ticketId,
        updatedAt: now
      }
    })
  if (!upd || !upd.stats || !upd.stats.updated) return fail('状态已变更，请刷新后重试')
  return ok({ id, status: 'refunding', ticketId })
}

// ---------- 入口 ----------
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return fail('无法获取用户身份，请重新进入小程序')

  const action = (event && event.action) || 'signinInfo'

  try {
    if (action === 'signinInfo') return await signinInfo(OPENID)
    if (action === 'pointsHome') return await pointsHome(OPENID)
    if (action === 'signin') return await signin(OPENID)
    if (action === 'pointsLog') return await pointsLog(OPENID, event)
    if (action === 'mallList') return await mallList()
    if (action === 'redeem') return await redeem(OPENID, event)
    if (action === 'couponList') return await couponList(OPENID)
    if (action === 'couponClaim') return await couponClaim(OPENID, event)
    if (action === 'myCoupons') return await myCoupons(OPENID, event)

    if (action === 'vipInfo') {
      let card = null
      try {
        const r = await db.collection(VIP_CARDS).where({ openid: OPENID }).limit(50).get()
        ;(r.data || []).forEach((c) => {
          if (!card || (Number(c.endAt) || 0) > (Number(card.endAt) || 0)) card = c
        })
      } catch (e) {
        card = null
      }
      if (!card) return ok({ card: null })
      const endAt = Number(card.endAt) || 0
      return ok({
        card: {
          plan: card.plan === 'quarter' ? 'quarter' : 'month',
          planName: card.plan === 'quarter' ? '季卡' : '月卡',
          startAt: Number(card.startAt) || 0,
          endAt,
          endText: fmtDate(endAt),
          active: endAt > Date.now(),
          birthday: card.birthday || ''
        }
      })
    }
    if (action === 'myRedeems') return await myRedeems(OPENID, event)
    if (action === 'redeemConfirm') return await redeemConfirm(OPENID, event)
    if (action === 'redeemAfterSale') return await redeemAfterSale(OPENID, event)
    if (action === 'homeExtras') return await homeExtras(OPENID)
    if (action === 'inviteInfo') return await inviteInfo(OPENID)
    if (action === 'bindInvite') return await bindInvite(OPENID, event)

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[member] error', action, err)
    const msg = String((err && err.message) || '')
    if (
      msg.indexOf('collection') >= 0 ||
      msg.indexOf('not exist') >= 0 ||
      msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
    ) {
      return fail('数据集合未初始化，请先执行 initDB')
    }
    return fail('积分服务异常，请稍后重试')
  }
}
