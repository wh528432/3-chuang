// packages/admin/pages/redeems/index.js
// 管理端：积分兑换单，全部线上发货；售后统一在「售后工单」里处理
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'pending', name: '待发货' },
  { key: 'shipped', name: '待收货' },
  { key: 'done', name: '已完成' },
  { key: 'all', name: '全部' }
]

const TAG_CLASS = { goods: '', experience: 'tag-green', coupon: 'tag-gold' }

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS.map((t) => Object.assign({}, t, { n: 0 })),
    tab: 'pending',
    all: [],
    list: [],
    counts: { all: 0, pending: 0, shipped: 0, done: 0 },
    loading: true
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.redirectTo({ url: '/packages/admin/pages/index/index' })
  },

  onTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.tab) return
    this.setData({ tab: key }, () => this.applyTab())
  },

  load() {
    this.setData({ loading: true })
    call('admin', { action: 'redeemList', status: 'all' }, { mock: null, silent: true })
      .then((d) => {
        const all = ((d && d.list) || []).map((r) => Object.assign({}, r, { tagClass: TAG_CLASS[r.type] || '' }))
        this.setData({ loading: false, all }, () => this.applyTab())
      })
      .catch(() => this.setData({ loading: false, all: [] }, () => this.applyTab()))
  },

  applyTab() {
    const all = this.data.all || []
    const tab = this.data.tab
    const counts = { all: all.length, pending: 0, shipped: 0, done: 0 }
    all.forEach((r) => {
      if (r.status === 'pending') counts.pending++
      if (r.status === 'shipped') counts.shipped++
      if (r.status === 'done') counts.done++
    })
    const tabs = TABS.map((t) => Object.assign({}, t, { n: counts[t.key] || 0 }))
    const list = tab === 'all' ? all : all.filter((r) => r.status === tab)
    this.setData({ counts, tabs, list })
  },

  // 发货：填快递单号（线上发货，没有到店领取）
  onShip(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.showModal({
      title: '填写快递单号',
      editable: true,
      placeholderText: '快递单号（选填）',
      confirmText: '发货',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.doCall('redeemShip', { id, expressNo: res.content || '' }, '已发货')
      }
    })
  },

  // 线上茶艺课：客服确认（不发快递）
  onClassConfirm(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.showModal({
      title: '客服确认',
      content: '确认已和用户约好线上茶艺课了吗？确认后兑换单会直接变成已完成。',
      confirmText: '确认',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.doCall('redeemConfirmClass', { id }, '已确认完成')
      }
    })
  },

  doCall(action, data, okText) {
    wx.showLoading({ title: '处理中', mask: true })
    call('admin', Object.assign({ action }, data), { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d) return
      wx.showToast({ title: okText, icon: 'success' })
      this.load()
    })
  }
})
