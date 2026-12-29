// cloudfunctions/experience/index.js
// 体验预约域：档期 / 原子占位下单 / 我的预约 / 取消 / 核销 / 降级支付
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

const EXP = 'experiences'
const SESSION = 'exp_sessions'
const BOOKING = 'bookings'
const ORDERS = 'orders'
const TICKET = 'tickets'

const TZ = 8 * 3600 * 1000
const SLOT_TIMES = ['09:00', '13:30', '15:30']

// 预约规则：必须至少提前 24 小时。开始时间不足 24 小时的时段一律不可约。
const MIN_LEAD_HOURS = 24
const HOUR = 3600000

/** 某天某时段的开始时刻（北京时间 +08:00，返回毫秒） */
function slotStartAt(date, time) {
  return new Date(date + 'T' + time + ':00+08:00').getTime()
}
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const STATUS_TEXT = {
  PENDING: '待支付',
  PAID: '待使用',
  USED: '已完成',
  CANCELLED: '已取消',
  EXPIRED: '已过期'
}
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

// experiences 集合未就绪时的兜底（与设计稿三档一致，价格只从服务端取）
const PACK_FALLBACK = {
  'exp-fresh': {
    _id: 'exp-fresh',
    name: '品鲜体验包',
    price: 68,
    duration: '约 40 分钟',
    stockPerSession: 20,
    includes: 'DIY 雪糕炒茶 · 含 2 球定制茶雪糕'
  },
  'exp-deep': {
    _id: 'exp-deep',
    name: '深度体验包',
    price: 198,
    duration: '约 2.5 小时',
    stockPerSession: 12,
    includes: '茶园采摘 + 制茶全流程 · 带走 100g 自制茶叶'
  },
  'exp-full': {
    _id: 'exp-full',
    name: '全景畅享包',
    price: 328,
    duration: '全天含午休',
    stockPerSession: 8,
    includes: '采摘制茶 + 雪糕炒茶 + 茶点品鉴 · 带走 200g 与定制茶具'
  }
}

// ---------- 日期工具（统一按 UTC+8 算，避免云函数时区漂移）----------
function isoOf(ts) {
  return new Date(ts + TZ).toISOString().slice(0, 10)
}
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

