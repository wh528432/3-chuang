// packages/admin/pages/review/index.js
// 内容审核：待审帖子（posts.status === 'review'）通过 / 拒绝
// 列表只来自真实 UGC；云函数不可用时显示「服务未就绪」，不摆示例内容。
const { call } = require('../../../../utils/cloud')

// 兜底结构：空列表 + offline 标记（审核列表只能来自真实发帖）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function shape(p) {
  return {
    _id: p._id,
    author: p.author || '茶友',
    text: p.text || '',
    topic: p.topic || '',
    images: Array.isArray(p.images) ? p.images.filter(Boolean) : [],
    createdAtText: p.createdAtText || ''
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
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
    const mock = Object.assign({}, EMPTY_LIST, { page })
    this.setData({ loading: true })

    call('admin', { action: 'postReviewList', page, size: 10 }, { mock }).then((d) => {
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

  onImage(e) {
    const id = e.currentTarget.dataset.id
    const src = e.currentTarget.dataset.src
    const hit = this.data.list.filter((p) => p._id === id)[0]
    if (!hit || !hit.images.length) return
    wx.previewImage({ urls: hit.images, current: src })
  },

  // 从列表里移除已处理的那条
  remove(id) {
    this.setData({ list: this.data.list.filter((p) => p._id !== id) })
  },

  onPass(e) {
    const id = e.currentTarget.dataset.id
    wx.showLoading({ title: '处理中', mask: true })
    call('admin', { action: 'postReview', _id: id, pass: true }, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
        return
      }
      this.remove(id)
      wx.showToast({ title: '已通过', icon: 'none' })
    })
  },

  onReject(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '拒绝这条内容',
      content: '拒绝后帖子会被标记为已删除，作者看不到。',
      confirmText: '拒绝',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('admin', { action: 'postReview', _id: id, pass: false }, { mock: { offline: true } }).then((r) => {
          wx.hideLoading()
          if (!r || r.offline) {
            wx.showToast({ title: '未处理，请稍后重试', icon: 'none' })
            return
          }
          this.remove(id)
          wx.showToast({ title: '已拒绝', icon: 'none' })
        })
      }
    })
  }
})
