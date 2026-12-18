// pages/b2b/index.js
const { call } = require('../../utils/cloud')

const CAPS = [
  { icon: 'ic-coffee-outline', t: '定制茶底', d: '按门店设备与风味目标，调发酵度与拼配比例' },
  { icon: 'ic-leaf-outline', t: '免费寄样', d: '500g 以内样品 3 个工作日内寄出，含冲煮参数卡' },
  { icon: 'ic-qrcode-outline', t: '报告可查', d: '每批附第三方全项检测与一物一码溯源' }
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    caps: CAPS,
    type: 'inquiry',
    form: { company: '', contact: '', phone: '', qty: '', demand: '' },
    errField: '',
    tipText: '',
    tipState: '',
    phoneShkCls: '',
    formOk: false,
    reports: [],
    submitting: false,
    done: null
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadReports()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onUnload() {
    clearTimeout(this._shkTimer)
    clearTimeout(this._doneTimer)
  },

  loadReports() {
    // 报告只来自后台真实录入；没有就显示空态，不编造报告号
    call('b2b', { action: 'reports' }, { mock: { list: [] } }).then((d) => {
      this.setData({ reports: (d && d.list) || [] })
    })
  },

  // ---------- 表单 ----------
  onType(e) {
    this.setData({
      type: e.currentTarget.dataset.type,
      errField: '',
      tipState: '',
      tipText: '',
      formOk: false
    })
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field
    const next = { ['form.' + field]: e.detail.value }
    // 正在报错的那一行，一输入就撤掉红字（提示位高度固定，卡片不会被撑高）
    if (this.data.errField === field) {
      next.errField = ''
      next.tipState = ''
      next.tipText = ''
    }
    this.setData(next)
  },

  // 与 b2b 云函数同一套规则，先在本地拦一道，红字提示而不弹 toast
  check() {
    const f = this.data.form
    if (!String(f.contact || '').trim()) return { field: 'contact', msg: '请先填写联系人' }
    const digits = String(f.phone || '').replace(/\D/g, '')
    if (!/^1[3-9]\d{9}$/.test(digits)) {
      return { field: 'phone', msg: digits.length ? '请输入 11 位手机号' : '请先填写手机号' }
    }
    if (this.data.type === 'inquiry' && !String(f.demand || '').trim()) {
      return { field: 'demand', msg: '请简单描述你的需求' }
    }
    return null
  },

  failWith(err) {
    const next = { errField: err.field, tipState: 'err', tipText: err.msg }
    if (err.field === 'phone') {
      this._shkPh = this._shkPh ? 0 : 1
      next.phoneShkCls = `fm-shk-${this._shkPh + 1}`
    }
    this.setData(next)
    if (err.field === 'phone') {
      clearTimeout(this._shkTimer)
      this._shkTimer = setTimeout(() => this.setData({ phoneShkCls: '' }), 400)
    }
  },

  onSubmit() {
    if (this.data.submitting) return
    const err = this.check()
    if (err) {
      this.failWith(err)
      return
    }

    this.setData({ submitting: true, errField: '', tipState: '', tipText: '', formOk: false })

    call(
      'b2b',
      Object.assign({ action: 'submit', type: this.data.type }, this.data.form),
      { mock: null }
    )
      .then((r) => {
        this.setData({ submitting: false })
        if (!r || !r.inquiryNo) {
          // 云函数没通或业务失败：如实说没提交上，绝不在本地编一个编号冒充成功
          this.setData({ tipState: 'err', tipText: '提交失败，请稍后重试' })
          return
        }
        // 通过：按钮转绿 + 提示行转绿，随后切到成功卡片
        this.setData({ formOk: true, tipState: 'ok', tipText: r.tip || '已提交' })
        clearTimeout(this._doneTimer)
        this._doneTimer = setTimeout(() => this.setData({ done: r }), 900)
      })
      .catch(() => {
        this.setData({
          submitting: false,
          tipState: 'err',
          tipText: '网络异常，请稍后重试'
        })
      })
  },

  onCopy(e) {
    wx.setClipboardData({ data: e.currentTarget.dataset.text })
  },

  onAgain() {
    clearTimeout(this._doneTimer)
    this.setData({
      done: null,
      form: { company: '', contact: '', phone: '', qty: '', demand: '' },
      errField: '',
      tipState: '',
      tipText: '',
      formOk: false
    })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · B 端定制茶底合作', path: '/pages/b2b/index' }
  }
})
