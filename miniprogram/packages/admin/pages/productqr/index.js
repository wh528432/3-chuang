// packages/admin/pages/productqr/index.js
// 商品二维码：每个商品一个普通二维码，扫出来直接是商品信息文本
const { call } = require('../../../../utils/cloud')

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    loading: false,
    loaded: false,
    offline: false,
    list: []
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    if (!this.data.loaded) this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh())
  },

  load() {
    this.setData({ loading: true })
    return call('admin', { action: 'productQrList' }, { mock: null, silent: true })
      .then((d) => {
        if (!d) {
          this.setData({ loading: false, loaded: true, offline: true, list: [] })
          return
        }
        this.setData({
          loading: false,
          loaded: true,
          offline: false,
          list: d.list || []
        })
      })
      .catch(() => {
        this.setData({ loading: false, loaded: true, offline: true, list: [] })
      })
  }
})
