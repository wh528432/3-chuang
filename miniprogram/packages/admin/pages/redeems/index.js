// packages/admin/pages/redeems/index.js
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'pending', name: '待发放' },
  { key: 'done', name: '已发放' },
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

  onDone(e) {
    const id = e.currentTarget.dataset.id
    const name = e.currentTarget.dataset.name || '积分好礼'
    wx.showModal({
      title: '标记已发放',
      content: '确认「' + name + '」已经发放给用户？',
      confirmText: '已发放',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('admin', { action: 'redeemDone', id }, { mock: null }).then((d) => {
          wx.hideLoading()
          if (!d) return
          wx.showToast({ title: '已标记发放', icon: 'success' })
          this.load()
        })
      }
    })
  }
})