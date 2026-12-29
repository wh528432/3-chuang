// pages/post-create/index.js
// 发帖：正文（≤500）/ 9 图上传 / 话题单选 → content.create
const { call } = require('../../utils/cloud')

const DEFAULT_TOPICS = [
  { name: '寻找英红九号基因', count: 0 },
  { name: '积庆微醺时刻', count: 0 },
  { name: '冷后浑实验', count: 0 },
  { name: '亲子研学', count: 0 },
  { name: '茶园慢生活', count: 0 },
  { name: '一日游打卡', count: 0 },
  { name: '茶器与茶席', count: 0 },
  { name: '我的第一饼茶', count: 0 },
  { name: '茶点搭配', count: 0 },
  { name: '节气喝茶', count: 0 }
]

const MAX_TEXT = 500
const MAX_IMAGES = 9

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    text: '',
    len: 0,
    maxText: MAX_TEXT,
    images: [],
    topics: [],
    topic: '',
    upTotal: 0,
    upDone: 0,
    uploading: false,
    publishing: false,
    canPublish: false
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.seq = 0
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadTopics()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/community/index' })
  },

  // ---------- 话题 ----------
  loadTopics() {
    call('content', { action: 'topics' }, { mock: DEFAULT_TOPICS }).then((data) => {
      const rows = Array.isArray(data) && data.length ? data : DEFAULT_TOPICS
      this.setData({
        topics: rows.map((t) => ({
          name: t.name,
          label: '#' + t.name,
          count: t.count || 0,
          on: t.name === this.data.topic
        }))
      })
    })
  },

  onTopic(e) {
    const name = e.currentTarget.dataset.name || ''
    const topic = name === this.data.topic ? '' : name // 再点一次取消
    this.setData({
      topic,
      topics: this.data.topics.map((t) => Object.assign({}, t, { on: t.name === topic }))
    })
  },

  // ---------- 正文 ----------
  onInput(e) {
    const text = e.detail.value || ''
    this.setData({ text, len: text.length, canPublish: this.canPublish(text, this.data.images) })
  },

  canPublish(text, images) {
    const hasImg = (images || []).some((it) => it.fileID)
    return !!(String(text || '').trim() || hasImg)
  },

  // ---------- 图片 ----------
  onChooseImage() {
    const left = MAX_IMAGES - this.data.images.length
    if (left <= 0) {
      wx.showToast({ title: '最多 9 张图', icon: 'none' })
      return
    }
    if (!wx.chooseImage) {
      wx.showToast({ title: '当前微信版本不支持选图', icon: 'none' })
      return
    }
    wx.chooseImage({
      count: left,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const paths = (res && res.tempFilePaths) || []
        if (paths.length) this.addImages(paths)
      }
    })
  },

  addImages(paths) {
    const stamp = Date.now()
    this.keySeq = (this.keySeq || 0) + 1
    const added = paths.map((p, i) => ({
      key: 'k' + stamp + '-' + this.keySeq + '-' + i,
      thumb: p,
      fileID: '',
      uploading: true
    }))
    const images = this.data.images.concat(added)
    this.setData({
      images,
      upTotal: paths.length,
      upDone: 0,
      uploading: true,
      canPublish: this.canPublish(this.data.text, images)
    })

    // 顺序压缩 + 上传，避免一次性占满带宽
    let chain = Promise.resolve()
    added.forEach((it) => {
      chain = chain.then(() => this.uploadOne(it.thumb, it.key))
    })
    chain.then(() => {
      this.setData({
        uploading: false,
        canPublish: this.canPublish(this.data.text, this.data.images)
      })
    })
  },

  /** 上传前压缩：失败就退回原图，不阻断发布 */
  compress(src) {
    return new Promise((resolve) => {
      if (!wx.compressImage) return resolve(src)
      wx.compressImage({
        src,
        quality: 80,
        success: (r) => resolve((r && r.tempFilePath) || src),
        fail: () => resolve(src)
      })
    })
  },

  /** 按 key 找当前下标：上传期间删图也能落到正确的格子上 */
  indexOfKey(key) {
    return (this.data.images || []).findIndex((it) => it.key === key)
  },

  uploadOne(src, key) {
    return this.compress(src)
      .then((path) => this.uploadToCloud(path))
      .then((fileID) => {
        const idx = this.indexOfKey(key)
        if (idx < 0) return // 已删除，丢弃登录结果
        this.setData({
          ['images[' + idx + '].fileID']: fileID,
          ['images[' + idx + '].uploading']: false,
          upDone: this.data.upDone + 1,
          canPublish: this.canPublish(this.data.text, this.data.images)
        })
      })
      .catch((err) => {
        console.warn('[post-create] 图片上传失败', err)
        const idx = this.indexOfKey(key)
        const patch = { upDone: this.data.upDone + 1 }
        if (idx >= 0) patch['images[' + idx + '].uploading'] = false
        this.setData(patch)
        wx.showToast({ title: '有图片上传失败，已忽略该图', icon: 'none' })
      })
  },

  uploadToCloud(filePath) {
    const app = getApp()
    const user = (app && app.globalData && app.globalData.userInfo) || {}
    const openid = user.openid || 'anon'
    this.seq = (this.seq || 0) + 1
    const cloudPath = 'posts/' + openid + '/' + Date.now() + '-' + this.seq + '.jpg'

    return new Promise((resolve, reject) => {
      if (!wx.cloud || !wx.cloud.uploadFile) {
        reject(new Error('云开发未初始化'))
        return
      }
      wx.cloud.uploadFile({
        cloudPath,
        filePath,
        success: (r) => resolve(r.fileID),
        fail: (err) => reject(err)
      })
    })
  },

  onRemoveImage(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const images = this.data.images.filter((it, i) => i !== idx)
    this.setData({ images, canPublish: this.canPublish(this.data.text, images) })
  },

  onPreview(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const urls = this.data.images.map((it) => it.thumb).filter(Boolean)
    if (!urls.length || !urls[idx]) return
    wx.previewImage({ current: urls[idx], urls })
  },

  // ---------- 发布 ----------
  onPublish() {
    if (this.data.publishing) return
    if (this.data.uploading) {
      wx.showToast({ title: '图片上传中 ' + this.data.upDone + '/' + this.data.upTotal, icon: 'none' })
      return
    }

    const text = String(this.data.text || '').trim()
    const images = this.data.images.filter((it) => it.fileID).map((it) => it.fileID)
    if (!text && !images.length) {
      wx.showToast({ title: '写点什么再发吧', icon: 'none' })
      return
    }

    this.setData({ publishing: true })
    call(
      'content',
      { action: 'create', text, images, topic: this.data.topic },
      { mock: null }
    ).then((data) => {
      this.setData({ publishing: false })
      if (!data) return // 业务失败文案由 cloud.call 统一提示

      wx.showToast({
        title: data.pendingReview ? '已提交，审核通过后展示' : '发布成功 · +' + (data.points || 0) + ' 积分',
        icon: 'none'
      })
      setTimeout(() => this.afterPublish(), 800)
    })
  },

  /** 通知上一页刷新并返回；拿不到上一页就回社区 tab */
  afterPublish() {
    const pages = getCurrentPages()
    const prev = pages.length > 1 ? pages[pages.length - 2] : null
    if (prev && typeof prev.refresh === 'function') {
      prev.refresh()
      wx.navigateBack()
      return
    }
    // community 是 tabBar 页，redirectTo 无效，只能用 switchTab
    wx.switchTab({ url: '/pages/community/index' })
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 茶友会', path: '/pages/community/index' }
  }
})
