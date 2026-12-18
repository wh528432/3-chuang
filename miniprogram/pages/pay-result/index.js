// pages/pay-result/index.js
// 下单结果：?status=paid → 「订单已提交」；?status=pending → 「待客服确认收款」。
// 这里只展示真实传入的订单号与金额，不编造付款结果或积分回馈。
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

// 客服微信从云端 configs/kefu 读取；未配置时为空，页面只保留「联系客服」入口，不硬编码假微信号
const { getKefu, kefuText } = require('../../utils/config')
let KEFU_WECHAT = ''

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    status: 'pending',
    submitted: false,
    orderNo: '',
    amountText: '',
    hasAmount: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    const status = q.status === 'paid' ? 'paid' : 'pending'
    const hasAmount = q.amount !== undefined && q.amount !== '' && !isNaN(Number(q.amount))

    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      status,
      submitted: status === 'paid',
      orderNo: q.orderNo || '',
      amountText: hasAmount ? round2(q.amount).toFixed(2) : '',
      hasAmount
    })

    // 客服微信来自云端配置，没配置就保持空（不显示假号码）
    getKefu().then((c) => {
      if (c && c.wechat) KEFU_WECHAT = c.wechat
    })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/mall/index' })
  },

  onOrder() {
    if (!this.data.orderNo) return
    wx.redirectTo({
      url: `/pages/order-detail/index?orderNo=${this.data.orderNo}`
    })
  },

  onMall() {
    wx.switchTab({ url: '/pages/mall/index' })
  },

  /** 拿不到客服会话时，弹窗显示客服微信号并支持复制 */
  onService() {
    wx.showModal({
      title: '联系客服确认收款',
      content: kefuText() + '\n确认收款后我们安排发货。',
      confirmText: '复制微信号',
      cancelText: '关闭',
      success: (res) => {
        if (res.confirm) {
            if (KEFU_WECHAT) wx.setClipboardData({ data: KEFU_WECHAT })
            else wx.showToast({ title: '请点页面里的「联系客服」', icon: 'none' })
          }
      }
    })
  }
})
