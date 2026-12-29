// pages/post-detail/index.js
// 帖子详情：大图轮播 / 正文 / 评论列表 / 底部评论+点赞
const { call } = require('../../utils/cloud')



/** 时间戳 → 相对时间 */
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

function toComment(c) {
  const author = (c && c.author) || {}
  return {
    id: c.id,
    text: c.text || '',
    who: author.nickName || '茶友',
    avatar: author.avatarUrl || '/images/logo.jpg',
    timeText: fmtTime(c.createdAt)
  }
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    post: null,
    who: '',
    avatar: '',
    timeText: '',
    liked: false,
    mine: false,
    pending: false,
    likes: 0,
    totalComments: 0,
    comments: [],
    hasMore: false,
    page: 1,
    draft: '',
    canSend: false,
    sending: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.id = (query && query.id) || ''
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/community/index' })
  },

  /** 返回时让社区列表同步最新点赞/评论数 */
  onUnload() {
    const pages = getCurrentPages()
    const prev = pages.length > 1 ? pages[pages.length - 2] : null
    if (prev && typeof prev.refresh === 'function') prev.refresh()
  },

  // ---------- 数据 ----------
  load() {
    const id = this.id
    call(
      'content',
      { action: 'detail', id },
      { mock: null }
    ).then((data) => {
      // 帖子只能来自真实数据：取不到就如实显示「帖子不存在或已删除」，不编一条假帖子
      const post = data && data.post
      if (!post) {
        this.setData({ loading: false, notFound: true })
        return
      }
      const rows = (data && data.comments) || []
      this.setPost(post)
      this.setData({
        comments: rows.map(toComment),
        hasMore: !!(data && data.hasMore),
        page: 1
      })
    })
  },

  setPost(post) {
    const author = (post && post.author) || {}
    this.setData({
      post: Object.assign({}, post, { images: (post && post.images) || [] }),
      who: author.nickName || '茶友',
      avatar: author.avatarUrl || '/images/logo.jpg',
      timeText: fmtTime(post && post.createdAt),
      liked: !!(post && post.liked),
      mine: !!(post && post.mine),
      pending: !!(post && post.status === 'review'),
      likes: Math.max(0, Number(post && post.likes) || 0),
      totalComments: Math.max(0, Number(post && post.comments) || 0)
    })
  },

  onMore() {
    const id = this.id
    if (!id) return
    const page = this.data.page + 1
    call('content', { action: 'comments', id, page, size: 20 }, { mock: { list: [], hasMore: false } }).then((data) => {
      const rows = ((data && data.list) || []).map(toComment)
      if (!rows.length) {
        this.setData({ hasMore: false })
        return
      }
      this.setData({
        comments: this.data.comments.concat(rows),
        page,
        hasMore: !!(data && data.hasMore)
      })
    })
  },

  // ---------- 点赞 ----------
  onLike() {
    const id = this.id
    const post = this.data.post
    if (!id || !post) return
    if (this.liking) return
    this.liking = true

    const liked = !this.data.liked
    const likes = Math.max(0, this.data.likes + (liked ? 1 : -1))
    this.setData({ liked, likes })

    call('content', { action: 'like', id }, { mock: { liked, likes } }).then((r) => {
      this.liking = false
      if (!r) return
      this.setData({ liked: !!r.liked, likes: Math.max(0, Number(r.likes) || 0) })
    })
  },

  // ---------- 评论 ----------
  onInput(e) {
    const draft = (e.detail && e.detail.value) || ''
    this.setData({ draft, canSend: !!draft.trim() })
  },

  onSend() {
    if (this.data.sending) return
    const text = String(this.data.draft || '').trim()
    if (!text) {
      wx.showToast({ title: '说点什么再发吧', icon: 'none' })
      return
    }
    const id = this.id
    if (!id) return

    this.setData({ sending: true })
    call('content', { action: 'comment', id, text }, { mock: null }).then((data) => {
      this.setData({ sending: false })
      if (!data) return // 失败文案由 cloud.call 统一提示

      this.setData({ draft: '', canSend: false })
      if (data.pendingReview) {
        wx.showToast({ title: '已提交，审核通过后展示', icon: 'none' })
        return
      }
      wx.showToast({ title: '评论成功', icon: 'none' })
      this.setData({
        comments: [toComment(data.comment)].concat(this.data.comments),
        totalComments: this.data.totalComments + 1
      })
    })
  },

  // ---------- 删除自己发布的动态 ----------
  onDelete() {
    if (this.deleting) return
    const id = this.id
    if (!id) return
    wx.showModal({
      title: '删除这条动态',
      content: '删除后茶友会里不再显示，点赞和评论也不会再展示。',
      confirmText: '删除',
      confirmColor: '#a32f26',
      success: (res) => {
        if (!res.confirm) return
        this.deleting = true
        call('content', { action: 'remove', id }, { mock: null }).then((data) => {
          this.deleting = false
          if (!data) return
          wx.showToast({ title: '已删除', icon: 'none' })
          this.setData({ post: null, mine: false, pending: false, notFound: true })
          setTimeout(() => this.onBack(), 650)
        })
      }
    })
  },

  // ---------- 举报 ----------
  onReport() {
    const id = this.id
    if (!id) return
    const reasons = ['垃圾广告', '人身攻击', '不实信息', '其他']
    wx.showActionSheet({
      itemList: reasons,
      success: (res) => {
        const reason = reasons[res.tapIndex] || '其他'
        call('content', { action: 'report', id, reason }, { mock: { msg: '已收到举报' } }).then((data) => {
          const msg = (data && data.msg) || '已收到举报，我们会在 24 小时内处理'
          wx.showToast({ title: msg, icon: 'none' })
        })
      }
    })
  },

  onPreview(e) {
    const images = (this.data.post && this.data.post.images) || []
    const idx = Number(e.currentTarget.dataset.idx) || 0
    if (!images.length) return
    wx.previewImage({ current: images[idx], urls: images })
  },

  onShareAppMessage() {
    const post = this.data.post || {}
    return {
      title: post.text ? String(post.text).slice(0, 30) : '积庆新茶 · 茶友动态',
      path: '/pages/post-detail/index?id=' + encodeURIComponent(this.id || ''),
      imageUrl: (post.images && post.images[0]) || ''
    }
  }
})
