// pages/redeem-list/index.js
const { call } = require('../../utils/cloud')

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'pending', name: '待领取' },
  { key: 'done', name: '已完成' }
]

const fmt = (ts) => {
  if (!ts) return ''
  const d = new Date(Number(ts))
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'all',
    list: [],
    loading: false
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.load()
  },

  onShow() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.tab) return
    this.setData({ tab: key }, () => this.load())
  },

  load() {
    this.setData({ loading: true })
    call('member', { action: 'myRedeems', status: this.data.tab }, { mock: null, silent: true })
      .then((d) => {
        const list = ((d && d.list) || []).map((r) =>
          Object.assign({}, r, {
            createdAtText: fmt(r.createdAt),
            statusTip:
              r.status === 'pending'
                ? r.type === 'experience'
                  ? '到园区出示领取码，或联系客服安排时间'
                  : '客服会在 24 小时内联系你安排发放'
                : r.status === 'done'
                  ? r.type === 'coupon'
                    ? '券已放入「我的优惠券」'
                    : '已发放完成'
                  : ''
          })
        )
        this.setData({ loading: false, list })
      })
      .catch(() => this.setData({ loading: false, list: [] }))
  },

  onCopy(e) {
    const code = e.currentTarget.dataset.code
    if (!code) return
    wx.setClipboardData({ data: String(code) })
  }
})