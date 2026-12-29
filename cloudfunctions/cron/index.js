// cloudfunctions/cron/index.js
// 定时任务（config.json 里每分钟触发一次）：
//   1. 关闭超过 15 分钟未支付的订单，回补 products.stock / sold
//   2. user_coupons 里已过期未使用的券置 expired
//   3. 超过 30 分钟未支付的预约置 CANCELLED 并回补档期余量
//   4. 汇总当日经营数据写入 configs 的 dailyReport
//
// 设计要点：
//   - 四步互相独立，每步各自 try/catch，一步炸了不拖累其余三步
//   - 返回每步的处理条数，上线清单里「手动调一次看四步是否都返回条数」据此验收
//   - 每轮最多处理 MAX_BATCH 条，避免单次执行超时
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const ORDERS = 'orders'
const PRODUCTS = 'products'
const USER_COUPONS = 'user_coupons'
const BOOKINGS = 'bookings'
const SESSIONS = 'exp_sessions'
const CONFIGS = 'configs'
const USERS = 'users'
const VIP_CARDS = 'vip_cards'

const TZ = 8 * 3600 * 1000
const DAY = 86400000
const ORDER_TTL = 15 * 60 * 1000 // 未支付订单存活 15 分钟
const BOOKING_TTL = 30 * 60 * 1000 // 未支付预约存活 30 分钟
const MAX_BATCH = 100 // 每轮每步最多处理条数
const MAX_ROUNDS = 3 // 最多滚动几轮

const PAID_STATUS = ['PAID', 'SHIPPED', 'DONE']

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const toNum = (v, d) => {
  const n = Number(v)
  return isFinite(n) ? n : d === undefined ? 0 : d
}
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)

function isoDay(ts) {
  const d = new Date((Number(ts) || Date.now()) + TZ)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
function dayStartTs(offset) {
  const d = new Date(Date.now() + TZ + (offset || 0) * DAY)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - TZ
}
function humanize(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  if (/collection.*not.*exist|-502005|DATABASE_COLLECTION_NOT_EXIST/i.test(msg)) return '集合未初始化'
  if (/timeout|ETIMEDOUT/i.test(msg)) return '数据库响应超时'
  return msg.slice(0, 120) || '未知错误'
}

// 回补商品库存与销量（退款 / 关单后商品重新可售）
async function restoreStock(items, now) {
  let restored = 0
  const list = Array.isArray(items) ? items : []
  for (const it of list) {
    if (!it || !it.productId) continue
    const qty = toNum(it.qty)
    if (qty <= 0) continue
    try {
      await db
        .collection(PRODUCTS)
        .doc(it.productId)
        .update({ data: { stock: _.inc(qty), sold: _.inc(-qty), updatedAt: now } })
      restored++
    } catch (e) {
      // 商品被删 / products 未建：跳过这一条，不影响其余
      console.warn('[cron] 回补库存失败', it.productId, e && (e.errMsg || e.message))
    }
  }
  return restored
}

// ---------- 步骤 1：关闭超时未支付订单 ----------
async function closeExpiredOrders(now) {
  const result = { scanned: 0, closed: 0, restored: 0 }
  const deadline = now - ORDER_TTL

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let rows = []
    try {
      const res = await db
        .collection(ORDERS)
        .where({ status: 'PENDING', createdAt: _.lt(deadline) })
        .limit(MAX_BATCH)
        .get()
      rows = res.data || []
    } catch (e) {
      result.error = humanize(e)
      break
    }
    if (!rows.length) break
    result.scanned += rows.length

    for (const order of rows) {
      try {
        // 条件更新：与用户「手动支付/取消」并发时只有一方成功
        const upd = await db
          .collection(ORDERS)
          .where({ _id: order._id, status: 'PENDING' })
          .update({
            data: {
              status: 'CLOSED',
              payStatus: 'closed',
              closedAt: now,
              closeReason: '超时未支付',
              updatedAt: now
            }
          })
        if (!upd || !upd.stats || !upd.stats.updated) continue
        result.closed++
        result.restored += await restoreStock(order.items, now)
      } catch (e) {
        console.warn('[cron] 关单失败', order.orderNo, e && (e.errMsg || e.message))
      }
    }
    if (rows.length < MAX_BATCH) break
  }
  return result
}

