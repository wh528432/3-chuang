// pages/b2b/index.js
// 合作与寄样：合作类型 + 寄样信息，提交后招商专员 1-3 个工作日联系
const { call } = require('../../utils/cloud')

const COOPS = [
  { k: 'channel', t: '渠道分销', d: '经销代理 · 批量采购', icon: 'ic-leaf-outline', tone: 'red' },
  { k: 'corp', t: '企业团购', d: '节庆礼盒 · 员工福利', icon: 'ic-gift-outline', tone: 'gold' },
  { k: 'hotel', t: '茶室酒店', d: '茶楼酒店 · 长期供货', icon: 'ic-coffee-outline', tone: 'green' }
]

const fmt = (ts) => {
  if (!ts) return ''
  const d = new Date(Number(ts))
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())
}

const STATUS_TEXT = { NEW: '待跟进', FOLLOWED: '已跟进', COOPERATED: '已合作', CLOSED: '已关闭' }

const ORDER_ST = {
  PENDING: '待付款',
  PAID: '已付款',
  SHIPPED: '待收货',
  DONE: '已完成',
  CANCELLED: '已取消',
  CLOSED: '已关闭',
  REFUNDING: '售后中',
  REFUNDED: '已退款'
}
const ORDER_ACTIVE = ['PENDING', 'PAID', 'SHIPPED', 'DONE', 'REFUNDING', 'REFUNDED']

