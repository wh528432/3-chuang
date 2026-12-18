// pages/my-bookings/index.js
// 我的预约：状态筛选 / 取消 / 核销码；数据全部来自 experience 云函数。
// 用户侧没有支付按钮，待付款的预约只提示「联系客服确认收款」。
const { call } = require('../../utils/cloud')
const { getKefu } = require('../../utils/config')

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const STATUS_TEXT = {
  PENDING: '待客服确认收款',
  PAID: '待使用',
  USED: '已完成',
  CANCELLED: '已取消',
  EXPIRED: '已过期'
}

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'unpaid', name: '待支付' },
  { key: 'active', name: '待使用' },
  { key: 'used', name: '已完成' },
  { key: 'cancelled', name: '已取消' }
]

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}
function isoOf(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
function todayIso() {
  return isoOf(new Date())
}
function labelOf(date) {
  return (
    Number(date.slice(5, 7)) +
    ' 月 ' +
    Number(date.slice(8, 10)) +
    ' 日 ' +
    WEEK_CN[new Date(date + 'T00:00:00').getDay()]
  )
}
function money(n) {
  return String(Math.round(Number(n) * 100) / 100)
}

function decorate(b) {
  const today = todayIso()
  // 状态文案以服务端为准：待支付 / 待客服确认收款 / 待使用 / 已完成 / 已取消
  const statusText = b.statusText || STATUS_TEXT[b.status] || b.status || ''
  const canCancel =
    typeof b.canCancel === 'boolean'
      ? b.canCancel
      : (b.status === 'PENDING' || b.status === 'PAID') && b.date >= today
  // 未出核销码时的说明：按真实状态给，避免状态与小字对不上
  let hintText = ''
  if (!b.showCode && b.status !== 'CANCELLED') {
    hintText =
      b.statusText === '等待客服确认'
        ? '支付已完成，等待商家确认收款'
        : '订单待支付，支付后等待商家确认'
  }

  return Object.assign({}, b, {
    dateLabel: b.dateLabel || (b.date ? labelOf(b.date) : ''),
    hintText,
    statusText,
    amountText: money(b.amount),
    canCancel,
    // 只有「确实还没付钱」才给去支付；已提交支付（等确认）不再显示
    canPay: b.status === 'PENDING' && !b.claimedPaid && !b.payRequestedAt && !b.confirmBy,
    tagClass:
      b.status === 'USED'
        ? 'tag-green'
        : b.status === 'CANCELLED'
          ? 'tag-hollow'
          : b.status === 'PAID'
            ? 'tag-green'
            : b.payRequestedAt
              ? 'tag-gold'
              : 'tag-red'
  })
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    tabs: TABS,
    tab: 'all',
    all: [],
    list: [],
    loading: true,
    emptyTitle: '还没有预约',
    emptySub: '最晚提前 1 天预约，周一闭园'
  },

  /** 按页签给出对应的空态文案，别用一句通用话糊弄 */
  emptyOf(tab) {
    if (tab === 'unpaid') {
      return { emptyTitle: '没有待确认的预约', emptySub: '支付后等待客服确认收款，确认后才生成核销码' }
    }
    if (tab === 'active') {
      return { emptyTitle: '没有待使用的预约', emptySub: '已收款的预约到园区出示核销码即可入园' }
    }
    if (tab === 'USED') {
      return { emptyTitle: '还没有已完成的预约', emptySub: '到园核销后的预约会出现在这里' }
    }
    if (tab === 'CANCELLED') {
      return { emptyTitle: '没有已取消的预约', emptySub: '取消的记录会保留在这里，方便追溯' }
    }
    return { emptyTitle: '还没有预约', emptySub: '最晚提前 1 天预约，周一闭园' }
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
    else wx.switchTab({ url: '/pages/member/index' })
  },

  // ---------- 数据 ----------
  load() {
    this.setData({ loading: true })
    call('experience', { action: 'myBookings', status: 'all' }, { mock: null })
      .then((raw) => this.applyList(Array.isArray(raw) ? raw : []))
      .catch(() => this.applyList([]))
  },

  applyList(list) {
    this.setData({ all: list.map(decorate), loading: false })
    this.applyTab(this.data.tab)
  },

  applyTab(tab) {
    const all = this.data.all
    let list = all
    // 待支付：没付钱，或付了但客服还没确认
    // 待使用：客服确认收款之后（这时才有核销码）
    if (tab === 'unpaid') list = all.filter((b) => !b.showCode && b.status !== 'CANCELLED')
    else if (tab === 'active') list = all.filter((b) => b.showCode && b.status !== 'USED')
    else if (tab === 'used') list = all.filter((b) => b.status === 'USED')
    else if (tab === 'cancelled') list = all.filter((b) => b.status === 'CANCELLED')
    // 空态文案跟着页签走
    this.setData(Object.assign({ tab, list }, this.emptyOf(tab)))
  },

  onTab(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.tab) return
    this.applyTab(key)
  },

  // ---------- 操作 ----------
  onCancel(e) {
    const id = e.currentTarget.dataset.id
    const item = this.data.all.filter((b) => b._id === id)[0]
    if (!item) return
    wx.showModal({
      title: '取消预约',
      content:
        item.expName + ' · ' + item.dateLabel + ' ' + item.slotTime + '\n取消后名额立即释放，确定要取消吗？',
      confirmText: '确认取消',
      success: (res) => {
        if (!res.confirm) return
        call('experience', { action: 'cancelBooking', id }, { mock: null })
          .then((r) => {
            if (!r) return
            wx.showToast({ title: '已取消，余量已释放', icon: 'none' })
            this.load()
          })
          .catch(() => wx.showToast({ title: '取消失败，请重试', icon: 'none' }))
      }
    })
  },

  /** 待收款的预约：提示联系客服，不改任何本地状态 */
  onService() {
    // 客服微信来自云端 configs/kefu；没配置就不显示号码，只引导用客服会话
    getKefu().then((c) => {
      const wechat = (c && c.wechat) || ''
      wx.showModal({
        title: '联系客服确认收款',
        content: (wechat ? '客服微信：' + wechat : '请点「联系客服」在小程序内联系我们') + '\n确认收款后名额保留并按约到园。',
        confirmText: wechat ? '复制微信号' : '知道了',
        showCancel: !!wechat,
        cancelText: '关闭',
        success: (res) => {
          if (res.confirm && wechat) wx.setClipboardData({ data: wechat })
        }
      })
    })
  },

  onCode(e) {
    const ds = e.currentTarget.dataset || {}
    const id = ds.id
    const code = ds.code
    let item = this.data.all.filter((b) => b._id === id)[0]
    if (!item && code) item = this.data.all.filter((b) => b.ticketCode === code)[0]

    if (!item) {
      wx.showToast({ title: '没找到这条预约，请刷新后重试', icon: 'none' })
      return
    }
    if (!item.ticketCode) {
      wx.showToast({ title: '这笔预约还没生成核销码', icon: 'none' })
      return
    }
    wx.showModal({
      title: '核销码 ' + item.ticketCode,
      content:
        item.expName +
        '\n' +
        item.dateLabel +
        ' ' +
        item.slotTime +
        ' · ' +
        item.people +
        ' 人\n到园出示此码，或由工作人员扫码核销',
      confirmText: '复制核销码',
      cancelText: '关闭',
      success: (res) => {
        if (!res.confirm) return
        wx.setClipboardData({ data: item.ticketCode })
      }
    })
  },

  onMore() {
    wx.switchTab({ url: '/pages/experience/index' })
  },

  /** 去支付：带上预约号进支付页 */
  onGoPay(e) {
    const no = e.currentTarget.dataset.no
    if (!no) {
      wx.showToast({ title: '缺少预约号', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/pay/index?bookingNo=' + no + '&from=bookings' })
  }

})
