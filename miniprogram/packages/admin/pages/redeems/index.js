// packages/admin/pages/redeems/index.js
// 管理端：积分兑换单，流程同普通订单（待发货 → 待收货 → 已完成），并处理售后
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'pending', name: '待发货' },
  { key: 'shipped', name: '待收货' },
  { key: 'aftersale', name: '售后' },
  { key: 'done', name: '已完成' },
  { key: 'all', name: '全部' }
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'pending',
    list: [],
    loading: false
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
    this.setData({ tab: key }, () => this.load())
  },

  load() {
    this.setData({ loading: true })
    call('admin', { action: 'redeemList', status: this.data.tab }, { mock: null, silent: true })
      .then((d) => this.setData({ loading: false, list: (d && d.list) || [] }))
      .catch(() => this.setData({ loading: false, list: [] }))
  },

  // 发货：待发货 → 待收货
  onShip(e) {
    const id = e.currentTarget.dataset.id
    const type = e.currentTarget.dataset.type
    if (!id) return
    if (type === 'experience') {
      wx.showModal({
        title: '确认发放',
        content: '确认已经通知用户到店领取了吗？',
        confirmText: '已确认',
        confirmColor: '#a32f26',
        success: (res) => {
          if (!res.confirm) return
          this.doCall('redeemShip', { id }, '已标记发放')
        }
      })
      return
    }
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

  onFinish(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.showModal({
      title: '标记已完成',
      content: '确认这份好礼已经送达 / 领取了吗？',
      confirmText: '完成',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.doCall('redeemFinish', { id }, '已完成')
      }
    })
  },

  onRefund(e) {
    const id = e.currentTarget.dataset.id
    const agree = e.currentTarget.dataset.agree === '1'
    if (!id) return
    wx.showModal({
      title: agree ? '同意退款' : '拒绝售后',
      content: agree ? '确认同意退款？积分会退回给用户。' : '确认拒绝这次售后申请？',
      confirmText: agree ? '同意' : '拒绝',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.doCall('redeemRefund', { id, agree }, agree ? '已同意退款' : '已拒绝售后')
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
