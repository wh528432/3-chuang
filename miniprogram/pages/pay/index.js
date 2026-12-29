// pages/pay/index.js
// 个人主体小程序没有微信支付，这里是「线下收款」流程：
//   展示应付金额 + 客服微信 → 用户真实转账 → 通知客服 → 管理员后台确认收款
// 全程没有 wx.requestPayment，也没有任何“假装已支付”的分支。
const { call } = require('../../utils/cloud')

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    loading: true,
    kind: 'order',
    canUseCoupon: false,
    couponList: [],
    couponOpen: false,
    couponId: '',
    couponLabel: '',
    orderType: '',
    from: '',
    bookingNo: '',
    id: '',
    outTradeNo: '',
    amountText: '0.00',
    description: '',
    kefu: '',
    kefuHours: '',
    qrcode: '',
    transferNote: '',
    requested: false,
    notifying: false,
    qrOpen: false,
    loadError: '',
    paying: false,
    method: 'demo',
    query: {}
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      query: query || {},
      from: (query && query.from) || ''
    })
    this.loadPreview()
    this.loadKefu()
  },

  // ---------- 优惠券 ----------
  loadCoupons() {
    call('member', { action: 'myCoupons', status: 'unused' }, { mock: null, silent: true }).then((d) => {
      const needScope =
        this.data.orderType === 'booking' ? 'booking' : this.data.orderType === 'adopt' ? 'adopt' : 'mall'
      const list = ((d && d.list) || (Array.isArray(d) ? d : []))
        .filter((c) => (c.scope || 'mall') === needScope)
        .map((c) =>
          Object.assign({}, c, {
            value: Number(c.value) || Number(c.faceValue) || 0,
          minSpend: Number(c.minSpend) || 0,
          faceUnit: c.faceUnit || '元'
        })
      )
      const label = this.data.couponId ? this.data.couponLabel : list.length ? list.length + ' 张可用' : '暂无可用'
      this.setData({ couponList: list, couponLabel: label })
    })
  },

  onCouponOpen() {
    if (!this.data.canUseCoupon) return
    if (!this.data.couponList.length) this.loadCoupons()
    this.setData({ couponOpen: true })
  },

  onCouponClose() {
    this.setData({ couponOpen: false })
  },

  onPickCoupon(e) {
    this.applyCoupon(e.currentTarget.dataset.id)
  },

  onCouponClear() {
    this.applyCoupon('')
  },

  applyCoupon(couponId) {
    const q = this.data.query || {}
    const payload = { action: 'applyCoupon', couponId }
    if (q.orderNo) payload.orderNo = q.orderNo
    if (q.orderId) payload.orderId = q.orderId
    if (q.bookingNo) payload.bookingNo = q.bookingNo
    wx.showLoading({ title: '计算中', mask: true })
    call('pay', payload, { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d) return
      this.setData({
        couponOpen: false,
        couponId: d.couponId || '',
        couponLabel: d.couponId ? '已抵 ' + d.couponName : this.data.couponList.length + ' 张可用',
        amountText: (Math.round(Number(d.payAmount) * 100) / 100).toFixed(2)
      })
      wx.showToast({ title: d.couponId ? '已用券 −¥' + d.couponDiscount : '已取消用券', icon: 'none' })
    })
  },

  onBack2() {
    wx.navigateBack()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  loadPreview() {
    const q = this.data.query || {}
    const payload = { action: 'preview' }
    if (q.orderId) payload.orderId = q.orderId
    if (q.orderNo) payload.orderNo = q.orderNo
    if (q.bookingId) payload.bookingId = q.bookingId
    if (q.bookingNo) payload.bookingNo = q.bookingNo

    // 直接用底层调用，失败时能拿到云函数返回的真实原因
    wx.cloud
      .callFunction({ name: 'pay', data: payload })
      .then((res) => {
        const r = (res && res.result) || {}
        if (!r.ok) {
          this.setData({
            loading: false,
            loadError: r.msg || '没读到这笔单据'
          })
          return null
        }
        return r.data
      })
      .then((d) => {
      if (!d) {
        this.setData({ loading: false })
        return
      }
      if (!d.amount || Number(d.amountText) <= 0) {
        this.setData({ loading: false, loadError: '这笔单据金额为 0，请联系客服核对' })
      }
      this.setData({
        loading: false,
        kind: d.kind,
        canUseCoupon: d.kind === 'order' && d.orderType !== 'vip',
        couponId: d.couponId || '',
        couponLabel: d.couponName ? '已抵 ' + d.couponName : '选择优惠券',
        orderType: d.orderType || '',
        bookingNo: d.bookingNo || '',
        id: d.id || '',
        outTradeNo: d.outTradeNo,
        amountText: d.amountText,
        description: d.description,
        transferNote: d.outTradeNo || ''
      })
    })
  },

  /** 客服微信来自云端配置，没配置就留空（不显示假号码） */
  loadKefu() {
    call('product', { action: 'config', key: 'kefu' }, { mock: null, silent: true }).then((c) => {
      if (!c) return
      this.setData({
        kefu: c.wechat || '',
        kefuHours: c.hours || '',
        qrcode: c.qrcode || ''
      })
    })
  },

  onCopyKefu() {
    if (!this.data.kefu) {
      wx.showToast({ title: '客服微信还没配置', icon: 'none' })
      return
    }
    wx.setClipboardData({ data: this.data.kefu })
  },

  onPickMethod(e) {
    const m = e.currentTarget.dataset.m
    if (m === 'demo' || m === 'offline') this.setData({ method: m })
  },

  /**
   * 演示支付：不产生任何真实扣款，也不调用微信支付接口。
   * 点确认后由云函数把单据标记为已支付（带 demoPaid 标记）。
   */
  onDemoPay() {
    if (this.data.paying) return
    wx.showModal({
      title: '演示支付',
      content:
        '接下来是演示支付：不会真实扣款，也不会调用微信支付。确认后这笔单据会标记为「已支付（演示）」。',
      confirmText: '模拟支付',
      success: (res) => {
        if (!res.confirm) return
        this.doDemoPay()
      }
    })
  },

  doDemoPay() {
    this.setData({ paying: true })
    wx.showLoading({ title: '支付中', mask: true })
    const q = this.data.query || {}
    const payload = { action: 'demoPay' }
    if (q.orderId) payload.orderId = q.orderId
    if (q.orderNo) payload.orderNo = q.orderNo
    if (q.bookingId) payload.bookingId = q.bookingId
    if (q.bookingNo) payload.bookingNo = q.bookingNo

    call('pay', payload, { mock: null })
      .then((d) => {
        wx.hideLoading()
        this.setData({ paying: false })
        if (!d) return
        wx.showToast({ title: '支付成功（演示）', icon: 'success' })
        setTimeout(() => this.goResult(), 700)
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ paying: false })
        wx.showToast({ title: '演示支付失败，请重试', icon: 'none' })
      })
  },

  /** 长按/点击查看收款码大图，可保存到相册后扫码转账 */
  onViewQrcode() {
    if (!this.data.qrcode) {
      wx.showToast({ title: '还没配置收款码', icon: 'none' })
      return
    }
    wx.previewImage({ urls: [this.data.qrcode], current: this.data.qrcode })
  },

  onCopyAmount() {
    wx.setClipboardData({ data: this.data.amountText })
  },

  onCopyNo() {
    if (!this.data.outTradeNo) return
    wx.setClipboardData({ data: this.data.outTradeNo })
  },

  /** 我已经转账了 → 给客服一个明确提醒，状态仍是「待确认收款」 */
  onNotifyTransfer() {
    if (this.data.notifying) return
    if (!this.data.kefu) {
      wx.showModal({
        title: '还没配置客服微信',
        content: '请运营在 configs 集合里把 _id=kefu 的 wechat 填上，用户才知道转给谁。',
        showCancel: false
      })
      return
    }

    this.setData({ notifying: true })
    wx.showLoading({ title: '通知客服', mask: true })

    const isBooking = this.data.kind === 'booking'
    const payload = isBooking
      ? { action: 'requestPay', id: this.data.id }
      : { action: 'requestPay', orderNo: this.data.outTradeNo }

    const fn = isBooking ? 'experience' : 'order'

    call(fn, payload, { mock: null })
      .then((d) => {
        wx.hideLoading()
        this.setData({ notifying: false })
        if (!d) return
        this.setData({ requested: true })
        wx.showModal({
          title: '已通知客服',
          content:
            '转账备注请填单号 ' +
            (this.data.outTradeNo || '') +
            '，转完把截图发给客服（' +
            this.data.kefu +
            '）。客服在后台确认收款后，这笔才会变成「已收款」。',
          confirmText: '知道了',
          showCancel: false,
          success: () => this.goResult()
        })
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ notifying: false })
        wx.showToast({ title: '通知失败，请重试', icon: 'none' })
      })
  },

  goResult() {
    // 从「我的预约」点进来付款的，付完回预约列表
    if (this.data.from === 'bookings') {
      wx.redirectTo({ url: '/pages/my-bookings/index' })
      return
    }
    // 预约相关的单据回预约页，不要用商品订单详情去展示
    if (this.data.kind === 'booking' || this.data.orderType === 'booking') {
      const no = this.data.bookingNo || this.data.outTradeNo
      wx.redirectTo({ url: '/pages/booking-result/index?no=' + no })
      return
    }
    wx.redirectTo({ url: '/pages/order-detail/index?orderNo=' + this.data.outTradeNo })
  }
})
