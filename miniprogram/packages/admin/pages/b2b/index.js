// packages/admin/pages/b2b/index.js
// B 端询价单：列表 + 页签（所有记录 / 待跟进 / 已跟进 / 已合作）
// 待跟进卡片点一下即跟进（记录操作客服手机号 = 客服微信号）
// 已跟进：客户提交报价后，客服可「同意报价」或「提交报价」（按新价格生成账单）
// 账单复用普通订单（待付款 → 支付页 → 客服确认收款 → 已合作）
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'all', name: '所有记录' },
  { key: 'NEW', name: '待跟进' },
  { key: 'FOLLOWED', name: '已跟进' },
  { key: 'COOPERATED', name: '已合作' }
]

const STATUS_TEXT = {
  NEW: '待跟进',
  FOLLOWED: '已跟进',
  COOPERATED: '已合作',
  CLOSED: '已关闭'
}

const TONE = {
  NEW: 'warn',
  FOLLOWED: 'ok',
  COOPERATED: 'gold',
  CLOSED: 'dim'
}

const ACTIVE_ORDER = ['PENDING', 'PAID', 'SHIPPED', 'DONE', 'REFUNDING', 'REFUNDED']

// 兜底结构：空列表 + offline 标记（询价单只能来自真实提交）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function shape(q) {
  const status = q.status || 'NEW'
  const followPhone = q.followPhone || ''
  const followed = status === 'FOLLOWED' || status === 'COOPERATED'
  const quote = q.quote || null
  const orderActive = ACTIVE_ORDER.indexOf(q.orderStatus) >= 0
  const canQuote = status === 'FOLLOWED' && !!quote && !orderActive
  return {
    _id: q._id,
    inquiryNo: q.inquiryNo || '',
    type: q.type || '寄样申请',
    company: q.company || '未留公司名',
    contact: q.contact || '',
    phone: q.phone || '',
    demand: q.demand || '',
    qty: q.qty || '',
    city: q.city || '',
    status,
    followPhone,
    followedText: followed ? (followPhone ? followPhone + ' 客服已跟进' : '客服已跟进') : '',
    quote,
    quoteLabel: quote ? (quote.by === 'admin' ? '客服报价' : '客户报价') : '',
    quotePriceText: quote ? Number(quote.unitPrice || 0).toFixed(2) : '',
    quoteAmountText: quote ? Number(quote.amount || 0).toFixed(2) : '',
    quoteQty: quote ? quote.qty || 0 : 0,
    quoteName: quote ? quote.name || '' : '',
    quoteSpecName: quote ? quote.specName || '' : '',
    quoteNote: quote ? quote.note || '' : '',
    quoteAtText: quote ? quote.atText || '' : '',
    orderNo: q.orderNo || '',
    orderStatus: q.orderStatus || '',
    orderStatusText: q.orderStatusText || '',
    orderAmountText: q.orderAmountText || '',
    canAcceptQuote: canQuote && quote.by === 'user',
    canNewQuote: canQuote,
    waitQuote: status === 'FOLLOWED' && !quote && !orderActive,
    statusText: q.statusText || STATUS_TEXT[status] || status,
    tone: TONE[status] || 'dim',
    createdAtText: q.createdAtText || ''
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'NEW',
    loading: false,
    offline: false,
    list: [],
    page: 1,
    hasMore: false
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    this.load(true)
  },

  onPullDownRefresh() {
    this.load(true)
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading) return
    this.load(false)
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  // 操作客服的登录手机号就是客服微信号
  adminPhone() {
    let p = ''
    try {
      p = wx.getStorageSync('jq_admin_phone') || ''
    } catch (e) {
      p = ''
    }
    return p || '18929833121'
  },

  load(reset) {
    const page = reset ? 1 : this.data.page + 1
    const status = this.data.tab
    const mock = Object.assign({}, EMPTY_LIST, { page, status })
    this.setData({ loading: true })

    call('admin', { action: 'b2bList', status, page, size: 10 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ list: [], page, hasMore: false, loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const rows = ((d && d.list) || []).map(shape)
      const list = reset ? rows : this.data.list.concat(rows)
      this.setData({ list, page, hasMore: !!(d && d.hasMore), loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, list: [], page: 1, hasMore: false }, () => this.load(true))
  },

  onCall(e) {
    const phone = e.currentTarget.dataset.phone
    if (!phone) return
    wx.makePhoneCall({ phoneNumber: phone }).catch(() => {})
  },

  // 待跟进页签下点卡片 = 跟进该单
  onCardTap(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((q) => q._id === id)[0]
    if (!hit || hit.status !== 'NEW') return

    const phone = this.adminPhone()
    wx.showLoading({ title: '处理中', mask: true })
    call(
      'admin',
      { action: 'b2bHandle', _id: id, status: 'FOLLOWED', followPhone: phone },
      { mock: { offline: true } }
    ).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
        return
      }
      wx.showToast({ title: phone + ' 客服已跟进', icon: 'none' })
      this.load(true)
    }).catch(() => {
      wx.hideLoading()
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    })
  },

  // 同意客户报价：按客户报价生成账单
  onAcceptQuote(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((q) => q._id === id)[0]
    if (!hit || !hit.quote) return
    const goods = Number(hit.quote.amount || 0)
    const freight = goods >= 99 ? 0 : 10
    const total = Math.round((goods + freight) * 100) / 100
    wx.showModal({
      title: '同意报价',
      content:
        '按 ¥' + hit.quotePriceText + ' × ' + hit.quoteQty + ' 生成账单，合计 ¥' + total.toFixed(2) + '（含运费）。客户会在「待付款」里看到这笔账单。',
      confirmText: '同意',
      success: (r) => {
        if (!r.confirm) return
        this.createBill(id, 'accept')
      }
    })
  },

  // 提交（重新）报价：按客服新价格生成账单，打回给客户付款
  onNewQuote(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((q) => q._id === id)[0]
    if (!hit || !hit.quote) return
    wx.showModal({
      title: '提交报价',
      editable: true,
      placeholderText: '输入每件报价（元）',
      confirmText: '提交',
      success: (r) => {
        if (!r.confirm) return
        const price = Math.round((Number(r.content) || 0) * 100) / 100
        if (!(price > 0)) {
          wx.showToast({ title: '请输入正确的报价单价', icon: 'none' })
          return
        }
        this.createBill(id, 'quote', price)
      }
    })
  },

  createBill(id, mode, price) {
    wx.showLoading({ title: '生成账单', mask: true })
    const payload = { action: mode === 'accept' ? 'b2bAcceptQuote' : 'b2bNewQuote', _id: id }
    if (mode === 'quote') payload.price = price
    call('admin', payload, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
        return
      }
      wx.showToast({ title: '已生成账单 ¥' + (r.payAmountText || ''), icon: 'none' })
      this.load(true)
    }).catch(() => {
      wx.hideLoading()
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    })
  }
})
