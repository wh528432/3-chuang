// pages/route/index.js
// 一日游路线：把体验页的「一日游路线」展开成完整图文导览。
// 价格与全景包信息来自 utils/catalog.js；具体档期与余量仍以预约页为准。
const catalog = require('../../utils/catalog')

const HERO = {
  image: '/images/field-path.jpg',
  eyebrow: 'ONE DAY ROUTE · 积庆里',
  title: '一日游，\n走完一片茶叶的一生',
  sub: '积庆里茶园 → 红旗茶厂 · 采茶、制茶、品茶'
}

const STOPS = [
  {
    no: '01',
    name: '积庆里茶园',
    meta: '4A 景区 · 生态茶园',
    desc: '采一芽一叶，走在喀斯特红壤与生态屏障之间。',
    image: '/images/field-people.jpg'
  },
  {
    no: '02',
    name: '红旗茶厂',
    meta: '1958 年国营老厂 · 非遗工艺',
    desc: '参观生产线与工业遗产，看一片叶子如何成为一杯茶。',
    image: '/images/field-worker.jpg'
  }
]

// 参考时间；具体顺序与时间以当天现场安排为准
const SCHEDULE = [
  { time: '09:00', title: '游客中心集合', desc: '提前 15 分钟到积庆里游客中心，领取采茶竹篓。', tag: '集合', last: false },
  { time: '09:30', title: '茶园采摘', desc: '走进 4A 景区，采一芽一叶；看喀斯特红壤与生态屏障。', tag: '积庆里茶园', last: false },
  { time: '11:00', title: '红旗茶厂', desc: '1958 年国营老厂，参观生产线与工业遗产。', tag: '1958 老厂', last: false },
  { time: '12:00', title: '午间休整', desc: '全天含午休，可在园区自由活动。', tag: '含午休', last: false },
  { time: '13:30', title: '非遗制茶', desc: '萎凋、揉捻、发酵、烘干，亲手做一锅自己的茶。', tag: '非遗工艺', last: false },
  { time: '15:00', title: '雪糕炒茶', desc: '雪糕炒茶体验：把英红九号做进一份雪糕里。', tag: '雪糕炒茶', last: false },
  { time: '16:00', title: '茶点品鉴', desc: '坐下来，喝一杯自己做的茶，配茶点慢慢品。', tag: '茶点品鉴', last: false },
  { time: '16:40', title: '领取返程', desc: '带走 200g 自制茶与定制茶具，结束一天的行程。', tag: '返程', last: true }
]

const INCLUDES = [
  '茶园采摘',
  '非遗制茶体验',
  '雪糕炒茶',
  '茶点品鉴',
  '200g 自制茶',
  '定制茶具'
]

const NOTES = [
  '需提前 3 天预约',
  '周一闭园',
  '提前 15 分钟到积庆里游客中心',
  '具体可约日期与时段，以预约页显示为准'
]

const FULL = ((catalog.experience && catalog.experience.packs) || []).filter((p) => p.id === 'exp-full')[0] || {
  name: '全景包 · 全天',
  price: 328
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    hero: HERO,
    stops: STOPS,
    schedule: SCHEDULE,
    includes: INCLUDES,
    notes: NOTES,
    pack: { name: FULL.name, price: FULL.price }
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/experience/index' })
  },

  onBook() {
    wx.navigateTo({ url: '/pages/booking/index?expId=exp-full' })
  },

  onShareAppMessage() {
    return {
      title: '一日游路线 · 积庆里茶园与红旗茶厂',
      path: '/pages/route/index',
      imageUrl: HERO.image
    }
  }
})
