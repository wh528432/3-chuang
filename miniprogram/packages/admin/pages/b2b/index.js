// packages/admin/pages/b2b/index.js
// B 端询价单：列表 + 标记已跟进（可一键拨号）
// 列表只来自真实提交的询价单；云函数不可用时显示「服务未就绪」，不摆示例客户。
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'NEW', name: '待跟进' },
  { key: 'FOLLOWED', name: '已跟进' },
  { key: 'all', name: '全部' }
]

const STATUS_TEXT = {
  NEW: '待跟进',
  FOLLOWED: '已跟进',
  CLOSED: '已关闭'
}

// 兜底结构：空列表 + offline 标记（询价单只能来自真实提交）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function shape(q) {
  const status = q.status || 'NEW'
  return {
    _id: q._id,
    inquiryNo: q.inquiryNo || '',
    type: q.type || '定制询价',
    company: q.company || '未留公司名',
    contact: q.contact || '',
    phone: q.phone || '',
    demand: q.demand || '',
    qty: q.qty || '',
    city: q.city || '',
    status,
    statusText: q.statusText || STATUS_TEXT[status] || status,
    tone: status === 'NEW' ? 'warn' : status === 'FOLLOWED' ? 'ok' : 'dim',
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

  onFollow(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((q) => q._id === id)[0]
    if (!hit) return

    wx.showLoading({ title: '处理中', mask: true })
    call(
      'admin',
      { action: 'b2bHandle', _id: id, status: 'FOLLOWED' },
      { mock: { _id: id, status: 'FOLLOWED', offline: true } }
    ).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
        return
      }
      // 待跟进页签下标记后从列表移除，其余页签原地更新
      const list = this.data.tab === 'NEW'
        ? this.data.list.filter((q) => q._id !== id)
        : this.data.list.map((q) => (q._id === id ? shape(Object.assign({}, q, { status: 'FOLLOWED' })) : q))
      this.setData({ list })
      wx.showToast({ title: '已标记跟进', icon: 'none' })
    })
  }
})
