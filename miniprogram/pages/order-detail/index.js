// pages/order-detail/index.js
// 订单详情：状态头 / 商品清单 / 金额明细 / 收货信息 / 订单号与时间 / 底部操作
// 数据全部来自 order 云函数；用户侧没有支付按钮，只有「联系客服确认收款」。
const { call } = require('../../utils/cloud')

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

// 客服微信从云端 configs/kefu 读取；未配置时为空，页面只保留「联系客服」入口，不硬编码假微信号
const { getKefu, kefuText } = require('../../utils/config')
let KEFU_WECHAT = ''

// 云函数没给 statusText 时的兜底文案
const STATUS_TEXT = {
  PENDING: '待客服确认收款',
  PAID: '待发货',
  SHIPPED: '待收货',
  DONE: '已完成',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}

const STATUS_EN = {
  PENDING: 'TO CONFIRM',
  PAID: 'TO SHIP',
  SHIPPED: 'IN TRANSIT',
  DONE: 'COMPLETED',
  CLOSED: 'CLOSED',
  REFUNDING: 'AFTER SALE',
  REFUNDED: 'REFUNDED'
}

const STATUS_SUB = {
  PENDING: '请在微信里联系客服确认收款，确认后我们安排发货',
  PAID: '已确认收款，正在备货，48 小时内从英德茶厂发出',
  SHIPPED: '顺丰运送中，签收前请检查包装是否完好',
  DONE: '订单已完成，愿这一杯合你口味',
  CLOSED: '订单已关闭，库存已经释放',
  REFUNDING: '售后申请已提交，客服 24 小时内联系你',
  REFUNDED: '退款已原路退回，1-3 个工作日到账'
}

// 补齐展示字段（只用云函数返回的真实值）
function decorate(o) {
  const status = o.status || 'PENDING'
  const items = (o.items || []).map((it) => {
    const price = round2(it.price)
    const qty = Math.max(1, Number(it.qty) || 1)
    return {
      productId: it.productId,
      key: `${it.productId}_${it.specName}`,
      name: it.name,
      image: it.image,
      specName: it.specName,
      price,
      priceText: price.toFixed(2),
      qty,
      lineTotalText: round2(price * qty).toFixed(2)
    }
  })
  const qty = items.reduce((s, it) => s + it.qty, 0)
  const goodsAmount = round2(
    o.goodsAmount != null ? o.goodsAmount : items.reduce((s, it) => s + it.price * it.qty, 0)
  )
  const freight = round2(o.freight)
  const discount = round2(o.discount)
  const payAmount = round2(o.payAmount != null ? o.payAmount : goodsAmount - discount + freight)

  return {
    orderNo: o.orderNo || '',
    status,
    statusText: o.statusText || STATUS_TEXT[status] || status,
    statusEn: STATUS_EN[status] || '',
    headSub: STATUS_SUB[status] || '',
    items,
    qty,
    goodsAmount,
    goodsAmountText: goodsAmount.toFixed(2),
    freight,
    freightText: freight.toFixed(2),
    discount,
    discountText: discount.toFixed(2),
    payAmount,
    payAmountText: o.payAmountText || payAmount.toFixed(2),
    address: o.address || null,
    remark: o.remark || '',
    expressText:
      o.express && o.express.no ? `${o.express.company || '快递'} ${o.express.no}` : '',
    createdAtText: o.createdAtText || '',
    paidAtText: o.paidAtText || '',
    shippedAtText: o.shippedAtText || '',
    doneAtText: o.doneAtText || '',
    payRequestedAtText: o.payRequestedAtText || '',
    payRequested: !!(o.payRequestedAt || o.claimedPaid),
    canGoPay:
      o.canGoPay !== undefined
        ? !!o.canGoPay
        : status === 'PENDING' && !o.payRequestedAt && !o.claimedPaid,
    canRequestPay:
      o.canRequestPay !== undefined
        ? !!o.canRequestPay
        : status === 'PENDING' && !!(o.payRequestedAt || o.claimedPaid),
    canPay: o.canRequestPay !== undefined ? !!o.canRequestPay : status === 'PENDING',
    canCancel: o.canCancel !== undefined ? !!o.canCancel : status === 'PENDING',
    canConfirm: o.canConfirm !== undefined ? !!o.canConfirm : status === 'SHIPPED',
    canRefund:
      o.canRefund !== undefined
        ? !!o.canRefund
        : ['PAID', 'SHIPPED', 'DONE'].indexOf(status) >= 0
  }
}

/**
 * 物流时间轴数据：优先用 order.detail 里真实的物流节点（logistics / traces）；
 * 云函数只回订单本身时，就只用订单自己的时间戳还原节点 ——
 * 没有发货就没有这一块，绝不编造「派送中」和网点地址。
 */
