// pages/privacy/index.js
// 隐私政策：更新提示 + 目录 + 章节卡 + 底部同意栏（勾选后「同意」才生效）
const PRIVACY_KEY = 'jq_privacy_agreed'

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    agreed: false,
    ok: false,
    warn: false,
    shake: false,
    sections: [
      {
        id: 'sec1',
        toc: '我们收集的信息',
        title: '一、我们收集的信息',
        paras: [
          '为向您提供商品浏览、下单支付、会员积分、邀请有礼等服务，我们会在您授权后收集必要的账号信息、收货地址、订单信息及设备日志。',
          '手机号仅在您主动填写预约联系人、B 端询价或登录运营管理时收集；相册图片仅在您主动发帖、发布茶评时读取；位置信息仅在选择收货地址时通过微信地址选择器获取，本小程序不在后台采集位置。'
        ]
      },
      {
        id: 'sec2',
        toc: '我们如何使用信息',
        title: '二、我们如何使用信息',
        paras: [
          '我们仅在为您提供服务、保障交易安全、改进产品体验及履行法定义务所必需的范围内使用您的个人信息，不会用于与服务无关的用途。',
          '头像与昵称用于社区展示及订单、评价中的称呼；手机号用于预约到店确认与商务对接；微信标识（openid）用于识别账号、绑定会员等级与积分。'
        ]
      },
      {
        id: 'sec3',
        toc: '信息的共享、转让与公开披露',
        title: '三、信息的共享、转让与公开披露',
        paras: [
          '我们不会出售、出租您的个人信息。除法律法规要求或经您明确同意外，我们不会与第三方共享、转让您的个人信息。',
          '为保障内容安全，您发布茶评、晒单时上传的图片会提交微信内容安全接口检测后再展示；数据存储依托微信云开发（腾讯云）境内节点。'
        ]
      },
      {
        id: 'sec4',
        toc: '信息的存储与保护',
        title: '四、信息的存储与保护',
        paras: [
          '数据存储在微信云开发（腾讯云）境内节点，仅项目内部必要角色可访问；管理操作全部留痕（操作人、动作、时间）。',
          '账号存续期间保留必要信息；注销账号后，身份标识与积分将被清除，历史订单按法律法规要求留存。'
        ]
      },
      {
        id: 'sec5',
        toc: '未成年人保护',
        title: '五、未成年人保护',
        paras: [
          '本小程序面向成年茶友，不主动收集未成年人的个人信息。若监护人发现我们无意中收集了未成年人的信息，可通过客服联系我们删除。'
        ]
      },
      {
        id: 'sec6',
        toc: '政策更新与联系我们',
        title: '六、政策更新与联系我们',
        paras: [
          '政策更新时会在本页公示更新日期与生效日期；重大变更会通过小程序内公告或弹窗提示。',
          '您可以通过「我的 → 联系客服」或售后工单与我们沟通，查询、更正或删除您的个人信息。'
        ]
      }
    ]
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    let agreed = false
    try {
      agreed = !!wx.getStorageSync(PRIVACY_KEY)
    } catch (e) {
      agreed = false
    }
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      agreed,
      ok: agreed
    })
  },

  onUnload() {
    if (this.shakeTimer) clearTimeout(this.shakeTimer)
    if (this.goTimer) clearTimeout(this.goTimer)
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  onJump(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.pageScrollTo({
      selector: '#' + id,
      offsetTop: -(this.data.navTotal + 8),
      duration: 260
    })
  },

  onToggleAgree() {
    const agreed = !this.data.agreed
    this.setData({ agreed, warn: false, shake: false, ok: agreed ? this.data.ok : false })
  },

  onAgree() {
    if (this.data.ok) {
      this.leave()
      return
    }
    if (!this.data.agreed) {
      this.setData({ warn: true, shake: false })
      if (this.shakeTimer) clearTimeout(this.shakeTimer)
      setTimeout(() => {
        this.setData({ shake: true })
        this.shakeTimer = setTimeout(() => this.setData({ shake: false }), 460)
      }, 20)
      wx.showToast({ title: '请先勾选同意《隐私政策》', icon: 'none' })
      return
    }
    try {
      wx.setStorageSync(PRIVACY_KEY, true)
    } catch (e) {
      // 忽略
    }
    this.setData({ ok: true, warn: false, shake: false })
    wx.showToast({ title: '已同意', icon: 'success' })
    this.goTimer = setTimeout(() => this.leave(), 600)
  },

  leave() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  }
})
