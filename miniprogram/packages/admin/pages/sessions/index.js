// packages/admin/pages/sessions/index.js
// 档期管理：日期列表、每日三时段容量与已订数、闭园开关
// 第二个页签是预约核销（全量预约 + 核销状态），入口在管理台九宫格「预约核销」
// 已订数与预约单只来自真实数据；云函数不可用时显示「服务未就绪」，不摆示例档期与预约。
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'session', name: '档期' },
  { key: 'booking', name: '预约核销' }
]

const BOOKING_TABS = [
  { key: 'pending', name: '待核销' },
  { key: 'USED', name: '已核销' },
  { key: 'all', name: '全部' }
]

const STATUS_TEXT = {
  PENDING: '待支付',
  PAID: '待核销',
  USED: '已核销',
  CANCELLED: '已取消',
  EXPIRED: '已过期'
}
const TONE = {
  PENDING: 'warn',
  PAID: 'warn',
  USED: 'ok',
  CANCELLED: 'dim',
  EXPIRED: 'dim'
}

function dayLabel(date) {
  return Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10))
}

// 兜底结构：空列表 + offline 标记（档期与预约都必须来自真实数据）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function shapeSession(d) {
  return {
    date: d.date,
    label: d.label || dayLabel(d.date),
    week: d.week || '',
    closed: !!d.closed,
    slots: (d.slots || []).map((s) => ({
      time: s.time,
      capacity: Number(s.capacity) || 0,
      booked: Number(s.booked) || 0,
      left: Math.max(0, (Number(s.capacity) || 0) - (Number(s.booked) || 0))
    })),
    bookedTotal: Number(d.bookedTotal) || 0,
    capacityTotal: Number(d.capacityTotal) || 0
  }
}

