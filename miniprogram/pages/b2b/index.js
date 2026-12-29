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
    historyLoading: true
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    this.loadHistory()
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
        const list = ((d && d.list) || []).map((q) => ({
          _id: q._id || q.inquiryNo,
          inquiryNo: q.inquiryNo || '',
          typeText: q.coopType || (q.type === 'sample' ? '寄样申请' : '定制询价'),
          city: q.city || '',
          useCase: q.demand || '',
          company: q.company || '',
          contact: q.contact || '',
          status: q.status || 'NEW',
          statusText: STATUS_TEXT[q.status] || '待跟进',
          tone: q.status === 'FOLLOWED' ? 'ok' : q.status === 'COOPERATED' ? 'coop' : q.status === 'CLOSED' ? 'dim' : 'warn',
          followPhone: q.followPhone || '',
          showWx: (q.status === 'FOLLOWED' || q.status === 'COOPERATED') && !!q.followPhone,
          createdAtText: fmt(q.createdAt)
        }))
        this.setData({ history: list, historyLoading: false })
      })
      .catch(() => this.setData({ history: [], historyLoading: false }))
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

  onShareAppMessage() {
    return { title: '积庆新茶 · 合作与寄样', path: '/pages/b2b/index' }
  }
})
