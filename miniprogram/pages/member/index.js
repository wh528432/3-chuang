// pages/member/index.js
// 我的：所有数字都来自云函数（user / order / member / experience / tree / trace），
// 取不到就隐藏或显示「登录后查看」，不放任何本地假数据。

const { call } = require('../../utils/cloud')

const LEVEL_KEYS = ['normal', 'silver', 'gold', 'core']

const LEVELS = [
  { name: '普通会员', desc: '消费 1 元 = 1 积分\n新品优先尝鲜', on: false },
  { name: '银卡', desc: '累计 500 元\n9.5 折 · 生日茶礼', on: false },
  { name: '金卡', desc: '累计 2000 元\n9 折 · 专属客服', on: false },
  { name: '核心会员', desc: '定向邀约\n专属拼配与私享会', on: false }
]

const ORDER_TABS = [
  { key: 'unpaid', label: '待付款', status: 'PENDING', icon: 'ic-shopping-cart-outline' },
  { key: 'unship', label: '待发货', status: 'PAID', icon: 'ic-shopping-cart-outline' },
  { key: 'unreceive', label: '待收货', status: 'SHIPPED', icon: 'ic-shopping-cart-outline' },
  { key: 'refund', label: '售后', status: 'aftersale', icon: 'ic-user-outline' }
]

const ROWS = [
  { key: 'booking', icon: 'ic-calendar-outline', title: '我的预约', right: '', url: '/pages/my-bookings/index' },
  { key: 'tree', icon: 'ic-plant-outline', title: '我认养的茶树', right: '', url: '/pages/adopt/index' },
  { key: 'trace', icon: 'ic-qrcode-outline', title: '我的溯源码', right: '', url: '/pages/trace/index' },
  { key: 'invite', icon: 'ic-gift-outline', title: '邀请有礼', right: '', url: '/pages/invite/index' },
  { key: 'redeem', icon: 'ic-gift-outline', title: '我的兑换', right: '', url: '/pages/redeem-list/index' },
  { key: 'b2b', icon: 'ic-coffee-outline', title: 'B 端合作与寄样', right: '定制茶底 · 检测报告', url: '/pages/b2b/index' },
  { key: 'privacy', icon: 'ic-user-outline', title: '隐私政策', right: '', url: '/pages/privacy/index' },
  { key: 'diagnose', icon: 'ic-leaf-outline', title: '连接诊断', right: '看数据库通没通', url: '/pages/diagnose/index' }
]

const DEFAULT_AVATAR = '/images/logo.jpg'
const LOGIN_HINT = '登录后查看'

// 会员卡方案：售价写死（与 admin 云函数一致）
const VIP_PLANS = {
  month: { key: 'month', name: '月卡', price: 199 },
  quarter: { key: 'quarter', name: '季卡', price: 499 }
}

