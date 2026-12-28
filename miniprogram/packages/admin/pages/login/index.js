// packages/admin/pages/login/index.js
// 运营管理登录：没勾协议点登录 → 协议行晃一下并冒泡提示；勾上并校验通过 → 变成「登录成功」
const { call } = require('../../../../utils/cloud')

const PHONE_KEY = 'jq_admin_phone'

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    phone: '',
    focused: false,
    agreed: false,
    warn: false,
    shake: false,
    ok: false,
    loading: false,
    tip: '请先勾选协议'
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    let saved = ''
    try {
      saved = wx.getStorageSync(PHONE_KEY) || ''
    } catch (e) {
      saved = ''
    }
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44, phone: saved })
  },

  onUnload() {
    if (this.shakeTimer) clearTimeout(this.shakeTimer)
    if (this.goTimer) clearTimeout(this.goTimer)
  },

  onBack() {
    if (this.data.ok) return
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPhoneInput(e) {
    const v = String((e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ phone: v, ok: false })
  },

  onTelFocus() {
    this.setData({ focused: true })
  },

  onTelBlur() {
    this.setData({ focused: false })
  },

  onToggleAgree() {
    const agreed = !this.data.agreed
    this.setData({
      agreed,
      // 勾上就收起提示；取消勾选时如果已经是成功态就退出成功态
      warn: agreed ? false : this.data.warn,
      shake: false,
      ok: agreed ? this.data.ok : false
    })
  },

  onOpenPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/index' })
  },

  shakeTip(tip) {
    this.setData({ tip, warn: true, shake: false, ok: false })
    if (this.shakeTimer) clearTimeout(this.shakeTimer)
    // 下一拍再加 is-shake，保证同一句话重复触发也能重新晃
    setTimeout(() => {
      this.setData({ shake: true })
      this.shakeTimer = setTimeout(() => this.setData({ shake: false }), 460)
    }, 20)
  },

  onLogin() {
    if (this.data.loading || this.data.ok) return

    if (!this.data.agreed) {
      this.shakeTip('请先勾选协议')
      return
    }

    const phone = String(this.data.phone || '').replace(/\D/g, '')
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入 11 位手机号', icon: 'none' })
      return
    }

    this.setData({ loading: true, warn: false, shake: false })
    call('admin', { action: 'whoami' }, { mock: null, silent: true }).then((d) => {
      this.setData({ loading: false })
      if (!d || !d.isAdmin) {
        this.setData({ tip: '这个微信号还没有运营权限，请联系主理人开通', warn: true, shake: false, ok: false })
        return
      }
      try {
        wx.setStorageSync(PHONE_KEY, phone)
      } catch (e) {
        // 忽略
      }
      this.setData({ ok: true, warn: false, shake: false })
      this.goTimer = setTimeout(() => {
        wx.redirectTo({ url: '/packages/admin/pages/index/index' })
      }, 750)
    })
  }
})
