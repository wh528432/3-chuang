// pages/cart/index.js
// 购物车：勾选 / 步进器 / 删除 / 全选 / 结算。全部读写 order 云函数的真实购物车，
// 不在本地存任何购物车快照。
const { call } = require('../../utils/cloud')

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

// 统一补齐派生字段
function normalize(raw) {
  const list = ((raw && raw.list) || []).map((it) => {
    const price = round2(it.price)
    const qty = Math.max(1, Number(it.qty) || 1)
    const stock = typeof it.stock === 'number' ? it.stock : null
    const soldOut = !!it.offSale || (stock !== null && stock <= 0)
    return Object.assign({}, it, {
      price,
      priceText: price.toFixed(2),
      qty,
      checked: it.checked !== false,
      offSale: !!it.offSale,
      // 数量上限只按真实库存（没有库存字段时用购物车接口的硬上限 99）
      max: stock === null ? 99 : Math.max(1, Math.min(99, stock)),
      soldOut,
      prev: qty,
      inCls: '',
      outCls: '',
      shakeCls: '',
      qtyNote: soldOut ? '暂时售罄' : '',
      noteWarn: soldOut
    })
  })
  const base = raw && raw.totalText !== undefined ? raw : summarize(list)
  return Object.assign(base, { list })
}

function summarize(list) {
  let total = 0
  let count = 0
  let allChecked = list.length > 0
  list.forEach((it) => {
    if (it.checked && !it.offSale) {
      total += it.price * it.qty
      count++
    } else {
      allChecked = false
    }
  })
  total = round2(total)
  return { list, total, totalText: total.toFixed(2), count, allChecked }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    list: [],
    total: 0,
    totalText: '0.00',
    count: 0,
    allChecked: false,
    memberText: '',
    freightText: '满 ¥99 包邮'
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const member = (app && app.globalData && app.globalData.member) || null
    const memberText =
      member && member.levelName && member.discount
        ? member.levelName + ' · 正价 ' + member.discount * 10 + ' 折，结算时自动抵扣'
        : ''
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44, memberText })
  },

  onShow() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onHide() {
    this.clearHold()
  },

  onUnload() {
    // 定时器必须清掉：离开页面后在已销毁实例上 setData 会报警，连发的递归更会一直跑
    this._gone = true
    this.clearHold()
    clearTimeout(this._syncTimer)
    clearTimeout(this._warnTimer)
    // 还没回写的数量当场补一次，避免连发到一半离开页面把改动丢了
    if (this._dirty && Object.keys(this._dirty).length) this.flushQty()
  },

  load() {
    call('order', { action: 'cartList' }, { mock: null }).then((d) => {
      const data = normalize(d)
      this.setData({
        list: data.list,
        total: data.total,
        totalText: data.totalText || round2(data.total).toFixed(2),
        count: data.count,
        allChecked: !!data.allChecked
      })
    })
  },

  onToggle(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.list.filter((it) => it._id === id)[0]
    if (!hit || hit.offSale) return
    call('order', { action: 'cartUpdate', id, checked: !hit.checked }, { mock: null }).then((r) => {
      if (r) this.load()
    })
  },

  // ---------- 数字步进器：翻滚 / 长按连发 / 越界轻抖 ----------
  rollRow(i, next) {
    const it = this.data.list[i]
    if (!it) return
    const up = next > it.qty
    this._rollPh = this._rollPh ? 0 : 1 // 两套等价关键帧交替，class 变了动画才会重播
    const ph = this._rollPh + 1
    const dir = up ? 'up' : 'dn'
    this.setData({
      [`list[${i}].prev`]: it.qty,
      [`list[${i}].qty`]: next,
      [`list[${i}].inCls`]: `ns-in-${dir}-${ph}`,
      [`list[${i}].outCls`]: `ns-out-${dir}-${ph}`,
      [`list[${i}].qtyNote`]: next >= it.max ? '已达可购上限' : '',
      [`list[${i}].noteWarn`]: next >= it.max
    })
    // 先本地算一遍合计（金额最终仍以服务端结算为准），再把最终数量回写云端
    const s = summarize(this.data.list)
    this.setData({ total: s.total, totalText: s.totalText, count: s.count, allChecked: s.allChecked })
    this.queueSync(i)
  },

  rowShake(i) {
    const it = this.data.list[i]
    if (!it) return
    this._shkPh = this._shkPh ? 0 : 1
    this.setData({
      [`list[${i}].shakeCls`]: `ns-shk-${this._shkPh + 1}`,
      [`list[${i}].qtyNote`]: it.soldOut ? '暂时售罄' : '已达可购上限',
      [`list[${i}].noteWarn`]: true
    })
    clearTimeout(this._warnTimer)
    this._warnTimer = setTimeout(() => {
      this.setData({
        [`list[${i}].shakeCls`]: '',
        [`list[${i}].qtyNote`]: it.soldOut ? '暂时售罄' : '',
        [`list[${i}].noteWarn`]: it.soldOut
      })
    }, 1000)
  },

  stepRow(i, d) {
    const it = this.data.list[i]
    if (!it) return false
    if (it.soldOut) {
      this.rowShake(i)
      return false
    }
    const next = Math.min(it.max, Math.max(1, it.qty + d))
    if (next === it.qty) {
      this.rowShake(i)
      return false
    }
    this.rollRow(i, next)
    return true
  },

  /** 连发时的数量先本地走，连发结束 420ms 后合并成一次云端写，最终仍以云端列表为准 */
  queueSync(i) {
    const it = this.data.list[i]
    if (!it) return
    this._dirty = this._dirty || {}
    this._dirty[it._id] = it.qty
    clearTimeout(this._syncTimer)
    this._syncTimer = setTimeout(() => this.flushQty(), 420)
  },

  flushQty() {
    const dirty = this._dirty || {}
    const ids = Object.keys(dirty)
    this._dirty = {}
    if (!ids.length) return
    const tasks = ids.map((id) =>
      call('order', { action: 'cartUpdate', id, qty: dirty[id] }, { mock: null })
    )
    Promise.all(tasks).then(() => {
      if (!this._gone) this.load()
    })
  },

  onQtyStart() {
    this._startAt = Date.now()
    this._held = false
    this._gap = 160
  },

  onQtyTap(e) {
    if (this._held) {
      this._held = false
      return
    }
    this.stepRow(Number(e.currentTarget.dataset.index), Number(e.currentTarget.dataset.step) || 0)
  },

  /**
   * 长按连发：bindlongpress 约 350ms 触发，这里补到「按下满 420ms」再连发，
   * 间隔 160ms 每次 ×0.8 加速到 40ms；越界即停手并轻抖。
   */
  onQtyHold(e) {
    const i = Number(e.currentTarget.dataset.index)
    const d = Number(e.currentTarget.dataset.step) || 0
    this._held = true
    this.clearHold()
    if (!this.stepRow(i, d)) return
    const wait = Math.max(0, 420 - (Date.now() - (this._startAt || Date.now())))
    const run = () => {
      if (!this.stepRow(i, d)) return this.clearHold()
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

  onAllCheck() {
    const target = !this.data.allChecked
    const picked = this.data.list.filter((it) => !it.offSale)
    if (!picked.length) return
    const tasks = picked.map((it) =>
      call('order', { action: 'cartUpdate', id: it._id, checked: target }, { mock: null })
    )
    Promise.all(tasks).then(() => this.load())
  },

  onRemove(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '移出购物车',
      content: '确定要删除这件商品吗？',
      confirmText: '删除',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        call('order', { action: 'cartRemove', ids: [id] }, { mock: null }).then((r) => {
          if (r) this.load()
        })
      }
    })
  },

  onProduct(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/product/index?id=${id}` })
  },

  onSettle() {
    const picked = this.data.list.filter((it) => it.checked && !it.offSale)
    if (!picked.length) {
      wx.showToast({ title: '请先勾选商品', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/checkout/index?from=cart' })
  },

  goMall() {
    wx.switchTab({ url: '/pages/mall/index' })
  }
})
