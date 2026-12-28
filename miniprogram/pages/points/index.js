// pages/points/index.js
// 积分好礼：积分 / 签到 / 兑换全部走 member 云函数，
// 云函数没数据就显示空态，不塞任何本地示例数字。

const { call } = require('../../utils/cloud')

// 每日签到基础分（与 member 云函数 SIGNIN_BASE 一致，属策划书写明的签到规则）
const SIGNIN_BASE = 10
// 三档兑换节点（分）：由 member.mallList 的真实商品按价格对上，对不上就留空
const NODE_NEEDS = [300, 600, 800]

const EMPTY_WEEK = [
  { key: 'w1', label: '一', on: false },
  { key: 'w2', label: '二', on: false },
  { key: 'w3', label: '三', on: false },
  { key: 'w4', label: '四', on: false },
  { key: 'w5', label: '五', on: false },
  { key: 'w6', label: '六', on: false },
  { key: 'w7', label: '日', on: false }
]

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'tea', name: '茶品' },
  { key: 'culture', name: '文创' },
  { key: 'exp', name: '体验' },
  { key: 'coupon', name: '优惠券' }
]

const RULES = [
  {
    key: 'in',
    b: '积分怎么来',
    t: '：消费 1 元 = 1 积分；每日签到 +10（连签 7 天再 +20）；发布茶评 +20；晒单审核通过 +50；邀请好友双方各 +100。'
  },
  {
    key: 'use',
    b: '怎么用',
    t: '：兑换实物需付 8 元运费，体验券直接抵扣；积分有效期 12 个月，过期不可恢复。'
  }
]

