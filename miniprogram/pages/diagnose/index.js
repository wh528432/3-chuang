// pages/diagnose/index.js
// 连接诊断：一眼看出「环境 / 云函数 / 集合 / 数据」哪一环没通，并可一键初始化
const { call } = require('../../utils/cloud')

// 逐个探活：每个云函数挑一个最轻的 action
const PROBES = [
  { name: 'user', action: 'login', label: '登录 / 会员' },
  { name: 'product', action: 'home', label: '商品 / 首页' },
  { name: 'order', action: 'cartList', label: '购物车 / 订单' },
  { name: 'experience', action: 'sessions', label: '体验预约' },
  { name: 'member', action: 'signinInfo', label: '积分 / 优惠券' },
  { name: 'content', action: 'topics', label: '社区内容' },
  { name: 'trace', action: 'listMine', label: '溯源' },
  { name: 'tree', action: 'detail', label: '茶树认养' },
  { name: 'b2b', action: 'reports', label: 'B 端合作' }
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    env: '',
    appid: '',
    cloudReady: false,
    loading: true,
    running: false,
    fnList: [],
    fnOk: 0,
    collectionList: [],
    collectionReady: 0,
    collectionTotal: 0,
    writeOk: false,
    writeMsg: '',
    missing: [],
    lastResult: ''
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      env: (app && app.globalData.env) || '',
      cloudReady: !!(app && app.globalData.cloudReady !== false)
    })
    try {
      const info = wx.getAccountInfoSync()
      this.setData({ appid: (info && info.miniProgram && info.miniProgram.appId) || '' })
    } catch (e) {}
    this.runAll()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  /** 三步体检：云函数探活 → 集合状态 → 汇总 */
  runAll() {
    this.setData({ loading: true })
    this.loadOpenid()
    return this.probeFunctions()
      .then(() => this.probeCollections())
      .then(() => this.setData({ loading: false }))
      .catch(() => this.setData({ loading: false }))
  },

  probeFunctions() {
    const tasks = PROBES.map((p) =>
      call(p.name, { action: p.action }, { mock: null })
        .then((data) => {
          // 返回 null = 云函数不可达（未部署 / 环境不对）；返回 {ok:false} 时 cloud.js 已降级成 null
          return { name: p.name, label: p.label, ok: data !== null, note: data === null ? '未部署或调用失败' : '正常' }
        })
        .catch(() => ({ name: p.name, label: p.label, ok: false, note: '调用异常' }))
    )
    return Promise.all(tasks).then((list) => {
      this.setData({ fnList: list, fnOk: list.filter((x) => x.ok).length })
    })
  },

  probeCollections() {
    return call('initDB', { action: 'status' }, { mock: null }).then((s) => {
      if (!s || !s.rows) {
        this.setData({
          collectionList: [],
          collectionReady: 0,
          collectionTotal: 0,
          missing: [],
          lastResult: '读不到集合状态：initDB 云函数尚未部署，请先上传部署它'
        })
        return
      }
      this.setData({
        collectionReady: s.ready,
        collectionTotal: s.total,
        writeOk: !!s.writeOk,
        writeMsg: s.writeMsg || '',
        missing: s.missing || [],
        collectionList: s.rows.map((r) => ({
          name: r.name,
          ok: r.exists,
          count: r.count,
          reason: r.reason || ''
        }))
      })
    })
  },

  /** 一键初始化：建集合 + 灌目录数据 */
  onInit() {
    if (this.data.running) return
    this.setData({ running: true })
    wx.showLoading({ title: '初始化中', mask: true })
    // 分批推进：云函数 3 秒超时，一次只处理 8 个集合
    const callFn = (data) =>
      wx.cloud.callFunction({ name: 'initDB', data }).then((res) => (res && res.result) || null)

    const runStep = (step, acc) => {
      if (step > 12) return Promise.resolve({ ok: false, msg: '批次数超限', acc })
      return callFn({ confirm: 'yes', step }).then((r) => {
        if (!r) return { ok: false, msg: 'initDB 无返回（是否已部署？）', acc }
        const line = r.msg || ''
        const nextAcc = acc.concat(line).filter(Boolean)
        wx.showLoading({ title: `初始化 ${step + 1}/5`, mask: true })
        const next = r.data && r.data.next
        if (next === null || next === undefined) return Object.assign({}, r, { acc: nextAcc })
        return runStep(next, nextAcc)
      })
    }

    runStep(0, [])
      .then((r) => {
        wx.hideLoading()
        const text = (r.acc || []).slice(-3).join('\n') || r.msg || ''
        this.setData({ running: false, lastResult: text })
        wx.showModal({
          title: r.ok ? '初始化完成' : '初始化未完成',
          content: text || '请确认 initDB 已部署',
          showCancel: false
        })
        this.runAll()
      })
      .catch((err) => {
        wx.hideLoading()
        this.setData({ running: false, lastResult: '初始化失败：' + ((err && err.errMsg) || '未知错误') })
        console.error('[diagnose] initDB fail', err)
      })
  },

  onCopyEnv() {
    wx.setClipboardData({ data: this.data.env })
  },

  /** 取当前 openid（登录后 globalData 里就有），用于填 admins */
  loadOpenid() {
    const app = getApp()
    const cached = app && app.globalData && app.globalData.userInfo
    if (cached && cached.openid) {
      this.setData({ openid: cached.openid })
      return
    }
    call('user', { action: 'login' }, { mock: null, silent: true }).then((d) => {
      if (d && d.user && d.user.openid) this.setData({ openid: d.user.openid })
    })
  },

  onCopyOpenid() {
    if (!this.data.openid) return
    wx.setClipboardData({ data: this.data.openid })
  },

  /**
   * 云存储自检：写一个 1x1 的 jpg 到本地再上传，能定位「是存储没开通，还是头像路径读不了」
   */
  /** 清空所有业务数据（订单/积分/预约/认养/优惠券），分批推进 */
  onResetAll() {
    if (this.data.running || this.data.resetting) return
    wx.showModal({
      title: '清空所有业务数据？',
      content:
        '将删除：订单、预约、认养、积分流水、已领优惠券、签到/邀请记录，并把积分、成长值、认养人数、档期占用全部归零。商品、茶树档案、档期设置会保留。此操作不可撤销。',
      confirmText: '确认清空',
      confirmColor: '#A32F26',
      success: (res) => {
        if (!res.confirm) return
        this.setData({ resetting: true })
        this.runReset(0, {})
      }
    })
  },

  runReset(step, log) {
    wx.showLoading({ title: '清空中 ' + step, mask: true })
    wx.cloud
      .callFunction({ name: 'initDB', data: { action: 'resetAll', confirm: 'RESET', step } })
      .then((r) => {
        const rr = (r && r.result) || {}
        const d = rr.data || {}
        const next = d.next
        // 累积每个集合删了多少
        const merged = Object.assign({}, log, d.log || {})

        if (next === null || next === undefined) {
          wx.hideLoading()
          this.clearLocalCache()
          const removed = Object.keys(merged)
            .filter((k) => typeof merged[k] === 'number' && merged[k] > 0)
            .map((k) => k + ' ' + merged[k])
          const total = Object.keys(merged).reduce((a, k) => a + (Number(merged[k]) || 0), 0)
          this.setData({ resetting: false, lastResult: removed.join('、') || '无数据可删' })
          wx.showModal({
            title: '已清空 ' + total + ' 条记录',
            content:
              (removed.length ? removed.join('\n') : '本来就没有数据') +
              '\n\n积分、认养人数、档期占用、券领取数已归零；本地缓存也清掉了。',
            showCancel: false
          })
          this.runAll()
          return
        }
        this.runReset(next, merged)
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ resetting: false })
        wx.showToast({ title: '清理中断，请重试', icon: 'none' })
      })
  },

  /** 数据体检：看每个集合还剩多少条 */
  onAudit() {
    wx.showLoading({ title: '清点中', mask: true })
    wx.cloud
      .callFunction({ name: 'initDB', data: { action: 'audit' } })
      .then((r) => {
        wx.hideLoading()
        const list = ((r && r.result && r.result.data && r.result.data.list) || []).filter(
          (x) => x.total > 0
        )
        if (!list.length) {
          wx.showModal({ title: '数据已清空', content: '所有业务集合都是 0 条。', showCancel: false })
          return
        }
        const content = list.map((x) => x.name + '：' + (x.total < 0 ? '读取失败' : x.total + ' 条')).join('\n')
        this.setData({ auditText: content })
        wx.showModal({
          title: '还有数据的集合',
          content,
          showCancel: false
        })
      })
      .catch(() => {
        wx.hideLoading()
        wx.showToast({ title: '清点失败', icon: 'none' })
      })
  },

  /** 清掉本地缓存，否则页面还显示旧的聊天/地址/上一次预约 */
  clearLocalCache() {
    ;['jq_service_chat_v1', 'jq_address_selected', 'jq-last-booking', 'jq_cart', 'jq_member_cache'].forEach(
      (k) => {
        try {
          wx.removeStorageSync(k)
        } catch (e) {
          // 忽略
        }
      }
    )
  },

  onStorageTest() {
    if (this.data.storaging) return
    this.setData({ storaging: true })
    const B64 =
      '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
    const path = `${wx.env.USER_DATA_PATH}/probe.jpg`
    try {
      wx.getFileSystemManager().writeFileSync(path, B64, 'base64')
    } catch (e) {
      this.setData({ storaging: false })
      wx.showModal({ title: '存储自检失败', content: '写临时文件失败：' + ((e && e.errMsg) || ''), showCancel: false })
      return
    }
    wx.cloud
      .uploadFile({
        cloudPath: `probe/${Date.now()}.jpg`,
        filePath: path,
        success: (r) => {
          this.setData({ storaging: false })
          wx.showModal({
            title: '云存储正常',
            content: '上传成功，fileID：\n' + (r.fileID || ''),
            showCancel: false
          })
        },
        fail: (err) => {
          this.setData({ storaging: false })
          wx.showModal({
            title: '云存储不可用',
            content: '报错：' + ((err && (err.errMsg || err.message)) || '未知'),
            showCancel: false
          })
        }
      })
  },

  /** 一键把当前微信设为管理员（仅在 admins 为空时可用） */
  onClaimAdmin() {
    if (this.data.claiming) return
    this.setData({ claiming: true })
    wx.cloud
      .callFunction({ name: 'initDB', data: { action: 'claimAdmin' } })
      .then((res) => {
        const r = (res && res.result) || {}
        this.setData({ claiming: false })
        wx.showModal({
          title: r.ok ? '已设为管理员' : '设置失败',
          content: r.ok ? '回「我的」下拉刷新，就能看到「运营管理」入口' : r.msg || '请稍后重试',
          showCancel: false
        })
        if (r.ok) this.loadOpenid()
      })
      .catch(() => {
        this.setData({ claiming: false })
        wx.showToast({ title: '调用失败，请重试', icon: 'none' })
      })
  }
})
