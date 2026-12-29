// pages/trace/index.js
// 一物一码溯源：页面上的每一个字段都来自 trace 云函数。
// 没有 ?code= 时只显示扫描 / 手动输入入口；查不到就如实报错，不放演示溯源链。

const { call } = require('../../utils/cloud')

const NOTE = '溯源码由系统生成，扫码记录会留存；每个商品一个码，扫码可查看该商品在溯源后台录入的信息。'
const ORIGIN_IMAGE = '/images/field-path.jpg'

/** 把云函数返回的溯源文档映射成页面结构，空字段直接不出现 */
function shapeFromCloud(t) {
  const meta = []
  if (t.pickDate) meta.push({ k: '采摘日期', v: t.pickDate })
  if (t.plot) meta.push({ k: '产地地块', v: t.plot })
  if (t.checkResult) meta.push({ k: '检测结论', v: t.checkResult })

  const rawOrigin = t.origin || {}
  const origin =
    rawOrigin.title || rawOrigin.desc
      ? {
          image: rawOrigin.image || ORIGIN_IMAGE,
          title: rawOrigin.title || '',
          desc: rawOrigin.desc || ''
        }
      : null

  return {
    head: {
      ok: (t.scanCount || 1) <= 1 ? '验证通过 · 首次查询' : `验证通过 · 第 ${t.scanCount} 次查询`,
      code: t.code,
      prod: `${t.productName || ''}${t.batch ? ' · 批次 ' + t.batch : ''}`,
      meta
    },
    reportNo: t.reportNo || '',
    timeline: (t.timeline || []).map((it, i) => ({
      key: 't' + i,
      dot: it.dot || (i === 0 ? 'solid' : ''),
      time: it.time || '',
      title: it.title || '',
      desc: it.desc || ''
    })),
    origin,
    checks: (t.checks || []).map((c, i) => ({
      key: 'c' + i,
      k: c.k,
      v: c.v,
      muted: !!c.muted
    }))
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    input: '',
    code: '',
    loading: false,
    searched: false,
    failed: false,
    head: null,
    reportNo: '',
    timeline: [],
    origin: null,
    checks: [],
    note: NOTE
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })

    let code = (query && query.code) || ''
    // 微信小程序码扫进来时参数在 scene 里（c=溯源码）
    if (!code && query && query.scene) {
      let scene = String(query.scene)
      try {
        scene = decodeURIComponent(scene)
      } catch (e) {
        // 已是明文
      }
      const m = /(?:^|[?&])c=([^&]+)/.exec(scene)
      code = m ? m[1] : scene
    }
    code = String(code || '').trim().toUpperCase()
    if (code) {
      this.setData({ input: code, code })
      this.loadTrace(code)
    }
  },

  /** 查询溯源码；查不到就清空页面并提示，不保留示例链 */
  loadTrace(code) {
    this.setData({ loading: true, searched: true })
    call('trace', { action: 'get', code }, { mock: null, silent: true })
      .then((t) => {
        if (!t || !t.code) {
          this.setData({
            loading: false,
            failed: true,
            head: null,
            reportNo: '',
            timeline: [],
            origin: null,
            checks: []
          })
          wx.showToast({ title: '没查到这枚溯源码', icon: 'none' })
          return
        }
        this.setData(Object.assign({ loading: false, failed: false, code: t.code }, shapeFromCloud(t)))
      })
      .catch(() => {
        this.setData({ loading: false, failed: true, head: null })
      })
  },

  /** 扫码再查一次 */
  onScan() {
    wx.scanCode({
      onlyFromCamera: false,
      success: (res) => {
        const code = (res.result || '').trim().toUpperCase()
        if (code) {
          this.setData({ input: code, code })
          this.loadTrace(code)
        }
      },
      fail: () => {}
    })
  },

  onInput(e) {
    this.setData({ input: e.detail.value })
  },

  onQuery() {
    const code = String(this.data.input || '').replace(/\s/g, '').toUpperCase()
    if (!code) {
      wx.showToast({ title: '请输入包装上的溯源码', icon: 'none' })
      return
    }
    this.setData({ code })
    this.loadTrace(code)
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  // ---------- 交互 ----------
  onReport() {
    const no = this.data.reportNo
    if (!no) return
    wx.showModal({
      title: '检测报告编号',
      content: no,
      confirmText: '复制编号',
      cancelText: '关闭',
      success: (res) => {
        if (res.confirm) wx.setClipboardData({ data: no })
      }
    })
  },

  onShareAppMessage() {
    return {
      title: '一物一码 · 这袋茶的一生',
      path: '/pages/trace/index'
    }
  }
})