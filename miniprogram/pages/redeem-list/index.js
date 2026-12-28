// pages/redeem-list/index.js
// 我的兑换：状态与普通商品订单一致（待发货 → 待收货 → 已完成），支持申请售后
const { call } = require('../../utils/cloud')

const TABS = [
  { key: 'all', name: '已兑换' },
  { key: 'pending', name: '待发货' },
  { key: 'shipped', name: '待收货' },
  { key: 'done', name: '已完成' },
  { key: 'aftersale', name: '售后' }
]

// 好礼类型 → 标签样式（goods 用默认朱砂色，体验用绿色，券用金色）
const TAG_CLASS = { goods: '', experience: 'tag-green', coupon: 'tag-gold' }

const EMPTY_TEXT = {
  all: { title: '还没有兑换记录', desc: '去积分好礼里兑换一份茶礼，记录会留在这里' },
  pending: { title: '没有待发货的兑换', desc: '兑换成功后，好礼会先出现在这里等待发放' },
  shipped: { title: '没有待收货的兑换', desc: '已发出的好礼会出现在这里' },
  done: { title: '还没有已完成的兑换', desc: '确认收货后的记录会归档在这里' },
  aftersale: { title: '没有售后记录', desc: '如需退换，可在待发货 / 待收货 / 已完成里申请' }
}

const fmt = (ts) => {
  if (!ts) return ''
  const d = new Date(Number(ts))
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())
}

const isClassItem = (r) =>
  r.type === 'experience' && (r.itemId === 'pm-class' || String(r.name || '').indexOf('茶艺课') >= 0)

function tipOf(r) {
  const cls = isClassItem(r)
  if (r.status === 'pending') {
    return cls ? '等待客服确认，确认后会自动完成' : '客服会在 24 小时内联系你安排发货'
  }
  if (r.status === 'shipped') return '已发货，请留意物流'
  if (r.status === 'done') {
    if (r.type === 'coupon') return '券已放入「我的优惠券」'
    if (cls) return '已完成，请添加客服微信安排上课'
    if (r.type === 'experience') return '已放入「我的优惠券」，预约时抵扣 68 元'
    return '已签收完成'
  }
  if (r.status === 'refunding') return '售后已提交，客服会在「售后工单」里处理'
  if (r.status === 'refunded') return '已退款，积分已退回账户'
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
    counts: { all: 0, pending: 0, shipped: 0, done: 0, aftersale: 0 },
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
            tagClass: TAG_CLASS[r.type] || '',
            isClass: isClassItem(r),
            showQr: isClassItem(r) && r.status === 'done',
            canAfterSale:
              ['pending', 'shipped', 'done'].indexOf(r.status) >= 0 && (r.type === 'goods' || isClassItem(r)),
            canConfirm: r.status === 'shipped'
          })
        )
        this.setData({ loading: false, all }, () => this.applyTab())
      })
      .catch(() => this.setData({ loading: false, all: [] }, () => this.applyTab()))
  },

  applyTab() {
    const all = this.data.all || []
    const tab = this.data.tab
    const counts = { all: all.length, pending: 0, shipped: 0, done: 0, aftersale: 0 }
    all.forEach((r) => {
      if (r.status === 'pending') counts.pending++
      if (r.status === 'shipped') counts.shipped++
      if (r.status === 'done') counts.done++
      if (r.status === 'refunding' || r.status === 'refunded') counts.aftersale++
    })
    const tabs = TABS.map((t) => Object.assign({}, t, { n: counts[t.key] || 0 }))
    let list = all
    if (tab === 'aftersale') list = all.filter((r) => r.status === 'refunding' || r.status === 'refunded')
    else if (tab !== 'all') list = all.filter((r) => r.status === tab)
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

  // 确认收货
  onConfirmReceive(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.showModal({
      title: '确认收货',
      content: '确认已经收到这份好礼了吗？',
      confirmText: '确认收货',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('member', { action: 'redeemConfirm', id }, { mock: null }).then((d) => {
          wx.hideLoading()
          if (!d) return
          wx.showToast({ title: '已确认收货', icon: 'success' })
          this.load()
        })
      }
    })
  },

  // 申请售后：一点就提交，并直接拉起客服对话（像微信聊天）
  onAfterSale(e) {
    const id = e.currentTarget.dataset.id
    const redeemNo = e.currentTarget.dataset.no || ''
    if (!id) return
    wx.showLoading({ title: '提交中', mask: true })
    call('member', { action: 'redeemAfterSale', id }, { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d) return
      const ticketId = d.ticketId || ''
      wx.navigateTo({
        url: '/pages/aftersale/index?ticketId=' + encodeURIComponent(ticketId) + '&orderNo=' + encodeURIComponent(redeemNo),
        fail: () => wx.switchTab({ url: '/pages/member/index' })
      })
    })
  },

  // 联系商家：回到这张兑换单自己的售后对话（每单一个工单，不共用）
  onContact(e) {
    const ticketId = e.currentTarget.dataset.ticket
    const redeemNo = e.currentTarget.dataset.no || ''
    if (!ticketId) return
    wx.navigateTo({
      url: '/pages/aftersale/index?ticketId=' + encodeURIComponent(ticketId) + '&orderNo=' + encodeURIComponent(redeemNo),
      fail: () => wx.switchTab({ url: '/pages/member/index' })
    })
  },

  onPreviewQr() {
    wx.previewImage({ urls: ['/images/kefu-wechat.jpg'], current: '/images/kefu-wechat.jpg' })
  }
})
