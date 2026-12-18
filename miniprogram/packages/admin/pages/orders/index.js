// packages/admin/pages/orders/index.js
// 订单管理：状态筛选 / 订单卡 / 确认收款 / 发货（弹层填快递公司 + 单号）/ 同意·拒绝退款
// 列表只来自 orders 集合的真实单据；云函数不可用时显示「服务未就绪」，不摆示例订单。
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'PENDING', name: '待付款' },
  { key: 'PAID', name: '待发货' },
  { key: 'SHIPPED', name: '待收货' },
  { key: 'DONE', name: '已完成' },
  { key: 'aftersale', name: '售后' }
]

const STATUS_TEXT = {
  PENDING: '待付款',
  PAID: '待发货',
  SHIPPED: '待收货',
  DONE: '已完成',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}

const TONE = {
  PENDING: 'warn',
  PAID: 'warn',
  SHIPPED: 'ok',
  DONE: 'dim',
  CLOSED: 'dim',
  REFUNDING: 'danger',
  REFUNDED: 'danger'
}

const COMPANIES = ['顺丰速运', '中通快递', '圆通速递', '京东物流', '邮政 EMS']

// 兜底结构：没有任何示例订单（订单只能来自真实下单）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function decorate(o) {
  const status = o.status || 'PENDING'
  const items = Array.isArray(o.items) ? o.items : []
  return {
    orderNo: o.orderNo,
    status,
    statusText: o.statusText || STATUS_TEXT[status] || status,
    tone: TONE[status] || 'dim',
    payAmountText: o.payAmountText || '0.00',
    refundAmountText: o.refundAmountText || o.payAmountText || '0.00',
    title: o.title || '订单商品',
    thumb: o.thumb || (items[0] && items[0].image) || '',
    qty: o.qty || 1,
    receiver: o.receiver || '',
    addressText: o.addressText || '',
    remark: o.remark || '',
    expressText: o.expressText || '',
    createdAtText: o.createdAtText || '',
    payRequestedText: o.payRequestedText || '',
    canShip: status === 'PAID',
    // 待付款（线下未收款）的单子：运营收到钱后点「确认收款」
    // 与服务端同一口径：没提醒过收款的待付款单不出现「确认收款」
    waitPayHint: status === 'PENDING' && !o.payRequestedAt && !o.claimedPaid,
    canConfirmReceipt:
      o.canConfirmReceipt !== undefined
        ? !!o.canConfirmReceipt
        : status === 'PENDING' && !!(o.payRequestedAt || o.claimedPaid),
    canRefund: status === 'REFUNDING'
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'all',
    companies: COMPANIES,
    list: [],
    page: 1,
    size: 10,
    hasMore: false,
    loading: false,
    offline: false,
    shipOpen: false,
    shipOrderNo: '',
    shipCompany: '',
    shipNo: ''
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

  load(reset) {
    const page = reset ? 1 : this.data.page + 1
    const status = this.data.tab
    const mock = Object.assign({}, EMPTY_LIST, { page, status })
    this.setData({ loading: true })

    call('admin', { action: 'orderList', status, page, size: this.data.size }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ list: [], page, hasMore: false, loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const rows = ((d && d.list) || []).map(decorate)
      const list = reset ? rows : this.data.list.concat(rows)
      this.setData({
        list,
        page,
        hasMore: !!(d && d.hasMore),
        loading: false,
        offline: false
      })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, list: [], page: 1, hasMore: false }, () => this.load(true))
  },

  // 本地状态同步：操作成功后先把当前列表对齐，下一次下拉刷新以服务端为准
  patch(orderNo, data) {
    const list = this.data.list.map((o) => {
      if (o.orderNo !== orderNo) return o
      // 先清掉旧的按钮权限标记，否则 decorate 会沿用旧值（确认收款后按钮不消失）
      const next = Object.assign({}, o, data, {
        canConfirmReceipt: undefined,
        canShip: undefined,
        canRefund: undefined,
        canReceipt: undefined
      })
      return decorate(next)
    })
    this.setData({ list })
  },

  // ---------- 确认收款（线下） ----------
  onConfirmReceipt(e) {
    const orderNo = e.currentTarget.dataset.no
    if (!orderNo) return
    wx.showModal({
      title: '确认已收到款',
      content: '确认后订单进入「待发货」，并累计会员消费与积分。请先核对收款账户到账。',
      confirmText: '已收到款',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call(
          'admin',
          { action: 'confirmReceipt', orderNo },
          { mock: { orderNo, status: 'PAID', statusText: '待发货', offline: true } }
        ).then((r) => {
          wx.hideLoading()
          if (!r || r.offline) {
            wx.showToast({ title: '未确认收款，请稍后重试', icon: 'none' })
            return
          }
          this.patch(orderNo, { status: 'PAID', statusText: '待发货', payStatus: 'paid' })
          wx.showToast({ title: '已确认收款', icon: 'none' })
          // 立即与后台对齐（当前页签不再包含这笔时会自动从列表消失）
          this.load(true)
        })
      }
    })
  },

  // ---------- 发货 ----------
  onShip(e) {
    const orderNo = e.currentTarget.dataset.no
    if (!orderNo) return
    this.setData({ shipOpen: true, shipOrderNo: orderNo, shipCompany: '', shipNo: '' })
  },

  onShipClose() {
    this.setData({ shipOpen: false, shipOrderNo: '', shipCompany: '', shipNo: '' })
  },

  onCompanyPick(e) {
    this.setData({ shipCompany: e.currentTarget.dataset.name || '' })
  },

  onCompanyInput(e) {
    this.setData({ shipCompany: e.detail.value })
  },

  onNoInput(e) {
    this.setData({ shipNo: e.detail.value })
  },

  onShipConfirm() {
    const orderNo = this.data.shipOrderNo
    const company = String(this.data.shipCompany || '').trim()
    const no = String(this.data.shipNo || '').trim()
    if (!company) {
      wx.showToast({ title: '请填写快递公司', icon: 'none' })
      return
    }
    if (!no) {
      wx.showToast({ title: '请填写快递单号', icon: 'none' })
      return
    }

    wx.showLoading({ title: '提交中', mask: true })
    call(
      'admin',
      { action: 'orderShip', orderNo, express: { company, no } },
      { mock: { orderNo, status: 'SHIPPED', statusText: '待收货', offline: true } }
    ).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未发货，请稍后重试', icon: 'none' })
        return
      }
      this.setData({ shipOpen: false, shipOrderNo: '', shipCompany: '', shipNo: '' })
      this.patch(orderNo, { status: 'SHIPPED', expressText: company + ' ' + no })
      wx.showToast({ title: '已发货', icon: 'none' })
    })
  },

  // ---------- 售后 ----------
  onRefundAgree(e) {
    const orderNo = e.currentTarget.dataset.no
    wx.showModal({
      title: '同意退款',
      content: '退款金额以订单实付为准（服务端计算），同意后库存自动回补。',
      confirmText: '同意退款',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call(
          'admin',
          { action: 'orderRefund', orderNo, agree: true },
          { mock: { orderNo, status: 'REFUNDED', statusText: '已退款', offline: true } }
        ).then((r) => {
          wx.hideLoading()
          if (!r || r.offline) {
            wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
            return
          }
          this.patch(orderNo, { status: 'REFUNDED' })
          wx.showToast({ title: '已退款', icon: 'none' })
        })
      }
    })
  },

  onRefundReject(e) {
    const orderNo = e.currentTarget.dataset.no
    wx.showModal({
      title: '拒绝退款',
      content: '订单会退回「待发货」，建议先与客人沟通。',
      confirmText: '拒绝退款',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call(
          'admin',
          { action: 'orderRefund', orderNo, agree: false },
          { mock: { orderNo, status: 'PAID', statusText: '待发货', offline: true } }
        ).then((r) => {
          wx.hideLoading()
          if (!r || r.offline) {
            wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
            return
          }
          this.patch(orderNo, { status: 'PAID' })
          wx.showToast({ title: '已驳回退款', icon: 'none' })
        })
      }
    })
  }
})