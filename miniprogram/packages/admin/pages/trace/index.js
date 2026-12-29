// packages/admin/pages/trace/index.js
// 溯源录入：批次与一物一码列表 + 新增批次（批次号 / 采摘日期 / 地块 / 报告号）
// 第二个页签是茶树与生长日志（trees + tree_logs），入口在管理台九宫格「茶树」
// 批次、溯源码、检测报告、茶树档案、传感器读数全部来自真实录入；
// 云函数不可用时显示「服务未就绪」，不摆示例批次/示例读数。
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'batch', name: '追溯批次' },
  { key: 'tree', name: '茶树日志' }
]

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function today() {
  const d = new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// 兜底结构：空列表 + offline 标记（溯源码与茶树档案只能由运营真实录入）
const EMPTY_LIST = { list: [], page: 1, hasMore: false, offline: true }

function shapeTrace(t) {
  return {
    _id: t._id,
    code: t.code || '',
    batch: t.batch || '未填批次',
    productName: t.productName || '',
    pickDate: t.pickDate || '',
    plot: t.plot || '',
    reportNo: t.reportNo || '',
    checkResult: t.checkResult || '待检测', // 不默认「全项合格」
    scanCount: Number(t.scanCount) || 0,
    createdAtText: t.createdAtText || ''
  }
}

function shapeTree(t) {
  return {
    _id: t._id,
    code: t.code || '',
    plot: t.plot || '',
    age: Number(t.age) || 0,
    altitude: Number(t.altitude) || 0,
    yieldKg: Number(t.yieldKg) || 0,
    latestText: t.latestText || '还没有生长日志',
    latestAt: t.latestAt || ''
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'batch',
    only: false,
    navTitle: '溯源与茶树',
    loading: false,
    offline: false,
    traces: [],
    trees: [],

    // 新增批次
    batchOpen: false,
    formBatch: '',
    formPickDate: '',
    formPlot: '',
    formReportNo: '',

    // 生长日志
    logOpen: false,
    logTreeCode: '',
    treeOpen: false,
    treeEdit: false,
    formTreeCode: '',
    formTreePlot: '',
    formTreeAge: '',
    formTreeAltitude: '',
    formTreeYield: '',
    logSoil: '',
    logTemp: '',
    logSun: '',
    logNote: ''
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    const tab = TABS.filter((t) => t.key === q.tab)[0] ? q.tab : 'batch'
    // only=1：从功能入口进来只显示这一块，不给出“溯源/茶树”切换
    const only = String(q.only || '') === '1'
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      tab,
      only,
      navTitle: only ? (tab === 'tree' ? '茶树' : '溯源') : '溯源与茶树',
      formPickDate: today()
    })
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  load() {
    if (this.data.tab === 'tree') this.loadTrees()
    else this.loadTraces()
  },

  loadTraces() {
    const mock = EMPTY_LIST
    this.setData({ loading: true })
    call('admin', { action: 'traceList', page: 1, size: 30 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ traces: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const traces = ((d && d.list) || []).map(shapeTrace)
      this.setData({ traces, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  loadTrees() {
    const mock = EMPTY_LIST
    this.setData({ loading: true })
    call('admin', { action: 'treeList', page: 1, size: 30 }, { mock }).then((d) => {
      if (!d || d.offline) {
        this.setData({ trees: [], loading: false, offline: true })
        wx.stopPullDownRefresh()
        return
      }
      const trees = ((d && d.list) || []).map(shapeTree)
      this.setData({ trees, loading: false, offline: false })
      wx.stopPullDownRefresh()
    })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab }, () => this.load())
  },

  // ---------- 新增批次 ----------
  onBatchNew() {
    this.setData({ batchOpen: true, formBatch: '', formPickDate: today(), formPlot: '', formReportNo: '' })
  },

  onBatchClose() {
    this.setData({ batchOpen: false })
  },

  onFormBatch(e) {
    this.setData({ formBatch: e.detail.value })
  },

  onFormPlot(e) {
    this.setData({ formPlot: e.detail.value })
  },

  onFormReport(e) {
    this.setData({ formReportNo: e.detail.value })
  },

  onPickDate(e) {
    this.setData({ formPickDate: e.detail.value })
  },

  onBatchSave() {
    const batch = String(this.data.formBatch || '').trim()
    if (!batch) {
      wx.showToast({ title: '请填写批次号', icon: 'none' })
      return
    }
    if (!this.data.formPickDate) {
      wx.showToast({ title: '请选择采摘日期', icon: 'none' })
      return
    }

    const payload = {
      action: 'traceSave',
      batch,
      pickDate: this.data.formPickDate,
      plot: String(this.data.formPlot || '').trim(),
      reportNo: String(this.data.formReportNo || '').trim()
    }

    wx.showLoading({ title: '保存中', mask: true })
    // 兜底只报告没保存成功：溯源码只能由服务端按真实批次生成，本地不造码
    call('admin', payload, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const row = shapeTrace(r)
      this.setData({ traces: [row].concat(this.data.traces), batchOpen: false })
      wx.showToast({ title: '批次已录入', icon: 'none' })
    })
  },

  // ---------- 生长日志 ----------
  onLogNew(e) {
    const treeCode = e.currentTarget.dataset.code || ''
    this.setData({ logOpen: true, logTreeCode: treeCode, logSoil: '', logTemp: '', logSun: '', logNote: '' })
  },

  onLogClose() {
    this.setData({ logOpen: false })
  },

  onLogTreeCode(e) {
    this.setData({ logTreeCode: e.detail.value })
  },

  onLogSoil(e) {
    this.setData({ logSoil: e.detail.value })
  },

  onLogTemp(e) {
    this.setData({ logTemp: e.detail.value })
  },

  onLogSun(e) {
    this.setData({ logSun: e.detail.value })
  },

  onLogNote(e) {
    this.setData({ logNote: e.detail.value })
  },

  onLogSave() {
    const treeCode = String(this.data.logTreeCode || '').trim().toUpperCase()
    if (!treeCode) {
      wx.showToast({ title: '请填写茶树编号', icon: 'none' })
      return
    }
    const soil = Number(this.data.logSoil)
    const temp = Number(this.data.logTemp)
    if (!(soil >= 0 && soil <= 100)) {
      wx.showToast({ title: '土壤湿度填 0–100', icon: 'none' })
      return
    }
    if (!(temp >= -20 && temp <= 60)) {
      wx.showToast({ title: '气温填 -20–60', icon: 'none' })
      return
    }

    const payload = {
      action: 'treeSave',
      treeCode,
      soilMoisture: soil,
      temperature: temp,
      sunHours: Number(this.data.logSun) || 0,
      note: String(this.data.logNote || '').trim()
    }

    wx.showLoading({ title: '保存中', mask: true })
    // 兜底不本地编「土壤 62% / 气温 18°C」这类读数：没存上就不显示
    call('admin', payload, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      const latestText = '土壤 ' + soil + '% · 气温 ' + temp + '°C · 日照 ' + payload.sunHours + 'h'
      const trees = this.data.trees.map((t) =>
        t.code === treeCode ? Object.assign({}, t, { latestText, latestAt: today() }) : t
      )
      this.setData({ trees, logOpen: false })
      wx.showToast({ title: '日志已记录', icon: 'none' })
    })
  },

  // ---------- 茶树建档 / 改档 ----------
  onTreeNew() {
    this.setData({
      treeOpen: true,
      treeEdit: false,
      formTreeCode: '',
      formTreePlot: '',
      formTreeAge: '',
      formTreeAltitude: '',
      formTreeYield: ''
    })
  },

  onTreeEdit(e) {
    const code = e.currentTarget.dataset.code
    const hit = this.data.trees.filter((t) => t.code === code)[0]
    if (!hit) return
    this.setData({
      treeOpen: true,
      treeEdit: true,
      formTreeCode: hit.code,
      formTreePlot: hit.plot || '',
      formTreeAge: String(hit.age || ''),
      formTreeAltitude: String(hit.altitude || ''),
      formTreeYield: String(hit.yieldKg || '')
    })
  },

  onTreeClose() {
    this.setData({ treeOpen: false })
  },

  onFormTreeCode(e) {
    this.setData({ formTreeCode: e.detail.value })
  },
  onFormTreePlot(e) {
    this.setData({ formTreePlot: e.detail.value })
  },
  onFormTreeAge(e) {
    this.setData({ formTreeAge: e.detail.value })
  },
  onFormTreeAltitude(e) {
    this.setData({ formTreeAltitude: e.detail.value })
  },
  onFormTreeYield(e) {
    this.setData({ formTreeYield: e.detail.value })
  },

  onTreeSave() {
    const code = String(this.data.formTreeCode || '').trim().toUpperCase()
    const plot = String(this.data.formTreePlot || '').trim()
    if (!code) {
      wx.showToast({ title: '请填写茶树编号', icon: 'none' })
      return
    }
    if (!/^[A-Z0-9\-]{3,20}$/.test(code)) {
      wx.showToast({ title: '编号只能是字母数字和短横线', icon: 'none' })
      return
    }
    if (!plot) {
      wx.showToast({ title: '请填写地块', icon: 'none' })
      return
    }

    const payload = {
      action: 'treeSave',
      target: 'tree',
      code,
      plot,
      age: Number(this.data.formTreeAge) || 0,
      altitude: Number(this.data.formTreeAltitude) || 0,
      yieldKg: Number(this.data.formTreeYield) || 0
    }

    wx.showLoading({ title: '保存中', mask: true })
    call('admin', payload, { mock: { offline: true } }).then((r) => {
      wx.hideLoading()
      if (!r || r.offline) {
        wx.showToast({ title: '未保存，请稍后重试', icon: 'none' })
        return
      }
      this.setData({ treeOpen: false })
      wx.showToast({ title: this.data.treeEdit ? '档案已更新' : '已建档', icon: 'success' })
      this.loadTrees()
    })
  },

  /** 重置这棵树的认养（作废旧认养单，认养人数归零） */
  onTreeReset(e) {
    const code = e.currentTarget.dataset.code
    if (!code) return
    wx.showModal({
      title: '重置认养',
      content: '将作废 ' + code + ' 的所有进行中认养单，并把认养人数归零。用户端会重新变回「去认养」。',
      confirmText: '重置',
      confirmColor: '#A32F26',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '处理中', mask: true })
        call('admin', { action: 'treeReset', code }, { mock: null }).then((r) => {
          wx.hideLoading()
          if (!r) return
          wx.showToast({ title: '已重置', icon: 'success' })
          this.loadTrees()
        })
      }
    })
  }

})