function buildTimeline(o, raw) {
  const rawNodes = Array.isArray(raw.logistics)
    ? raw.logistics
    : Array.isArray(raw.traces)
      ? raw.traces
      : []
  if (rawNodes.length) {
    const nodes = rawNodes
      .filter((n) => n && (n.title || n.desc || n.time || n.timeText || n.createdAtText))
      .map((n, i) => ({
        key: 'lg' + i,
        t: n.title || n.desc || '',
        desc: n.title && n.desc ? n.desc : '',
        time: n.time || n.timeText || n.createdAtText || ''
      }))
    return { nodes, show: nodes.length > 0 }
  }

  const nodes = []
  if (o.doneAtText) nodes.push({ key: 'done', t: '交易完成', time: o.doneAtText, desc: '' })
  if (o.shippedAtText) {
    nodes.push({ key: 'shipped', t: '已发货', time: o.shippedAtText, desc: o.expressText })
  }
  if (o.paidAtText) nodes.push({ key: 'paid', t: '已确认收款', time: o.paidAtText, desc: '' })
  if (o.createdAtText) nodes.push({ key: 'created', t: '已下单', time: o.createdAtText, desc: '' })
  const shippedLike = o.status === 'SHIPPED' || o.status === 'DONE'
  return { nodes, show: shippedLike && nodes.length > 0 }
}

Page({
  data: {
    statusBarHeight: 20,
    isBooking: false,
    navTotal: 64,
    orderNo: '',
    order: null,
    tlNow: null,
    tlRest: [],
    tlOpen: false,
    loaded: false,
    hasAction: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      orderNo: q.orderNo || q.id || ''
    })

    // 客服微信来自云端配置，没配置就保持空（不显示假号码）
    getKefu().then((c) => {
      if (c && c.wechat) KEFU_WECHAT = c.wechat
    })
  },

  onShow() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  load() {
    const orderNo = this.data.orderNo
    if (!orderNo) {
      this.setData({ order: null, loaded: true, hasAction: false })
      return
    }
    call('order', { action: 'detail', orderNo }, { mock: null }).then((d) => {
      if (!d) {
        this.setData({ order: null, tlNow: null, tlRest: [], loaded: true, hasAction: false })
        return
      }
      const order = decorate(d)
      this.setData({ isBooking: order.orderType === 'booking' })
      const tl = buildTimeline(order, d)
      this.setData({
        order,
        tlNow: tl.show ? tl.nodes[0] : null,
        tlRest: tl.show ? tl.nodes.slice(1) : [],
        tlOpen: tl.show ? this.data.tlOpen : false,
        loaded: true,
        hasAction: !!(order.canPay || order.canCancel || order.canConfirm || order.canRefund)
      })
    })
  },

  onTlToggle() {
    this.setData({ tlOpen: !this.data.tlOpen })
  },

  onProduct(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/product/index?id=${id}` })
  },

  /** 联系客服确认收款：只提醒客服，不改订单状态 */
  /** 去支付：跳支付页，微信支付或线下转账 */
  onGoPay() {
    const no = this.data.orderNo || (this.data.order && this.data.order.orderNo)
    if (!no) {
      wx.showToast({ title: '缺少订单号', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/pay/index?orderNo=' + no })
  },

  onRequestPay() {
    const order = this.data.order
    if (!order) return
    call('order', { action: 'requestPay', orderNo: order.orderNo }, { mock: null }).then((r) => {
      if (!r) return
      const wechat = r.kefuWechat || KEFU_WECHAT
      wx.showModal({
        title: '已提醒客服',
        content: (r.tip || '请联系客服确认收款') + '\n客服微信：' + wechat + '\n确认收款后我们安排发货。',
        confirmText: '复制微信号',
        cancelText: '关闭',
        success: (res) => {
          if (res.confirm) wx.setClipboardData({ data: wechat })
        }
      })
      this.load()
    })
  },

  onCancel() {
    const order = this.data.order
    if (!order) return
    wx.showModal({
      title: '取消订单',
      content: '取消后库存会立即释放，确定取消这一单吗？',
      confirmText: '取消订单',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('order', { action: 'cancel', orderNo: order.orderNo }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '订单已取消', icon: 'none' })
          this.load()
        })
      }
    })
  },

  onConfirm() {
    const order = this.data.order
    if (!order) return
    wx.showModal({
      title: '确认收货',
      content: '确认已收到茶品？确认后订单完成。',
      confirmText: '确认收货',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('order', { action: 'confirm', orderNo: order.orderNo }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '已确认收货', icon: 'none' })
          // 确认收货后跳到「我的订单 → 已完成」
          setTimeout(() => {
            wx.redirectTo({ url: '/pages/order-list/index?status=DONE' })
          }, 600)
        })
      }
    })
  },

  onRefund() {
    const order = this.data.order
    if (!order) return
    wx.showModal({
      title: '申请售后',
      content: '默认按「七天无理由」提交，客服 24 小时内联系你确认。',
      confirmText: '提交申请',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '提交中', mask: true })
        call(
          'order',
          { action: 'refund', orderNo: order.orderNo, reason: '七天无理由' },
          { mock: null }
        ).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '售后已提交', icon: 'none' })
          this.load()
        })
      }
    })
  },

  onService() {
    const no = (this.data.order && (this.data.order.orderNo || this.data.order.orderNo)) || ''
    wx.navigateTo({
      url: '/pages/aftersale/index' + (no ? '?orderNo=' + no : '')
    })
  },

  goOrders() {
    wx.redirectTo({ url: '/pages/order-list/index?status=all' })
  },

  onShareAppMessage() {
    const order = this.data.order
    const first = order && order.items && order.items[0]
    return {
      title: '积庆新茶 · 一份来自英德的新茶',
      path: first ? `/pages/product/index?id=${first.productId}` : '/pages/home/index'
    }
  }
})
