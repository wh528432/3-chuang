// pages/aftersale/index.js
// 联系商家：AI 客服先答，转人工后在同一个窗口继续聊（像微信一样保留记录）
const { call } = require('../../utils/cloud')

const CHAT_KEY = 'jq_service_chat_v1'
let seq = 0
const uid = () => 'm' + Date.now() + '_' + seq++

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    mode: 'chat',
    messages: [],
    questions: [],
    draft: '',
    typing: false,
    scrollTo: '',
    orderNo: '',
    // 人工是否已介入：介入后消息都进工单，管理员回复会拉回来
    ticketId: '',
    ticketNo: '',
    humanOn: false,
    tickets: [],
    ticketOpen: false,
    ticket: null,
    ticketMessages: [],
    tDraft: '',
    tScrollTo: ''
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const orderNo = (query && query.orderNo) || ''
    const ticketId = (query && query.ticketId) || ''
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44, orderNo })
    if (ticketId) {
      // 带着工单进来：直接进入人工对话，不恢复旧聊天
      this.setData({ ticketId, humanOn: true })
      this.loadTicketChat(ticketId)
    } else {
      this.restoreChat()
    }
    this.loadFaq()
  },

  /** 打开某张工单的对话：把工单消息拉进来，客服回复继续按 15 秒轮询合并 */
  loadTicketChat(id) {
    call('service', { action: 'ticketDetail', id }, { mock: null, silent: true }).then((d) => {
      if (!d) return
      const t = d.ticket || {}
      const msgs = (d.messages || []).map((m) => ({
        id: uid(),
        tid: m.id,
        role: m.role === 'admin' ? 'admin' : 'user',
        text: m.text
      }))
      msgs.unshift({
        id: uid(),
        role: 'sys',
        text: '售后工单 ' + (t.ticketNo || '') + ' 已创建，商家客服会在这里回复你'
      })
      this.setData({ messages: msgs, ticketNo: t.ticketNo || this.data.ticketNo, humanOn: true })
      this.persistChat()
      this.toBottom()
    })
  },

  onShow() {
    if (this.data.ticketId) this.pullTicket()
    this.timer = setInterval(() => {
      if (this.data.ticketId) this.pullTicket(true)
    }, 15000)
  },

  onHide() {
    this.clearTimer()
  },

  onUnload() {
    this.clearTimer()
    this.persistChat()
  },

  clearTimer() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  },

  onBack() {
    this.persistChat()
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onToggleMode() {
    const next = this.data.mode === 'chat' ? 'tickets' : 'chat'
    this.setData({ mode: next })
    if (next === 'tickets') this.loadTickets()
  },

  // ---------- 本地存档：退出再进来聊天记录还在 ----------
  // 每张工单一个独立存档位：不同商品的售后对话互不覆盖
  chatKey() {
    const t = this.data.ticketId
    return t ? CHAT_KEY + ':' + t : CHAT_KEY
  },

  persistChat() {
    try {
      wx.setStorageSync(this.chatKey(), {
        messages: this.data.messages,
        ticketId: this.data.ticketId,
        ticketNo: this.data.ticketNo,
        humanOn: this.data.humanOn,
        orderNo: this.data.orderNo
      })
    } catch (e) {
      // 忽略
    }
  },

  restoreChat() {
    let saved = null
    try {
      saved = wx.getStorageSync(CHAT_KEY) || null
    } catch (e) {
      saved = null
    }
    if (!saved || !Array.isArray(saved.messages) || !saved.messages.length) return
    this.setData({
      messages: saved.messages,
      ticketId: saved.ticketId || '',
      ticketNo: saved.ticketNo || '',
      humanOn: !!saved.humanOn
    })
    this.toBottom()
  },

  // ---------- 机器人 ----------
  loadFaq() {
    call('service', { action: 'faq' }, { mock: null }).then((d) => {
      if (!d) return
      const questions = d.questions || []
      // 有历史记录就只补快捷问题，不重复发问候
      if (this.data.messages.length) {
        this.setData({ questions })
        return
      }
      const msgs = [{ id: uid(), role: 'bot', text: d.greeting || '你好，有什么可以帮你？' }]
      if (this.data.orderNo) {
        msgs.push({
          id: uid(),
          role: 'bot',
          text: '我看到你是从订单 ' + this.data.orderNo + ' 进来的，需要的话可以说「这单什么时候发货」。'
        })
      }
      this.setData({ questions, messages: msgs })
      this.persistChat()
      this.toBottom()
    })
  },

  pushMsg(role, text) {
    const messages = this.data.messages.concat([{ id: uid(), role, text }])
    this.setData({ messages, typing: false })
    this.persistChat()
    this.toBottom()
  },

  toBottom() {
    const idx = this.data.messages.length - 1
    this.setData({ scrollTo: 'm' + Math.max(0, idx) })
  },

  onQuestion(e) {
    this.ask(e.currentTarget.dataset.q)
  },

  onInput(e) {
    this.setData({ draft: e.detail.value })
  },

  onSend() {
    const text = String(this.data.draft || '').trim()
    if (!text) return
    this.setData({ draft: '' })
    this.ask(text)
  },

  ask(text) {
    this.pushMsg('user', text)

    // 人工已介入：消息进工单，不再走机器人
    if (this.data.ticketId) {
      this.sendToTicket(text)
      return
    }

    this.setData({ typing: true })
    this.toBottom()
    call('service', { action: 'ask', text }, { mock: null, silent: true })
      .then((d) => {
        const reply = (d && d.reply) || '抱歉，我没太理解，可以点「转人工」让我同事跟进。'
        setTimeout(() => this.pushMsg('bot', reply), 260)
      })
      .catch(() => {
        setTimeout(() => this.pushMsg('bot', '网络不太好，没收到回复，可以重试或直接转人工。'), 200)
      })
  },

  // ---------- 转人工：不跳走，原地变人工 ----------
  onHuman() {
    if (this.data.humanOn) {
      wx.showToast({ title: '客服已介入，直接说就行', icon: 'none' })
      return
    }
    const last = this.data.messages.filter((m) => m.role === 'user').slice(-1)[0]
    wx.showModal({
      title: '转人工客服',
      content: '会通知商家客服在处理中，你可以在当前对话继续说明情况，不用重新描述。',
      confirmText: '转人工',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '连接客服', mask: true })
        call(
          'service',
          {
            action: 'createTicket',
            subject: last ? String(last.text).slice(0, 20) : '售后咨询',
            text: last ? last.text : '',
            orderNo: this.data.orderNo
          },
          { mock: null }
        ).then((d) => {
          wx.hideLoading()
          if (!d) return
          this.setData({
            ticketId: d.id,
            ticketNo: d.ticketNo,
            humanOn: true
          })
          this.pushMsg('sys', '客服已介入，工单号 ' + d.ticketNo + '。直接在这里继续说，商家回复会出现在这个对话里。')
        })
      }
    })
  },

  sendToTicket(text) {
    call('service', { action: 'sendMessage', id: this.data.ticketId, text }, { mock: null }).then((d) => {
      if (!d) return
      // 本地已经 push 过 user 气泡，这里只刷新一下时间戳顺序
    })
  },

  /** 拉取工单里客服的回复，合并进当前对话 */
  pullTicket(silent) {
    const id = this.data.ticketId
    if (!id) return
    call('service', { action: 'ticketDetail', id }, { mock: null, silent: true })
      .then((d) => {
        if (!d || !d.messages) return
        const seen = {}
        this.data.messages.forEach((m) => {
          if (m.tid) seen[m.tid] = true
        })
        const incoming = d.messages
          .filter((m) => m.role === 'admin' && !seen[m.id])
          .map((m) => ({ id: uid(), tid: m.id, role: 'admin', text: m.text }))
        if (!incoming.length) return
        this.setData({ messages: this.data.messages.concat(incoming) })
        this.persistChat()
        this.toBottom()
        if (!silent) wx.showToast({ title: '客服回复了你', icon: 'none' })
      })
      .catch(() => {})
  },

  // ---------- 工单（历史入口） ----------
  loadTickets() {
    call('service', { action: 'myTickets' }, { mock: null, silent: true }).then((d) => {
      this.setData({ tickets: (d && d.list) || [] })
    })
  },

  onOpenTicket(e) {
    const id = e.currentTarget.dataset.id
    call('service', { action: 'ticketDetail', id }, { mock: null }).then((d) => {
      if (!d) return
      this.setData({
        ticketOpen: true,
        ticket: d.ticket,
        ticketMessages: d.messages || [],
        tDraft: ''
      })
      this.setData({ tScrollTo: 't' + Math.max(0, (d.messages || []).length - 1) })
      this.loadTickets()
    })
  },

  onTicketClose() {
    this.setData({ ticketOpen: false })
  },

  onTInput(e) {
    this.setData({ tDraft: e.detail.value })
  },

  onTSend() {
    const text = String(this.data.tDraft || '').trim()
    if (!text || !this.data.ticket) return
    this.setData({ tDraft: '' })
    call('service', { action: 'sendMessage', id: this.data.ticket.id, text }, { mock: null }).then((d) => {
      if (!d) return
      const ticketMessages = this.data.ticketMessages.concat([{ id: uid(), role: 'user', text }])
      this.setData({ ticketMessages, tScrollTo: 't' + (ticketMessages.length - 1) })
    })
  }
})