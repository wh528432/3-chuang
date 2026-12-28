// pages/redeem-list/index.js
const { call } = require('../../utils/cloud')

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'pending', name: '待领取' },
  { key: 'done', name: '已完成' }
]

// 好礼类型 → 标签样式（goods 用默认朱砂色，体验用绿色，券用金色）
const TAG_CLASS = { goods: '', experience: 'tag-green', coupon: 'tag-gold' }

const EMPTY_TEXT = {
  all: { title: '还没有兑换记录', desc: '去积分好礼里兑换一份茶礼，记录会留在这里' },
  pending: { title: '没有待领取的兑换', desc: '兑换成功的好礼会先出现在这里，等待发放' },
  done: { title: '还没有已完成的兑换', desc: '领取完成后的记录会归档在这里' }
}

const fmt = (ts) => {
  if (!ts) return ''
  const d = new Date(Number(ts))
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())
}

function tipOf(r) {
  if (r.status === 'pending') {
    return r.type === 'experience' ? '到园区出示领取码，或联系客服安排时间' : '客服会在 24 小时内联系你安排发放'
  }
  if (r.status === 'done') {
    return r.type === 'coupon' ? '券已放入「我的优惠券」' : '已发放完成'
  }
  return ''
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS.map((t) => Object.assign({}, t, { n: 0 })),
    tab: 'all',
    all: [],
    list: [],
    counts: { all: 0, pending: 0, done: 0 },
    loading: true,
    emptyTitle: EMPTY_TEXT.all.title,
    emptyDesc: EMPTY_TEXT.all.desc
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.load()
  },

  onShow() {
    if (this._shown) this.load()
    this._shown = true
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.tab) return
    this.setData({ tab: key }, () => this.applyTab())
  },

  load() {
    this.setData({ loading: true })
    call('member', { action: 'myRedeems', status: 'all' }, { mock: null, silent: true })
      .then((d) => {
        const all = ((d && d.list) || []).map((r) =>
          Object.assign({}, r, {
            createdAtText: fmt(r.createdAt),
            statusTip: tipOf(r),
            tagClass: TAG_CLASS[r.type] || ''
          })
        )
        this.setData({ loading: false, all }, () => this.applyTab())
      })
      .catch(() => this.setData({ loading: false, all: [] }, () => this.applyTab()))
  },

  applyTab() {
    const all = this.data.all || []
    const tab = this.data.tab
    const counts = {
      all: all.length,
      pending: all.filter((r) => r.status === 'pending').length,
      done: all.filter((r) => r.status === 'done').length
    }
    const tabs = TABS.map((t) => Object.assign({}, t, { n: counts[t.key] || 0 }))
    const list = tab === 'all' ? all : all.filter((r) => r.status === tab)
    const empty = EMPTY_TEXT[tab] || EMPTY_TEXT.all
    this.setData({
      counts,
      tabs,
      list,
      emptyTitle: empty.title,
      emptyDesc: empty.desc
    })
  },

  onGoPoints() {
    wx.navigateTo({
      url: '/pages/points/index',
      fail: () => wx.switchTab({ url: '/pages/member/index' })
    })
  },

  onCopy(e) {
    const code = e.currentTarget.dataset.code
    if (!code) return
    wx.setClipboardData({ data: String(code) })
  }
})
