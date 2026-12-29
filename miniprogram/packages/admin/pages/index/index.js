// packages/admin/pages/index/index.js
// 管理台首页：身份卡 / 8 项指标看板 / 近 7 天 GMV 纯 CSS 柱状图 / 九宫格入口
// 指标一律来自真实订单与真实行为；没有示例数字。云函数未部署时走「服务未就绪」空态，
// 非管理员走「无权限」空态。
const { call } = require('../../../../utils/cloud')

const ENTRIES = [
  { key: 'orders', name: '订单', icon: 'ic-shopping-cart-outline', url: '/packages/admin/pages/orders/index' },
  { key: 'products', name: '商品', icon: 'ic-coffee-outline', url: '/packages/admin/pages/products/index' },
  { key: 'sessions', name: '档期', icon: 'ic-calendar-outline', url: '/packages/admin/pages/sessions/index?tab=session&only=1' },
  { key: 'verify', name: '预约核销', icon: 'ic-qrcode-outline', url: '/packages/admin/pages/sessions/index?tab=booking&only=1' },
  { key: 'trace', name: '溯源', icon: 'ic-search-outline', url: '/packages/admin/pages/trace/index' },
  { key: 'tree', name: '茶树', icon: 'ic-plant-outline', url: '/packages/admin/pages/trace/index?tab=tree' },
  { key: 'review', name: '内容审核', icon: 'ic-leaf-outline', url: '/packages/admin/pages/review/index' },
  { key: 'tickets', name: '售后工单', icon: 'ic-users-outline', url: '/packages/admin/pages/tickets/index' },
  { key: 'redeems', name: '积分兑换', icon: 'ic-gift-outline', url: '/packages/admin/pages/redeems/index' },
  { key: 'b2b', name: 'B 端询价', icon: 'ic-users-outline', url: '/packages/admin/pages/b2b/index' },
  { key: 'coupon', name: '优惠券', icon: 'ic-gift-outline', url: '/packages/admin/pages/products/index?tab=coupon' },
  { key: 'vip', name: '会员开卡', icon: 'ic-user-outline', url: '/packages/admin/pages/member/index' },
  { key: 'vipcards', name: '开卡记录', icon: 'ic-calendar-outline', url: '/packages/admin/pages/vipcards/index' },
  { key: 'productqr', name: '商品二维码', icon: 'ic-qrcode-outline', url: '/packages/admin/pages/productqr/index' }
]

const METRICS = [
  { key: 'gmvToday', label: '今日 GMV', unit: '¥', money: true },
  { key: 'ordersToday', label: '今日单量' },
  { key: 'pendingShip', label: '待发货', alert: true },
  { key: 'pendingAfterSale', label: '待处理售后', alert: true },
  { key: 'bookingsToday', label: '今日预约' },
  { key: 'pendingVerify', label: '待核销' },
  { key: 'newUsersToday', label: '今日新增会员' },
  { key: 'pendingPosts', label: '待审内容', alert: true }
]

// 兜底身份：只有「服务没通」这一个事实，不冒充管理员、不留编造的姓名
const OFFLINE_ME = { isAdmin: false, role: '', roleText: '', name: '', offline: true }

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

// 结构完整、数值全 0：柱状图骨架照常渲染，但没有一笔假 GMV
function emptyGmv7() {
  const out = []
  for (let i = -6; i <= 0; i++) {
    const d = new Date(Date.now() + i * 86400000)
    const date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    out.push({ date, label: date.slice(5).replace('-', '/'), value: 0, valueText: '0.00' })
  }
  return out
}

// 云函数不可用时的兜底：所有指标 0 + offline 标记，页面据此显示「服务未就绪」
const OFFLINE_OVERVIEW = { date: '', gmvToday: 0, gmvTodayText: '0.00', gmvWeekText: '0.00', ordersToday: 0, pendingShip: 0, pendingAfterSale: 0, bookingsToday: 0, pendingVerify: 0, newUsersToday: 0, pendingPosts: 0, gmv7: emptyGmv7(), offline: true }

// 柱顶数值要短到塞得进 84rpx 的列宽
function shortNum(v) {
  const n = Number(v) || 0
  if (n <= 0) return '—'
  if (n >= 10000) return Math.round(n / 1000) + 'k'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(Math.round(n))
}

function decorateEntries(badges) {
  const b = badges || {}
  return ENTRIES.map((e) => Object.assign({}, e, { badge: Number(b[e.key]) || 0 }))
}

function toNum(v) {
  const n = Number(v)
  return isFinite(n) ? n : 0
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    loading: true,
    forceDeny: false,
    offline: false,
    isAdmin: true,
    me: {},
    today: '',
    metrics: [],
    gmv7: [],
    gmvWeekText: '0.00',
    entries: []
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const forceDeny = !!(query && query.state === 'deny')
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      forceDeny,
      entries: decorateEntries({})
    })
    // ?state=deny 用于验收「无权限」空态
    if (forceDeny) {
      this.setData({ loading: false, isAdmin: false, metrics: [], gmv7: [] })
      return
    }
    this.load()
  },

  onGoLogin() {
    wx.redirectTo({ url: '/packages/admin/pages/login/index' })
  },

  onPullDownRefresh() {
    if (this.data.forceDeny) {
      wx.stopPullDownRefresh()
      return
    }
    this.setData({ offline: false })
    this.load()
  },

  onRetry() {
    this.setData({ offline: false })
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  load() {
    this.setData({ loading: true })
    call('admin', { action: 'whoami' }, { mock: OFFLINE_ME }).then((me) => {
      const offline = !!(me && me.offline)
      const isAdmin = !!me && !!me.isAdmin && !offline
      this.setData({ me: offline ? {} : me || {}, isAdmin, offline, loading: false })
      wx.stopPullDownRefresh()
      if (isAdmin) {
        this.loadOverview()
      } else {
        this.setData({ metrics: [], gmv7: [], entries: decorateEntries({}) })
      }
    })
  },

  loadOverview() {
    call('admin', { action: 'overview' }, { mock: OFFLINE_OVERVIEW }).then((d) => {
      if (!d || d.offline) {
        this.setData({ offline: true, metrics: [], gmv7: [] })
        return
      }
      this.applyOverview(d)
    })
  },

  applyOverview(d) {
    const metrics = METRICS.map((m) => {
      const raw = toNum(d[m.key])
      return {
        key: m.key,
        label: m.label,
        unit: m.unit || '',
        value: m.money ? raw.toFixed(2) : String(raw),
        alert: !!m.alert && raw > 0
      }
    })

    const src = Array.isArray(d.gmv7) ? d.gmv7 : []
    let max = 0
    src.forEach((x) => {
      max = Math.max(max, toNum(x.value))
    })
    const gmv7 = src.map((x, i) => {
      const value = toNum(x.value)
      return {
        date: x.date,
        label: x.label,
        valText: shortNum(value),
        zero: value <= 0,
        today: i === src.length - 1,
        pct: max > 0 ? Math.max(3, Math.round((value / max) * 100)) : 0
      }
    })

    this.setData({
      metrics,
      gmv7,
      gmvWeekText: d.gmvWeekText || '0.00',
      today: d.date || '',
      entries: decorateEntries({
        orders: toNum(d.pendingShip) + toNum(d.pendingAfterSale),
        review: toNum(d.pendingPosts),
        verify: toNum(d.pendingVerify)
      })
    })
  },

  onEntry(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    wx.navigateTo({ url })
  }
})
