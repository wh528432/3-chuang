// packages/admin/pages/vipcards/index.js
// 开卡记录：后台查看所有会员的开卡记录（可按手机号查）
const { call } = require('../../../../utils/cloud')

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    phone: '',
    list: [],
    loading: false,
    loaded: false,
    offline: false,
    page: 1,
    hasMore: false,
    total: 0
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    if (!this.data.loaded) this.load(true)
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPhone(e) {
    const v = String((e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ phone: v })
  },

  onSearch() {
    const phone = this.data.phone
    if (phone && !/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入 11 位手机号', icon: 'none' })
      return
    }
    this.load(true)
  },

  onClear() {
    this.setData({ phone: '' })
    this.load(true)
  },

  onTapItem() {},

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) this.load(false)
  },

  onPullDownRefresh() {
    this.load(true).then(() => {
      wx.stopPullDownRefresh()
    })
  },

  load(reset) {
    if (this.data.loading) return Promise.resolve()
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true })
    return call('admin', { action: 'vipCardList', phone: this.data.phone, page, size: 20 }, { mock: null, silent: true })
      .then((d) => {
        if (!d) {
          this.setData({ loading: false, loaded: true, offline: true, list: reset ? [] : this.data.list, hasMore: false })
          return
        }
        const list = (d.list || []).map((it) => ({
          id: it._id,
          name: it.name,
          phone: it.phone,
          planName: it.planName,
          amountText: it.amountText,
          startText: it.startText,
          endText: it.endText,
          active: it.active,
          statusText: it.statusText,
          birthday: it.birthday,
          orderNo: it.orderNo,
          createdAtText: it.createdAtText
        }))
        this.setData({
          loading: false,
          loaded: true,
          offline: false,
          list: reset ? list : this.data.list.concat(list),
          page,
          hasMore: !!d.hasMore,
          total: Number(d.total) || 0
        })
      })
      .catch(() => {
        this.setData({ loading: false, loaded: true, offline: true, hasMore: false })
      })
  }
})
