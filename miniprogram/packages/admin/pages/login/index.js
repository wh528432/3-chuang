// packages/admin/pages/login/index.js
// 运营管理登录：仅 18929833121 可进入；未勾协议点登录时协议行晃一下并冒泡提示
const { call } = require('../../../../utils/cloud')

const PHONE_KEY = 'jq_admin_phone'
// 目前只开放这一个手机号登录（写死）
const ALLOWED_PHONE = '18929833121'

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
    tip: '请先勾选协议',
    wide: false,
    scale: 1,
    boxH: ''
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

    let windowWidth = 375
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      windowWidth = (info && info.windowWidth) || 375
    } catch (e) {
      windowWidth = 375
    }
    // 电脑端窗口较宽：整体按 430px 宽度等比缩放，避免 rpx 被拉得过大
    const wide = windowWidth >= 560
    const scale = wide ? Math.min(1, 430 / windowWidth) : 1

    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      phone: saved,
      wide,
      scale: Number(scale.toFixed(3))
    })
  },

  onReady() {
    if (this.data.wide) {
      setTimeout(() => this.measureStage(), 60)
    }
  },

  measureStage() {
    const q = wx.createSelectorQuery().in(this)
    q.select('.lg-stage')
      .boundingClientRect((rect) => {
        if (rect && rect.height) {
          // 缩放后的 transform 已计入 rect.height，直接拿结果当容器高度
          this.setData({ boxH: Math.ceil(rect.height) + 'px' })
        }
      })
      .exec()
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

    if (phone !== ALLOWED_PHONE) {
      this.setData({ tip: '该手机号没有登录权限', warn: true, shake: false, ok: false })
      return
    }

    this.setData({ loading: true, warn: false, shake: false })
    call('admin', { action: 'whoami' }, { mock: null, silent: true }).then((d) => {
      this.setData({ loading: false })
      if (!d || !d.isAdmin) {
        this.setData({ tip: '该手机号还没有绑定运营权限，请联系主理人', warn: true, shake: false, ok: false })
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