const CITIES = [
  '广州', '深圳', '佛山', '东莞', '珠海', '中山', '惠州', '清远', '英德', '江门', '肇庆', '汕头',
  '北京', '上海', '杭州', '南京', '苏州', '成都', '重庆', '厦门', '福州', '武汉', '长沙',
  '西安', '郑州', '济南', '青岛', '天津', '沈阳', '大连', '昆明', '贵阳', '南宁', '海口',
  '合肥', '南昌', '石家庄', '太原', '兰州', '哈尔滨', '长春', '其他'
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    coops: COOPS,
    coop: 'channel',
    cities: CITIES,
    cityIndex: -1,
    city: '',
    form: { company: '', contact: '', phone: '', demand: '' },
    errField: '',
    tipText: '',
    tipState: '',
    formOk: false,
    submitting: false,
    done: null,
    history: [],
    historyLoading: true,
    quoteOptions: [],
    quoteLabels: [],
    quoteSheet: {
      visible: false,
      inquiryId: '',
      inquiryNo: '',
      optionIndex: 0,
      qty: '',
      price: '',
      note: '',
      submitting: false
    }
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadProducts()
  },

  onShow() {
    this.loadHistory()
    if (!this.data.quoteOptions.length) this.loadProducts()
  },

  onPullDownRefresh() {
    this.loadHistory().then(() => wx.stopPullDownRefresh())
  },

  onUnload() {
    if (this._doneTimer) clearTimeout(this._doneTimer)
  },

  // 我的提交记录：只能看自己 openid 的单
  loadHistory() {
    return call('b2b', { action: 'listMine' }, { mock: null, silent: true })
      .then((d) => {
        const list = ((d && d.list) || []).map((q) => {
          const status = q.status || 'NEW'
          const quote = q.quote || null
          const order = q.order || null
          const orderStatus = order ? order.status || '' : ''
          const orderActive = !!order && ORDER_ACTIVE.indexOf(orderStatus) >= 0
          const canQuote = status === 'FOLLOWED' && !orderActive
          const canPay = !!order && orderStatus === 'PENDING' && !order.payRequested

          let quoteTip = ''
          if (status === 'FOLLOWED') {
            if (orderActive) {
              quoteTip =
                orderStatus === 'PENDING'
                  ? order.payRequested
                    ? '已提交付款，等待客服确认收款'
                    : '账单已生成，请前往付款'
                  : ORDER_ST[orderStatus] || ''
            } else if (order && (orderStatus === 'CANCELLED' || orderStatus === 'CLOSED')) {
              quoteTip = '账单已关闭，可重新提交报价'
            } else if (quote) {
              quoteTip = '已提交报价，等待客服确认'
            } else {
              quoteTip = '客服已跟进，可提交报价'
            }
          }

          const quoteLabel = quote
            ? orderActive
              ? quote.by === 'admin'
                ? '客服已报价'
                : '客服已同意报价'
              : quote.by === 'admin'
                ? '客服报价'
                : '我的报价'
            : ''

          return {
            _id: q._id || q.inquiryNo,
            inquiryNo: q.inquiryNo || '',
            typeText: q.coopType || (q.type === 'sample' ? '寄样申请' : '定制询价'),
            city: q.city || '',
            useCase: q.demand || '',
            company: q.company || '',
            contact: q.contact || '',
            status,
            statusText: STATUS_TEXT[status] || '待跟进',
            tone: status === 'FOLLOWED' ? 'ok' : status === 'COOPERATED' ? 'coop' : status === 'CLOSED' ? 'dim' : 'warn',
            followPhone: q.followPhone || '',
            showWx: (status === 'FOLLOWED' || status === 'COOPERATED') && !!q.followPhone,
            createdAtText: fmt(q.createdAt),

            quote,
            quoteLabel,
            quoteName: quote ? quote.name || '' : '',
            quoteSpecName: quote ? quote.specName || '' : '',
            quoteQty: quote ? quote.qty || 0 : 0,
            quoteUnit: quote ? quote.unit || '' : '',
            quotePriceText: quote ? Number(quote.unitPrice || 0).toFixed(2) : '',
            quoteAmountText: quote ? Number(quote.amount || 0).toFixed(2) : '',
            quoteNote: quote ? quote.note || '' : '',
            canQuote,
            canPay,
            quoteBtnText: quote ? '修改报价' : '提交报价',
            quoteTip,
            orderNo: (order && order.orderNo) || q.orderNo || '',
            orderStatus,
            orderStatusText: order
              ? orderStatus === 'PENDING'
                ? order.payRequested
                  ? '等待客服确认收款'
                  : '待付款'
                : ORDER_ST[orderStatus] || orderStatus
              : ''
          }
        })
        this.setData({ history: list, historyLoading: false })
      })
      .catch(() => this.setData({ history: [], historyLoading: false }))
  },

  // 可报价的商品（含规格），客户选商品 + 数量 + 期望单价
  loadProducts() {
    return call('product', { action: 'list', size: 50 }, { mock: null, silent: true })
      .then((d) => {
        const rows = (d && d.list) || []
        const options = []
        rows.forEach((p) => {
          const specs =
            Array.isArray(p.specs) && p.specs.length ? p.specs : [{ name: '默认规格', price: p.price }]
          specs.forEach((s) => {
            const price = Number(s.price != null ? s.price : p.price) || 0
            options.push({
              productId: p._id || p.id,
              name: p.name || '',
              specName: s.name || '默认规格',
              price,
              label:
                (p.name || '') +
                (s.name && s.name !== '默认规格' ? ' · ' + s.name : '') +
                '  ¥' +
                price.toFixed(2)
            })
          })
        })
        this.setData({ quoteOptions: options, quoteLabels: options.map((o) => o.label) })
      })
      .catch(() => {})
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onCoop(e) {
    const k = e.currentTarget.dataset.k
    if (!k || k === this.data.coop) return
    this.setData({ coop: k, tipText: '', tipState: '' })
  },

  onCity(e) {
    const i = Number(e.detail.value)
    const city = CITIES[i] || ''
    this.setData({ cityIndex: i, city, tipText: '', tipState: '' })
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field
    const next = { ['form.' + field]: e.detail.value }
    if (this.data.errField === field) {
      next.errField = ''
      next.tipState = ''
      next.tipText = ''
    }
    this.setData(next)
  },

  // 本地先校验一遍，与 b2b 云函数同一套规则
  check() {
    const f = this.data.form
    if (!String(f.contact || '').trim()) return { field: 'contact', msg: '请填写联系人姓名' }
    const digits = String(f.phone || '').replace(/\D/g, '')
    if (!/^1[3-9]\d{9}$/.test(digits)) {
      return { field: 'phone', msg: digits.length ? '请输入 11 位手机号' : '请填写联系电话' }
    }
    return null
  },

  onSubmit() {
    if (this.data.submitting || this.data.done) return
    const err = this.check()
    if (err) {
      this.setData({ errField: err.field, tipState: 'err', tipText: err.msg, formOk: false })
      return
    }

    const coop = COOPS.filter((c) => c.k === this.data.coop)[0] || COOPS[0]
    this.setData({ submitting: true, errField: '', tipState: '', tipText: '', formOk: false })

    call(
      'b2b',
      {
        action: 'submit',
        type: 'sample',
        coopType: coop.t,
        city: this.data.city,
        company: this.data.form.company,
        contact: this.data.form.contact,
        phone: this.data.form.phone,
        demand: this.data.form.demand
      },
      { mock: null }
    )
      .then((r) => {
        this.setData({ submitting: false })
        if (!r || !r.inquiryNo) {
          this.setData({ tipState: 'err', tipText: '提交失败，请稍后重试' })
          return
        }
        this.setData({ formOk: true, tipState: 'ok', tipText: r.tip || '已提交' })
        this.loadHistory()
        if (this._doneTimer) clearTimeout(this._doneTimer)
        this._doneTimer = setTimeout(() => this.setData({ done: r }), 800)
      })
      .catch(() => {
        this.setData({ submitting: false, tipState: 'err', tipText: '网络异常，请稍后重试' })
      })
  },

  onCopy(e) {
    wx.setClipboardData({ data: e.currentTarget.dataset.text })
  },

  onAgain() {
    if (this._doneTimer) clearTimeout(this._doneTimer)
    this.setData({
      done: null,
      coop: 'channel',
      city: '',
      cityIndex: -1,
      form: { company: '', contact: '', phone: '', demand: '' },
      errField: '',
      tipState: '',
      tipText: '',
      formOk: false
    })
    this.loadHistory()
  },

  // ---------- 提交报价（已跟进状态） ----------
  onOpenQuote(e) {
    const id = e.currentTarget.dataset.id
    const hit = (this.data.history || []).filter((q) => q._id === id)[0]
    if (!hit) return
    if (!this.data.quoteOptions.length) {
      this.loadProducts()
      wx.showToast({ title: '商品加载中，请稍后再试', icon: 'none' })
      return
    }
    let idx = 0
    const q = hit.quote
    if (q) {
      const found = this.data.quoteOptions.findIndex(
        (o) => o.productId === q.productId && o.specName === q.specName
      )
      if (found >= 0) idx = found
    }
    const opt = this.data.quoteOptions[idx] || null
    this.setData({
      quoteSheet: {
        visible: true,
        inquiryId: id,
        inquiryNo: hit.inquiryNo,
        optionIndex: idx,
        qty: q ? String(q.qty) : '1',
        price: q ? String(q.unitPrice) : opt ? String(opt.price) : '',
        note: q && q.note ? q.note : '',
        submitting: false
      }
    })
  },

  onQuoteClose() {
    this.setData({ 'quoteSheet.visible': false })
  },

  noop() {},

  onQuotePick(e) {
    const i = Number(e.detail.value) || 0
    const opt = this.data.quoteOptions[i] || null
    this.setData({
      'quoteSheet.optionIndex': i,
      'quoteSheet.price': opt ? String(opt.price) : this.data.quoteSheet.price
    })
  },

  onQuoteInput(e) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    this.setData({ ['quoteSheet.' + field]: e.detail.value })
  },

  onQuoteSubmit() {
    const sheet = this.data.quoteSheet
    if (sheet.submitting) return
    const opt = this.data.quoteOptions[sheet.optionIndex] || null
    if (!opt) {
      wx.showToast({ title: '请选择商品', icon: 'none' })
      return
    }
    const qty = Math.floor(Number(sheet.qty) || 0)
    if (!(qty >= 1)) {
      wx.showToast({ title: '请填写正确的数量', icon: 'none' })
      return
    }
    const price = Math.round((Number(sheet.price) || 0) * 100) / 100
    if (!(price > 0)) {
      wx.showToast({ title: '请填写报价单价', icon: 'none' })
      return
    }
    this.setData({ 'quoteSheet.submitting': true })
    call(
      'b2b',
      {
        action: 'submitQuote',
        inquiryId: sheet.inquiryId,
        productId: opt.productId,
        specName: opt.specName,
        qty,
        price,
        note: sheet.note
      },
      { mock: null }
    )
      .then((r) => {
        this.setData({ 'quoteSheet.submitting': false })
        if (!r) return
        this.setData({ 'quoteSheet.visible': false })
        wx.showToast({ title: '已提交报价', icon: 'success' })
        this.loadHistory()
      })
      .catch(() => {
        this.setData({ 'quoteSheet.submitting': false })
        wx.showToast({ title: '网络异常，请重试', icon: 'none' })
      })
  },

  onGoPay(e) {
    const no = e.currentTarget.dataset.no
    if (!no) return
    wx.navigateTo({ url: '/pages/pay/index?orderNo=' + no })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 合作与寄样', path: '/pages/b2b/index' }
  }
})