// ---------- 步骤 2：过期优惠券置 expired ----------
async function expireCoupons(now) {
  const result = { expired: 0 }
  try {
    const res = await db
      .collection(USER_COUPONS)
      .where({ status: 'unused', endAt: _.lt(now) })
      .update({ data: { status: 'expired', expiredAt: now, updatedAt: now } })
    result.expired = (res && res.stats && res.stats.updated) || 0
  } catch (e) {
    result.error = humanize(e)
  }
  return result
}

// 回补档期余量：只减到 0 为止，防负数
async function releaseSlot(booking, now) {
  try {
    const res = await db.collection(SESSIONS).where({ date: booking.date }).limit(1).get()
    const doc = (res.data || [])[0]
    if (!doc || !Array.isArray(doc.slots)) return false

    let idx = -1
    for (let i = 0; i < doc.slots.length; i++) {
      if (doc.slots[i] && doc.slots[i].time === booking.slotTime) idx = i
    }
    if (idx < 0) return false

    const people = Math.max(1, toNum(booking.people, 1))
    const path = 'slots.' + idx + '.booked'
    const upd = await db
      .collection(SESSIONS)
      .where({ date: booking.date, [path]: _.gte(people) })
      .update({ data: { [path]: _.inc(-people), updatedAt: now } })
    return !!(upd && upd.stats && upd.stats.updated)
  } catch (e) {
    console.warn('[cron] 回补档期余量失败', booking.date, e && (e.errMsg || e.message))
    return false
  }
}

// ---------- 步骤 2.5：会员生日券（每年 1 张 100 元商品券） ----------
async function issueBirthdayCoupons(now) {
  const result = { scanned: 0, issued: 0 }
  const d = new Date(now + TZ)
  const year = d.getUTCFullYear()
  const md = pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
  let cards = []
  try {
    const res = await db.collection(VIP_CARDS).where({ birthdayMd: md }).limit(MAX_BATCH).get()
    cards = res.data || []
  } catch (e) {
    result.error = humanize(e)
    return result
  }
  result.scanned = cards.length
  for (const c of cards) {
    if (Number(c.endAt) < now) continue // 会员卡过期不发
    try {
      const dup = await db
        .collection(USER_COUPONS)
        .where({ openid: c.openid, source: 'birthday', birthdayYear: year })
        .limit(1)
        .get()
      if (dup.data && dup.data.length) continue
      await db.collection(USER_COUPONS).add({
        data: {
          openid: c.openid,
          couponId: 'birthday-' + year,
          name: '生日礼券 · 100 元代金券',
          type: 'amount',
          value: 100,
          minSpend: 0,
          scope: 'mall',
          status: 'unused',
          source: 'birthday',
          birthdayYear: year,
          startAt: now,
          endAt: now + 30 * DAY,
          createdAt: now,
          updatedAt: now
        }
      })
      result.issued++
    } catch (e) {
      console.warn('[cron] 生日券发放失败', c.openid, e && (e.errMsg || e.message))
    }
  }
  return result
}

// ---------- 步骤 3：取消超时未支付预约 ----------
async function cancelExpiredBookings(now) {
  const result = { scanned: 0, cancelled: 0, released: 0 }
  const deadline = now - BOOKING_TTL

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let rows = []
    try {
      const res = await db
        .collection(BOOKINGS)
        .where({ status: 'PENDING', createdAt: _.lt(deadline) })
        .limit(MAX_BATCH)
        .get()
      rows = res.data || []
    } catch (e) {
      result.error = humanize(e)
      break
    }
    if (!rows.length) break
    result.scanned += rows.length

    for (const booking of rows) {
      try {
        const upd = await db
          .collection(BOOKINGS)
          .where({ _id: booking._id, status: 'PENDING' })
          .update({
            data: { status: 'CANCELLED', cancelReason: '超时未支付', cancelledAt: now, updatedAt: now }
          })
        if (!upd || !upd.stats || !upd.stats.updated) continue
        result.cancelled++
        if (await releaseSlot(booking, now)) result.released++
      } catch (e) {
        console.warn('[cron] 取消预约失败', booking.bookingNo, e && (e.errMsg || e.message))
      }
    }
    if (rows.length < MAX_BATCH) break
  }
  return result
}

