// components/phone-bind/index.js
// 绑定手机号：登录后如果还没有手机号，自动提示一次；
// 优先用微信手机号一键授权，失败/个人主体不可用时可以手动填写。
const { call } = require('../../utils/cloud')

// 弹层显示时把自定义 tabBar 临时藏起来（tabBar 在页面之上，z-index 盖不住）
function setTabBarHidden(hidden) {
  try {
    const pages = getCurrentPages()
    const p = pages[pages.length - 1]
    if (p && typeof p.getTabBar === 'function') {
      const tb = p.getTabBar()
      if (tb && typeof tb.setData === 'function') tb.setData({ hidden })
    }
  } catch (e) {
    // 忽略
  }
}

Component({
  data: {
    visible: false,
    manual: false,
    phone: '',
    saving: false,
    err: ''
  },

  lifetimes: {
    attached() {
      this._tries = 0
      this.check()
      // 登录是异步的：前几秒内每 0.8 秒检查一次
      this._timer = setInterval(() => {
        this._tries += 1
        if (this._tries > 60) {
          clearInterval(this._timer)
          this._timer = null
          return
        }
        this.check()
      }, 800)
    },
    detached() {
      if (this._timer) {
        clearInterval(this._timer)
        this._timer = null
      }
      if (this.data.visible) setTabBarHidden(false)
    }
  },

  pageLifetimes: {
    show() {
      this.check()
    }
  },

  methods: {
    check() {
      const app = getApp()
      const g = (app && app.globalData) || {}
      const user = g.userInfo
      if (!user) return
      if (user.phone) {
        if (this._timer) {
          clearInterval(this._timer)
          this._timer = null
        }
        return
      }
      if (this.data.visible || g.phoneBindShown) return
      g.phoneBindShown = true
      setTabBarHidden(true)
      this.setData({ visible: true, err: '' })
    },

    /** 页面里需要手动打开时调用 */
    open() {
      setTabBarHidden(true)
      this.setData({ visible: true, err: '' })
    },

    noop() {},

    onClose() {
      setTabBarHidden(false)
      this.setData({ visible: false })
    },

    showManual() {
      this.setData({ manual: true, err: '' })
    },

    onInput(e) {
      const v = String((e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11)
      this.setData({ phone: v, err: '' })
    },

    onGetPhone(e) {
      const d = (e && e.detail) || {}
      if (!d.code) {
        this.setData({ manual: true, err: '微信手机号授权未完成，可以手动填写' })
        return
      }
      this.save({ code: d.code })
    },

    onSaveManual() {
      if (!/^1[3-9]\d{9}$/.test(this.data.phone)) {
        this.setData({ err: '请输入正确的 11 位手机号' })
        return
      }
      this.save({ phone: this.data.phone })
    },

    save(payload) {
      if (this.data.saving) return
      this.setData({ saving: true, err: '' })
      call('user', Object.assign({ action: 'bindPhone' }, payload), { mock: null, silent: true })
        .then((d) => {
          this.setData({ saving: false })
          if (!d || !d.phone) {
            this.setData({ manual: true, err: '绑定失败，请手动填写手机号' })
            return
          }
          const app = getApp()
          if (app && app.globalData && app.globalData.userInfo) {
            app.globalData.userInfo.phone = d.phone
          }
          setTabBarHidden(false)
          this.setData({ visible: false, phone: '' })
          wx.showToast({ title: '手机号已绑定', icon: 'success' })
          this.triggerEvent('bound', { phone: d.phone })
        })
        .catch(() => {
          this.setData({ saving: false, manual: true, err: '网络异常，请重试或手动填写' })
        })
    }
  }
})
