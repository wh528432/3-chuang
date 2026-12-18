// pages/home/index.js
// 首页：所有经营数字（销量、积分、帖子）都来自云端真实数据，取不到就隐藏区块，不编造
const catalog = require('../../utils/catalog')
const { call } = require('../../utils/cloud')

// 轮播：3 张真实运营图（/images/field-path.jpg、tea-field.jpg、field-worker.jpg）
// 文案只用既有事实：云端 banner（initDB 里 configs/home.banner）、catalog.experience、
// 以及首页原本就有的「一物一码」溯源说明。没有活动就绝不编活动。
const SW_INTERVAL = 5000 // 自动轮播 5s
const SW_SNAP_MS = 380 // 首尾克隆跳回原位的时间，和 .hero-track 的 0.36s 对齐
const SW_THRESHOLD = 30 // 松手位移超过 30px 才吸附到上/下一张
const SW_LIMIT = 240 // 跟手最大位移，避免拖过头

function buildSlides(banner) {
  const b = banner || catalog.banner
  const exp = catalog.experience
  return [
    {
      key: 'banner',
      image: b.image || '/images/field-path.jpg',
      eyebrow: b.eyebrow || '',
      title: b.title || '',
      sub: b.sub || '',
      cta: b.cta || '选购春茶',
      ctaUrl: '/pages/mall/index',
      link: '预约到茶园体验',
      linkUrl: '/pages/experience/index'
    },
    {
      key: 'garden',
      image: exp.image || '/images/tea-field.jpg',
      eyebrow: 'TEA GARDEN · 积庆里',
      title: exp.title || '',
      sub: exp.sub || '',
      cta: '选个档期',
      ctaUrl: '/pages/experience/index',
      link: '',
      linkUrl: ''
    },
    {
      key: 'trace',
      image: '/images/field-worker.jpg',
      eyebrow: 'TRACEABLE · 一物一码',
      title: '这罐茶，\n来路看得见',
      sub: '扫码查看这罐茶的茶园、批次与检测报告',
      cta: '扫码溯源',
      ctaUrl: '/pages/trace/index',
      link: '',
      linkUrl: ''
    }
  ]
}

