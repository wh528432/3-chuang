// utils/catalog.js
// 商品目录常量（离线兜底 / 首屏占位）
//
// 【数据原则】这里只放**有据可查的业务事实**：商品名称、规格、价格、体验档位、
// 会员规则、品牌数字，全部来自《策划书》表 4-1 / 4-2 / 4-3 / 4-4 / 3-1。
// 不放任何经营指标：销量、在线人数、认养人数、评价数、库存、积分余额、
// 券已领数——这些一律来自云数据库的真实值，取不到就显示空态，不许编。

const CDN = '/images/'

// ---------- 品牌与首页 ----------
// 60 年科研 / 2.1% 叶黄素 / 4A 景区：策划书 1.1.4 与 3.1.1 的原文数据
const banner = {
  image: CDN + 'field-path.jpg',
  eyebrow: 'YINGHONG NO.9 · SINCE 1961',
  title: '六十年科研，\n一叶入杯',
  sub: '积庆里 3000 亩生态茶园 · 红旗茶厂非遗工艺',
  cta: '选购春茶'
}

const figures = [
  { num: '60', unit: '年', cap: '科研选育积淀' },
  { num: '2.1', unit: '%', cap: '叶黄素含量' },
  { num: '4A', unit: '级', cap: '积庆里景区' }
]

const quicknav = [
  { text: '商城', icon: 'ic-shopping-cart-outline', url: '/pages/mall/index', primary: false },
  { text: '预约体验', icon: 'ic-calendar-outline', url: '/pages/experience/index', primary: true },
  { text: '扫码溯源', icon: 'ic-qrcode-outline', url: '/pages/trace/index', primary: false },
  { text: '积分好礼', icon: 'ic-gift-outline', url: '/pages/points/index', primary: false },
  { text: '认养茶树', icon: 'ic-plant-outline', url: '/pages/adopt/index', primary: false }
]

// ---------- 商品（价格取自策划书表 4-1 / 4-3 / 4-4） ----------
// 注意：没有 sold / stock，这两个字段只有数据库里才有真实值
const products = [
  {
    id: 'p-lengpao',
    name: '冷泡英红九号 12 袋',
    sub: '冰水 3 分钟 · 护眼抗氧',
    image: CDN + 'p-giftbox.jpg',
    price: 19.9,
    marketPrice: 39.9,
    badge: '引流价',
    unit: '5g×12 袋',
    category: 'coldbrew',
    tags: ['冰水 3 分钟', '护眼抗氧', '0 糖 0 香精'],
    specs: [{ name: '12 袋装(60g)', price: 19.9 }]
  },
  {
    id: 'p-lemon',
    name: '英红柠檬茶 550ml',
    sub: '现调现售 · 门店自提',
    image: CDN + 'p-lemontea.jpg',
    price: 22,
    marketPrice: 26,
    badge: '现调新品',
    unit: '550ml/杯',
    category: 'drink',
    tags: ['现调现售', '鲜柠檬'],
    specs: [{ name: '大杯(550ml)', price: 22 }]
  },
  {
    id: 'p-rose',
    name: '玫瑰英红鲜奶茶',
    sub: '自然花香 · 鲜奶现制',
    image: CDN + 'p-rose.jpg',
    price: 24,
    marketPrice: 0,
    badge: '',
    unit: '500ml/杯',
    category: 'drink',
    tags: ['自然花香', '鲜奶现制'],
    specs: [{ name: '大杯(500ml)', price: 24 }]
  },
  {
    id: 'p-midautumn',
    name: '月下品茗礼盒',
    sub: '低糖月饼 2 枚 · 茶 100g',
    image: CDN + 'p-midautumn.jpg',
    price: 328,
    marketPrice: 0,
    badge: '中秋限量',
    unit: '盒',
    category: 'gift',
    tags: ['中秋限定', '低糖茶点'],
    specs: [{ name: '标准礼盒', price: 328 }]
  },
  {
    id: 'p-icecream',
    name: '红茶冰淇淋 120g',
    sub: '0 色素 · 景区限定',
    image: CDN + 'p-icecream.jpg',
    price: 15,
    marketPrice: 0,
    badge: '',
    unit: '支',
    category: 'drink',
    tags: ['0 色素'],
    specs: [{ name: '单支', price: 15 }]
  },
  {
    id: 'p-cake',
    name: '典藏茶饼 357g 编号',
    sub: '限量发售 · 附收藏证书',
    image: CDN + 'p-cake.jpg',
    price: 800,
    marketPrice: 0,
    badge: '限量',
    unit: '饼',
    category: 'tea',
    tags: ['限量编号', '收藏证书'],
    specs: [{ name: '357g 单饼', price: 800 }]
  },
  {
    id: 'p-teaset',
    name: '龙舟竞渡茶具套装',
    sub: '端午主题 · 非遗纹样',
    image: CDN + 'p-teaset.jpg',
    price: 468,
    marketPrice: 0,
    badge: '',
    unit: '套',
    category: 'gift',
    tags: ['端午文创'],
    specs: [{ name: '套装', price: 468 }]
  },
  {
    id: 'p-luxury',
    name: '尊享礼盒套装',
    sub: '茶饼+茶具+画册',
    image: CDN + 'p-luxury.jpg',
    price: 1280,
    marketPrice: 0,
    badge: '',
    unit: '套',
    category: 'gift',
    tags: ['商务馈赠'],
    specs: [{ name: '标准套装', price: 1280 }]
  },
  {
    id: 'p-mingqian',
    name: '明前特级英红九号 100g',
    sub: '一芽一叶 · 明前头春',
    image: CDN + 'p-piaojian.jpg',
    price: 280,
    marketPrice: 380,
    badge: '春茶',
    unit: '100g/罐',
    category: 'tea',
    tags: ['明前头春', '一芽一叶', '非遗工艺'],
    specs: [{ name: '100g 单罐', price: 280 }]
  }
]

// 首页横滑只挑 4 款，顺序即运营优先级
const hotIds = ['p-lemon', 'p-lengpao', 'p-rose', 'p-midautumn']
const hotProducts = hotIds.map((id) => products.find((p) => p.id === id)).filter(Boolean)

// ---------- 体验包（策划书表 4-2 原文） ----------
const experience = {
  image: CDN + 'tea-field.jpg',
  title: '去茶园，炒一锅自己的茶',
  sub: '积庆里一芽一叶采摘 · 红旗茶厂非遗工坊',
  packs: [
    { id: 'exp-fresh', name: '品鲜包 · 40 分钟', price: 68 },
    { id: 'exp-deep', name: '深度包 · 2.5 小时', price: 198 },
    { id: 'exp-full', name: '全景包 · 全天', price: 328 }
  ],
  note: '含 100g 自制茶叶带走'
}

module.exports = {
  banner,
  figures,
  quicknav,
  products,
  hotProducts,
  experience
}