// pages/community/index.js
// 茶友会：列表/话题走云函数 content，未部署时用本地兜底数据
const { call } = require('../../utils/cloud')

const DEFAULT_TOPICS = [
  { name: '寻找英红九号基因', count: 0, hot: true },
  { name: '积庆微醺时刻', count: 0, hot: true },
  { name: '冷后浑实验', count: 0, hot: false },
  { name: '亲子研学', count: 0, hot: false },
  { name: '茶园慢生活', count: 0, hot: false },
  { name: '一日游打卡', count: 0, hot: false },
  { name: '茶器与茶席', count: 0, hot: false },
  { name: '我的第一饼茶', count: 0, hot: false },
  { name: '茶点搭配', count: 0, hot: false },
  { name: '节气喝茶', count: 0, hot: false }
]

const MY_KEY = '__mine__'

// 云函数未部署时的本地兜底（与设计稿一致）

const RATIOS = ['34', '11', '43']

/** 时间戳 → 「刚刚 / 3 小时前 / 2 天前 / 5月12日」 */
function fmtTime(ts) {
  const t = Number(ts) || 0
  if (!t) return '刚刚'
  const diff = Date.now() - t
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前'
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前'
  if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' 天前'
  const d = new Date(t)
  return d.getMonth() + 1 + '月' + d.getDate() + '日'
}

/** 云函数/兜底数据 → 卡片视图模型 */
function toCard(p, i, mineView) {
  const images = (p && p.images) || []
  const author = (p && p.author) || {}
  const status = p.status || 'pass'
  return {
    id: p.id,
    text: p.text || '',
    topic: p.topic || '',
    status,
    statusText: mineView ? (status === 'review' ? '待审核' : '已发布') : '',
    pending: status === 'review',
    cover: images[0] || '',
    hasImage: images.length > 0,
    imageCount: images.length,
    ratio: RATIOS[i % RATIOS.length],
    who: author.nickName || '茶友',
    avatar: author.avatarUrl || '/images/logo.jpg',
    likes: Math.max(0, Number(p.likes) || 0),
    comments: Math.max(0, Number(p.comments) || 0),
    liked: !!p.liked,
    timeText: fmtTime(p.createdAt)
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    topics: [{ key: '', label: '推荐', num: '', on: true }],
    topic: '',
    isMine: false,
    meAvatar: '/images/logo.jpg',
    list: [],
    feedLeft: [],
    feedRight: [],
    page: 1,
    hasMore: false,
    loading: false,
    loaded: false
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadTopics()
    this.loadList(false)
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 })
    }
    this.syncMe()
  },

  /** 发帖入口用当前头像；没拿到就退回品牌 logo */
  syncMe() {
    const app = getApp()
    const u = (app && app.globalData && app.globalData.userInfo) || {}
    this.setData({ meAvatar: (u && u.avatarUrl) || '/images/logo.jpg' })
  },

  onReachBottom() {
    if (this.data.hasMore) this.loadList(true)
  },

  /** 供发帖页 / 详情页回调刷新 */
  refresh() {
    this.loadTopics()
    this.loadList(false)
  },

  // ---------- 数据 ----------
  loadTopics() {
    const fallback = DEFAULT_TOPICS
    call('content', { action: 'topics' }, { mock: fallback }).then((data) => {
      const rows = Array.isArray(data) && data.length ? data : fallback
      const cur = this.data.topic
      const topics = [
        { key: '', label: '推荐', num: '' },
        { key: MY_KEY, label: '我的发布', num: '', mine: true }
      ].concat(
        rows.map((t) => ({
          key: t.name,
          label: '#' + t.name,
          num: t.count ? String(t.count) : ''
        }))
      )
      this.setData({
        topics: topics.map((t) => Object.assign({}, t, { on: t.key === cur }))
      })
    })
  },

  loadList(more) {
    if (this.data.loading) return
    const page = more ? this.data.page + 1 : 1
    const isMine = !!this.data.isMine
    const topic = this.data.topic

    this.setData({ loading: true })
    // mock 传 null：null 表示云端不可用（用本地兜底），空数组表示真的还没人发
    call('content', {
      action: 'list',
      tab: isMine ? 'mine' : 'recommend',
      topic: isMine ? '' : topic,
      page,
      size: 10
    }, { mock: null }).then((data) => {
      const offline = data === null
      const rows = (data && data.list) || []
      const base = more ? this.data.list : []
      const cards = base.concat(rows.map((p, i) => toCard(p, base.length + i, isMine)))
      this.applyList(cards, page, !offline && !!(data && data.hasMore))
    })
  },

  /** 列表落到双列瀑布 */
  applyList(list, page, hasMore) {
    const feedLeft = []
    const feedRight = []
    list.forEach((it, i) => {
      if (i % 2 === 0) feedLeft.push(it)
      else feedRight.push(it)
    })
    this.setData({
      list,
      feedLeft,
      feedRight,
      page: page || this.data.page,
      hasMore: !!hasMore,
      loading: false,
      loaded: true
    })
  },

  // ---------- 交互 ----------
  onTopic(e) {
    const key = e.currentTarget.dataset.key || ''
    if (key === this.data.topic) return
    const topics = this.data.topics.map((t) => Object.assign({}, t, { on: t.key === key }))
    const isMine = key === MY_KEY
    this.setData({
      topics,
      topic: key,
      isMine,
      list: [],
      feedLeft: [],
      feedRight: [],
      page: 1,
      hasMore: false,
      loaded: false
    })
    this.loadList(false)
  },

  onPost(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/post-detail/index?id=${encodeURIComponent(id)}` })
  },

  /** 列表直接点赞：先乐观更新，再以服务端返回为准 */
  onLike(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const list = this.data.list
    const idx = list.findIndex((it) => it.id === id)
    if (idx < 0) return
    const it = list[idx]
    const liked = !it.liked
    const likes = Math.max(0, it.likes + (liked ? 1 : -1))

    const optimistic = list.slice()
    optimistic[idx] = Object.assign({}, it, { liked, likes })
    this.applyList(optimistic, this.data.page, this.data.hasMore)

    call('content', { action: 'like', id }, { mock: { liked, likes } }).then((r) => {
      if (!r) return
      const cur = this.data.list.slice()
      const i2 = cur.findIndex((x) => x.id === id)
      if (i2 < 0) return
      cur[i2] = Object.assign({}, cur[i2], {
        liked: !!r.liked,
        likes: Math.max(0, Number(r.likes) || 0)
      })
      this.applyList(cur, this.data.page, this.data.hasMore)
    })
  },

  onFab() {
    wx.navigateTo({ url: '/pages/post-create/index' })
  },

  goPoints() {
    wx.navigateTo({ url: '/pages/points/index' })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 茶友会', path: '/pages/community/index' }
  }
})
