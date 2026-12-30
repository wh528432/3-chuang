// pages/product/index.js
const catalog = require('../../utils/catalog')
const { call } = require('../../utils/cloud')

const MIN_QTY = 1
// 云函数没给 stock 时的界面安全上限（真实库存拿到后一律以库存为准，不编造库存数字）
const QTY_FALLBACK_MAX = 20

// 真实库存：下单只扣商品级 stock，因此优先取它；没有时再看规格 stock，都没有返回 null（不猜）
function stockOf(p) {
  if (!p) return null
  if (typeof p.stock === 'number') return p.stock
  const spec = (p.specs && p.specs[0]) || null
  if (spec && typeof spec.stock === 'number') return spec.stock
  return null
}

// 数量行右侧的提示：只用真实库存，取不到就不显示
function noteOf(stock, soldOut, atMax) {
  if (soldOut) return '暂时售罄'
  if (atMax) return stock === null ? '已达单次上限' : `仅剩 ${stock} 件`
  if (stock !== null) return `库存 ${stock} 件`
  return ''
}

Page({
  data: {
    statusBarHeight: 20,
    navTemp: 0,
    product: null,
    qty: 1,
    qtyPrev: 1,
    rollInCls: '',
    rollOutCls: '',
    shakeCls: '',
    limWarn: false,
    qtyNote: '',
    maxQty: QTY_FALLBACK_MAX,
    soldOut: false,
    memberPrice: 0,
    memberLabel: '', // 只有拿到真实会员折扣才显示，不再默认按银卡
    sold: 0,
    stock: null
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    // 卡片传参异常时会拿到 "undefined" 字符串，这里先兜住
    let id = (query && query.id) || ''
    if (id === 'undefined' || id === 'null') id = ''
    if (!id) id = 'p-lengpao'
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.load(id)
  },

  load(id) {
    const fallback = catalog.products.find((p) => p.id === id) || catalog.products[0]
    call('product', { action: 'detail', id }, { mock: fallback }).then((p) => {
      const product = p || fallback
      // 会员价只按当前账号真实等级算，取不到会员信息就不显示这一栏
      const app = getApp()
      const member = app && app.globalData && app.globalData.member
      const discount = member && member.discount ? Number(member.discount) : 1
      const memberPrice = discount < 1 ? (product.price * discount).toFixed(1) : 0
      const stock = stockOf(product)
      const soldOut = stock !== null && stock <= 0
      const maxQty = stock === null ? QTY_FALLBACK_MAX : Math.max(MIN_QTY, Math.min(stock, 99))
      this.setData({
        product,
        memberPrice,
        memberLabel: discount < 1 ? `${member.levelName || '会员'} ${discount * 10} 折 · ¥${memberPrice}` : '',
        sold: Number(product.sold) || 0,
        stock,
        soldOut,
        maxQty,
        qty: MIN_QTY,
        qtyPrev: MIN_QTY,
        rollInCls: '',
        rollOutCls: '',
        qtyNote: noteOf(stock, soldOut, MIN_QTY >= maxQty)
      })
    })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) {
      wx.navigateBack()
    } else {
      wx.switchTab({ url: '/pages/home/index' })
    }
  },

  // ---------- 数字步进器：翻滚 / 长按连发 / 越界轻抖 ----------
  rollTo(next) {
    const up = next > this.data.qty
    this._rollPh = this._rollPh ? 0 : 1 // 两套等价关键帧交替，class 变了动画才会重播
    const ph = this._rollPh + 1
    const dir = up ? 'up' : 'dn'
    this.setData({
      qtyPrev: this.data.qty,
      qty: next,
      rollInCls: `ns-in-${dir}-${ph}`,
      rollOutCls: `ns-out-${dir}-${ph}`,
      qtyNote: noteOf(this.data.stock, this.data.soldOut, next >= this.data.maxQty)
    })
  },

  shake() {
    this._shkPh = this._shkPh ? 0 : 1
    this.setData({ shakeCls: `ns-shk-${this._shkPh + 1}`, limWarn: true })
    clearTimeout(this._warnTimer)
    this._warnTimer = setTimeout(() => this.setData({ limWarn: false }), 1000)
  },

  step(d) {
    const { qty, maxQty, soldOut } = this.data
    if (soldOut) {
      this.shake()
      return false
    }
    const next = qty + d
    if (next < MIN_QTY || next > maxQty) {
      this.shake()
      return false
    }
    this.rollTo(next)
    return true
  },

  onQtyStart() {
    this._startAt = Date.now()
    this._held = false
    this._gap = 160
  },

  onQtyTap(e) {
    // 长按连发已经走过一步时，抬手不要再补一步
    if (this._held) {
      this._held = false
      return
    }
    this.step(Number(e.currentTarget.dataset.step) || 0)
  },

  /**
   * 长按连发：bindlongpress 在按住约 350ms 时触发，这里补到「按下满 420ms」才开始连发，
   * 间隔从 160ms 每次 ×0.8 加速到 40ms；到边界即停手并轻抖。
   */
  onQtyHold(e) {
    const d = Number(e.currentTarget.dataset.step) || 0
    this._held = true
    this.clearHold()
    if (!this.step(d)) return
    const wait = Math.max(0, 420 - (Date.now() - (this._startAt || Date.now())))
    const run = () => {
      if (!this.step(d)) return this.clearHold()
      this._gap = Math.max(40, this._gap * 0.8)
      this._rep = setTimeout(run, this._gap)
    }
    this._holdTimer = setTimeout(run, wait)
  },

  onQtyEnd() {
    this.clearHold()
  },

  clearHold() {
    if (this._holdTimer) {
      clearTimeout(this._holdTimer)
      this._holdTimer = null
    }
    if (this._rep) {
      clearTimeout(this._rep)
      this._rep = null
    }
  },

  onHide() {
    this.clearHold()
  },

  onUnload() {
    // 离开页面必须清掉连发与提示定时器，否则会在已销毁的实例上继续 setData
    this.clearHold()
    clearTimeout(this._warnTimer)
  },

  onTrace() {
    wx.navigateTo({ url: '/pages/trace/index' })
  },

  /**
   * 加入购物车：只走云端真实购物车。
   * 云函数不可用时如实报错，不再往本地塞一份假购物车
   * （否则购物车/结算/库存全是两套账）。
   */
  onAddCart() {
    const p = this.data.product
    if (!p) return
    if (this.data.soldOut) {
      wx.showToast({ title: '暂时售罄', icon: 'none' })
      return
    }
    const specName = (p.specs && p.specs[0] && p.specs[0].name) || '标准'
    wx.showLoading({ title: '加入中', mask: true })
    call('order', { action: 'cartAdd', productId: p.id, specName, qty: this.data.qty }, { mock: null })
      .then((r) => {
        wx.hideLoading()
        if (r === null) {
          wx.showToast({ title: '加入失败，请检查网络后重试', icon: 'none' })
          return
        }
        wx.showToast({ title: '已加入购物车', icon: 'success' })
      })
      .catch(() => {
        wx.hideLoading()
        wx.showToast({ title: '加入失败，请稍后重试', icon: 'none' })
      })
  },

  /** 立即购买：直接进结算页（结算页支持 buy-now 入参） */
  onBuy() {
    const p = this.data.product
    if (!p) return
    if (this.data.soldOut) {
      wx.showToast({ title: '暂时售罄', icon: 'none' })
      return
    }
    const specName = (p.specs && p.specs[0] && p.specs[0].name) || '标准'
    wx.navigateTo({
      url: `/pages/checkout/index?productId=${encodeURIComponent(p.id)}&specName=${encodeURIComponent(specName)}&qty=${this.data.qty}`
    })
  },

  onCart() {
    wx.navigateTo({ url: '/pages/cart/index' })
  },

  onShareAppMessage() {
    const p = this.data.product
    return {
      title: p ? `${p.name} · 积庆新茶` : '积庆新茶',
      path: `/pages/product/index?id=${p ? p.id : ''}`,
      imageUrl: p ? p.image : ''
    }
  }
})
