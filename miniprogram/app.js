// app.js
// 积庆新茶 · 英红九号小程序
// 云开发环境：quixotic-silverfish-d5bhd3fb71f2

const ENV = 'quixotic-silverfish-d5bhd3fb71f2'

App({
  globalData: {
    env: ENV,
    cloudReady: false,
    statusBarHeight: 20,
    navBarHeight: 44,
    safeBottom: 0,
    userInfo: null,
    member: null,
    token: ''
  },

  onLaunch() {
    this.initSystemInfo()
    this.initCloud()
    this.bootstrap()

    // 网络恢复后自动重试一次登录，避免用户停在「未登录」
    if (wx.onNetworkStatusChange) {
      wx.onNetworkStatusChange((res) => {
        if (res && res.isConnected && this.globalData.cloudError) {
          console.log('[cloud] 网络恢复，重试登录')
          this.login()
        }
      })
    }
  },

  /**
   * 数据库自愈：确认集合就绪，缺就分批建好并写入目录数据。
   *
   * 不做「本地标记跳过检查」——环境被重置、换设备、清缓存都会让标记失真，
   * 所以每次启动都真查一次（一次 status 调用，几百毫秒）。
   * 云函数默认 3 秒超时，initDB 是分批的，这里循环推进 step 直到 next 为 null。
   *
   * 任何接口报「集合未创建」时，utils/cloud.js 也会调它强制重跑一次。
   */
  ensureDB(force) {
    if (this._dbPromise && !force) return this._dbPromise

    const callFn = (data) =>
      wx.cloud.callFunction({ name: 'initDB', data }).then((r) => (r && r.result) || null)

    const runStep = (step) => {
      if (step > 12) return Promise.resolve({ ok: false, msg: '批次数超限' })
      return callFn({ confirm: 'yes', step }).then((r) => {
        if (!r) return { ok: false, msg: 'initDB 无返回' }
        const next = r.data && r.data.next
        console.log('[init]', r.msg || '', next === null ? '（全部完成）' : '→ step ' + next)
        if (next === null || next === undefined) return r
        return runStep(next)
      })
    }

    this._dbPromise = callFn({ action: 'quick' })
      .then((res) => {
        const s = res && res.data
        if (!s) {
          console.warn('[init] initDB 未部署或未返回，跳过自举')
          return false
        }
        // 四种「没就绪」：集合缺失 / 写不进去 / 商品表空 / 档期一条都没有
        const noData = !s.products || !s.sessions
        if (s.ready >= s.total && s.writeOk && !noData) {
          console.log('[init] 集合已就绪', s.ready + '/' + s.total, '· products', s.products, '· 档期', s.sessions)
          return true
        }
        console.log(
          '[init] 需要初始化：集合',
          s.ready + '/' + s.total,
          '· 可写',
          !!s.writeOk,
          '· products',
          s.products || 0,
          '· 档期',
          s.sessions || 0,
          '→ 分批补数据'
        )
        return runStep(0).then((r) => {
          const ok = !!(r && r.ok)
          console.log(ok ? '[init] 初始化完成' : '[init] 初始化未完成：' + ((r && r.msg) || ''))
          return ok
        })
      })
      .catch((e) => {
        console.warn('[init] 自举失败', e)
        return false
      })

    return this._dbPromise
  },

  bootstrap() {
    const go = () => this.login()
    this.ensureDB()
      .then(() => go())
      .catch(() => go())
  },


  /** 读取一次系统信息，供所有页面计算沉浸式导航高度 */
  initSystemInfo() {
    let info = {}
    try {
      info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    } catch (e) {
      info = {}
    }
    const g = this.globalData
    g.statusBarHeight = info.statusBarHeight || 20
    g.windowWidth = info.windowWidth || 375
    g.windowHeight = info.windowHeight || 667
    if (info.safeArea && info.screenHeight) {
      g.safeBottom = Math.max(0, (info.screenHeight - info.safeArea.bottom) || 0)
    }
  },

  // 静默预热会员云函数，避免用户点进「我的 / 积分」时撞上冷启动超时
  warmUp() {
    wx.cloud
      .callFunction({ name: 'member', data: { action: 'signinInfo' } })
      .catch(() => {})
  },

  initCloud() {
    if (!wx.cloud) {
      console.error('[cloud] 基础库过低，请使用 2.2.3 及以上版本')
      return
    }
    wx.cloud.init({ env: ENV, traceUser: true })
    this.globalData.cloudReady = true
    console.log('[cloud] 已初始化环境', ENV)
    this.warmUp()
  },

  /**
   * 静默登录：拿 openid → 建档 → 返回会员信息
   * 失败不阻断页面（页面自行降级到本地演示数据）
   */
  /**
   * 登录：失败自动重试 3 次（0.6s / 1.2s / 2.4s）。
   * 「云开发无响应」(no baseresponse) 多半是网络或代理问题，不是账号问题，
   * 所以把原因如实记到 globalData.cloudError，页面据此提示而不是显示「未登录」。
   */
  login(attempt) {
    const n = Number(attempt) || 0
    return wx.cloud
      .callFunction({ name: 'user', data: { action: 'login' } })
      .then((res) => {
        const r = res && res.result
        if (r && r.ok) {
          this.globalData.userInfo = r.data.user
          this.globalData.member = r.data.member
          this.globalData.token = r.data.token || ''
          this.globalData.cloudError = ''
          if (typeof this.onLoginReady === 'function') this.onLoginReady(r.data)
        }
        return r
      })
      .catch((err) => {
        const msg = String((err && (err.errMsg || err.message)) || '')
        console.warn(`[login] 第 ${n + 1} 次失败：${msg.slice(0, 120)}`)
        if (n < 2) {
          return new Promise((resolve) => setTimeout(resolve, 600 * Math.pow(2, n))).then(() =>
            this.login(n + 1)
          )
        }
        this.globalData.cloudError = this.humanCloudError(msg)
        return null
      })
  },

  /** 把云开发的原始错误翻成人话，指点用户去查什么 */
  humanCloudError(msg) {
    const m = String(msg || '')
    if (/no baseresponse/i.test(m)) {
      return '云开发无响应：请检查网络是否可用、开发者工具「设置 → 代理」是否为不使用代理，以及云环境是否被停用'
    }
    if (/timeout/i.test(m)) return '云开发请求超时，请检查网络后重试'
    if (/-501000|not exist|未部署/i.test(m)) return '云函数未部署：请在开发者工具里上传云函数'
    if (/auth|login|登录/i.test(m)) return '开发者工具登录状态失效，请重新登录'
    return '云服务连接失败：' + m.slice(0, 60)
  }
})
