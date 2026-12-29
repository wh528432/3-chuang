// packages/admin/pages/member/index.js
// 会员开卡：按顾客手机号找到用户 → 选月卡/季卡 + 录入生日 → 开卡
// 开卡即发茶园体验券（月卡 1 张、季卡 3 张，每张抵 68 元，仅限茶园预约）；
// 生日礼由定时任务在生日当天发 1 张 100 元商品券（每年 1 张）。
const { call } = require('../../../../utils/cloud')

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}
function todayStr() {
  const d = new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    phone: '',
    finding: false,
    searched: false,
    candidates: [],
    pickedIndex: -1,
    plan: 'month',
    birthday: '',
    today: todayStr(),
    submitting: false,
    result: null
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44, today: todayStr() })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPhone(e) {
    const v = String((e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ phone: v, candidates: [], pickedIndex: -1, searched: false, result: null })
  },

  onFind() {
    if (this.data.finding) return
    const phone = this.data.phone
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入 11 位手机号', icon: 'none' })
      return
    }
    this.setData({ finding: true, candidates: [], pickedIndex: -1, searched: false, result: null })
    call('admin', { action: 'memberFindByPhone', phone }, { mock: null, silent: true }).then((d) => {
      const list = (d && d.list) || []
      this.setData({
        finding: false,
        searched: true,
        candidates: list,
        pickedIndex: list.length === 1 ? 0 : -1
      })
      if (!list.length) {
        wx.showToast({ title: '没找到这位顾客', icon: 'none' })
      }
    })
  },

  onPick(e) {
    const i = Number(e.currentTarget.dataset.index)
    if (!(i >= 0) || i >= this.data.candidates.length) return
    this.setData({ pickedIndex: i, result: null })
  },

  onPlan(e) {
    const plan = e.currentTarget.dataset.plan === 'quarter' ? 'quarter' : 'month'
    this.setData({ plan })
  },

  onBirthday(e) {
    this.setData({ birthday: e.detail.value || '' })
  },

  onOpen() {
    if (this.data.submitting) return
    const hit = this.data.candidates[this.data.pickedIndex]
    if (!hit) {
      wx.showToast({ title: '请先选择顾客', icon: 'none' })
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(this.data.birthday)) {
      wx.showToast({ title: '请选择顾客生日', icon: 'none' })
      return
    }
    const planName = this.data.plan === 'quarter' ? '季卡' : '月卡'
    const count = this.data.plan === 'quarter' ? 3 : 1
    const isRenew = !!(hit.card && hit.card.active)
    wx.showModal({
      title: isRenew ? '续费' : '开卡',
      content:
        '为 ' + hit.name + '（' + hit.phone + '）办理' + planName + (isRenew ? '续费' : '开卡') +
        '，会发 ' + count + ' 张茶园体验券（每张 68 元，仅限茶园预约）。',
      confirmText: '确认',
      success: (r) => {
        if (!r.confirm) return
        this.setData({ submitting: true })
        call(
          'admin',
          { action: 'memberOpenCard', openid: hit.openid, plan: this.data.plan, birthday: this.data.birthday },
          { mock: null }
        )
          .then((d) => {
            this.setData({ submitting: false })
            if (!d || !d.cardId) return
            this.setData({ result: d })
            wx.showToast({ title: '开卡成功', icon: 'success' })
          })
          .catch(() => this.setData({ submitting: false }))
      }
    })
  },

  onAgain() {
    this.setData({
      phone: '',
      candidates: [],
      pickedIndex: -1,
      searched: false,
      plan: 'month',
      birthday: '',
      result: null
    })
  }
})
