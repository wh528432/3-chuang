// pages/order-list/index.js
// 订单列表：状态筛选 / 卡片 / 空态 / 下拉刷新 / 取消·提醒客服·收货·售后
// 所有订单都来自 order 云函数；用户侧没有「支付」按钮，
// 只有「联系客服确认收款」（requestPay 只提醒客服，不改订单状态）。
const { call } = require('../../utils/cloud')

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'unpaid', name: '待付款' },
  { key: 'PAID', name: '待发货' },
  { key: 'SHIPPED', name: '待收货' },
  { key: 'DONE', name: '已完成' },
  { key: 'aftersale', name: '售后' }
]

// 云函数没给 statusText 时的兜底文案
const STATUS_TEXT = {
  PENDING: '待客服确认收款',
  PAID: '待发货',
  SHIPPED: '待收货',
  DONE: '已完成',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}

// 补齐展示字段（只用云函数返回的真实值）
function decorate(o) {
  const items = (o.items || []).map((it) => ({
    productId: it.productId,
    key: `${it.productId}_${it.specName}`,
    name: it.name,
    image: it.image,
    specName: it.specName,
    price: it.price,
    qty: it.qty
  }))
  const status = o.status || 'PENDING'
  const qty = Number(o.qty) || items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
  return {
    orderNo: o.orderNo,
    status,
    statusText: o.statusText || STATUS_TEXT[status] || status,
    items,
    thumbs: items.slice(0, 3),
    qty,
    title: items.length ? items[0].name : '订单商品',
    payAmountText: o.payAmountText || Number(o.payAmount || 0).toFixed(2),
    createdAtText: o.createdAtText || '',
    // 待付款且没支付过 → 显示「去支付」；已支付待确认 → 只显示「再提醒客服」
    canGoPay:
      o.canGoPay !== undefined
        ? !!o.canGoPay
        : status === 'PENDING' && !o.payRequestedAt && !o.claimedPaid,
    canRequestPay:
      o.canRequestPay !== undefined
        ? !!o.canRequestPay
        : status === 'PENDING' && !!(o.payRequestedAt || o.claimedPaid),
    canPay: o.canRequestPay !== undefined ? !!o.canRequestPay : status === 'PENDING',
    canCancel: o.canCancel !== undefined ? !!o.canCancel : status === 'PENDING',
    canConfirm: o.canConfirm !== undefined ? !!o.canConfirm : status === 'SHIPPED',
    canRefund:
      o.canRefund !== undefined
        ? !!o.canRefund
        : ['PAID', 'SHIPPED', 'DONE'].indexOf(status) >= 0,
    payRequested: !!o.payRequested
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'all',
    list: [],
    page: 1,
    size: 10,
    hasMore: false,
    loading: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    const tab = TABS.filter((t) => t.key === q.status)[0] ? q.status : 'all'
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44, tab })
  },

  onShow() {
    this.load(true)
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPullDownRefresh() {
    this.load(true)
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading) return
    this.load(false)
  },

  load(reset) {
    const page = reset ? 1 : this.data.page
    // 待付款页签在库里是 PENDING
    const status = this.data.tab === 'unpaid' ? 'PENDING' : this.data.tab
    this.setData({ loading: true })

    call('order', { action: 'list', status, page, size: this.data.size }, { mock: null }).then((d) => {
      const rows = ((d && d.list) || []).map(decorate)
      const list = reset ? rows : this.data.list.concat(rows)
      this.setData({
        list,
        page,
        hasMore: !!(d && d.hasMore),
        loading: false
      })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, list: [], page: 1, hasMore: false }, () => this.load(true))
  },

  /** 联系商家：带订单号进客服对话 */
  onContact(e) {
    const no = e.currentTarget.dataset.no || ''
    wx.navigateTo({ url: '/pages/aftersale/index' + (no ? '?orderNo=' + no : '') })
  },

  onDetail(e) {
    const no = e.currentTarget.dataset.no
    if (!no) return
    wx.navigateTo({ url: `/pages/order-detail/index?orderNo=${no}` })
  },

  /** 联系客服确认收款：只给客服留一个提醒，不改订单状态 */
  /** 去支付：统一走支付页（演示支付 / 线下转账） */
  onGoPay(e) {
    const no = e.currentTarget.dataset.no
    if (!no) {
      wx.showToast({ title: '缺少订单号', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/pay/index?orderNo=' + no })
  },

  onRequestPay(e) {
    const no = e.currentTarget.dataset.no
    if (!no) return
    call('order', { action: 'requestPay', orderNo: no }, { mock: null }).then((r) => {
      if (!r) return
      wx.showModal({
        title: '已提醒客服',
        content: (r.tip || '请联系客服确认收款') + '\n确认收款后我们安排发货。',
        showCancel: false,
        confirmText: '知道了'
      })
      this.load(true)
    })
  },

  onCancel(e) {
    const no = e.currentTarget.dataset.no
    wx.showModal({
      title: '取消订单',
      content: '取消后库存会立即释放，确定取消这一单吗？',
      confirmText: '取消订单',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('order', { action: 'cancel', orderNo: no }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '订单已取消', icon: 'none' })
          this.load(true)
        })
      }
    })
  },

  onConfirm(e) {
    const no = e.currentTarget.dataset.no
    wx.showModal({
      title: '确认收货',
      content: '确认已收到茶品？确认后订单完成。',
      confirmText: '确认收货',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('order', { action: 'confirm', orderNo: no }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '已确认收货', icon: 'none' })
          // 确认收货后自动切到「已完成」页签
          this.setData({ tab: 'DONE', list: [], page: 1, hasMore: false }, () => this.load(true))
        })
      }
    })
  },

  onRefund(e) {
    const no = e.currentTarget.dataset.no
    wx.showModal({
      title: '申请售后',
      content: '默认按「七天无理由」提交，客服 24 小时内联系你确认。',
      confirmText: '提交申请',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '提交中', mask: true })
        call(
          'order',
          { action: 'refund', orderNo: no, reason: '七天无理由' },
          { mock: null }
        ).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '售后已提交', icon: 'none' })
          this.load(true)
        })
      }
    })
  },

  goMall() {
    wx.switchTab({ url: '/pages/mall/index' })
  }
})
