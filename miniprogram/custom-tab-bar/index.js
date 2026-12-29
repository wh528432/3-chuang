// custom-tab-bar/index.js
Component({
  options: {
    styleIsolation: 'apply-shared'
  },

  data: {
    hidden: false,
    selected: 0,
    list: [
      { pagePath: '/pages/home/index', text: '首页', icon: 'ic-home-outline' },
      { pagePath: '/pages/mall/index', text: '商城', icon: 'ic-shopping-cart-outline' },
      { pagePath: '/pages/experience/index', text: '体验', icon: 'ic-coffee-outline' },
      { pagePath: '/pages/community/index', text: '茶友会', icon: 'ic-users-outline' },
      { pagePath: '/pages/member/index', text: '我的', icon: 'ic-user-outline' }
    ]
  },

  methods: {
    onTap(e) {
      const index = e.currentTarget.dataset.index
      if (index === this.data.selected) return
      wx.switchTab({ url: this.data.list[index].pagePath })
    }
  }
})