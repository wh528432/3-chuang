// pages/verify/index.js
// 核销台（园区工作人员）：输入 / 扫码核销，结果全部以 experience 云函数返回为准。
// 核销失败时如实显示云函数给的错误（码不存在 / 已核销 / 未付款 …），不做本地演示核销。
function pad(n) {
  return n < 10 ? '0' + n : '' + n
}
function isoOf(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
function nowText() {
  const d = new Date()
  return isoOf(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** 直接调云函数，保留业务错误 msg，用于在结果卡里如实展示 */
function verifyCode(code) {
  return new Promise((resolve) => {
    wx.cloud.callFunction({
      name: 'experience',
      data: { action: 'verify', code },
      success(res) {
        resolve((res && res.result) || { ok: false, msg: '核销没有返回结果' })
      },
      fail(err) {
        console.warn('[verify] 调用失败', err)
        resolve({ ok: false, msg: '核销请求发送失败，请检查网络后重试' })
      }
    })
  })
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    code: '',
    verifying: false,
    result: null
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  onCodeInput(e) {
    const code = String(e.detail.value || '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(0, 12)
    this.setData({ code, result: null })
  },

  onClear() {
    this.setData({ code: '', result: null })
  },

  onScan() {
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode', 'barCode'],
      success: (res) => {
        const code = String(res.result || '')
          .replace(/[^a-zA-Z0-9]/g, '')
          .toUpperCase()
          .slice(0, 12)
        if (!code) {
          wx.showToast({ title: '未识别到核销码', icon: 'none' })
          return
        }
        this.setData({ code, result: null })
      },
      fail: () => {
        wx.showToast({ title: '已取消扫码', icon: 'none' })
      }
    })
  },

  onVerify() {
    if (this.data.verifying) return
    const code = this.data.code
    if (!/^[A-Z0-9]{6,12}$/.test(code)) {
      wx.showToast({ title: '请输入 6–12 位核销码', icon: 'none' })
      return
    }

    this.setData({ verifying: true })
    verifyCode(code).then((r) => {
      const b = r && r.ok ? r.data : null
      if (!b) {
        this.setData({
          verifying: false,
          result: {
            ok: false,
            ticketCode: code,
            verifiedAt: nowText(),
            msg: (r && r.msg) || '核销未通过'
          }
        })
        return
      }
      this.setData({
        verifying: false,
        result: {
          ok: true,
          ticketCode: b.ticketCode || code,
          expName: b.expName || '',
          dateLabel: b.dateLabel || '',
          slotTime: b.slotTime || '',
          people: b.people,
          bookingNo: b.bookingNo || '',
          contactName: (b.contact && b.contact.name) || '',
          verifiedAt: nowText(),
          msg: ''
        }
      })
    })
  },

  onReset() {
    this.setData({ code: '', result: null })
  }
})