// ---------- 步骤 4：当日经营数据写 configs.dailyReport ----------
async function fetchTodayPaidGmv(sinceTs) {
  let total = 0
  const size = 500
  for (let round = 0; round < 4; round++) {
    const res = await db
      .collection(ORDERS)
      .where({ status: _.in(PAID_STATUS), paidAt: _.gte(sinceTs) })
      .field({ payAmount: true })
      .skip(round * size)
      .limit(size)
      .get()
    const rows = res.data || []
    for (const r of rows) total += round2(r.payAmount)
    if (rows.length < size) break
  }
  return round2(total)
}

async function countOf(coll, where) {
  try {
    const res = await db.collection(coll).where(where).count()
    return Number(res && res.total) || 0
  } catch (e) {
    return 0
  }
}

async function writeDailyReport(now) {
  const todayStart = dayStartTs(0)
  const date = isoDay(now)
  const todayWhere = { createdAt: _.gte(todayStart) }

  const [gmv, orders, bookings, newUsers] = await Promise.all([
    fetchTodayPaidGmv(todayStart).catch(() => 0),
    countOf(ORDERS, todayWhere),
    countOf(BOOKINGS, todayWhere),
    countOf(USERS, todayWhere)
  ])

  const data = { date, gmv: round2(gmv), orders, bookings, newUsers, generatedAt: now }
  try {
    // doc(id).set 即 upsert：同一天反复跑只留最新一份
    await db.collection(CONFIGS).doc('dailyReport').set({ data })
  } catch (e) {
    // set 不可用时退回 add（configs 集合可能刚建、或权限只给 add）
    try {
      await db.collection(CONFIGS).add({ data })
    } catch (e2) {
      return { error: humanize(e2), date }
    }
  }
  return data
}

// ---------------------------------------------------------------- 入口

/**
 * 把事情「全部归零」的一次性清理。
 * 云函数只有 3 秒，所以按步骤分批推进：每轮在时间预算内做几步，
 * 进度写在 configs/purgeState，跑完标记 done，之后不再执行。
 */
const RESET_STEPS = [
  { key: 'orders', coll: 'orders' },
  { key: 'order_items', coll: 'order_items' },
  { key: 'payments', coll: 'payments' },
  { key: 'refunds', coll: 'refunds' },
  { key: 'bookings', coll: 'bookings' },
  { key: 'adoptions', coll: 'adoptions' },
  { key: 'points_log', coll: 'points_log' },
  { key: 'user_coupons', coll: 'user_coupons' },
  { key: 'signins', coll: 'signins' },
  { key: 'invites', coll: 'invites' },
  { key: 'likes', coll: 'likes' },
  { key: 'comments', coll: 'comments' }
]

async function purgeStep(state) {
  if (state.done) return { skipped: true }

  const t0 = Date.now()
  const log = state.log || {}
  let i = Number(state.step) || 0

  // 时间预算：留 1 秒给写标记
  while (i < RESET_STEPS.length && Date.now() - t0 < 1800) {
    const item = RESET_STEPS[i]
    try {
      const r = await db.collection(item.coll).where({ _id: _.exists(true) }).remove()
      log[item.key] = (r && r.stats && r.stats.removed) || 0
    } catch (e) {
      log[item.key] = 'err'
    }
    i += 1
  }

  // 集合清完后做「归零」：用户资产、茶树人数、券已领数、档期占位
  if (i >= RESET_STEPS.length) {
    try {
      await db
        .collection('users')
        .where({ _id: _.exists(true) })
        .update({
          data: {
            points: 0,
            totalSpent: 0,
            growth: 0,
            levelKey: 'normal',
            signInDate: '',
            signInStreak: 0,
            invitedCount: 0,
            inviteBy: ''
          }
        })
      log.users = 'reset'
    } catch (e) {
      log.users = 'err'
    }

    try {
      await db.collection('trees').where({ _id: _.exists(true) }).update({ data: { ownerCount: 0 } })
      log.trees = 'reset'
    } catch (e) {
      log.trees = 'err'
    }

    try {
      await db.collection('coupons').where({ _id: _.exists(true) }).update({ data: { taken: 0 } })
      log.coupons = 'reset'
    } catch (e) {
      log.coupons = 'err'
    }

    // 档期里的已订数归零（档期本身保留）
    try {
      const sess = await db.collection('exp_sessions').limit(50).get()
      for (const d of sess.data || []) {
        const slots = (d.slots || []).map((x) => Object.assign({}, x, { booked: 0 }))
        await db.collection('exp_sessions').doc(d._id).update({ data: { slots } })
      }
      log.sessions = 'reset'
    } catch (e) {
      log.sessions = 'err'
    }
    i = RESET_STEPS.length + 1
  }

  const next = {
    step: i,
    done: i > RESET_STEPS.length,
    log,
    at: Date.now()
  }
  try {
    await db.collection('configs').doc('purgeState').set({ data: next })
  } catch (e) {
    // 标记写失败也没关系，下一轮会继续
  }
  return next
}