function fmtNum(n) {
  const v = Math.max(0, Math.round(Number(n) || 0))
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function emptyOrders() {
  return ORDER_TABS.map((t) => Object.assign({}, t, { badge: '' }))
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    isAdmin: false,
    cloudError: '',
    loggedIn: false,
    vipPlan: 'month',
    vipPlanName: VIP_PLANS.month.name,
    vipCard: null,
    vipTap: false,
    orderTap: '',
    user: { avatar: DEFAULT_AVATAR, name: LOGIN_HINT, sub: '', phone: '' },
    card: { level: '未登录', growthText: '', ratio: 0, percent: 0, hint: '', benefits: [] },
    orders: emptyOrders(),
    assets: [
      { key: 'points', n: LOGIN_HINT, text: true, unit: '', label: '积分', url: '/pages/points/index' },
      { key: 'coupon', n: LOGIN_HINT, text: true, unit: '', label: '优惠券', url: '/pages/coupons/index' }
    ],
    rows: ROWS,
    levels: LEVELS
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.checkAdmin()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 4 })
    }
    const app = getApp()
    const cloudError = (app && app.globalData && app.globalData.cloudError) || ''
    if (cloudError !== this.data.cloudError) this.setData({ cloudError })
    this.load()
  },

  /** 网络/云服务恢复后重试登录 */
  onRetryCloud() {
    const app = getApp()
    if (!app || typeof app.login !== 'function') return
    wx.showLoading({ title: '重新连接', mask: true })
    app.login().then(() => {
      wx.hideLoading()
      this.setData({ cloudError: (app.globalData && app.globalData.cloudError) || '' })
      this.load()
    })
  },

  /** 查一次是否为管理员，决定是否显示运营管理入口（无权限静默隐藏） */
  checkAdmin() {
    call('admin', { action: 'whoami' }, { mock: null }).then((r) => {
      if (r && r.isAdmin) this.setData({ isAdmin: true })
    })
  },

  onAdmin() {
    wx.navigateTo({ url: '/packages/admin/pages/login/index' })
  },

  // ---------- 数据 ----------
  load() {
    const app = getApp()
    const cached = app && app.globalData && app.globalData.member
    if (cached) this.applyMember(cached, app.globalData.userInfo)

    call('user', { action: 'login' }, { mock: null }).then((d) => {
      if (!d || !d.member) {
        this.applyLoggedOut()
        return
      }
      app.globalData.member = d.member
      app.globalData.userInfo = d.user
      this.applyMember(d.member, d.user)
    })

    this.loadOrders()
    this.loadExtras()
  },

  applyMember(member, user) {
    const points = Number(member.points) || 0
    const growth = Number(member.growth) || 0
    const idx = LEVEL_KEYS.indexOf(member.levelKey)
    const nick = (user && user.nickName) || ''
    const percent = Math.max(0, Math.min(100, Number(member.percent) || 0))
    this.setData({
      loggedIn: true,
      user: {
        avatar: (user && user.avatarUrl) || DEFAULT_AVATAR,
        name: nick || '',
        hasAvatar: !!(user && user.avatarUrl),
        openid: (user && user.openid) || '',
        phone: (user && user.phone) || '',
        sub: ''
      },
      card: {
        level: member.levelName || '普通会员',
        // 成长值与进度全部来自 user 云函数，不本地推算
        growthText: '成长值 ' + fmtNum(growth),
        percent,
        ratio: percent / 100,
        hint: member.hint || '',
        benefits: (member.rights || []).slice(0, 3)
      },
      assets: [
        { key: 'points', n: fmtNum(points), text: false, unit: '', label: '积分', url: '/pages/points/index' },
        { key: 'coupon', n: '', text: false, unit: '', label: '优惠券', url: '/pages/coupons/index' }
      ],
      levels: LEVELS.map((lv, i) => Object.assign({}, lv, { on: i === idx }))
    })
  },

  applyLoggedOut() {
    this.setData({
      loggedIn: false,
      user: { avatar: DEFAULT_AVATAR, name: LOGIN_HINT, sub: '', phone: '' },
      card: { level: '未登录', growthText: '', ratio: 0, percent: 0, hint: '', benefits: [] },
      assets: [
        { key: 'points', n: LOGIN_HINT, text: true, unit: '', label: '积分', url: '/pages/points/index' },
        { key: 'coupon', n: LOGIN_HINT, text: true, unit: '', label: '优惠券', url: '/pages/coupons/index' }
      ],
      levels: LEVELS.map((lv) => Object.assign({}, lv, { on: false }))
    })
  },

  // ---------- 微信头像 / 昵称授权 ----------
  /**
   * 选头像：三步回退
   *   1) 直接把 chooseAvatar 给的临时路径交给 uploadFile（真机通常走这条）
   *   2) 开发者工具给的是 http://tmp/...，FileSystem 读不了，先用 getImageInfo 转本地路径再传
   *   3) 还不行就读 base64，交给 user 云函数用 fileContent 写云存储
   * 三步都失败时，把每一步的真实错误一起弹出来，方便定位。
   */
  onChooseAvatar(e) {
    const tmp = e.detail && e.detail.avatarUrl
    // chooseAvatar 同一时刻只能有一个进行中
    if (!tmp || this.choosingAvatar) return
    this.choosingAvatar = true
    wx.showLoading({ title: '上传头像', mask: true })

    this.uploadAvatar(tmp)
      .then((fileID) => {
        wx.hideLoading()
        this.saveProfile({ avatarUrl: fileID }, () => {
          this.setData({ 'user.avatar': fileID, 'user.hasAvatar': true })
        })
        const app = getApp()
        if (app && app.globalData && app.globalData.userInfo) {
          app.globalData.userInfo.avatarUrl = fileID
        }
      })
      .catch((errs) => {
        wx.hideLoading()
        wx.showModal({
          title: '头像上传失败',
          content: (errs || []).join('\n') || '未拿到具体错误',
          showCancel: false
        })
      })
      .then(() => {
        setTimeout(() => {
          this.choosingAvatar = false
        }, 800)
      })
  },

  uploadAvatar(tmp) {
    const errors = []
    const cloudPath = () => `avatars/${this.data.user.openid || 'anon'}-${Date.now()}.jpg`

    const direct = (filePath, label) =>
      new Promise((resolve) => {
        wx.cloud.uploadFile({
          cloudPath: cloudPath(),
          filePath,
          success: (r) => resolve((r && r.fileID) || ''),
          fail: (err) => {
            errors.push(label + '：' + ((err && (err.errMsg || err.message)) || '未知错误'))
            resolve('')
          }
        })
      })

    const toLocalPath = (src) =>
      new Promise((resolve) => {
        wx.getImageInfo({
          src,
          success: (info) => resolve(info.path || ''),
          fail: (err) => {
            errors.push('转换本地路径：' + ((err && err.errMsg) || '失败'))
            resolve('')
          }
        })
      })

    const byBase64 = (filePath) =>
      new Promise((resolve) => {
        wx.getFileSystemManager().readFile({
          filePath,
          encoding: 'base64',
          success: (res) => {
            wx.cloud
              .callFunction({
                name: 'user',
                data: { action: 'saveAvatar', base64: res.data, ext: 'jpg' }
              })
              .then((r) => {
                const rr = (r && r.result) || {}
                if (rr.ok && rr.data && rr.data.avatarUrl) resolve(rr.data.avatarUrl)
                else {
                  errors.push('云函数写存储：' + (rr.msg || '未返回 fileID'))
                  resolve('')
                }
              })
              .catch((e) => {
                errors.push('云函数写存储：' + ((e && e.errMsg) || '调用失败'))
                resolve('')
              })
          },
          fail: (err) => {
            errors.push('读取临时文件：' + ((err && err.errMsg) || '失败'))
            resolve('')
          }
        })
      })

    // 方式四：云存储没开通（STORAGE_BUCKET_NOT_FOUND）时，压缩成小图直接存 data URI
    const byInline = (filePath) =>
      new Promise((resolve) => {
        const toB64 = (localPath) => {
          wx.getFileSystemManager().readFile({
            filePath: localPath,
            encoding: 'base64',
            success: (r) => {
              wx.cloud
                .callFunction({
                  name: 'user',
                  data: { action: 'saveAvatarInline', base64: r.data }
                })
                .then((res) => {
                  const rr = (res && res.result) || {}
                  if (rr.ok && rr.data && rr.data.avatarUrl) resolve(rr.data.avatarUrl)
                  else {
                    errors.push('内联头像：' + (rr.msg || '保存失败'))
                    resolve('')
                  }
                })
                .catch((e) => {
                  errors.push('内联头像：' + ((e && e.errMsg) || '调用失败'))
                  resolve('')
                })
            },
            fail: (e) => {
              errors.push('内联读文件：' + ((e && e.errMsg) || '失败'))
              resolve('')
            }
          })
        }
        // 先把头像压到 160px，base64 只有几 KB
        wx.compressImage({
          src: filePath,
          quality: 60,
          compressedWidth: 160,
          compressedHeight: 160,
          success: (r) => toB64(r.tempFilePath || filePath),
          fail: () => toB64(filePath)
        })
      })

    return direct(tmp, '直接上传')
      .then((id) => {
        if (id) return id
        return toLocalPath(tmp).then((p) => (p ? direct(p, '转本地后上传') : ''))
      })
      .then((id) => (id ? id : byBase64(tmp)))
      .then((id) => (id ? id : byInline(tmp)))
      .then((id) => (id ? id : Promise.reject(errors)))
  },

  /** 昵称输入（type="nickname" 会自动带出微信昵称） */
  onNickname(e) {
    const val = String((e.detail && e.detail.value) || '').trim()
    if (!val || val === this.data.user.name) return
    this.saveProfile({ nickName: val }, () => this.setData({ 'user.name': val }))
  },

  /** 统一写 users：成功才更新界面，失败如实提示 */
  saveProfile(patch, onOk) {
    call('user', Object.assign({ action: 'profile' }, patch), { mock: null }).then((r) => {
      if (r === null) {
        wx.showToast({ title: '保存失败，请检查网络或云端配置', icon: 'none' })
        return
      }
      if (typeof onOk === 'function') onOk()
      const app = getApp()
      if (app && app.globalData && app.globalData.userInfo) {
        Object.assign(app.globalData.userInfo, patch)
      }
      wx.showToast({ title: '已保存', icon: 'success' })
    })
  },

  /** 四宫格角标 = 各状态真实订单条数，取不到就留空 */
  loadOrders() {
    const tasks = ORDER_TABS.map((t) =>
      call('order', { action: 'list', status: t.status, page: 1, size: 20 }, { mock: null, silent: true }).then(
        (d) => (d && Array.isArray(d.list) ? d.list.length : 0)
      )
    )
    Promise.all(tasks).then((counts) => {
      const orders = ORDER_TABS.map((t, i) =>
        Object.assign({}, t, {
          // size=20，超过就显示 20+，不假装是精确总数
          badge: counts[i] >= 20 ? '20+' : counts[i] > 0 ? String(counts[i]) : ''
        })
      )
      this.setData({ orders })
    })
  },

  /** 券张数 / 预约 / 认养 / 溯源 / 邀请，全部来自云函数，没有就不显示 */
  loadExtras() {
    call('member', { action: 'vipInfo' }, { mock: null, silent: true }).then((d) => {
      const card = d && d.card
      if (!card) return
      this.setData({ vipCard: card })
      if (card.active) {
        this.setData({ vipPlan: card.plan, vipPlanName: card.planName })
      }
    })

    call('member', { action: 'myCoupons', status: 'unused' }, { mock: null, silent: true }).then((d) => {
      if (!this.data.loggedIn) return
      const counts = d && d.counts
      this.setData({
        'assets[1].n': counts && typeof counts.unused === 'number' ? String(counts.unused) : '',
        'assets[1].text': false
      })
    })

    call('member', { action: 'myRedeems' }, { mock: null, silent: true }).then((d) => {
      const list = (d && d.list) || []
      if (!list.length) return
      const pending = list.filter((r) => ['pending', 'shipped', 'refunding'].indexOf(r.status) >= 0).length
      this.setData({ 'rows[4].right': pending ? pending + ' 笔待处理' : '共 ' + list.length + ' 笔' })
    })

    call('member', { action: 'inviteInfo' }, { mock: null, silent: true }).then((d) => {
      if (!d || typeof d.invitedCount !== 'number' || d.invitedCount <= 0) return
      this.setData({ 'rows[3].right': '已邀 ' + d.invitedCount + ' 人' })
    })

    call('experience', { action: 'myBookings', status: 'active' }, { mock: null }).then((list) => {
      const b = Array.isArray(list) ? list[0] : null
      if (!b) return
      const parts = [b.dateLabel, b.slotTime, b.expName].filter(Boolean)
      this.setData({ 'rows[0].right': parts.join(' · ') })
    })

    call('tree', { action: 'my' }, { mock: null }).then((d) => {
      const list = (d && d.list) || []
      const live = list.filter((a) => a.status === 'ACTIVE' || a.status === 'PAID')[0] || null
      this.setData({ 'rows[1].right': live && live.treeCode ? '认养中 · ' + live.treeCode : '' })
    })

    call('trace', { action: 'listMine' }, { mock: null }).then((d) => {
      const list = (d && d.list) || []
      if (!list.length) return
      this.setData({ 'rows[2].right': list.length + ' 个批次' })
    })

  },

  // ---------- 交互 ----------
  goPage(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const tabs = [
      '/pages/home/index',
      '/pages/mall/index',
      '/pages/experience/index',
      '/pages/community/index',
      '/pages/member/index'
    ]
    if (tabs.indexOf(url) > -1) {
      wx.switchTab({ url })
    } else {
      wx.navigateTo({ url })
    }
  },

  onOrder(e) {
    const status = e.currentTarget.dataset.status || 'all'
    // 点选高亮：数据驱动，不做 radio 选中态
    const key = e.currentTarget.dataset.key || ''
    if (key) {
      this.setData({ orderTap: key })
      clearTimeout(this.orderTapTimer)
      this.orderTapTimer = setTimeout(() => this.setData({ orderTap: '' }), 480)
    }
    wx.navigateTo({ url: `/pages/order-list/index?status=${status}` })
  },

  onCard() {
    wx.navigateTo({ url: '/pages/points/index' })
  },

  // ---------- 会员卡方案 ----------
  onOpenPhoneBind() {
    const c = this.selectComponent('#phoneBind')
    if (c && typeof c.open === 'function') c.open()
  },

  onPhoneBound(e) {
    const phone = (e && e.detail && e.detail.phone) || ''
    if (phone) this.setData({ 'user.phone': phone })
  },

  onVipPlan(e) {
    const key = e.currentTarget.dataset.plan
    const plan = VIP_PLANS[key]
    if (!plan || plan.key === this.data.vipPlan) return
    this.setData({ vipPlan: plan.key, vipPlanName: plan.name })
  },

  /** 线上暂不收款：如实告知开卡由门店运营配置，不做假开卡 */
  onVipOpen() {
    this.setData({ vipTap: true })
    clearTimeout(this.vipTapTimer)
    this.vipTapTimer = setTimeout(() => this.setData({ vipTap: false }), 600)

    const lines = [
      '请到门店由店员办理开卡 / 续费（店员输入你留的手机号即可）。',
      '月卡 ¥199、季卡 ¥499。店员会先生成开卡账单，账单出现在「我的订单 → 待付款」；付款并由客服确认收款后，会员卡才生效并自动发券。',
      '月卡含 1 张、季卡含 3 张茶园体验券，每张抵 68 元，仅限茶园体验预约；一次预约只能用一张，不能与积分兑换的体验券叠加。',
      '生日礼：每年 1 张 100 元商品代金券，仅限商城商品。',
      '当前等级：' + this.data.card.level
    ]
    if (this.data.vipCard && this.data.vipCard.active) {
      lines.push('当前' + this.data.vipCard.planName + '有效期至 ' + this.data.vipCard.endText)
    }
    if (this.data.card.hint) lines.push(this.data.card.hint)
    wx.showModal({
      title: '会员开卡',
      content: lines.join('\n'),
      showCancel: false,
      confirmText: '知道了'
    })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 我的', path: '/pages/member/index' }
  }
})
