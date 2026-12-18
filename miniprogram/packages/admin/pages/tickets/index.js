// packages/admin/pages/tickets/index.js
const { call } = require('../../../../utils/cloud')

const TABS = [
  { key: 'open', name: '待回复' },
  { key: 'replied', name: '已回复' },
  { key: 'all', name: '全部' }
]

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'open',
    list: [],
    loading: false,
    open: false,
    detail: null,
    messages: [],
    draft: '',
    scrollTo: ''
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onShow() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.redirectTo({ url: '/packages/admin/pages/index/index' })
  },

  onTab(e) {
    this.setData({ tab: e.currentTarget.dataset.key }, () => this.load())
  },

  load() {
    this.setData({ loading: true })
    call('admin', { action: 'ticketList', status: this.data.tab }, { mock: null, silent: true })
      .then((d) => {
        this.setData({ loading: false, list: (d && d.list) || [] })
      })
      .catch(() => this.setData({ loading: false, list: [] }))
  },

  onOpen(e) {
    const id = e.currentTarget.dataset.id
    call('admin', { action: 'ticketDetail', id }, { mock: null }).then((d) => {
      if (!d) return
      this.setData({
        open: true,
        detail: d.ticket,
        messages: d.messages || [],
        draft: ''
      })
      this.setData({ scrollTo: 'm' + Math.max(0, (d.messages || []).length - 1) })
      this.load()
    })
  },

  onClose() {
    this.setData({ open: false })
  },

  onInput(e) {
    this.setData({ draft: e.detail.value })
  },

  onReply() {
    const text = String(this.data.draft || '').trim()
    if (!text || !this.data.detail) return
    call('admin', { action: 'ticketReply', id: this.data.detail.id, text }, { mock: null }).then((d) => {
      if (!d) return
      const messages = this.data.messages.concat([{ id: 'x' + Date.now(), role: 'admin', text }])
      this.setData({
        draft: '',
        messages,
        scrollTo: 'm' + (messages.length - 1),
        'detail.status': 'replied',
        'detail.statusText': '已回复'
      })
      this.load()
    })
  },

  onCloseTicket() {
    if (!this.data.detail) return
    wx.showModal({
      title: '关闭工单',
      content: '关闭后用户不能再追加消息，确认吗？',
      confirmText: '关闭',
      success: (res) => {
        if (!res.confirm) return
        call('admin', { action: 'ticketClose', id: this.data.detail.id }, { mock: null }).then((d) => {
          if (!d) return
          wx.showToast({ title: '已关闭', icon: 'success' })
          this.setData({ open: false })
          this.load()
        })
      }
    })
  }
})