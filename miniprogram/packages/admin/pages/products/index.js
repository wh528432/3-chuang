// packages/admin/pages/products/index.js
// 商品管理：列表（图/名/价/库存/上下架开关）、点开改价改库存、上下架
// 第二个页签是优惠券（新建 / 停用），入口在管理台九宫格
// 列表只来自 products / coupons 集合；云函数不可用时显示「服务未就绪」，不摆示例商品与假销量。
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'product', name: '商品' },
  { key: 'coupon', name: '优惠券' }
]

// 兜底结构：空列表 + offline 标记，不预置任何示例商品/优惠券（销量与已领数必须是真实值）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function dayText(ts) {
  if (!ts) return ''
  const d = new Date(Number(ts))
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function shapeProduct(p) {
  const price = Number(p.price) || 0
  return {
    _id: p._id,
    name: p.name || '未命名商品',
    image: p.image || '',
    price,
    priceText: price.toFixed(2),
    marketPrice: Number(p.marketPrice) || 0,
    stock: Number(p.stock) || 0,
    sold: Number(p.sold) || 0,
    onSale: p.onSale !== false
  }
}

function shapeCoupon(c) {
  const valid = c.valid !== false
  return {
    _id: c._id,
    name: c.name || '优惠券',
    typeText: c.typeText || (c.type === 'amount' ? '满减' : '折扣'),
    valueText: c.valueText || (c.type === 'amount' ? (Number(c.value) || 0).toFixed(2) : (Number(c.value) || 0) * 10 + ' 折'),
    minSpendText: c.minSpendText || String(Number(c.minSpend) || 0),
    scope: c.scope || 'mall',
    scopeText: c.scopeText || '商城通用',
    startAtText: c.startAtText || dayText(c.startAt),
    endAtText: c.endAtText || dayText(c.endAt),
    taken: Number(c.taken) || 0,
    total: Number(c.total) || 0,
    valid,
    statusText: valid ? '生效中' : '已停用'
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'product',
    only: false,
    navTitle: '商品与优惠券',
    loading: false,
    offline: false,
    list: [],
    coupons: [],

    // 改价改库存
    editOpen: false,
    editId: '',
    editName: '',
    editPrice: '',
    editMarketPrice: '',
    editStock: '',

    // 新建优惠券
    couponOpen: false,
    couponName: '',
    couponType: 'amount',
    couponScopes: [
      { k: 'mall', t: '商城通用' },
      { k: 'booking', t: '茶园预约' },
      { k: 'adopt', t: '认养' }
    ],
    couponScope: 'mall',
    couponValue: '',
    couponMin: '',
    couponTotal: ''
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    const tab = TABS.filter((t) => t.key === q.tab)[0] ? q.tab : 'product'
    // only=1：从功能入口进来只显示这一块，不给出“商品/优惠券”切换
    const only = String(q.only || '') === '1'
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      tab,
      only,
      navTitle: only ? (tab === 'coupon' ? '优惠券' : '商品') : '商品与优惠券'
    })
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  load() {
    if (this.data.tab === 'coupon') this.loadCoupons()
    else this.loadProducts()
  },

  loadProducts() {
    const mock = EMPTY_LIST
    this.setData({ loading: true })
    call('admin', { action: 'productList', page: 1, size: 50 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ list: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const list = ((d && d.list) || []).map(shapeProduct)
      this.setData({ list, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  loadCoupons() {
    const mock = EMPTY_LIST
    this.setData({ loading: true })
    call('admin', { action: 'couponList', page: 1, size: 50 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ coupons: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const coupons = ((d && d.list) || []).map(shapeCoupon)
      this.setData({ coupons, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, list: [], coupons: [] }, () => this.load())
  },

  // ---------- 上下架 ----------
  onToggle(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((p) => p._id === id)[0]
    if (!hit) return
    const onSale = !hit.onSale

    call('admin', { action: 'productSave', _id: id, onSale }, { mock: { _id: id, onSale, offline: true } }).then((r) => {
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const list = this.data.list.map((p) => (p._id === id ? shapeProduct(Object.assign({}, p, { onSale })) : p))
      this.setData({ list })
      wx.showToast({ title: onSale ? '已上架' : '已下架', icon: 'none' })
    })
  },

  // ---------- 改价改库存 ----------
  onEdit(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((p) => p._id === id)[0]
    if (!hit) return
    this.setData({
      editOpen: true,
      editId: id,
      editName: hit.name,
      editPrice: String(hit.price),
      editMarketPrice: String(hit.marketPrice || ''),
      editStock: String(hit.stock)
    })
  },

  onEditClose() {
    this.setData({ editOpen: false, editId: '', editName: '', editPrice: '', editMarketPrice: '', editStock: '' })
  },

  onEditPrice(e) {
    this.setData({ editPrice: e.detail.value })
  },

  onEditMarketPrice(e) {
    this.setData({ editMarketPrice: e.detail.value })
  },

  onEditStock(e) {
    this.setData({ editStock: e.detail.value })
  },

  onEditSave() {
    const id = this.data.editId
    const price = Number(this.data.editPrice)
    const stock = Number(this.data.editStock)
    if (!(price >= 0)) {
      wx.showToast({ title: '请填写正确的价格', icon: 'none' })
      return
    }
    if (!(stock >= 0)) {
      wx.showToast({ title: '请填写正确的库存', icon: 'none' })
      return
    }

    const patch = {
      _id: id,
      price,
      stock: Math.floor(stock),
      marketPrice: Number(this.data.editMarketPrice) || 0
    }

    wx.showLoading({ title: '保存中', mask: true })
    call('admin', Object.assign({ action: 'productSave' }, patch), { mock: Object.assign({}, patch, { offline: true }) }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const list = this.data.list.map((p) =>
        p._id === id ? shapeProduct(Object.assign({}, p, patch)) : p
      )
      this.setData({ list, editOpen: false })
      wx.showToast({ title: '已保存', icon: 'none' })
    })
  },

  // ---------- 优惠券 ----------
  onCouponNew() {
    this.setData({
      couponOpen: true,
      couponName: '',
      couponType: 'amount',
      couponScope: 'mall',
      couponValue: '',
      couponMin: '',
      couponTotal: '100'
    })
  },

  onCouponClose() {
    this.setData({ couponOpen: false })
  },

  onCouponType(e) {
    this.setData({ couponType: e.currentTarget.dataset.key })
  },

  onCouponScope(e) {
    this.setData({ couponScope: e.currentTarget.dataset.key })
  },

  onCouponName(e) {
    this.setData({ couponName: e.detail.value })
  },

  onCouponValue(e) {
    this.setData({ couponValue: e.detail.value })
  },

  onCouponMin(e) {
    this.setData({ couponMin: e.detail.value })
  },

  onCouponTotal(e) {
    this.setData({ couponTotal: e.detail.value })
  },

  onCouponSave() {
    const name = String(this.data.couponName || '').trim()
    const type = this.data.couponType
    const value = Number(this.data.couponValue)
    if (!name) {
      wx.showToast({ title: '请填写券名称', icon: 'none' })
      return
    }
    if (!(value > 0)) {
      wx.showToast({ title: '请填写优惠力度', icon: 'none' })
      return
    }
    if (type === 'discount' && value >= 1) {
      wx.showToast({ title: '折扣请填 0.1–0.99', icon: 'none' })
      return
    }

    const payload = {
      action: 'couponSave',
      name,
      type,
      value,
      scope: this.data.couponScope || 'mall',
      minSpend: Number(this.data.couponMin) || 0,
      total: Number(this.data.couponTotal) || 100
    }

    wx.showLoading({ title: '保存中', mask: true })
    // 兜底只报告「没保存成功」：不本地伪造一张不存在的券
    call('admin', payload, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const row = shapeCoupon(r)
      const coupons = [row].concat(this.data.coupons)
      this.setData({ coupons, couponOpen: false })
      wx.showToast({ title: '优惠券已创建', icon: 'none' })
    })
  },

  onCouponToggle(e) {
    const id = e.currentTarget.dataset.id
    const valid = e.currentTarget.dataset.valid
    const hit = this.data.coupons.filter((c) => c._id === id)[0]
    if (!hit) return

    call('admin', { action: 'couponSave', _id: id, valid }, { mock: { _id: id, valid, offline: true } }).then((r) => {
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const coupons = this.data.coupons.map((c) =>
        c._id === id ? Object.assign({}, c, { valid, statusText: valid ? '生效中' : '已停用' }) : c
      )
      this.setData({ coupons })
      wx.showToast({ title: valid ? '已启用' : '已停用', icon: 'none' })
    })
  }
})
