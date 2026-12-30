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

const PRICE_BANDS = [
  { key: 'all', name: '全部' },
  { key: 'under50', name: '50 元以下' },
  { key: '50to300', name: '50–300 元' },
  { key: '300to800', name: '300–800 元' },
  { key: 'over800', name: '800 元以上' }
]

// 名称、副标题、标签都能搜；空格分词整体匹配，中文连写时逐字兜底
function matchKeyword(p, q) {
  const raw = String(q || '').trim().toLowerCase()
  if (!raw) return true
  const text = [p.name, p.sub, p.badge, p.unit, (p.tags || []).join(' ')]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  const tokens = raw.split(/\s+/).filter(Boolean)
  if (tokens.length && tokens.every((t) => text.indexOf(t) >= 0)) return true
  const chars = Array.from(raw.replace(/\s+/g, ''))
  return chars.length > 0 && chars.every((ch) => text.indexOf(ch) >= 0)
}

function inPriceBand(price, band) {
  const n = Number(price) || 0
  if (band === 'under50') return n < 50
  if (band === '50to300') return n >= 50 && n < 300
  if (band === '300to800') return n >= 300 && n < 800
  if (band === 'over800') return n >= 800
  return true
}

function stockAvailable(p) {
  // 库存未知时保留；明确为 0 才视为无货
  if (p.stock === undefined || p.stock === null || p.stock === '') return true
  return Number(p.stock) > 0
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    cats: CATS,
    cat: 'all',
    keyword: '',
    sort: 'default',
    priceDir: 'asc',
    priceBands: PRICE_BANDS,
    priceBand: 'all',
    stockOnly: false,
    filterOpen: false,
    filterCount: 0,
    emptyText: '该分类下暂时没有货品',
    baseList: [],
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
      .filter((p) => category === 'all' || (p.category || CAT_OF[p.id] || 'tea') === category)
      .map((p) => Object.assign({}, p, { category: p.category || CAT_OF[p.id] || 'tea' }))

    call('product', { action: 'list', category, page: 1, size: 50 }, { mock: { list: listFromCatalog } }).then((data) => {
      const list = ((data && data.list) || listFromCatalog).map((p) =>
        Object.assign({}, p, { category: p.category || CAT_OF[p.id] || 'tea' })
      )
      this.setData({ baseList: list }, () => this.applyList())
    })
  },

  applyList() {
    const { baseList, keyword, sort, priceDir, priceBand, stockOnly } = this.data
    let list = (baseList || []).slice()

    const q = String(keyword || '').trim().toLowerCase()
    if (q) list = list.filter((p) => matchKeyword(p, q))
    if (priceBand !== 'all') list = list.filter((p) => inPriceBand(p.price, priceBand))
    if (stockOnly) list = list.filter((p) => stockAvailable(p))

    if (sort === 'sold') {
      list.sort((a, b) => (Number(b.sold) || 0) - (Number(a.sold) || 0))
    } else if (sort === 'price') {
      list.sort((a, b) => {
        const pa = Number(a.price) || 0
        const pb = Number(b.price) || 0
        return priceDir === 'desc' ? pb - pa : pa - pb
      })
    }

    const filterCount = (priceBand !== 'all' ? 1 : 0) + (stockOnly ? 1 : 0)
    let emptyText = ''
    if (!list.length) {
      emptyText = '该分类下暂时没有货品'
      if (q) emptyText = '没有找到“' + String(keyword).trim() + '”相关商品'
      else if (filterCount) emptyText = '当前筛选条件下没有商品'
    }

    this.setData({ list, filterCount, emptyText })
  },

  onCat(e) {
    const cat = e.currentTarget.dataset.key
    if (cat === this.data.cat) return
    this.setData({ cat }, () => this.loadList(cat))
  },

  onSearchInput(e) {
    const keyword = (e && e.detail && e.detail.value) || ''
    this.setData({ keyword }, () => this.applyList())
  },

  onSearch() {
    this.applyList()
  },

  onClearSearch() {
    this.setData({ keyword: '' }, () => this.applyList())
  },

  onSort(e) {
    const key = e.currentTarget.dataset.sort
    if (key === 'price') {
      if (this.data.sort === 'price') {
        this.setData({ priceDir: this.data.priceDir === 'asc' ? 'desc' : 'asc' })
      } else {
        this.setData({ sort: 'price', priceDir: 'asc' })
      }
    } else {
      if (this.data.sort === key) return
      this.setData({ sort: key })
    }
    this.applyList()
  },

  onFilterToggle() {
    this.setData({ filterOpen: !this.data.filterOpen })
  },

  onPriceBand(e) {
    const priceBand = e.currentTarget.dataset.key
    if (priceBand === this.data.priceBand) return
    this.setData({ priceBand }, () => this.applyList())
  },

  onStockOnly(e) {
    const on = String(e.currentTarget.dataset.on) === '1'
    if (on === this.data.stockOnly) return
    this.setData({ stockOnly: on }, () => this.applyList())
  },

  onFilterReset() {
    this.setData({ priceBand: 'all', stockOnly: false }, () => this.applyList())
  },

  onFilterDone() {
    this.setData({ filterOpen: false })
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
