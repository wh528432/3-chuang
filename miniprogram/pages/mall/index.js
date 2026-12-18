// pages/mall/index.js
const catalog = require('../../utils/catalog')
const { call } = require('../../utils/cloud')

const CATS = [
  { key: 'all', name: '全部' },
  { key: 'tea', name: '原叶茶' },
  { key: 'coldbrew', name: '冷泡' },
  { key: 'drink', name: '衍生茶饮' },
  { key: 'gift', name: '文创礼盒' }
]

// mock 里没有 category，补齐映射
const CAT_OF = {
  'p-lengpao': 'coldbrew',
  'p-lemon': 'drink',
  'p-rose': 'drink',
  'p-midautumn': 'gift',
  'p-icecream': 'drink',
  'p-cake': 'tea',
  'p-teaset': 'gift',
  'p-luxury': 'gift'
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    cats: CATS,
    cat: 'all',
    list: []
  },

  onLoad() {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    this.setData({ statusBarHeight, navTotal: statusBarHeight + 44 })
    this.loadList()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 })
    }
  },

  loadList(cat) {
    const category = cat || this.data.cat
    const listFromCatalog = catalog.products
      .filter((p) => category === 'all' || (CAT_OF[p.id] || 'tea') === category)
      .map((p) => Object.assign({}, p, { category: CAT_OF[p.id] || 'tea' }))

    call('product', { action: 'list', category, page: 1, size: 20 }, { mock: { list: listFromCatalog } }).then((data) => {
      const list = (data && data.list) || listFromCatalog
      this.setData({ list })
    })
  },

  onCat(e) {
    const cat = e.currentTarget.dataset.key
    if (cat === this.data.cat) return
    this.setData({ cat })
    this.loadList(cat)
  },

  goProduct(e) {
    wx.navigateTo({ url: `/pages/product/index?id=${e.currentTarget.dataset.id}` })
  },

  onPullDownRefresh() {
    this.loadList()
    wx.stopPullDownRefresh()
  },

  onShareAppMessage() {
    return { title: '积庆新茶 · 商城', path: '/pages/mall/index' }
  }
})