function fmtNum(n) {
  const v = Math.max(0, Math.round(Number(n) || 0))
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function decorateGift(g, idx) {
  const price = Number(g.price) || 0
  return {
    id: g.id || g.itemId || 'pm-' + idx,
    name: g.name || '积分好礼',
    image: g.image || '/images/p-giftbox.jpg',
    flag: g.flag || '茶品',
    cat: g.cat || 'tea',
    count: price,
    pointsText: g.priceText != null ? String(g.priceText) : String(price),
    stockText: g.stockText || '',
    soldOut: !!g.soldOut
  }
}

/** 连续签到满 7 天再 +20：算出距离下一份「礼盒」还差几天（真实 streak 推的） */
function giftOffsetOf(streak) {
  const s = Math.max(0, Number(streak) || 0)
  const rem = s % 7
  return rem === 0 ? 7 : 7 - rem
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    loaded: false,
    head: { label: '可用积分', unit: '' },
    points: 0,
    pointsText: '—',
    expireText: '',
    signedToday: false,
    streak: 0,
    prevStreak: 0,
    ckRoll: false,
    signinBase: SIGNIN_BASE,
    week: EMPTY_WEEK,
    ptsPercent: 0,
    ptsNodes: [],
    ptSel: 0,
    ptTipOn: false,
    ptTip: '',
    ptGap: '',
    ptMax: false,
    ptCta: '',
    ptCtaOff: true,
    ptsPop: false,
    tabs: TABS,
    tab: 'all',
    gifts: [],
    all: [],
    rules: RULES
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadAll()
  },

  onShow() {
    // 从积分明细 / 领券中心回来时对齐一次真实积分
    if (this.entered) this.loadSignin()
    this.entered = true
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onPullDownRefresh() {
    this.loadSignin()
    this.loadMall()
  },

  // ---------- 数据 ----------
  loadAll() {
    // 一次调用拿齐签到 + 商城，避免同一函数并发被排队超时
    call('member', { action: 'pointsHome' }, { mock: null }).then((d) => {
      if (!d) {
        this.applySignin(null)
        return
      }
      this.applySignin(d.signin || null)
      if (d.mall && d.mall.list) this.applyMall(d.mall.list)
      wx.stopPullDownRefresh()
    })
  },

  applySignin(info) {
    const oldStreak = this.data.streak
    {
      if (!info) {
        this.setData({ loaded: false, pointsText: '—', expireText: '', week: EMPTY_WEEK, ptsNodes: [] })
        wx.stopPullDownRefresh()
        return
      }
      const days = info.weekDays && info.weekDays.length ? info.weekDays : []
      const streak = Number(info.streak) || 0
      const points = Number(info.points) || 0
      const expiring = Number(info.expiring) || 0
      const week = days.length ? this.buildWeek(days, streak) : EMPTY_WEEK
      const roll = this.data.loaded && streak === oldStreak + 1

      this.setData({
        loaded: true,
        head: { label: '可用积分', unit: '分' },
        points,
        pointsText: fmtNum(points),
        expireText: expiring > 0 ? '本月过期 ' + expiring + ' 分' : '本月无过期积分',
        signedToday: !!info.signedToday,
        streak,
        prevStreak: roll ? oldStreak : streak,
        ckRoll: roll,
        week
      })

      if (roll) {
        // 数字滚一格：由 prevStreak 滚到 streak，600ms 后落定
        clearTimeout(this.ckRollTimer)
        this.ckRollTimer = setTimeout(() => this.setData({ ckRoll: false, prevStreak: streak }), 600)
      }
      // 积分有变化时数字弹一下
      if (this.data.loaded && this.lastPoints != null && points !== this.lastPoints) {
        this.setData({ ptsPop: true })
        setTimeout(() => this.setData({ ptsPop: false }), 400)
      }
      this.lastPoints = points

      this.paintPoints()
      wx.stopPullDownRefresh()
    }
  },

  loadSignin() {
    call('member', { action: 'signinInfo' }, { mock: null }).then((info) => this.applySignin(info))
  },

  /** 7 天连续签到条：已签 / 今天 / 未来 / 连签礼盒 四种态，全部由云函数真实数据推 */
  buildWeek(days, streak) {
    const todayIdx = days.findIndex((d) => d.today)
    const giftIdx = todayIdx >= 0 ? todayIdx + giftOffsetOf(streak) : -1
    return days.map((w, i) => ({
      key: w.date || 'w' + i,
      label: w.d || '·',
      on: !!w.signed,
      today: !!w.today,
      future: !!w.future,
      gift: i === giftIdx && giftIdx < days.length
    }))
  },

  /** 进度与节点：按真实积分算；节点商品取自积分商城真实商品（价格 = 节点分值） */
  paintPoints() {
    const points = this.data.points
    const all = this.data.all || []
    const nodes = NODE_NEEDS.map((need) => {
      const hit = all.filter((g) => g.count === need)[0] || null
      return {
        need,
        id: hit ? hit.id : '',
        name: hit ? hit.name : '',
        short: hit ? hit.name : '暂无对应好礼',
        hit: points >= need
      }
    })
    const max = NODE_NEEDS[NODE_NEEDS.length - 1]
    const pct = Math.min(100, Math.round((points / max) * 100))
    let sel = this.data.ptSel
    if (sel < 0 || sel > nodes.length - 1) sel = 0
    this.setData({ ptsNodes: nodes, ptsPercent: pct, ptMax: points >= max, ptSel: sel }, () => this.paintTip())
  },

  paintTip() {
    const nodes = this.data.ptsNodes || []
    const node = nodes[this.data.ptSel]
    if (!node) {
      this.setData({ ptTipOn: false, ptTip: '', ptGap: '', ptCta: '待上架', ptCtaOff: true })
      return
    }
    const left = Math.max(0, node.need - this.data.points)
    const top = NODE_NEEDS[NODE_NEEDS.length - 1]
    let cta = '去兑换'
    let off = false
    if (!node.id) {
      cta = '待上架'
      off = true
    } else if (left > 0) {
      cta = '差 ' + left + ' 分'
      off = true
    }
    this.setData({
      ptTipOn: node.hit,
      ptTip: (node.hit ? '当前可兑 ' : '未解锁 ') + (node.name || '暂无对应好礼'),
      ptGap: this.data.ptMax ? '全部礼遇已解锁' : '差 ' + Math.max(0, top - this.data.points) + ' 分解锁顶档好礼',
      ptCta: cta,
      ptCtaOff: off
    })
  },

  applyMall(list) {
    const rows = ((list || []) && list.length ? list : []).map(decorateGift)
    this.setData({ all: rows }, () => {
      this.applyTab()
      this.paintPoints()
    })
  },

  loadMall() {
    call('member', { action: 'mallList' }, { mock: null }).then((d) => this.applyMall((d && d.list) || []))
  },

  applyTab() {
    const tab = this.data.tab
    const all = this.data.all || []
    this.setData({ gifts: tab === 'all' ? all : all.filter((g) => g.cat === tab) })
  },

  // ---------- 交互 ----------
  onDetail() {
    wx.navigateTo({ url: '/pages/points-detail/index' })
  },

  onCoupons() {
    wx.navigateTo({ url: '/pages/coupons/index' })
  },

  onInvite() {
    wx.navigateTo({ url: '/pages/invite/index' })
  },

  onCheckin() {
    if (this.data.signedToday) {
      wx.showToast({ title: '今天已经签过了', icon: 'none' })
      return
    }
    call('member', { action: 'signin' }, { mock: null }).then((d) => {
      if (!d) {
        wx.showToast({ title: '签到失败，请稍后重试', icon: 'none' })
        return
      }
      const gift = Number(d.gift) || 0
      const extra = d.bonus ? '（连签 7 天加赠）' : ''
      wx.showToast({ title: gift > 0 ? '签到成功 +' + gift + ' 积分' + extra : '签到成功', icon: 'none' })
      this.loadSignin()
    })
  },

  onNode(e) {
    const i = Number(e.currentTarget.dataset.i)
    if (isNaN(i) || i === this.data.ptSel) return
    this.setData({ ptSel: i }, () => this.paintTip())
  },

  onNodeCta() {
    const node = (this.data.ptsNodes || [])[this.data.ptSel]
    if (!node) return
    if (!node.hit) {
      wx.showToast({ title: '还差 ' + (node.need - this.data.points) + ' 分', icon: 'none' })
      return
    }
    if (!node.id) {
      wx.showToast({ title: '该档位暂无可兑好礼', icon: 'none' })
      return
    }
    this.redeemById(node.id)
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab }, () => this.applyTab())
  },

  onGift(e) {
    this.redeemById(e.currentTarget.dataset.id)
  },

  redeemById(id) {
    const gift = this.data.all.filter((g) => g.id === id)[0]
    if (!gift) return
    if (gift.soldOut) {
      wx.showToast({ title: '该好礼已兑完', icon: 'none' })
      return
    }
    if (gift.count > this.data.points) {
      wx.showToast({ title: '积分不足，先去攒攒', icon: 'none' })
      return
    }

    wx.showModal({
      title: '确认兑换',
      content: gift.name + '\n消耗 ' + gift.pointsText + ' 积分',
      confirmText: '兑换',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.doRedeem(gift)
      }
    })
  },

  doRedeem(gift) {
    wx.showLoading({ title: '兑换中', mask: true })
    call('member', { action: 'redeem', itemId: gift.id }, { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d) return
      const price = Number(d.price) || gift.count
      const tail = '\n可在「我的 → 我的兑换」查看'
      wx.showModal({
        title: '兑换成功',
        content: d.name + '\n已扣除 ' + price + ' 积分' + tail,
        showCancel: false,
        confirmText: '知道了',
        confirmColor: '#a32f26'
      })
      this.loadSignin()
      this.loadMall()
    })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 积分好礼', path: '/pages/points/index' }
  }
})
