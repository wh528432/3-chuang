// pages/adopt/index.js
// 认养茶树：茶树档案、生长数据、认养人数全部来自 tree 云函数，
// 取不到就隐藏对应区块或显示「数据待采集」，不放任何本地假数据。

const { call } = require('../../utils/cloud')

const HERO = {
  image: '/images/field-worker.jpg',
  eyebrow: 'Adopt a Tea Tree',
  title: '我在英德，\n有棵茶树',
  cert: ''
}

const LIVE = {
  image: '/images/tea-field.jpg',
  badge: '慢直播',
  place: ''
}

const PLAN = {
  title: '一年期认养',
  price: '599',
  unit: '/年',
  items: [
    '全年春茶 1.5kg，分春秋两次寄出，附制作记录卡',
    '专属命名权 + 电子认养证书（可分享、可打印）',
    '4 次到园优先预约（含 1 次采茶、1 次制茶）',
    '慢直播随时查看，生长数据每月推送',
    '认养期满续费 8 折，茶园优先收购你的茶叶'
  ],
  note: '若当年因气候减产低于 1kg，按实收产量寄送并退回差额，不另行补货。',
  count: '',
  hasCount: false
}

/** 只把云函数真实返回的字段拼成档案，缺的就不出现 */
function buildProfile(t) {
  const out = []
  if (t.age != null && t.age !== '') out.push({ key: 'age', n: String(t.age), unit: '年', label: '树龄' })
  if (t.plot) out.push({ key: 'plot', n: String(t.plot), unit: '', label: '地块' })
  if (t.altitude != null && t.altitude !== '') {
    out.push({ key: 'alt', n: String(t.altitude), unit: 'm', label: '海拔' })
  }
  if (t.yieldKg != null && t.yieldKg !== '') {
    out.push({ key: 'yield', n: String(t.yieldKg), unit: 'kg', label: '年产春茶' })
  }
  return out
}

