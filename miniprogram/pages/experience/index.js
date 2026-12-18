// pages/experience/index.js
// 预约体验：三档体验包来自 utils/catalog.js（策划书表 4-2），
// 余量与档期全部来自 experience.sessions 云函数，没有档期就显示「暂未开放预约」。

const { call } = require('../../utils/cloud')
const catalog = require('../../utils/catalog')

const HERO = {
  image: '/images/tea-field.jpg',
  eyebrow: 'Jiqingli Tea Garden · 英德',
  title: '去茶园，炒一锅自己的茶',
  sub: '一芽一叶手采 · 红旗茶厂非遗工坊 · 当日带走'
}

// 体验包的说明文案（价格与名称来自 catalog）
const PACK_META = {
  'exp-fresh': { time: '约 40 分钟', inc: 'DIY 雪糕炒茶（含 2 球定制茶雪糕）· 适合情侣与打卡' },
  'exp-deep': { time: '约 2.5 小时', inc: '茶园采摘 + 制茶全流程 · 带走 100g 自制茶叶 · 亲子/研学' },
  'exp-full': { time: '全天含午休', inc: '采摘制茶 + 雪糕炒茶 + 茶点品鉴 · 带走 200g 与定制茶具' }
}

const PACKS = (catalog.experience.packs || []).map((p) => ({
  id: p.id,
  name: p.name.replace(/ · .*$/, ''),
  price: p.price,
  time: (PACK_META[p.id] && PACK_META[p.id].time) || '',
  inc: (PACK_META[p.id] && PACK_META[p.id].inc) || '',
  left: ''
}))

const ROUTE = [
  {
    idx: '1',
    title: '积庆里茶园',
    desc: '4A 景区 · 采一芽一叶\n看喀斯特红壤与生态屏障',
    line: true
  },
  {
    idx: '2',
    title: '红旗茶厂',
    desc: '1958 年国营老厂 · 非遗工艺\n参观生产线与工业遗产',
    line: false
  }
]

const LIVE = {
  image: '/images/field-worker.jpg',
  badge: '直播中',
  title: '茶园慢直播'
}

const DAYS = 7        // 日期条显示几个「可约日」
const SCAN_DAYS = 20  // 向后最多扫多少天，用来过滤掉不可约的日子

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

/** 'YYYY-MM-DD' → '12月17日' */
function mdOf(date) {
  return Number(date.slice(5, 7)) + '月' + Number(date.slice(8, 10)) + '日'
}

/** 这一天有没有「真能约」的时段 */
function canBook(d) {
  if (!d || d.closed || d.unplanned) return false
  return (d.slots || []).some((x) => x.bookable)
}