/** 首尾各克隆一张，供无缝循环（轨道 = 末 + 3 张 + 首） */
function buildTrack(slides) {
  const n = slides.length
  if (!n) return []
  const head = Object.assign({}, slides[n - 1], {
    key: 'clone-head-' + slides[n - 1].key,
    idx: n - 1
  })
  const tail = Object.assign({}, slides[0], { key: 'clone-tail-' + slides[0].key, idx: 0 })
  return [head].concat(slides.map((s, i) => Object.assign({}, s, { idx: i }))).concat([tail])
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    loading: true,
    cloudError: false, // 云端未连通时首页顶部给出明确提示
    banner: catalog.banner,
    figures: catalog.figures,
    quicknav: catalog.quicknav,
    hotProducts: catalog.hotProducts,
    exp: catalog.experience,
    member: null, // 真实会员数据，未登录 / 取不到时为 null
    posts: [], // 真实社区帖子，为空则不显示该区块
    // Hero 轮播
    slides: [],
    track: [],
    swPos: 1, // 轨道位置：0 是首位克隆，1..3 是真实 3 张，4 是末位克隆
    swDx: 0, // 跟手位移（px）
    swFreeze: false, // true 时关掉 transition（拖动 / 首尾跳回）
    swIndex: 0, // 真实下标，驱动指示点与页码
    swCount: 0
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const slides = buildSlides(catalog.banner)
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      slides,
      track: buildTrack(slides),
      swCount: slides.length
    })

    // 已登录过就用缓存里的会员数据
    if (app && app.globalData.member) {
      this.applyMember(app.globalData.member)
    }
    if (app) {
      app.onLoginReady = (data) => {
        if (data && data.member) this.applyMember(data.member)
      }
    }

    this.fetchData()
    this.fetchPosts()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 })
    }
    this.startAuto()
  },

  onHide() {
    // 后台一律停表，别让定时器在别的 tab 里空转
    this.stopAuto()
    this.clearSnap()
    this.swDragging = false
  },

  onUnload() {
    this.stopAuto()
    this.clearSnap()
    this.swDragging = false
  },

  /** 首页聚合：banner / 数据条 / 热销（云端优先生效，失败保留目录常量） */
  fetchData() {
    return call('product', { action: 'home' }, {
      mock: {
        banner: catalog.banner,
        figures: catalog.figures,
        hotProducts: catalog.hotProducts
      }
    }).then((data) => {
      const patch = { loading: false, cloudError: data === null }
      if (data && data.banner) {
        patch.banner = data.banner
        const slides = buildSlides(data.banner)
        patch.slides = slides
        patch.track = buildTrack(slides)
        patch.swCount = slides.length
      }
      if (data && data.figures) patch.figures = data.figures
      if (data && data.hotProducts && data.hotProducts.length) patch.hotProducts = data.hotProducts
      this.setData(patch)
    })
  },

  // ---------- Hero 轮播 ----------
  clearSnap() {
    if (this.swSnap) {
      clearTimeout(this.swSnap)
      this.swSnap = null
    }
  },

  /** 移动到轨道位置 pos（1..n 为真实图，0 / n+1 为首尾克隆） */
  slideTo(pos, animate) {
    const n = this.data.swCount
    if (!n) return
    this.clearSnap()
    this.setData({
      swPos: pos,
      swDx: 0,
      swFreeze: animate === false,
      swIndex: ((pos - 1) % n + n) % n
    })
    if (pos <= 0 || pos >= n + 1) {
      // 首尾克隆落位后，无动画跳回等价真身，保证无缝循环
      this.swSnap = setTimeout(() => {
        this.swSnap = null
        const target = pos <= 0 ? n : 1
        this.setData({ swFreeze: true, swPos: target }, () => this.setData({ swFreeze: false }))
      }, SW_SNAP_MS)
    }
  },

  startAuto() {
    this.stopAuto()
    if (this.data.swCount < 2) return
    this.swAuto = setInterval(() => {
      if (this.swDragging) return
      const n = this.data.swCount
      let pos = this.data.swPos
      if (pos <= 0) pos = n
      else if (pos >= n + 1) pos = 1
      this.slideTo(pos + 1)
    }, SW_INTERVAL)
  },

  stopAuto() {
    if (this.swAuto) {
      clearInterval(this.swAuto)
      this.swAuto = null
    }
  },

  onSwStart(e) {
    const t = e.touches && e.touches[0]
    if (!t || !this.data.swCount) return
    this.stopAuto()
    this.clearSnap()
    const n = this.data.swCount
    let pos = this.data.swPos
    if (pos <= 0) pos = n
    else if (pos >= n + 1) pos = 1
    this.swX = t.clientX
    this.swDx = 0
    this.swDragging = true
    this.setData({
      swFreeze: true,
      swPos: pos,
      swIndex: ((pos - 1) % n + n) % n
    })
  },

  onSwMove(e) {
    if (!this.swDragging) return
    const t = e.touches && e.touches[0]
    if (!t) return
    let dx = t.clientX - this.swX
    if (dx > SW_LIMIT) dx = SW_LIMIT
    if (dx < -SW_LIMIT) dx = -SW_LIMIT
    // 同一帧内位移太小就不 setData，省得把渲染线程打满
    if (Math.abs(dx - (this.swDx || 0)) < 2) return
    this.swDx = dx
    this.setData({ swDx: dx })
  },

  onSwEnd() {
    if (!this.swDragging) return
    this.swDragging = false
    const n = this.data.swCount
    const dx = this.swDx || 0
    this.swDx = 0
    let pos = this.data.swPos
    if (dx <= -SW_THRESHOLD) pos += 1
    else if (dx >= SW_THRESHOLD) pos -= 1
    if (pos < 0) pos = 0
    if (pos > n + 1) pos = n + 1
    // 刚滑完这一下，别把手指落点当点击
    if (pos !== this.data.swPos) this.swJustSwiped = Date.now()
    this.slideTo(pos, true)
    this.startAuto()
  },

  onDotTap(e) {
    const i = Number(e.currentTarget.dataset.i)
    if (isNaN(i)) return
    this.slideTo(i + 1, true)
    this.startAuto()
  },

  onSlideTap(e) {
    if (Date.now() - (this.swJustSwiped || 0) < 300) return
    const idx = Number(e.currentTarget.dataset.idx)
    const s = this.data.slides[idx]
    if (!s) return
    this.openUrl(e.currentTarget.dataset.link ? s.linkUrl : s.ctaUrl)
  },

  goDiagnose() {
    wx.navigateTo({ url: '/pages/diagnose/index' })
  },

  /** 社区精选：只显示真实存在的帖子 */
  fetchPosts() {
    return call('content', { action: 'list', tab: 'recommend', page: 1 }, { mock: null, silent: true }).then((d) => {
      const list = (d && d.list) || []
      this.setData({ posts: list.slice(0, 2) })
    })
  },

  applyMember(m) {
    this.setData({
      member: {
        levelName: m.levelName || '',
        points: m.points || 0,
        percent: m.percent || 0,
        hint: m.hint || '',
        isNew: !m.points && !m.growth
      }
    })
  },

  onPullDownRefresh() {
    Promise.all([this.fetchData(), this.fetchPosts()]).then(() => wx.stopPullDownRefresh())
  },

  // ---------- 交互 ----------
  goProduct(e) {
    wx.navigateTo({ url: `/pages/product/index?id=${e.currentTarget.dataset.id}` })
  },

  goPage(e) {
    this.openUrl(e.currentTarget.dataset.url)
  },

  /** tab 页用 switchTab，其余 navigateTo */
  openUrl(url) {
    if (!url) return
    const tabs = ['/pages/mall/index', '/pages/experience/index', '/pages/community/index', '/pages/member/index']
    if (tabs.includes(url)) wx.switchTab({ url })
    else wx.navigateTo({ url })
  },

  onShareAppMessage() {
    return {
      title: '积庆新茶 · 六十年科研，一叶入杯',
      path: '/pages/home/index',
      imageUrl: catalog.banner.image
    }
  }
})