/** 只把最新一次采集到的真实读数铺开，没采集过就返回空 */
function buildRealtime(latest) {
  if (!latest) return []
  const out = []
  if (latest.soilMoisture != null) {
    const v = Number(latest.soilMoisture)
    out.push({ key: 'soil', v: String(v), unit: '%', label: '土壤湿度', bar: Math.max(0, Math.min(100, v)) })
  }
  if (latest.temperature != null) {
    const v = Number(latest.temperature)
    out.push({ key: 'temp', v: String(v), unit: '℃', label: '地表温度', bar: Math.max(0, Math.min(100, v * 2.6)) })
  }
  if (latest.sunHours != null) {
    const v = Number(latest.sunHours)
    out.push({ key: 'sun', v: String(v), unit: 'h', label: '今日光照', bar: Math.max(0, Math.min(100, v * 12.9)) })
  }
  return out
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    treeCode: '',
    treeLoaded: false,
    treeChecked: false,
    hasRealtime: false,
    adopting: false,
    trees: [],
    treeTotal: 0,
    availableCount: 0,
    adoptState: { state: 'available', text: '', adoptionId: '', certNo: '', paid: false, waiting: false, orderId: '', orderNo: '' },
    bill: null,
    hero: HERO,
    profile: [],
    realtime: [],
    live: LIVE,
    plan: PLAN,
    couponList: [],
    couponOpen: false,
    couponId: '',
    couponLabel: '暂无可用',
    couponDiscount: 0,
    couponDiscountText: '0.00',
    bar: {
      label: '一年期 · 含 1.5kg 春茶',
      price: '599',
      unit: '/年'
    }
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })

    const code = (query && query.code) || ''
    this.setData({ treeCode: code })
    this.loadTrees(code)
  },

  /** 先拿到全部茶树（支持多棵同时存在），再决定展示哪一棵 */
  loadTrees(preferCode) {
    call('tree', { action: 'list' }, { mock: null, silent: true }).then((d) => {
      const list = (d && d.list) || []
      this.setData({
        trees: list,
        treeTotal: list.length,
        availableCount: (d && d.availableCount) || 0
      })
      if (!list.length) {
        this.setData({ treeChecked: true, treeLoaded: false })
        return
      }
      const target =
        (preferCode && list.filter((t) => t.code === preferCode)[0]) ||
        list.filter((t) => t.state === 'available')[0] ||
        list.filter((t) => t.state === 'mine')[0] ||
        list[0]
      this.loadTree(target.code)
    })
  },

  onPickTree(e) {
    const code = e.currentTarget.dataset.code
    if (!code || code === this.data.treeCode) return
    this.setData({ treeCode: code, treeLoaded: false })
    this.loadTree(code)
  },

  /** 拉取茶树档案；没有数据就保持空态，不塞示例值 */
  loadTree(code) {
    call('tree', { action: 'detail', code }, { mock: null, silent: true }).then((t) => {
      if (!t || !t.code) {
        this.setData({ treeChecked: true, treeLoaded: false })
        return
      }
      const latest = t.latest || null
      const realtime = buildRealtime(latest)
      const ownerCount = typeof t.ownerCount === 'number' ? t.ownerCount : null
      const plotText = t.plot ? ' ' + t.plot : ''
      let countText = ''
      if (ownerCount !== null) {
        countText = ownerCount > 0 ? '已有 ' + ownerCount + ' 位茶友认养' + plotText : '暂无茶友认养' + plotText
      }
      this.setData({
        treeCode: t.code,
        treeLoaded: true,
        treeChecked: true,
        hasRealtime: realtime.length > 0,
        adoptState: t.adoptState || { state: 'available', text: '', adoptionId: '', certNo: '', paid: false, waiting: false, orderId: '', orderNo: '' },
        bill: t.bill || null,
        hero: Object.assign({}, HERO, { cert: '认养编号 ' + t.code }),
        profile: buildProfile(t),
        realtime,
        live: Object.assign({}, LIVE, { place: t.plot ? String(t.plot) : String(t.code) }),
        'plan.count': countText,
        'plan.hasCount': ownerCount !== null
      })
    })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },

  // ---------- 交互 ----------
  onLive() {
    wx.switchTab({ url: '/pages/experience/index' })
  },

  onAdopt() {
    if (this.data.adopting) return
    if (!this.data.treeCode) {
      wx.showToast({ title: '茶树信息还没加载好，请稍后再试', icon: 'none' })
      return
    }
    if (this.data.adoptState.state === 'taken') {
      wx.showToast({ title: '这棵已被认养，换一棵试试', icon: 'none' })
      return
    }

    // 已认养 / 等待客服确认：按钮只是状态展示，不做任何跳转
    if (this.data.adoptState.paid) return
    if (this.data.adoptState.waiting) {
      wx.showToast({ title: '已提交支付，等待客服确认收款', icon: 'none' })
      return
    }

    const st = this.data.adoptState
    if (st.state === 'mine') {
      const key = st.orderNo || st.orderId
      if (key) wx.navigateTo({ url: '/pages/pay/index?orderNo=' + key })
      else wx.showToast({ title: '认养单还在生成，请稍后刷新', icon: 'none' })
      return
    }
    wx.showModal({
      title: '确认认养',
      content:
        this.data.adoptState.state === 'mine'
          ? '你已经认养过这棵树，继续将为你打开那张账单'
          : '一年期认养 · 含 1.5kg 春茶\n提交后会生成一张真实订单，可在「我的订单」里查看',
      confirmText: this.data.adoptState.state === 'mine' ? '查看账单' : '提交申请',
      success: (res) => {
        if (res.confirm) this.doAdopt()
      }
    })
  },

  // ---------- 优惠券（认养可用） ----------
  loadCoupons() {
    call('member', { action: 'myCoupons', status: 'unused' }, { mock: null, silent: true }).then((d) => {
      const list = ((d && d.list) || (Array.isArray(d) ? d : []))
        .filter((c) => c.scope === 'adopt')
        .map((c) =>
        Object.assign({}, c, {
          value: Number(c.value) || Number(c.faceValue) || 0,
          minSpend: Number(c.minSpend) || 0,
          faceUnit: c.faceUnit || '元'
        })
      )
      this.setData({ couponList: list }, () => this.refreshPay())
    })
  },

  onCouponOpen() {
    if (!this.data.couponList.length) this.loadCoupons()
    this.setData({ couponOpen: true })
  },

  onCouponClose() {
    this.setData({ couponOpen: false })
  },

  onPickCoupon(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.couponList.filter((c) => c._id === id)[0]
    if (!hit) return
    const base = Number(this.data.plan.price) || 0
    if (base < hit.minSpend) {
      wx.showToast({ title: '还差 ¥' + (hit.minSpend - base).toFixed(2) + ' 可用', icon: 'none' })
      return
    }
    this.setData({ couponId: id, couponOpen: false }, () => this.refreshPay())
  },

  onCouponClear() {
    this.setData({ couponId: '', couponOpen: false }, () => this.refreshPay())
  },

  /** 按选中的券重算顶部价格条 */
  refreshPay() {
    const base = Number(this.data.plan.price) || 0
    const picked = this.data.couponList.filter((c) => c._id === this.data.couponId)[0] || null
    let couponDiscount = 0
    if (picked && base >= picked.minSpend) {
      couponDiscount =
        picked.type === 'discount'
          ? Math.round((base - base * Number(picked.value || 1)) * 100) / 100
          : Math.round(Number(picked.value) * 100) / 100
      if (couponDiscount > base) couponDiscount = base
    }
    const pay = Math.round((base - couponDiscount) * 100) / 100
    let couponLabel = this.data.couponList.length ? this.data.couponList.length + ' 张可用' : '暂无可用'
    if (picked) couponLabel = couponDiscount > 0 ? '已抵 ' + picked.name : '不满足使用条件'

    this.setData({
      couponDiscount,
      couponDiscountText: couponDiscount.toFixed(2),
      couponLabel,
      bar: Object.assign({}, this.data.bar, { price: pay })
    })
  },

  /**
   * 认养下单：服务端会同时生成「认养单」和「真实订单」，
   * 提交后直接把人带到那张账单，付款/核对都在订单里走。
   */
  /**
   * 认养下单：服务端生成认养单 + 账单，然后直接进支付页。
   * 不再弹「已生成过账单」之类的中间弹窗。
   */
  doAdopt() {
    this.setData({ adopting: true })
    wx.showLoading({ title: '生成账单', mask: true })
    call(
        'tree',
        { action: 'adopt', treeCode: this.data.treeCode, plan: 'year', couponId: this.data.couponId || '' },
        { mock: null }
      )
      .then((r) => {
        wx.hideLoading()
        this.setData({ adopting: false })
        if (!r) return

        if (r.paid) {
          this.loadTree(this.data.treeCode)
          wx.showToast({ title: '这棵树已认养成功', icon: 'success' })
          return
        }

        const key = r.orderNo || r.orderId
        if (key) {
          wx.navigateTo({ url: '/pages/pay/index?orderNo=' + key })
          return
        }
        this.loadTree(this.data.treeCode)
        wx.showToast({ title: '账单生成中，请稍后重试', icon: 'none' })
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ adopting: false })
        wx.showToast({ title: '网络异常，请重试', icon: 'none' })
      })
  },

  onShareAppMessage() {
    return {
      title: '我在英德，有棵茶树 · 积庆新茶',
      path: '/pages/adopt/index',
      imageUrl: HERO.image
    }
  }
})