function shapeBooking(b) {
  const status = b.status || 'PENDING'
  return {
    _id: b._id,
    bookingNo: b.bookingNo || '',
    expName: b.expName || '体验预约',
    date: b.date || '',
    slotTime: b.slotTime || '',
    people: Number(b.people) || 1,
    amountText: b.amountText || '0.00',
    status,
    statusText: b.statusText || STATUS_TEXT[status] || status,
    tone: TONE[status] || 'dim',
    ticketCode: (b.ticketCode || '').replace(/(.{4})(.{4})/, '$1 $2'),
    confirmed: !!b.confirmed,
    canVerify: !!b.canVerify,
    canConfirmPaid: b.canConfirmPaid !== undefined ? !!b.canConfirmPaid : status === 'PENDING',
    contactText: b.contactText || '',
    createdAtText: b.createdAtText || '',
    usedAtText: b.usedAtText || '',
    usedAtText: b.usedAtText || ''
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'session',
    only: false,
    navTitle: '档期与核销',
    bookingTabs: BOOKING_TABS,
    bookingTab: 'pending',
    loading: false,
    offline: false,
    days: [],
    bookings: [],
    verifyOpen: false,
    verifyCode: '',
    verifyErr: ''
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    const tab = TABS.filter((t) => t.key === q.tab)[0] ? q.tab : 'session'
    // only=1：从功能入口进来只显示这一块，不给出页签切换
    const only = String(q.only || '') === '1'
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      tab,
      only,
      navTitle: only ? (tab === 'booking' ? '预约核销' : '档期管理') : '档期与核销'
    })
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  load() {
    if (this.data.tab === 'booking') this.loadBookings()
    else this.loadSessions()
  },

  loadSessions() {
    const mock = { list: [], days: 14, offline: true }
    this.setData({ loading: true })
    call('admin', { action: 'sessionList', days: 14 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ days: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const days = ((d && d.list) || []).map(shapeSession)
      this.setData({ days, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  loadBookings() {
    const status = this.data.bookingTab
    const mock = Object.assign({}, EMPTY_LIST, { status })
    this.setData({ loading: true })
    call('admin', { action: 'bookingList', status, page: 1, size: 20 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ bookings: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const rows = ((d && d.list) || []).map(shapeBooking)
      this.setData({ bookings: rows, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab }, () => this.load())
  },

  onBookingTab(e) {
    const bookingTab = e.currentTarget.dataset.key
    if (bookingTab === this.data.bookingTab) return
    this.setData({ bookingTab, bookings: [] }, () => this.loadBookings())
  },

  setDay(date, patch) {
    const days = this.data.days.map((d) => (d.date === date ? Object.assign({}, d, patch) : d))
    this.setData({ days })
  },

  // ---------- 闭园开关 ----------
  onCloseDay(e) {
    const date = e.currentTarget.dataset.date
    const day = this.data.days.filter((d) => d.date === date)[0]
    if (!day) return
    const closed = !day.closed
    this.setDay(date, { closed })

    call('admin', { action: 'sessionSave', date, closed }, { mock: { date, closed, offline: true } }).then((r) => {
      if (!r || r.offline) {
        this.setDay(date, { closed: day.closed })
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      wx.showToast({ title: closed ? '已闭园' : '已恢复开放', icon: 'none' })
    })
  },

  // ---------- 调整时段容量 ----------
  onStep(e) {
    const date = e.currentTarget.dataset.date
    const time = e.currentTarget.dataset.time
    const delta = Number(e.currentTarget.dataset.delta) || 0
    const day = this.data.days.filter((d) => d.date === date)[0]
    if (!day || !delta) return

    const hit = day.slots.filter((s) => s.time === time)[0]
    if (!hit) return
    const capacity = Math.max(hit.booked, Math.min(60, hit.capacity + delta))
    if (capacity === hit.capacity) return

    const slots = day.slots.map((s) =>
      s.time === time ? Object.assign({}, s, { capacity, left: Math.max(0, capacity - s.booked) }) : s
    )
    this.setDay(date, {
      slots,
      bookedTotal: slots.reduce((sum, s) => sum + s.booked, 0),
      capacityTotal: slots.reduce((sum, s) => sum + s.capacity, 0)
    })

    call(
      'admin',
      { action: 'sessionSave', date, closed: day.closed, slots },
      { mock: { date, closed: day.closed, slots, offline: true } }
    ).then((r) => {
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      wx.showToast({ title: '容量已更新', icon: 'none' })
    })
  },

  /** 预约确认收款：个人主体没有微信支付，钱是线下收的 */
  onConfirmBookingPaid(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.showModal({
      title: '确认已收到款？',
      content: '确认后这笔预约变成「已收款」，可以核销。请先核对转账记录。',
      confirmText: '已收款',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '提交中', mask: true })
        call('admin', { action: 'bookingConfirm', id }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '已确认收款', icon: 'success' })
          this.loadBookings()
        })
      }
    })
  },

  /** 直接核销卡片上这一笔 */
  onVerifyCard(e) {
    const code = e.currentTarget.dataset.code
    if (!code) return
    wx.showModal({
      title: '确认核销',
      content: '核销后这笔预约变为「已核销」，不可撤销。',
      confirmText: '核销',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '核销中', mask: true })
        call('admin', { action: 'bookingVerify', code }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '核销成功', icon: 'success' })
          this.loadBookings()
        })
      }
    })
  },

  // ---------- 核销 ----------
  onVerifyOpen() {
    this.setData({ verifyOpen: true, verifyCode: '', verifyErr: '' })
  },

  onVerifyClose() {
    this.setData({ verifyOpen: false, verifyCode: '', verifyErr: '' })
  },

  onVerifyInput(e) {
    this.setData({ verifyCode: e.detail.value, verifyErr: '' })
  },

  onVerifySubmit() {
    const code = String(this.data.verifyCode || '').replace(/\s+/g, '')
    if (!code) {
      this.setData({ verifyErr: '请输入核销码' })
      return
    }
    wx.showLoading({ title: '核销中', mask: true })
    call('admin', { action: 'bookingVerify', code }, { mock: null }).then((r) => {
      wx.hideLoading()
      if (!r) {
        this.setData({ verifyErr: '核销失败，请确认核销码' })
        return
      }
      wx.showToast({ title: '核销成功', icon: 'success' })
      this.setData({ verifyOpen: false, verifyCode: '' })
      this.loadBookings()
    })
  },

})
