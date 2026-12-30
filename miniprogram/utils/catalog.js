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
  },
  {
    id: 'p-ration',
    name: '日常口粮英红九号 250g',
    sub: '一芽二叶 · 温润耐泡 · 高性价比',
    image: CDN + 'p-ration.jpg',
    price: 168,
    marketPrice: 198,
    badge: '',
    unit: '250g/罐',
    category: 'tea',
    tags: ['一芽二叶', '温润耐泡', '高性价比'],
    specs: [{ name: '250g 罐装', price: 168 }],
    desc: '一芽二叶，温润耐泡，高性价比日常口粮茶。'
  },
  {
    id: 'p-teabag',
    name: '护眼抗氧英红九号便携袋泡',
    sub: '叶黄素 · 茶多酚 · 办公常备',
    image: CDN + 'p-teabag.jpg',
    price: 39.9,
    marketPrice: 0,
    badge: '',
    unit: '5g×10 袋',
    category: 'coldbrew',
    tags: ['叶黄素', '茶多酚', '办公常备'],
    specs: [{ name: '5g×10 袋', price: 39.9 }],
    desc: '叶黄素、茶多酚，5g×10 袋便携装，办公常备。'
  },
  {
    id: 'p-coffee',
    name: '茶咖鸳鸯',
    sub: '红茶咖啡双层 · 奶盖拉花',
    image: CDN + 'p-coffee.jpg',
    price: 25,
    marketPrice: 0,
    badge: '',
    unit: '350ml/杯',
    category: 'drink',
    tags: ['红茶咖啡双层', '奶盖拉花'],
    specs: [{ name: '350ml 杯装', price: 25 }],
    desc: '红茶咖啡双层，奶盖拉花，350ml/杯。'
  },
  {
    id: 'p-milktea',
    name: '英九厚乳奶茶',
    sub: '鲜奶厚乳 · 醇厚温润',
    image: CDN + 'p-milktea.jpg',
    price: 20,
    marketPrice: 0,
    badge: '',
    unit: '350ml/杯',
    category: 'drink',
    tags: ['鲜奶厚乳', '醇厚温润'],
    specs: [{ name: '350ml 杯装', price: 20 }],
    desc: '鲜奶厚乳搭配英红九号，醇厚温润。'
  },
  {
    id: 'p-coldbrew',
    name: '冷萃蜜韵茶即饮装',
    sub: '冷萃清甜 · 0 糖轻负担',
    image: CDN + 'p-coldbrew.jpg',
    price: 12,
    marketPrice: 0,
    badge: '',
    unit: '500ml/瓶',
    category: 'drink',
    tags: ['冷萃清甜', '0 糖轻负担'],
    specs: [{ name: '500ml 瓶装', price: 12 }],
    desc: '冷萃清甜，0 糖轻负担，500ml/瓶即饮。'
  },
  {
    id: 'p-beer',
    name: '英九精酿・醉美人',
    sub: '茶味精酿 · 联名限定',
    image: CDN + 'p-beer.jpg',
    price: 32,
    marketPrice: 0,
    badge: '',
    unit: '330ml/瓶',
    category: 'drink',
    tags: ['茶味精酿', '联名限定'],
    specs: [{ name: '330ml 瓶装', price: 32 }],
    desc: '茶味精酿，联名限定，330ml/瓶。'
  },
  {
    id: 'p-pastry',
    name: '红茶茶酥饼礼盒',
    sub: '红茶酥点 · 独立小包',
    image: CDN + 'p-pastry.jpg',
    price: 58,
    marketPrice: 0,
    badge: '',
    unit: '盒',
    category: 'gift',
    tags: ['红茶酥点', '独立小包'],
    specs: [{ name: '礼盒', price: 58 }],
    desc: '红茶茶酥点，独立小包，盒装礼盒。'
  },
  {
    id: 'p-lion',
    name: '醒狮纳福茶宠礼盒',
    sub: '醒狮茶宠 · 生肖杯 · 纪念卡',
    image: CDN + 'p-lion.jpg',
    price: 228,
    marketPrice: 0,
    badge: '',
    unit: '套',
    category: 'gift',
    tags: ['醒狮茶宠', '生肖杯', '纪念卡'],
    specs: [{ name: '礼盒套装', price: 228 }],
    desc: '醒狮茶宠、生肖杯与纪念卡组成的礼盒套装。'
  },
  {
    id: 'p-tote',
    name: '茶山纹样帆布袋',
    sub: '棉麻 · 茶山印花 · 通勤百搭',
    image: CDN + 'p-tote.jpg',
    price: 39,
    marketPrice: 0,
    badge: '',
    unit: '个',
    category: 'gift',
    tags: ['棉麻', '茶山印花', '通勤百搭'],
    specs: [{ name: '帆布袋', price: 39 }],
    desc: '棉麻帆布袋，茶山印花，通勤百搭。'
  },
  {
    id: 'p-incense',
    name: '茶香薰片礼盒',
    sub: '茶底二次加工 · 天然茶香',
    image: CDN + 'p-incense.jpg',
    price: 49,
    marketPrice: 0,
    badge: '',
    unit: '三片装',
    category: 'gift',
    tags: ['茶底二次加工', '天然茶香'],
    specs: [{ name: '三片装', price: 49 }],
    desc: '茶底二次加工，天然茶香，三片装礼盒。'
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