function makeOrderNo() {
  const t = new Date(Date.now() + 8 * 3600 * 1000)
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`
  return 'JQ' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

function todayStr() {
  return isoOf(Date.now())
}
function dateStr(offset) {
  return isoOf(Date.now() + offset * 86400000)
}
function weekOf(date) {
  return WEEK_CN[new Date(date + 'T00:00:00Z').getUTCDay()]
}
function isMonday(date) {
  return new Date(date + 'T00:00:00Z').getUTCDay() === 1
}
function dateLabel(date) {
  return (
    Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日 ' + weekOf(date)
  )
}
function timeText(ts) {
  if (!ts) return ''
  const d = new Date(ts + TZ)
  const p = (n) => (n < 10 ? '0' + n : '' + n)
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}
// 当前时刻（UTC+8），加 min 分钟
function nowTime(min) {
  const d = new Date(Date.now() + TZ + (min || 0) * 60000)
  const p = (n) => (n < 10 ? '0' + n : '' + n)
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}

function hash(s) {
  let h = 7
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 100003
  return h
}

function randomCode(len) {
  let out = ''
  for (let i = 0; i < len; i++) {
    out += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length))
  }
  return out
}

function isCollectionMissing(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return /collection.*not.*exist|-502005|DATABASE_COLLECTION_NOT_EXIST/i.test(msg)
}

// ---------- 数据访问 ----------
async function getPack(expId) {
  const id = expId || 'exp-deep'
  try {
    const res = await db.collection(EXP).doc(id).get()
    if (res && res.data) {
      const p = res.data
      return {
        _id: id,
        name: p.name || (PACK_FALLBACK[id] || PACK_FALLBACK['exp-deep']).name,
        price: Number(p.price) || (PACK_FALLBACK[id] || PACK_FALLBACK['exp-deep']).price,
        duration: p.duration || '',
        stockPerSession: Number(p.stockPerSession) || 12,
        includes: p.includes || ''
      }
    }
  } catch (e) {
    // 集合未建或 doc 不存在：走兜底
  }
  return PACK_FALLBACK[id] || PACK_FALLBACK['exp-deep']
}

// 新建档期模板：booked 一律从 0 开始，真实预约数只能由下单累加，绝不编造
function defaultSlots(date, capacity) {
  const closed = isMonday(date)
  return SLOT_TIMES.map((time) => ({ time, capacity, booked: 0, closed }))
}

// 取某日档期文档；没有就按默认模板建一条
async function ensureSession(date, capacity) {
  try {
    const res = await db.collection(SESSION).where({ date }).limit(1).get()
    if (res.data && res.data.length) return res.data[0]
  } catch (e) {
    // 集合未初始化时继续尝试新增
  }
  const doc = { date, closed: isMonday(date), slots: defaultSlots(date, capacity) }
  try {
    await db.collection(SESSION).add({ data: doc })
  } catch (e) {
    // 并发下若已有同 date 文档，重新读一次
    try {
      const again = await db.collection(SESSION).where({ date }).limit(1).get()
      if (again.data && again.data.length) return again.data[0]
    } catch (e2) {
      console.warn('[experience] ensureSession read failed', e2)
    }
  }
  return doc
}

function decorate(b) {
  if (!b) return b
  const pack = PACK_FALLBACK[b.expId] || PACK_FALLBACK['exp-deep']
  const today = todayStr()
  // 状态细分：待支付 → 等待客服确认 → 待使用 → 已完成 / 已取消
  // 只有管理员确认收款（写入 confirmBy）之后才算「待使用」，才发核销码
  const payRequested = !!(b.payRequestedAt || b.claimedPaid)
  const confirmed = !!b.confirmBy
  let statusText = STATUS_TEXT[b.status] || b.status || ''
  if (b.status === 'PENDING') statusText = payRequested ? '等待客服确认' : '待支付'
  if (b.status === 'PAID') statusText = confirmed ? '待使用' : '等待客服确认'

  // 核销码只在「真正确认收款」后才展示
  const showCode = b.status === 'USED' || (b.status === 'PAID' && confirmed)

  return Object.assign({}, b, {
    expName: b.expName || pack.name,
    dateLabel: b.date ? dateLabel(b.date) : '',
    statusText,
    payRequested,
    confirmed,
    showCode,
    canCancel: (b.status === 'PENDING' || b.status === 'PAID') && b.date >= today,
    canPay: b.status === 'PENDING'
  })
}

async function uniqueBookingNo(date) {
  const base = 'JQ-B' + date.replace(/-/g, '')
  for (let i = 0; i < 5; i++) {
    const no = base + String(Math.floor(1000 + Math.random() * 9000))
    try {
      const res = await db.collection(BOOKING).where({ bookingNo: no }).limit(1).get()
      if (!res.data || !res.data.length) return no
    } catch (e) {
      return no
    }
  }
  return base + String(Math.floor(1000 + Math.random() * 9000))
}

async function uniqueTicketCode() {
  for (let i = 0; i < 5; i++) {
    const code = randomCode(8)
    try {
      const res = await db.collection(BOOKING).where({ ticketCode: code }).limit(1).get()
      if (!res.data || !res.data.length) return code
    } catch (e) {
      return code
    }
  }
  return randomCode(8)
}

// ---------- action: sessions ----------
function buildDay(date, doc, pack) {
  // 没有档期文档 = 这天还没排期，不给任何「余位」数字，前端显示「未排期」
  if (!doc) {
    return { date, week: weekOf(date), closed: isMonday(date), unplanned: true, slots: [] }
  }
  // 周一强制闭园，无论档期文档怎么配（业务规则）
  const closed = !!doc.closed || isMonday(date)
  const now = Date.now()
  const slots = SLOT_TIMES.map((time) => {
    const src = doc.slots ? doc.slots.filter((s) => s.time === time)[0] : null
    const capacity = (src && Number(src.capacity)) || pack.stockPerSession
    // booked 只认数据库里的真实值，取不到就是 0
    const booked = Math.max(0, Number(src && src.booked) || 0)
    const startsAt = slotStartAt(date, time)
    const past = startsAt <= now
    // 距离开始不足 24 小时 → 不可预约
    const tooLate = !past && startsAt - now < MIN_LEAD_HOURS * HOUR
    const full = capacity - booked <= 0
    return {
      time,
      capacity,
      booked,
      startsAt,
      past,
      tooLate,
      full,
      left: closed || past ? 0 : Math.max(0, capacity - booked),
      bookable: !closed && !past && !tooLate && !full,
      closed
    }
  })
  return { date, week: weekOf(date), closed, unplanned: false, slots, minLeadHours: MIN_LEAD_HOURS }
}

async function listSessions(event, pack) {
  const days = Math.min(Math.max(Number(event.days) || 14, 1), 30)
  const dates = []
  for (let i = 0; i < days; i++) dates.push(dateStr(i))

  const map = {}
  try {
    const res = await db.collection(SESSION).where({ date: _.in(dates) }).limit(100).get()
    ;(res.data || []).forEach((d) => {
      map[d.date] = d
    })
  } catch (e) {
    // 集合未初始化：全部走默认模板，不报错
    console.warn('[experience] sessions fallback to template', e && e.errMsg)
  }
  return dates.map((date) => buildDay(date, map[date], pack))
}

// ---------- action: createBooking ----------
async function createBooking(event, openid, pack) {
  const date = String(event.date || '')
  const slotTime = String(event.slotTime || '')
  const people = Number(event.people)
  const contact = event.contact || {}
  const name = String(contact.name || '').trim()
  const phone = String(contact.phone || '').trim()
  const remark = String(event.remark || '').slice(0, 200)

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !slotTime) return { ok: false, msg: '请选择日期与时段' }
  if (!Number.isInteger(people) || people < 1 || people > 10) {
    return { ok: false, msg: '人数需在 1–10 人之间' }
  }
  if (!name || name.length > 20) return { ok: false, msg: '请填写联系人姓名' }
  if (!/^1[3-9]\d{9}$/.test(phone)) return { ok: false, msg: '手机号格式不正确' }
  if (date < todayStr()) return { ok: false, msg: '该日期已过，请重新选择' }
  if (isMonday(date)) return { ok: false, msg: '周一闭园，请换一天' }

  // 硬规则：必须至少提前 24 小时预约（前端会置灰，这里再兜一次，防止绕过）
  const startsAt = slotStartAt(date, slotTime)
  if (startsAt <= Date.now()) return { ok: false, msg: '该时段已过，请换个时段或改天' }
  const leadMs = startsAt - Date.now()
  if (leadMs < MIN_LEAD_HOURS * HOUR) {
    return { ok: false, msg: '需至少提前 ' + MIN_LEAD_HOURS + ' 小时预约，请换个日期或时段' }
  }

  const doc = await ensureSession(date, pack.stockPerSession)
  const slots = doc.slots || []
  let idx = -1
  for (let i = 0; i < slots.length; i++) {
    if (slots[i].time === slotTime) idx = i
  }
  if (idx < 0) return { ok: false, msg: '该时段不可预约' }

  const capacity = Number(slots[idx].capacity) || pack.stockPerSession
  if (capacity - people < 0) return { ok: false, msg: '该时段余量不足，请换个时段' }

  // 原子占位：条件更新，updated===0 即抢空
  const path = 'slots.' + idx + '.booked'
  let upd
  try {
    upd = await db
      .collection(SESSION)
      .where({ date, [path]: _.lte(capacity - people) })
      .update({ data: { [path]: _.inc(people), updatedAt: Date.now() } })
  } catch (e) {
    console.error('[experience] occupy failed', e)
    if (isCollectionMissing(e)) return { ok: false, msg: '集合未初始化' }
    return { ok: false, msg: '占位失败，请稍后重试' }
  }
  if (!upd || !upd.stats || !upd.stats.updated) {
    return { ok: false, msg: '该时段余量不足，请换个时段' }
  }

  const baseAmount = Math.round(pack.price * people * 100) / 100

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
    if (!couponDoc) {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: '优惠券不存在，请重新选择' }
    }
    if (couponDoc.openid !== openid) {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: '这张券不属于当前账号' }
    }
    if ((couponDoc.status || 'unused') !== 'unused') {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: '这张券已经用过了' }
    }
    if (couponDoc.endAt && Number(couponDoc.endAt) < Date.now()) {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: '这张券已过期' }
    }
    const cscope = couponScope(couponDoc)
    if (cscope !== 'booking') {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: cscope === 'adopt' ? '这张券只能用于认养' : '这张券只能在商城使用' }
    }
    const minSpend = Number(couponDoc.minSpend) || 0
    if (baseAmount < minSpend) {
      await releaseSlot({ date, slotTime, people })
      return { ok: false, msg: '还差 ¥' + round2(minSpend - baseAmount).toFixed(2) + ' 才能用这张券' }
    }
    couponDiscount =
      couponDoc.type === 'discount'
        ? round2(baseAmount - round2(baseAmount * Number(couponDoc.value || 1)))
        : round2(Number(couponDoc.value) || 0)
    if (couponDiscount > baseAmount) couponDiscount = baseAmount
  }

  const amount = round2(baseAmount - couponDiscount)
  const now = Date.now()
  const booking = {
    openid,
    bookingNo: await uniqueBookingNo(date),
    expId: pack._id,
    expName: pack.name,
    date,
    slotTime,
    people,
    baseAmount,
    couponId: couponDoc ? couponId : '',
    couponName: couponDoc ? couponDoc.name || '优惠券' : '',
    couponDiscount,
    amount,
    status: 'PENDING',
    ticketCode: await uniqueTicketCode(),
    contact: { name, phone },
    remark,
    createdAt: now,
    updatedAt: now
  }

  try {
    const add = await db.collection(BOOKING).add({ data: booking })
    const bookingId = add._id

    // 预约成功 = 立刻生成一张「待支付」账单，用户能在「我的订单 → 待付款」里看到并去支付
    let orderNo = ''
    let orderId = ''
    try {
      orderNo = makeOrderNo()
      for (let i = 0; i < 4; i++) {
        const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
        if (!(dup.data || []).length) break
        orderNo = makeOrderNo()
      }
      // 账单金额与预约单一致（已扣券）
      const orderAmount = amount
      const orderDoc = {
        openid,
        orderNo,
        orderType: 'booking',
        bookingId,
        bookingNo: booking.bookingNo,
        items: [
          {
            productId: 'booking-' + booking.bookingNo,
            name: '茶园体验 · ' + pack.name,
            specName: date + ' ' + slotTime,
            price: round2(pack.price),
            qty: people,
            image: '/images/tea-field.jpg'
          }
        ],
        amount: orderAmount,
        goodsAmount: round2(pack.price * people),
        couponId: couponDoc ? couponId : '',
        couponName: couponDoc ? couponDoc.name || '优惠券' : '',
        couponDiscount,
        freight: 0,
        discount: 0,
        payAmount: orderAmount,
        rate: 1,
        levelKey: 'normal',
        levelName: '普通会员',
        status: 'PENDING',
        payStatus: 'unpaid',
        remark: '体验预约 ' + date + ' ' + slotTime + ' · ' + people + ' 人',
        createdAt: now,
        updatedAt: now
      }
      const oadd = await db.collection(ORDERS).add({ data: orderDoc })
      orderId = oadd._id
      await db
        .collection(BOOKING)
        .doc(bookingId)
        .update({ data: { orderId, orderNo, updatedAt: Date.now() } })
    } catch (e) {
      // 订单生成失败不影响预约本身，但要留痕，便于排查
      console.warn('[experience] 生成预约账单失败', e && (e.errMsg || e.message))
    }

    // 券核销：条件更新，失败也不回滚预约（金额已按券算好），但要留痕
    if (couponDoc) {
      try {
        await db
          .collection('user_coupons')
          .where({ _id: couponId, status: _.in(['unused']) })
          .update({
            data: { status: 'used', usedAt: now, usedOn: 'booking', orderNo, refId: bookingId, updatedAt: now }
          })
      } catch (e) {
        console.warn('[experience] 券核销失败', e && e.message)
      }
    }

    const data = decorate(Object.assign({ _id: bookingId }, booking, { orderId, orderNo }))
    return { ok: true, data }
  } catch (e) {
    console.error('[experience] add booking failed', e)
    // 写单失败必须回补余量
    try {
      await db
        .collection(SESSION)
        .where({ date, [path]: _.gte(people) })
        .update({ data: { [path]: _.inc(-people), updatedAt: Date.now() } })
    } catch (e2) {
      console.error('[experience] rollback failed', e2)
    }
    return { ok: false, msg: isCollectionMissing(e) ? '集合未初始化' : '下单失败，请稍后重试' }
  }
}

/** 老预约没有账单时补一张，保证「我的订单 → 待付款」里一定能看到 */
async function ensureBookingOrder(b, pack) {
  if (!b || b.orderId) return b
  const now = Date.now()
  const amount = round2(Number(b.amount) || (pack ? pack.price * (Number(b.people) || 1) : 0))
  if (amount <= 0) return b
  try {
    let orderNo = makeOrderNo()
    for (let i = 0; i < 4; i++) {
      const dup = await db.collection(ORDERS).where({ orderNo }).limit(1).get()
      if (!(dup.data || []).length) break
      orderNo = makeOrderNo()
    }
    const orderDoc = {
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
    const add = await db.collection(ORDERS).add({ data: orderDoc })
    await db
      .collection(BOOKING)
      .doc(b._id)
      .update({ data: { orderId: add._id, orderNo, updatedAt: now } })
    return Object.assign({}, b, { orderId: add._id, orderNo })
  } catch (e) {
    console.warn('[experience] 补账单失败', e && (e.errMsg || e.message))
    return b
  }
}

// ---------- action: myBookings ----------
async function myBookings(event, openid) {
  const status = event.status || 'all'
  const where = { openid }
  if (status === 'active') where.status = _.in(['PENDING', 'PAID'])
  else if (status !== 'all') where.status = status

  const res = await db
    .collection(BOOKING)
    .where(where)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .get()
  const rows = res.data || []

  // 待支付但还没有账单的老预约，这里补上，保证「我的订单 → 待付款」看得到
  const out = []
  for (const b of rows) {
    if (b.status === 'PENDING' && !b.orderId) {
      const fixed = await ensureBookingOrder(b, PACK_FALLBACK[b.expId])
      out.push(decorate(fixed))
    } else {
      out.push(decorate(b))
    }
  }
  return out
}

// ---------- action: bookingDetail ----------
async function bookingDetail(event, openid) {
  const id = String(event.id || '')
  if (!id) return { ok: false, msg: '缺少预约 ID' }
  let b
  try {
    const res = await db.collection(BOOKING).doc(id).get()
    b = res && res.data
  } catch (e) {
    return { ok: false, msg: '预约不存在' }
  }
  if (!b || b.openid !== openid) return { ok: false, msg: '预约不存在' }

  // 附带关联账单的支付状态，避免预约单与账单两套口径不一致
  let bill = null
  if (b.orderId) {
    try {
      const ores = await db.collection('orders').doc(b.orderId).get()
      const o = ores && ores.data
      if (o) {
        bill = {
          orderNo: o.orderNo || '',
          status: o.status || '',
          claimedPaid: !!o.claimedPaid,
          payRequestedAt: o.payRequestedAt || 0
        }
      }
    } catch (e) {
      bill = null
    }
  }

  // 自愈：账单已标记支付、预约单却没记 → 补写，保证两处状态一致
  if (bill && (bill.claimedPaid || bill.payRequestedAt || bill.status === 'PAID')) {
    if (!b.claimedPaid) {
      try {
        const patch = { claimedPaid: true, updatedAt: Date.now() }
        if (bill.payRequestedAt) patch.payRequestedAt = bill.payRequestedAt
        await db.collection(BOOKING).doc(b._id).update({ data: patch })
        b = Object.assign({}, b, patch)
      } catch (e) {
        // 忽略，返回时仍带上 bill
      }
    }
    // 账单已确认收款 → 预约同步为已收款（待使用）
    if (bill.status === 'PAID' && b.status === 'PENDING') {
      try {
        const now2 = Date.now()
        await db
          .collection(BOOKING)
          .doc(b._id)
          .update({ data: { status: 'PAID', payStatus: 'paid', paidAt: now2, updatedAt: now2 } })
        b = Object.assign({}, b, { status: 'PAID', payStatus: 'paid', paidAt: now2 })
      } catch (e) {
        // 忽略
      }
    }
  }

  return { ok: true, data: Object.assign({}, decorate(b), { bill }) }
}

// ---------- action: cancelBooking ----------
async function releaseSlot(booking) {
  try {
    const res = await db.collection(SESSION).where({ date: booking.date }).limit(1).get()
    const doc = (res.data || [])[0]
    if (!doc || !doc.slots) return
    let idx = -1
    for (let i = 0; i < doc.slots.length; i++) {
      if (doc.slots[i].time === booking.slotTime) idx = i
    }
    if (idx < 0) return
    const path = 'slots.' + idx + '.booked'
    await db
      .collection(SESSION)
      .where({ date: booking.date, [path]: _.gte(booking.people) })
      .update({ data: { [path]: _.inc(-booking.people), updatedAt: Date.now() } })
  } catch (e) {
    console.error('[experience] release slot failed', e)
  }
}

async function cancelBooking(event, openid) {
  const id = String(event.id || '')
  if (!id) return { ok: false, msg: '缺少预约 ID' }
  let b
  try {
    const res = await db.collection(BOOKING).doc(id).get()
    b = res && res.data
  } catch (e) {
    return { ok: false, msg: '预约不存在' }
  }
  if (!b || b.openid !== openid) return { ok: false, msg: '预约不存在' }
  if (b.status === 'CANCELLED') return { ok: false, msg: '该预约已取消' }
  if (b.status === 'USED') return { ok: false, msg: '已核销的预约不能取消' }
  if (b.status !== 'PENDING' && b.status !== 'PAID') return { ok: false, msg: '当前状态不可取消' }
  if (b.date < todayStr()) return { ok: false, msg: '已过预约日期的预约不能取消' }

  const upd = await db
    .collection(BOOKING)
    .where({ _id: id, status: _.in(['PENDING', 'PAID']) })
    .update({ data: { status: 'CANCELLED', cancelledAt: Date.now(), updatedAt: Date.now() } })
  if (!upd || !upd.stats || !upd.stats.updated) {
    return { ok: false, msg: '状态已变更，请刷新后重试' }
  }

  await releaseSlot(b)
  return { ok: true, data: decorate(Object.assign({}, b, { status: 'CANCELLED' })) }
}

// ---------- action: verify ----------
async function verify(event, openid) {
  const code = String(event.code || '').replace(/\s/g, '').toUpperCase()
  if (!/^[A-Z0-9]{6,12}$/.test(code)) return { ok: false, msg: '请输入 8 位核销码' }

  const res = await db.collection(BOOKING).where({ ticketCode: code }).limit(1).get()
  const b = (res.data || [])[0]
  if (!b) return { ok: false, msg: '核销码不存在，请核对后重试' }
  if (b.status === 'USED') return { ok: false, msg: '该核销码已于 ' + timeText(b.usedAt) + ' 核销' }
  if (b.status === 'CANCELLED') return { ok: false, msg: '该预约已取消，无法核销' }
  if (b.status === 'EXPIRED') return { ok: false, msg: '该预约已过期，无法核销' }
  if (b.status === 'PENDING') return { ok: false, msg: '该预约还未支付，请先完成支付' }
  if (b.status !== 'PAID') return { ok: false, msg: '当前状态不可核销' }

  const now = Date.now()
  const upd = await db
    .collection(BOOKING)
    .where({ _id: b._id, status: 'PAID' })
    .update({ data: { status: 'USED', usedAt: now, updatedAt: now } })
  if (!upd || !upd.stats || !upd.stats.updated) {
    return { ok: false, msg: '该核销码刚刚已被核销' }
  }

  try {
    await db.collection(TICKET).add({
      data: { bookingId: b._id, code, verifiedAt: now, verifiedBy: openid }
    })
  } catch (e) {
    // 核销流水写失败不影响核销结果
    console.error('[experience] write ticket failed', e)
  }

  return {
    ok: true,
    data: decorate(Object.assign({}, b, { status: 'USED', usedAt: now, verifiedAt: now }))
  }
}

// ---------- action: requestPay（线下收款口径：不改变支付状态，只记录已提醒客服）----------
// 真实「已付款」只能由管理员在后台确认（admin.confirmReceipt），用户端没有任何自助变已付的路径。
async function requestPay(event, openid) {
  const id = String(event.id || '')
  if (!id) return { ok: false, msg: '缺少预约 ID' }
  let b
  try {
    const res = await db.collection(BOOKING).doc(id).get()
    b = res && res.data
  } catch (e) {
    return { ok: false, msg: '预约不存在' }
  }
  if (!b || b.openid !== openid) return { ok: false, msg: '预约不存在' }
  if (b.status !== 'PENDING') return { ok: false, msg: '该预约当前不需要确认收款' }

  const now = Date.now()
  await db.collection(BOOKING).doc(id).update({ data: { payRequestedAt: now, updatedAt: now } })
  return {
    ok: true,
    data: {
      id,
      payRequestedAt: now,
      kefuWechat: '',
      tip: '已提醒客服，确认收款后为你锁定名额'
    }
  }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return { ok: false, msg: '无法获取用户身份' }

  const action = (event && event.action) || 'sessions'
  try {
    if (action === 'sessions') {
      const pack = await getPack(event.expId)
      return { ok: true, data: await listSessions(event, pack) }
    }
    if (action === 'createBooking') {
      const pack = await getPack(event.expId)
      return await createBooking(event, OPENID, pack)
    }
    if (action === 'myBookings') return { ok: true, data: await myBookings(event, OPENID) }
    if (action === 'bookingDetail') return await bookingDetail(event, OPENID)
    if (action === 'cancelBooking') return await cancelBooking(event, OPENID)
    if (action === 'verify') return await verify(event, OPENID)
    if (action === 'requestPay') return await requestPay(event, OPENID)
    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[experience] error', err)
    if (isCollectionMissing(err)) return { ok: false, msg: '集合未初始化' }
    return { ok: false, msg: '体验预约服务异常，请稍后重试' }
  }
}
