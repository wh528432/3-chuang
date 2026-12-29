// pages/coupons/index.js
// 优惠券：可领取 / 我的券 两个 tab。券面、余量、已领状态全部来自 member 云函数，
// 不在本地记录「已领取」，也不放假券。
const { call } = require('../../utils/cloud')

const TABS = [
  { key: 'claim', name: '可领取' },
  { key: 'mine', name: '我的券' }
]

const MINE_FILTERS = [
  { key: 'unused', name: '未使用' },
  { key: 'used', name: '已使用' },
  { key: 'expired', name: '已过期' }
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'claim',
    mineFilters: MINE_FILTERS,
    mineStatus: 'unused',
    claimList: [],
    myList: [],
    loading: false
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.load(true)
    this.entered = false
  },

  onShow() {
    if (this.entered) this.load(true)
    this.entered = true
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPullDownRefresh() {
    this.load(true)
  },

  load(reset) {
    if (this.data.tab === 'claim') this.loadClaim(reset)
    else this.loadMine(reset)
  },

  loadClaim() {
    this.setData({ loading: true })
    call('member', { action: 'couponList' }, { mock: null }).then((d) => {
      const rows = (d && d.list) || []
      const ids = (d && d.claimedIds) || []
      const list = rows.map((c) => {
        const claimed = ids.indexOf(c.couponId) >= 0
        const soldOut = !!c.soldOut
        return Object.assign({}, c, {
          claimed,
          soldOut,
          disabled: claimed || soldOut,
          btnText: claimed ? '已领取' : soldOut ? '已领完' : '立即领取'
        })
      })
      this.setData({ claimList: list, loading: false })
      wx.stopPullDownRefresh()
    })
  },

  loadMine() {
    this.setData({ loading: true })
    const status = this.data.mineStatus
    call('member', { action: 'myCoupons', status }, { mock: null }).then((d) => {
      this.setData({ myList: (d && d.list) || [], loading: false })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, claimList: [], myList: [] }, () => this.load(true))
  },

  onMineFilter(e) {
    const mineStatus = e.currentTarget.dataset.key
    if (mineStatus === this.data.mineStatus) return
    this.setData({ mineStatus, myList: [] }, () => this.loadMine())
  },

  onClaim(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.claimList.filter((c) => c.couponId === id)[0]
    if (!hit) return
    if (hit.claimed) {
      wx.showToast({ title: '这张券你已经领过了', icon: 'none' })
      return
    }
    if (hit.soldOut) {
      wx.showToast({ title: '这张券已领完', icon: 'none' })
      return
    }

    wx.showLoading({ title: '领取中', mask: true })
    call('member', { action: 'couponClaim', couponId: id }, { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d || !d.couponId) {
        wx.showToast({ title: '领取失败，请稍后重试', icon: 'none' })
        return
      }
      wx.showToast({ title: '已放入我的券', icon: 'none' })
      this.load(true)
    })
  },

  onUse(e) {
    const scope = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.scope) || 'mall'
    if (scope === 'booking') {
      wx.navigateTo({ url: '/pages/booking/index' })
      return
    }
    if (scope === 'adopt') {
      wx.navigateTo({ url: '/pages/adopt/index' })
      return
    }
    wx.switchTab({ url: '/pages/mall/index' })
  },

  goPoints() {
    wx.navigateTo({ url: '/pages/points/index' })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 领券专区', path: '/pages/coupons/index' }
  }
})