exports.main = async () => {
  const now = Date.now()

  // 第 -1 步：一次性归零清理（分批推进，跑完自动停）
  let purged = null
  try {
    let state = { step: 0, done: false, log: {} }
    try {
      const flag = await db.collection('configs').doc('purgeState').get()
      if (flag && flag.data) state = flag.data
    } catch (e) {
      // 还没开始过
    }
    purged = await purgeStep(state)
  } catch (e) {
    purged = { err: String((e && e.message) || '').slice(0, 80) }
  }

  const data = {
    at: now,
    purged,
    bootstrap: {},
    orders: { scanned: 0, closed: 0, restored: 0 },
    coupons: { expired: 0 },
    birthday: { scanned: 0, issued: 0 },
    bookings: { scanned: 0, cancelled: 0, released: 0 },
    report: {}
  }

  // 第 0 步：数据库自举 —— 集合缺失就分批调用 initDB 补齐。
  // 本函数同样受 3 秒超时约束，所以最多推进 3 批（24 个集合），剩下的下一分钟继续。
  try {
    const probe = await db.collection('products').count()
    data.bootstrap = { ready: true, products: probe.total }
  } catch (e) {
    const done = []
    let step = 0
    const t0 = Date.now()
    while (step !== null && step <= 12 && Date.now() - t0 < 2000) {
      try {
        const r = await cloud.callFunction({ name: 'initDB', data: { confirm: 'yes', step } })
        const rr = (r && r.result) || {}
        done.push({ step, ok: !!rr.ok, msg: rr.msg || '' })
        if (!rr.data || rr.data.next === null || rr.data.next === undefined) {
          data.bootstrap = { ready: !!rr.ok, steps: done }
          break
        }
        step = rr.data.next
      } catch (e2) {
        done.push({ step, ok: false, err: humanize(e2) })
        break
      }
    }
    if (!data.bootstrap.ready) data.bootstrap = { ready: false, steps: done }
  }

  // 第 0.5 步：滚动补排期 —— 未来 7 天缺哪天就补哪天（已存在的日期一律不动）
  try {
    const r = await cloud.callFunction({ name: 'initDB', data: { action: 'seedSessions' } })
    const rr = (r && r.result) || {}
    data.sessions = rr.data || { err: rr.msg || '' }
  } catch (e) {
    data.sessions = { err: humanize(e) }
  }

  // 四步各自 try/catch，任何一步失败都只影响自己
  try {
    data.orders = await closeExpiredOrders(now)
  } catch (e) {
    data.orders = { scanned: 0, closed: 0, restored: 0, error: humanize(e) }
  }

  try {
    data.coupons = await expireCoupons(now)
  } catch (e) {
    data.coupons = { expired: 0, error: humanize(e) }
  }

  try {
    data.birthday = await issueBirthdayCoupons(now)
  } catch (e) {
    data.birthday = { scanned: 0, issued: 0, error: humanize(e) }
  }

  try {
    data.bookings = await cancelExpiredBookings(now)
  } catch (e) {
    data.bookings = { scanned: 0, cancelled: 0, released: 0, error: humanize(e) }
  }

  try {
    data.report = await writeDailyReport(now)
  } catch (e) {
    data.report = { error: humanize(e) }
  }

  console.log('[cron] tick', JSON.stringify(data))
  return { ok: true, data }
}
