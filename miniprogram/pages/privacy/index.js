// pages/privacy/index.js
Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    updated: '2026-12-15',
    items: [
      {
        k: 'nickname',
        t: '头像与昵称',
        d: '用于在茶友会展示你的身份、在订单与评价中显示称呼。你不上传也可以正常下单，此时显示为「茶友 + 随机编号」。'
      },
      {
        k: 'phone',
        t: '手机号',
        d: '仅在你主动填写「预约联系人」「B 端询价」时收集，用于预约到店确认与商务对接，不会用于营销推送，也不会提供给第三方。'
      },
      {
        k: 'album',
        t: '相册（图片）',
        d: '仅在你主动发帖、发布茶评时读取你选择的图片。图片会先经微信内容安全接口检测再展示。'
      },
      {
        k: 'location',
        t: '位置信息',
        d: '仅在你使用「选门店 / 选收货地址」时通过微信地址选择器获取，本小程序不后台采集位置。'
      },
      {
        k: 'openid',
        t: '微信标识（openid）',
        d: '用于识别你的账号、绑定会员等级与积分，属于我们唯一保存的身份标识。'
      }
    ]
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onContact() {
    // 联系方式由运营在 configs/kefu 里配置，页面不写死邮箱
    wx.showModal({
      title: '联系我们',
      content: '请点「我的」页面的「联系客服」，或在小程序内使用客服会话留言。',
      showCancel: false
    })
  }
})
