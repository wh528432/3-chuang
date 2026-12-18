// pages/points-detail/index.js
// 积分明细：当前积分、过期提示、流水全部来自 member 云函数，取不到就空态。
const { call } = require('../../utils/cloud')

const FILTERS = [
  { key: 'all', name: '全部' },
  { key: 'earn', name: '获得' },
  { key: 'spend', name: '消耗' }
]

function fmtNum(n) {
  const v = Math.max(0, Math.round(Number(n) || 0))
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    filters: FILTERS,
    filter: 'all',
    loaded: false,
    points: 0,
    pointsText: '—',
    expiring: 0,
    logs: [],
    page: 1,
    hasMore: false,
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
    // 从兑换 / 签到返回时刷新积分与流水
    if (this.entered) this.load(true)
    this.entered = true
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.navigateTo({ url: '/pages/points/index' })
  },

  onPullDownRefresh() {
    this.load(true)
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading) return
    this.load(false)
  },

  load(reset) {
    if (this.data.loading) return
    const page = reset ? 1 : this.data.page
    const type = this.data.filter === 'all' ? '' : this.data.filter
    this.setData({ loading: true })

    call('member', { action: 'pointsLog', page, type }, { mock: null }).then((d) => {
      const rows = (d && d.list) || []
      const list = reset ? rows : this.data.logs.concat(rows)
      const hasPoints = d && typeof d.points === 'number'
      const points = hasPoints ? d.points : this.data.points
      const expiring = d && typeof d.expiring === 'number' ? d.expiring : 0

      this.setData({
        loaded: !!d,
        logs: list,
        page,
        hasMore: !!(d && d.hasMore),
        points,
        pointsText: hasPoints ? fmtNum(points) : '—',
        expiring,
        loading: false
      })
      wx.stopPullDownRefresh()
    })
  },

  onFilter(e) {
    const filter = e.currentTarget.dataset.key
    if (filter === this.data.filter) return
    this.setData({ filter, logs: [], page: 1, hasMore: false }, () => this.load(true))
  },

  goMall() {
    wx.navigateTo({ url: '/pages/points/index' })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 我的积分', path: '/pages/points/index' }
  }
})