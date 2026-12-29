// pages/booking/index.js
// 预约确认页：体验包 / 档期 / 时段 / 人数 / 联系人 / 金额
// 档期与余量全部来自 experience.sessions；没有档期就显示「暂未开放预约」。
const { call } = require('../../utils/cloud')

const PACKS = [
  {
    id: 'exp-fresh',
    name: '品鲜体验包',
    duration: '约 40 分钟',
    includes: 'DIY 雪糕炒茶 · 含 2 球定制茶雪糕',
    suit: '适合情侣与打卡',
    price: 68
  },
  {
    id: 'exp-deep',
    name: '深度体验包',
    duration: '约 2.5 小时',
    includes: '茶园采摘 + 制茶全流程 · 带走 100g 自制茶叶',
    suit: '亲子 · 研学',
    price: 198
  },
  {
    id: 'exp-full',
    name: '全景畅享包',
    duration: '全天含午休',
    includes: '采摘制茶 + 雪糕炒茶 + 茶点品鉴 · 带走 200g 与定制茶具',
    suit: '需提前 3 天',
    price: 328
  }
]

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const SHOW_DAYS = 7   // 日期条显示几个「可约日」
const SCAN_DAYS = 20  // 向后最多扫多少天，用来过滤掉不可约的日子

/** 这一天有没有「真能约」的时段（与体验页同一口径） */
function canBook(d) {
  if (!d || d.closed || d.unplanned) return false
  return (d.slots || []).some((x) => x.bookable)
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}
function isoOf(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
function todayIso() {
  return isoOf(new Date())
}
function weekOf(date) {
  return WEEK_CN[new Date(date + 'T00:00:00').getDay()]
}
function labelOf(date) {
  return Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日 ' + weekOf(date)
}
// 底部按钮文案用：「12 月 16 日」
function mdOf(date) {
  return Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日'
}
function money(n) {
  return String(Math.round(Number(n) * 100) / 100)
}

function decorateDay(d) {
  const slots = (d.slots || []).map((s) => {
    const left = typeof s.left === 'number' ? s.left : Number(s.capacity || 0) - Number(s.booked || 0)
    return {
      time: s.time,
      left: Math.max(0, left),
      past: !!s.past,
      tooLate: !!s.tooLate,
      bookable: !!s.bookable
    }
  })
  const leftTotal = d.closed ? 0 : slots.filter((s) => s.bookable).reduce((a, s) => a + s.left, 0)
  const allPast = !d.closed && slots.length > 0 && slots.every((s) => s.past)
  const week = d.week || weekOf(d.date)
  return {
    date: d.date,
    week,
    wk: week.slice(1), // 7 列格子只放一个字：一 / 二 / …
    day: Number(d.date.slice(8, 10)),
    closed: !!d.closed,
    slots,
    leftTotal,
    isToday: d.date === todayIso(),
    // 日期格下方的状态：闭园日 / 当天已无余量；其余留空，不虚构数字
    cap: d.closed ? '闭园' : leftTotal > 0 ? '' : allPast ? '' : '满',
    leftText: d.closed
      ? '闭园'
      : allPast
        ? '已过'
        : slots.filter((x) => x.bookable).length === 0
          ? '需提前 1 天'
          : leftTotal > 0
            ? '余 ' + leftTotal
            : '已满'
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    packs: PACKS,
    pickedPack: 1,
    days: [],
    pickedDate: '',
    wantDate: '',
    wantSlot: '',
    day: null,
    pickedSlot: -1,
    people: 1,
    maxPeople: 10,
    contact: { name: '', phone: '' },
    remark: '',
    nameErr: '',
    phoneErr: '',
    amount: 0,
    couponList: [],
    couponOpen: false,
    couponId: '',
    couponLabel: '暂无可用',
    couponDiscount: 0,
    couponDiscountText: '0.00',
    amountText: '0',
    actLabel: '请选择日期与时段',
    ctaText: '请选择日期与时段',
    phoneShake: 0, // 非 0 时给手机号输入行挂对应关键帧，触发「抖一下」
    submitting: false,
    noSlotHint: ''
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const expId = (query && query.expId) || ''
    let pickedPack = 1
    for (let i = 0; i < PACKS.length; i++) {
      if (PACKS[i].id === expId) pickedPack = i
    }
    // 从体验页进来会带上已选的日期/时段，两边保持同一个选择
    const wantDate = (query && query.date) || ''
    const wantSlot = (query && query.slot) || ''
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      pickedPack,
      wantDate,
      wantSlot
    })
    this.loadSessions()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/experience/index' })
  },

  // ---------- 档期 ----------
  loadSessions() {
    const pack = this.data.packs[this.data.pickedPack]
    call('experience', { action: 'sessions', expId: pack.id, days: SCAN_DAYS }, { mock: null })
      .then((raw) => this.applySessions(Array.isArray(raw) ? raw : []))
      .catch(() => this.applySessions([]))
  },

  applySessions(list) {
    if (!list.length) {
      this.setData({
        days: [],
        pickedDate: '',
        day: null,
        pickedSlot: -1,
        noSlotHint: '暂未开放预约',
        actLabel: '暂未开放预约',
        ctaText: '暂未开放预约'
      })
      return
    }
    // 只保留「真能约」的日期，取前 7 个：约不到的自动跳过
    const bookable = list.filter(canBook).slice(0, SHOW_DAYS)
    if (!bookable.length) {
      this.setData({
        days: [],
        pickedDate: '',
        day: null,
        pickedSlot: -1,
        noSlotHint: '近 ' + SCAN_DAYS + ' 天暂无可约档期',
        actLabel: '暂无可约档期',
        ctaText: '暂无可约档期'
      })
      return
    }
    const days = bookable.map(decorateDay)
    let pickedDate = this.data.pickedDate
    const want = this.data.wantDate
    if (want && days.filter((d) => d.date === want)[0]) pickedDate = want
    if (!days.filter((d) => d.date === pickedDate)[0]) pickedDate = days[0].date
    this.setData({ days, pickedDate }, () => this.refreshDay(true))
  },

  refreshDay(resetSlot) {
    const raw = this.data.days.filter((d) => d.date === this.data.pickedDate)[0]
    if (!raw) {
      this.setData({
        day: null,
        pickedSlot: -1,
        noSlotHint: '暂未开放预约',
        actLabel: '暂未开放预约',
        ctaText: '暂未开放预约'
      })
      return
    }
    const people = this.data.people
    const slots = raw.slots.map((s) => {
      const full = raw.closed || s.left <= 0 || !s.bookable
      return {
        time: s.time,
        left: s.left,
        past: !!s.past,
        full,
        off: full || !!s.past,
        short: !full && !s.past && s.left < people,
        // 胶囊第二行：满 / 已过 / 余 N 位 —— 全部来自真实余量
        note: s.past ? '已过' : s.tooLate ? '需提前 1 天' : full ? '满' : '余 ' + s.left + ' 位',
        leftText: s.past ? '已过' : s.tooLate ? '需提前 1 天' : full ? '已满' : '余 ' + s.left + ' 位'
      }
    })
    const day = { date: raw.date, week: raw.week, closed: raw.closed, slots }

    let pickedSlot = this.data.pickedSlot
    const cur = day.slots[pickedSlot]
    // 已过 / 已满的时段不能成为当前选中，否则底部按钮会显示一个约不上的时间
    if (resetSlot || !cur || cur.full || cur.past) {
      pickedSlot = -1
      const want = this.data.wantSlot
      if (want) {
        for (let i = 0; i < day.slots.length; i++) {
          const sItem = day.slots[i]
          if (sItem.time === want && !sItem.full && !sItem.past) {
            pickedSlot = i
            break
          }
        }
      }
      if (pickedSlot < 0) {
        for (let i = 0; i < day.slots.length; i++) {
          if (!day.slots[i].full && !day.slots[i].past) {
            pickedSlot = i
            break
          }
        }
      }
    }
    const allPast = day.slots.length > 0 && day.slots.every((s) => s.past)
    const allTooLate = !allPast && day.slots.length > 0 && day.slots.every((s) => s.tooLate)
    const noSlotHint = day.closed
      ? '当天闭园日'
      : pickedSlot < 0
        ? allPast
          ? '当天时段已过，请改天'
          : allTooLate
            ? '需至少提前 1 天预约'
            : '当天时段已约满，请换一天'
        : ''
    this.setData({ day, pickedSlot, noSlotHint }, () => this.refreshAmount())
  },

  refreshAmount() {
    const pack = this.data.packs[this.data.pickedPack]
    const people = this.data.people
    const base = Math.round(pack.price * people * 100) / 100

    // 券抵扣：只在满足门槛时生效
    const picked = this.data.couponList.filter((c) => c._id === this.data.couponId)[0] || null
    let couponDiscount = 0
    if (picked && base >= picked.minSpend) {
      couponDiscount =
        picked.type === 'discount'
          ? Math.round((base - base * Number(picked.value || 1)) * 100) / 100
          : Math.round(Number(picked.value) * 100) / 100
      if (couponDiscount > base) couponDiscount = base
    }
    const amount = Math.round((base - couponDiscount) * 100) / 100
    let couponLabel = this.data.couponLabel
    if (picked) couponLabel = couponDiscount > 0 ? '已抵 ' + picked.name : '不满足使用条件'
    else if (this.data.couponList.length) couponLabel = this.data.couponList.length + ' 张可用'

    const day = this.data.day
    const slot = day && day.slots[this.data.pickedSlot]
    const actLabel =
      day && slot && !day.closed
        ? labelOf(day.date) + ' ' + slot.time + ' · ' + people + ' 人'
        : '请选择日期与时段'
    const ctaText =
      day && slot && !day.closed
        ? '预约 ' + mdOf(day.date) + ' ' + slot.time
        : this.data.days.length
          ? '请选择时段'
          : '暂未开放预约'
    this.setData({
      amount,
      amountText: money(amount),
      couponDiscount,
      couponDiscountText: couponDiscount.toFixed(2),
      couponLabel,
      actLabel,
      ctaText
    })
  },

  // ---------- 优惠券 ----------
  loadCoupons() {
    call('member', { action: 'myCoupons', status: 'unused' }, { mock: null, silent: true }).then((d) => {
      const list = ((d && d.list) || (Array.isArray(d) ? d : []))
        .filter((c) => c.scope === 'booking')
        .map((c) => {
        const value = Number(c.value) || Number(c.faceValue) || 0
        const minSpend = Number(c.minSpend) || 0
        const base = Math.round((this.data.packs[this.data.pickedPack].price || 0) * this.data.people * 100) / 100
        return Object.assign({}, c, { value, minSpend, base, faceUnit: c.faceUnit || '元' })
      })
      this.setData({ couponList: list }, () => this.refreshAmount())
    })
  },

  onCouponOpen() {
    if (!this.data.couponList.length) this.loadCoupons()
    this.setData({ couponOpen: true })
  },

  onCouponClose() {
    this.setData({ couponOpen: false })
  },

  onPickCoupon(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.couponList.filter((c) => c._id === id)[0]
    if (!hit) return
    const base = Math.round(this.data.packs[this.data.pickedPack].price * this.data.people * 100) / 100
    if (base < hit.minSpend) {
      wx.showToast({ title: '还差 ¥' + (hit.minSpend - base).toFixed(2) + ' 可用', icon: 'none' })
      return
    }
    this.setData({ couponId: id, couponOpen: false }, () => this.refreshAmount())
  },

  onCouponClear() {
    this.setData({ couponId: '', couponOpen: false }, () => this.refreshAmount())
  },

  // ---------- 交互 ----------
  onPickPack(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    if (idx === this.data.pickedPack) return
    this.setData({ pickedPack: idx, pickedSlot: -1, days: [], day: null, pickedDate: '' }, () =>
      this.loadSessions()
    )
  },

  onPickDate(e) {
    const date = e.currentTarget.dataset.date
    const raw = this.data.days.filter((d) => d.date === date)[0]
    if (!raw) return
    if (raw.closed) {
      wx.showToast({ title: '当天闭园，请另选日期', icon: 'none' })
      return
    }
    if (raw.leftTotal <= 0) {
      wx.showToast({
        title: raw.leftText === '已过' ? '当天时段已过，请改天' : '当天已约满，请换一天',
        icon: 'none'
      })
      return
    }
    this.setData({ pickedDate: date, pickedSlot: -1 }, () => this.refreshDay(true))
  },

  onPickSlot(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const slot = this.data.day && this.data.day.slots[idx]
    if (!slot) return
    if (slot.past) {
      wx.showToast({ title: '该时段已过，请另选', icon: 'none' })
      return
    }
    if (slot.full) {
      wx.showToast({ title: '该时段已满，请另选', icon: 'none' })
      return
    }
    if (slot.left < this.data.people) {
      wx.showToast({ title: '该时段仅余 ' + slot.left + ' 位', icon: 'none' })
      return
    }
    this.setData({ pickedSlot: idx }, () => this.refreshAmount())
  },

  onStep(e) {
    const step = Number(e.currentTarget.dataset.d)
    let people = this.data.people + step
    if (people < 1) people = 1
    if (people > this.data.maxPeople) people = this.data.maxPeople
    if (people === this.data.people) return
    this.setData({ people }, () => this.refreshDay(false))
  },

  onName(e) {
    this.setData({ 'contact.name': e.detail.value, nameErr: '' })
  },

  onPhone(e) {
    const phone = e.detail.value
    const phoneErr =
      phone && phone.length === 11 && !/^1[3-9]\d{9}$/.test(phone) ? '手机号格式不正确' : ''
    this.setData({ 'contact.phone': phone, phoneErr, phoneShake: 0 })
  },

  onRemark(e) {
    this.setData({ remark: e.detail.value })
  },

  /** 手机号校验失败的「抖一下 + 红字」：换一个 animation-name，动画才会重播 */
  warnPhone(msg) {
    this.shakeSeq = ((this.shakeSeq || 0) % 3) + 1
    this.setData({ phoneErr: msg, phoneShake: this.shakeSeq })
  },

  // ---------- 提交 ----------
  onSubmit() {
    if (this.data.submitting) return
    const pack = this.data.packs[this.data.pickedPack]
    const day = this.data.day
    const slot = day && day.slots[this.data.pickedSlot]
    const contact = this.data.contact
    const name = (contact.name || '').trim()
    const phone = (contact.phone || '').trim()

    if (!day || !slot) {
      wx.showToast({ title: this.data.days.length ? '请选择日期与时段' : '暂未开放预约', icon: 'none' })
      return
    }
    if (slot.full || slot.left < this.data.people) {
      wx.showToast({ title: '该时段余量不足，请换个时段', icon: 'none' })
      return
    }
    if (!name) {
      this.setData({ nameErr: '请填写联系人姓名' })
      wx.showToast({ title: '请填写联系人姓名', icon: 'none' })
      return
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      this.warnPhone('手机号格式不正确')
      wx.showToast({ title: '手机号格式不正确', icon: 'none' })
      return
    }

    const payload = {
      action: 'createBooking',
      expId: pack.id,
      date: day.date,
      slotTime: slot.time,
      people: this.data.people,
      contact: { name, phone },
      remark: this.data.remark,
      couponId: this.data.couponId || ''
    }

    this.setData({ submitting: true })

    call('experience', payload, { mock: null })
      .then((booking) => {
        this.setData({ submitting: false })
        if (!booking || !booking.bookingNo) return
        // 只是把刚创建的真实预约对象带过去展示，不是假数据
        try {
          wx.setStorageSync('jq-last-booking', booking)
        } catch (e) {
          console.warn('[booking] 缓存预约失败', e)
        }
        // 预约成功即生成账单：有订单号就走订单支付，没生成成功就退回按预约号支付
        const key = booking.orderNo
          ? 'orderNo=' + booking.orderNo
          : 'bookingNo=' + booking.bookingNo
        wx.redirectTo({ url: '/pages/pay/index?' + key })
      })
      .catch(() => {
        this.setData({ submitting: false })
        wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      })
  }
})
