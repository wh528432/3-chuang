// pages/booking-result/index.js
// 预约结果页：只展示云函数刚创建的预约（或按预约号从云函数查回来的那条），
// 没有真实预约就显示空态，不造示例预约、不造假核销码。
const { call } = require('../../utils/cloud')

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}
function labelOf(date) {
  return (
    Number(date.slice(5, 7)) +
    ' 月 ' +
    Number(date.slice(8, 10)) +
    ' 日 ' +
    WEEK_CN[new Date(date + 'T00:00:00').getDay()]
  )
}
function money(n) {
  return String(Math.round(Number(n) * 100) / 100)
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    booking: null,
    loaded: false,
    amountText: '',
    statusText: '',
    bookingNo: '',
    needPay: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.resolve(query)
  },

  resolve(query) {
    const no = (query && query.no) || ''
    let cached = null
    try {
      cached = wx.getStorageSync('jq-last-booking') || null
    } catch (e) {
      cached = null
    }

    // 先用缓存把页面撑起来（避免空白），但状态一律以服务端为准 ——
    // 缓存是「刚提交、还没付」时的快照，直接拿来展示会一直显示待支付
    if (cached && (!no || cached.bookingNo === no)) {
      this.apply(cached)
    }

    const load = () =>
      call('experience', { action: 'myBookings', status: 'all' }, { mock: null }).then((list) => {
        const hit = (Array.isArray(list) ? list : []).filter((b) => b && b.bookingNo === no)[0]
        if (hit) {
          this.apply(hit)
          // 用服务端最新数据覆盖本地快照
          try {
            wx.setStorageSync('jq-last-booking', hit)
          } catch (e) {
            // 忽略
          }
        } else if (!cached) {
          this.setData({ booking: null, loaded: true })
        }
      })

    load()
  },

  onShow() {
    // 从支付页回来时再拉一次，确保状态是最新的
    if (this.data.loaded && this.data.bookingNo) {
      this.refresh(this.data.bookingNo)
    }
  },

  refresh(no) {
    call('experience', { action: 'myBookings', status: 'all' }, { mock: null }).then((list) => {
      const hit = (Array.isArray(list) ? list : []).filter((b) => b && b.bookingNo === no)[0]
      if (hit) this.apply(hit)
    })
  },

  apply(booking) {
    const st = String(booking.status || '')
    const bill = booking.bill || {}
    // 预约单和账单任一显示「已提交支付」就算等待确认
    const claimed = !!(
      booking.claimedPaid ||
      booking.payRequestedAt ||
      bill.claimedPaid ||
      bill.payRequestedAt ||
      bill.status === 'PAID'
    )
    // 已经付过款（等确认或已确认）就不再显示「去支付」，避免重复支付
    const needPay = st === 'PENDING' && !claimed
    const confirmed = !!(booking.confirmBy || (st === 'PAID' && bill.status === 'PAID'))
    const waiting = !confirmed && (claimed || st === 'PAID')

    this.setData({
      booking,
      loaded: true,
      needPay,
      waiting,
      confirmed,
      amountText: money(booking.amount),
      statusText:
        st === 'PENDING'
          ? (claimed ? '等待商家确认收款' : '待支付')
          : st === 'PAID'
            ? (booking.confirmBy ? '待使用' : '等待商家确认收款')
            : booking.statusText || ''
    })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onMyBookings() {
    wx.redirectTo({ url: '/pages/my-bookings/index' })
  },

  onHome() {
    wx.switchTab({ url: '/pages/home/index' })
  },

  onShareAppMessage() {
    return {
      title: '积庆新茶 · 茶园体验预约',
      path: '/pages/experience/index'
    }
  },

  /** 去支付：从结果页也能进支付 */
  onGoPay() {
    const no = this.data.bookingNo || ''
    if (!no) {
      wx.showToast({ title: '缺少预约号', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/pay/index?bookingNo=' + no })
  }

})