function todayIso() {
  const d = new Date()
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function labelOf(date) {
  return Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日'
}

/** 把云函数的一天档期整理成日期条 */
function decorateDay(d, picked) {
  const slots = (d.slots || []).map((s) => ({
    time: s.time,
    left: Math.max(0, Number(s.left) || 0),
    past: !!s.past,
    tooLate: !!s.tooLate,
    full: !!s.full,
    bookable: !!s.bookable
  }))
  const unplanned = !!d.unplanned || slots.length === 0
  // 只统计「真能约」的时段余量，不能约的时段不该算进当天的余位
  const leftTotal = d.closed || unplanned ? 0 : slots.filter((s) => s.bookable).reduce((a, s) => a + s.left, 0)
  const allPast = !d.closed && !unplanned && slots.every((s) => s.past)
  const bookableCount = slots.filter((s) => s.bookable).length
  const allTooLate = !d.closed && !unplanned && !allPast && bookableCount === 0
  const text = unplanned
    ? '未排期'
    : d.closed
      ? '闭园'
      : allPast
        ? '已过'
        : allTooLate
          ? '需提前 1 天'
          : leftTotal > 0
            ? '余 ' + leftTotal
            : '已满'
  return {
    date: d.date,
    w: d.date === todayIso() ? '今天' : d.week || '',
    d: Number(d.date.slice(8, 10)),
    s: text,
    state: !unplanned && d.date === picked ? 'on' : unplanned || d.closed ? 'off' : '',
    closed: !!d.closed,
    unplanned,
    leftTotal,
    allPast,
    allTooLate,
    bookableCount,
    slots
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    hero: HERO,
    packs: PACKS,
    days: [],
    slots: [],
    hasSchedule: false,
    pickedPack: 1,
    pickedDate: '',
    pickedSlot: -1,
    route: ROUTE,
    live: LIVE,
    selected: { label: '暂未开放预约', price: '', pack: '' }
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadPacksLeft()
    this.loadSchedule()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 })
    }
  },

  // ---------- 数据 ----------
  /** 每个体验包：显示最近一个真能约的日期（今天约不了就自动顺延） */
  loadPacksLeft() {
    this.data.packs.forEach((pack, i) => {
      call('experience', { action: 'sessions', expId: pack.id, days: SCAN_DAYS }, { mock: null, silent: true }).then(
        (list) => {
          const days = Array.isArray(list) ? list : []
          const hit = days.filter(canBook)[0]
          let text
          if (!days.length) text = '暂未排期'
          else if (!hit) text = '近 ' + SCAN_DAYS + ' 天暂无可约'
          else {
            const usable = (hit.slots || []).filter((x) => x.bookable)
            const left = usable.reduce((a, x) => a + (Number(x.left) || 0), 0)
            const label = hit.date === todayIso() ? '今天' : mdOf(hit.date)
            // 只有当天的部分时段可约时，把具体时段写出来，避免让人以为整天空着
            const allOpen = usable.length === (hit.slots || []).length
            text = allOpen
              ? label + ' 起可约 · 余 ' + left + ' 位'
              : label + ' ' + usable[0].time + ' 起可约 · 余 ' + left + ' 位'
          }
          this.setData({ ['packs[' + i + '].left']: text })
        }
      )
    })
  },

  loadSchedule() {
    const pack = this.data.packs[this.data.pickedPack]
    if (!pack) return
    call('experience', { action: 'sessions', expId: pack.id, days: SCAN_DAYS }, { mock: null }).then((list) => {
      if (!Array.isArray(list) || !list.length) {
        this.setData({
          days: [],
          slots: [],
          hasSchedule: false,
          pickedDate: '',
          pickedSlot: -1,
          selected: { label: '暂未开放预约', price: '', pack: '' }
        })
        return
      }
      // 只保留「真能约」的日期，取前 7 个；不可约的日子直接不出现，自然向后顺延
      const bookable = list.filter(canBook).slice(0, DAYS)
      if (!bookable.length) {
        this.setData({
          days: [],
          slots: [],
          hasSchedule: false,
          pickedDate: '',
          pickedSlot: -1,
          selected: { label: '近 ' + SCAN_DAYS + ' 天暂无可约档期', price: '', pack: '' }
        })
        return
      }
      const pickedDate = bookable[0].date
      const days = bookable.map((d) => decorateDay(d, pickedDate))
      this.setData({ days, hasSchedule: true, pickedDate }, () => this.applyDay())
    })
  },

  /** 选中日期后铺开该日真实时段 */
  applyDay() {
    const day = this.data.days.filter((d) => d.date === this.data.pickedDate)[0]
    if (!day) {
      this.setData({ slots: [], pickedSlot: -1 })
      return
    }
    if (day.unplanned) {
      this.setData({ slots: [], pickedSlot: -1 }, () => this.refreshSelected())
      return
    }
    const slots = day.slots.map((s) => {
      let leftText
      if (s.past) leftText = '已过'
      else if (s.tooLate) leftText = '需提前 1 天'
      else if (s.left <= 0) leftText = '已满'
      else leftText = '余 ' + s.left + ' 位'
      const disabled = day.closed || !s.bookable
      return {
        time: s.time,
        leftText,
        state: disabled ? 'full' : ''
      }
    })
    let pickedSlot = -1
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].state !== 'full') {
        pickedSlot = i
        break
      }
    }
    if (pickedSlot >= 0) slots[pickedSlot].state = 'on'
    this.setData({ slots, pickedSlot }, () => this.refreshSelected())
  },

  refreshSelected() {
    const pack = this.data.packs[this.data.pickedPack]
    const day = this.data.days.filter((d) => d.date === this.data.pickedDate)[0]
    const slot = this.data.slots[this.data.pickedSlot]
    if (!pack || !day || !slot) {
      let label = '暂未开放预约'
      if (day && day.unplanned) label = '当天未排期'
      else if (day && day.closed) label = '当天闭园'
      else if (day && day.allPast) label = '当天时段已过'
      else if (day && day.allTooLate) label = '需至少提前 1 天预约'
      else if (day && day.leftTotal <= 0) label = '当天已约满'
      else if (this.data.slots.length) label = '请选择时段'
      this.setData({ selected: { label, price: pack ? pack.price : '', pack: '' } })
      return
    }
    this.setData({
      selected: {
        label: '已选 · ' + labelOf(day.date) + ' ' + slot.time,
        price: pack.price,
        pack: pack.name + ' / 人'
      }
    })
  },

  // ---------- 交互 ----------
  onPickPack(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    if (idx === this.data.pickedPack) return
    this.setData({ pickedPack: idx, pickedDate: '', pickedSlot: -1, days: [], slots: [] }, () =>
      this.loadSchedule()
    )
  },

  onPickDate(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const day = this.data.days[idx]
    if (!day) return
    if (day.closed) {
      wx.showToast({ title: '当天闭园，请另选日期', icon: 'none' })
      return
    }
    if (day.leftTotal <= 0) {
      wx.showToast({ title: day.allPast ? '当天时段已过，请改天' : '当天已约满，请换一天', icon: 'none' })
      return
    }
    const pickedDate = day.date
    const days = this.data.days.map((d) => Object.assign({}, d, { state: d.date === pickedDate ? 'on' : d.closed ? 'off' : '' }))
    this.setData({ pickedDate, days }, () => this.applyDay())
  },

  onPickSlot(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const slot = this.data.slots[idx]
    if (!slot) return
    if (slot.state === 'full') {
      wx.showToast({ title: '该时段已满，请另选', icon: 'none' })
      return
    }
    const slots = this.data.slots.map((s, i) =>
      Object.assign({}, s, { state: s.state === 'full' ? 'full' : i === idx ? 'on' : '' })
    )
    this.setData({ pickedSlot: idx, slots }, () => this.refreshSelected())
  },

  onBook() {
    if (!this.data.hasSchedule || this.data.pickedSlot < 0) {
      wx.showToast({
        title: this.data.hasSchedule ? '请选择可预约时段' : '暂未开放预约',
        icon: 'none'
      })
      return
    }
    const pack = this.data.packs[this.data.pickedPack]
    if (!pack) return
    // 带已选套餐进预约页，日期/时段/人数在预约页确认
    const slot = this.data.slots[this.data.pickedSlot]
    const date = this.data.pickedDate
    let url = `/pages/booking/index?expId=${pack.id}`
    if (date) url += `&date=${date}`
    if (slot && slot.time) url += `&slot=${slot.time}`
    wx.navigateTo({ url })
  },

  onRouteMore() {
    wx.showToast({ title: '一日游路线详情建设中', icon: 'none' })
  },

  goLive() {
    wx.navigateTo({ url: '/pages/adopt/index' })
  },

  onShareAppMessage() {
    return {
      title: '去茶园，炒一锅自己的茶 · 积庆新茶',
      path: '/pages/experience/index',
      imageUrl: HERO.image
    }
  }
})