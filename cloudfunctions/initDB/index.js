// cloudfunctions/initDB/index.js
// 数据库初始化
//
// 【为什么是分批的】云函数默认超时 3 秒。建 40 个集合 + 写 20 条数据如果串行，
// 一定被掐断（表现就是"跑完了但数据库里一条都没有"）。
// 所以这里把 40 个集合切成每批 8 个，客户端循环调用推进 step，每批都在 1 秒内完成。
//
// 用法：
//   { action: 'status' }                     → 只读诊断（并行 count，不建任何东西）
//   { confirm: 'yes', step: 0 }              → 第 1 批（0-7 号集合）
//   { confirm: 'yes', step: 1 } ...          → 后续批次，直到返回 next: null
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const BATCH = 8

// 默认排期：未来 7 天 × 3 个时段，已订数一律 0（真实预约才会累加）
const SESSION = 'exp_sessions'
const SLOT_TIMES = ['09:00', '13:30', '15:30']
const SLOT_CAPACITY = 10
const SESSION_DAYS = 14

function isoDay(offset) {
  const d = new Date(Date.now() + offset * 86400000)
  const pad = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

/**
 * 补齐未来 7 天的档期：已存在的日期一律不动（老板改过容量/关过园都保留），
 * 只给缺的日期插入「容量 10、已订 0」的模板。幂等。
 */
async function seedSessions() {
  const dates = []
  for (let i = 0; i < SESSION_DAYS; i++) dates.push(isoDay(i))

  const has = {}
  try {
    const r = await db.collection(SESSION).where({ date: _.in(dates) }).limit(50).get()
    ;(r.data || []).forEach((d) => {
      has[d.date] = 1
    })
  } catch (e) {
    return { added: 0, err: errMsg(e).slice(0, 60) }
  }

  const missing = dates.filter((d) => !has[d])
  if (!missing.length) return { added: 0, total: dates.length, kept: dates.length }

  await Promise.all(
    missing.map((date) =>
      db
        .collection(SESSION)
        .add({
          data: {
            date,
            // 周一闭园（与 experience 云函数的业务规则保持一致）
            closed: new Date(date + 'T00:00:00+08:00').getDay() === 1,
            slots: SLOT_TIMES.map((time) => ({ time, capacity: SLOT_CAPACITY, booked: 0 })),
            createdAt: Date.now()
          }
        })
        .catch(() => null)
    )
  )
  return { added: missing.length, total: dates.length, kept: dates.length - missing.length }
}

// ---------------- 需要存在的集合 ----------------
const COLLECTIONS = [
  'users', 'members', 'points_log', 'signins', 'invites',
  'products', 'categories', 'carts',
  'orders', 'order_items', 'payments', 'refunds', 'addresses', 'freights',
  'coupons', 'user_coupons', 'promotions', 'presales',
  'experiences', 'exp_sessions', 'bookings', 'tickets',
  'trees', 'adoptions', 'tree_logs',
  'posts', 'comments', 'likes', 'topics', 'reviews', 'reports',
  'traces', 'batches', 'knowledge', 'banners', 'configs', 'admins', 'op_logs',
  'b2b_inquiries',
  'redeem_orders',
  'vip_cards',
]

// ---------------- 商品目录（策划书表 4-1 / 4-3 / 4-4） ----------------
// 价格取自策划书；stock 为"初始可供货数量"，上线前按真实库存改；sold 从 0 起由真实下单累加
const PRODUCTS = [
  {
    _id: 'p-lengpao', name: '冷泡英红九号 12 袋', sub: '冰水 3 分钟 · 护眼抗氧',
    image: '/images/p-giftbox.jpg', price: 19.9, marketPrice: 39.9, badge: '引流价',
    sold: 0, stock: 100, category: 'coldbrew', unit: '5g×12 袋',
    tags: ['冰水 3 分钟', '护眼抗氧', '0 糖 0 香精'],
    specs: [{ name: '12 袋装(60g)', price: 19.9, stock: 100 }],
    brew: { cold: '3 分钟', water: '500ml', hot: '90℃', times: '2 泡' },
    desc: '专为冷泡设计的条索，低温萃取无苦涩；独立小袋，办公室与户外都能泡。',
    sort: 1, onSale: true
  },
  {
    _id: 'p-lemon', name: '英红柠檬茶 550ml', sub: '现调现售 · 门店自提',
    image: '/images/p-lemontea.jpg', price: 22, marketPrice: 26, badge: '现调新品',
    sold: 0, stock: 100, category: 'drink', unit: '550ml/杯',
    tags: ['现调现售', '鲜柠檬'], specs: [{ name: '大杯(550ml)', price: 22, stock: 100 }],
    desc: '积庆新茶英红九号为底，配新鲜柠檬手打，酸甜平衡不留涩。', sort: 2, onSale: true
  },
  {
    _id: 'p-rose', name: '玫瑰英红鲜奶茶', sub: '自然花香 · 鲜奶现制',
    image: '/images/p-rose.jpg', price: 24, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '500ml/杯',
    tags: ['自然花香', '鲜奶现制'], specs: [{ name: '大杯(500ml)', price: 24, stock: 100 }],
    desc: '重瓣玫瑰与英红九号同萃，鲜奶中和茶涩，花香在尾段。', sort: 3, onSale: true
  },
  {
    _id: 'p-midautumn', name: '月下品茗礼盒', sub: '低糖月饼 2 枚 · 茶 100g',
    image: '/images/p-midautumn.jpg', price: 328, marketPrice: 0, badge: '中秋限量',
    sold: 0, stock: 50, category: 'gift', unit: '盒',
    tags: ['中秋限定', '低糖茶点'], specs: [{ name: '标准礼盒', price: 328, stock: 50 }],
    desc: '品牌特色茶 100g 配低糖月饼 2 枚，赏月主题包装。', presale: true, sort: 4, onSale: true
  },
  {
    _id: 'p-icecream', name: '红茶冰淇淋 120g', sub: '0 色素 · 景区限定',
    image: '/images/p-icecream.jpg', price: 15, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '支',
    tags: ['0 色素'], specs: [{ name: '单支', price: 15, stock: 100 }],
    desc: '现制茶粉与本地鲜奶，0 色素 0 香精。', sort: 5, onSale: true
  },
  {
    _id: 'p-cake', name: '典藏茶饼 357g 编号', sub: '限量发售 · 附收藏证书',
    image: '/images/p-cake.jpg', price: 800, marketPrice: 0, badge: '限量',
    sold: 0, stock: 20, category: 'tea', unit: '饼',
    tags: ['限量编号', '收藏证书'], specs: [{ name: '357g 单饼', price: 800, stock: 20 }],
    desc: '借鉴普洱压制工艺，限量编号发售，利于后期陈化转化。', sort: 6, onSale: true
  },
  {
    _id: 'p-teaset', name: '龙舟竞渡茶具套装', sub: '端午主题 · 非遗纹样',
    image: '/images/p-teaset.jpg', price: 468, marketPrice: 0, badge: '',
    sold: 0, stock: 40, category: 'gift', unit: '套',
    tags: ['端午文创'], specs: [{ name: '套装', price: 468, stock: 40 }],
    desc: '龙舟造型茶盘、船桨茶则、品茗杯 4 只，端午主题礼盒。', presale: true, sort: 7, onSale: true
  },
  {
    _id: 'p-luxury', name: '尊享礼盒套装', sub: '茶饼+茶具+画册',
    image: '/images/p-luxury.jpg', price: 1280, marketPrice: 0, badge: '',
    sold: 0, stock: 15, category: 'gift', unit: '套',
    tags: ['商务馈赠'], specs: [{ name: '标准套装', price: 1280, stock: 15 }],
    desc: '典藏茶饼 + 精美茶具 + 品牌画册。', sort: 8, onSale: true
  },
  {
    _id: 'p-mingqian', name: '明前特级英红九号 100g', sub: '一芽一叶 · 明前头春',
    image: '/images/p-piaojian.jpg', price: 280, marketPrice: 380, badge: '春茶',
    sold: 0, stock: 60, category: 'tea', unit: '100g/罐',
    tags: ['明前头春', '一芽一叶', '非遗工艺'],
    specs: [{ name: '100g 单罐', price: 280, stock: 60 }],
    brew: { cold: '—', water: '150ml', hot: '90℃', times: '6 泡' },
    desc: '清明前一芽一叶初展头春鲜叶，非遗工艺制作，条索紧结、金毫显露。',
    sort: 9, onSale: true
  },
  {
    _id: 'p-ration', name: '日常口粮英红九号 250g', sub: '一芽二叶 · 温润耐泡 · 高性价比',
    image: '/images/p-ration.jpg', price: 168, marketPrice: 198, badge: '',
    sold: 0, stock: 100, category: 'tea', unit: '250g/罐',
    tags: ['一芽二叶', '温润耐泡', '高性价比'],
    specs: [{ name: '250g 罐装', price: 168, stock: 100 }],
    desc: '一芽二叶，温润耐泡，高性价比日常口粮茶。',
    sort: 10, onSale: true
  },
  {
    _id: 'p-teabag', name: '护眼抗氧英红九号便携袋泡', sub: '叶黄素 · 茶多酚 · 办公常备',
    image: '/images/p-teabag.jpg', price: 39.9, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'coldbrew', unit: '5g×10 袋',
    tags: ['叶黄素', '茶多酚', '办公常备'],
    specs: [{ name: '5g×10 袋', price: 39.9, stock: 100 }],
    desc: '叶黄素、茶多酚，5g×10 袋便携装，办公常备。',
    sort: 11, onSale: true
  },
  {
    _id: 'p-coffee', name: '茶咖鸳鸯', sub: '红茶咖啡双层 · 奶盖拉花',
    image: '/images/p-coffee.jpg', price: 25, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '350ml/杯',
    tags: ['红茶咖啡双层', '奶盖拉花'],
    specs: [{ name: '350ml 杯装', price: 25, stock: 100 }],
    desc: '红茶咖啡双层，奶盖拉花，350ml/杯。',
    sort: 12, onSale: true
  },
  {
    _id: 'p-milktea', name: '英九厚乳奶茶', sub: '鲜奶厚乳 · 醇厚温润',
    image: '/images/p-milktea.jpg', price: 20, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '350ml/杯',
    tags: ['鲜奶厚乳', '醇厚温润'],
    specs: [{ name: '350ml 杯装', price: 20, stock: 100 }],
    desc: '鲜奶厚乳搭配英红九号，醇厚温润。',
    sort: 13, onSale: true
  },
  {
    _id: 'p-coldbrew', name: '冷萃蜜韵茶即饮装', sub: '冷萃清甜 · 0 糖轻负担',
    image: '/images/p-coldbrew.jpg', price: 12, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '500ml/瓶',
    tags: ['冷萃清甜', '0 糖轻负担'],
    specs: [{ name: '500ml 瓶装', price: 12, stock: 100 }],
    desc: '冷萃清甜，0 糖轻负担，500ml/瓶即饮。',
    sort: 14, onSale: true
  },
  {
    _id: 'p-beer', name: '英九精酿・醉美人', sub: '茶味精酿 · 联名限定',
    image: '/images/p-beer.jpg', price: 32, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'drink', unit: '330ml/瓶',
    tags: ['茶味精酿', '联名限定'],
    specs: [{ name: '330ml 瓶装', price: 32, stock: 100 }],
    desc: '茶味精酿，联名限定，330ml/瓶。',
    sort: 15, onSale: true
  },
  {
    _id: 'p-pastry', name: '红茶茶酥饼礼盒', sub: '红茶酥点 · 独立小包',
    image: '/images/p-pastry.jpg', price: 58, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'gift', unit: '盒',
    tags: ['红茶酥点', '独立小包'],
    specs: [{ name: '礼盒', price: 58, stock: 100 }],
    desc: '红茶茶酥点，独立小包，盒装礼盒。',
    sort: 16, onSale: true
  },
  {
    _id: 'p-lion', name: '醒狮纳福茶宠礼盒', sub: '醒狮茶宠 · 生肖杯 · 纪念卡',
    image: '/images/p-lion.jpg', price: 228, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'gift', unit: '套',
    tags: ['醒狮茶宠', '生肖杯', '纪念卡'],
    specs: [{ name: '礼盒套装', price: 228, stock: 100 }],
    desc: '醒狮茶宠、生肖杯与纪念卡组成的礼盒套装。',
    sort: 17, onSale: true
  },
  {
    _id: 'p-tote', name: '茶山纹样帆布袋', sub: '棉麻 · 茶山印花 · 通勤百搭',
    image: '/images/p-tote.jpg', price: 39, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'gift', unit: '个',
    tags: ['棉麻', '茶山印花', '通勤百搭'],
    specs: [{ name: '帆布袋', price: 39, stock: 100 }],
    desc: '棉麻帆布袋，茶山印花，通勤百搭。',
    sort: 18, onSale: true
  },
  {
    _id: 'p-incense', name: '茶香薰片礼盒', sub: '茶底二次加工 · 天然茶香',
    image: '/images/p-incense.jpg', price: 49, marketPrice: 0, badge: '',
    sold: 0, stock: 100, category: 'gift', unit: '三片装',
    tags: ['茶底二次加工', '天然茶香'],
    specs: [{ name: '三片装', price: 49, stock: 100 }],
    desc: '茶底二次加工，天然茶香，三片装礼盒。',
    sort: 19, onSale: true
  }
]

// ---------------- 体验包（策划书表 4-2） ----------------
const EXPERIENCES = [
  {
    _id: 'exp-fresh', name: '品鲜体验包', price: 68, duration: '约 40 分钟',
    includes: 'DIY 雪糕炒茶（含 2 球定制茶雪糕）',
    suit: '年轻情侣、美食探店打卡者', stockPerSession: 10, onSale: true
  },
  {
    _id: 'exp-deep', name: '深度体验包', price: 198, duration: '约 2.5 小时',
    includes: '茶园采摘 + 传统制茶全流程体验 + 带走 100g 自制茶叶',
    suit: '亲子家庭、茶叶爱好者、研学团队', stockPerSession: 8, onSale: true
  },
  {
    _id: 'exp-full', name: '全景畅享包', price: 328, duration: '全天（含午休）',
    includes: '全套采摘制茶 + DIY 雪糕炒茶 + 茶点品鉴 + 带走 200g 及定制茶具',
    suit: '深度文化体验游客、团建活动', stockPerSession: 6, onSale: true
  }
]

// ---------------- 配置 ----------------
const CONFIGS = [
  {
    _id: 'home',
    banner: {
      image: '/images/field-path.jpg',
      eyebrow: 'YINGHONG NO.9 · SINCE 1961',
      title: '六十年科研，\n一叶入杯',
      sub: '积庆里 3000 亩生态茶园 · 红旗茶厂非遗工艺',
      cta: '选购春茶'
    },
    figures: [
      { num: '60', unit: '年', cap: '科研选育积淀' },
      { num: '2.1', unit: '%', cap: '叶黄素含量' },
      { num: '4A', unit: '级', cap: '积庆里景区' }
    ]
  },
  {
    _id: 'memberLevels',
    levels: [
      { key: 'normal', name: '普通会员', min: 0, discount: 1 },
      { key: 'silver', name: '银卡会员', min: 500, discount: 0.95 },
      { key: 'gold', name: '金卡会员', min: 2000, discount: 0.9 },
      { key: 'core', name: '核心会员', min: 9999999, discount: 0.9 }
    ]
  },
  {
    _id: 'brand',
    name: '积庆新茶', slogan: '积善之家 · 必有余庆', founded: 1961,
    origin: '广东省清远市英德市积庆里',
    license: '食品经营许可证 / SC 代工：清远红旗茶厂'
  },
  {
    // 客服信息：上线前把 wechat/phone/email 填成真实的；留空则前台只显示「联系客服」按钮
    _id: 'kefu', wechat: '', phone: '', email: '', hours: ''
  },
  {
    _id: 'pointsMall',
    items: [
      { itemId: 'pm-trial', name: '冷泡试用装 3 袋', price: 100, image: '/images/p-giftbox.jpg', type: 'goods', stock: 50, flag: '茶品' },
      { itemId: 'pm-tour', name: '茶园半日游体验券', price: 800, image: '/images/tea-field.jpg', type: 'experience', stock: 20, flag: '体验' },
      { itemId: 'pm-bag', name: '茶山纹样帆布袋', price: 600, image: '/images/p-teaset.jpg', type: 'goods', stock: 30, flag: '文创' },
      { itemId: 'pm-class', name: '线上茶艺课 · 1 对 4', price: 400, image: '/images/p-teacup.jpg', type: 'experience', stock: 20, flag: '体验' },
      { itemId: 'pm-cp30', name: '满 199 减 30 券', price: 300, image: '/images/p-midautumn.jpg', type: 'coupon', stock: 100, flag: '优惠券' },
      { itemId: 'pm-adopt', name: '认养抵扣 100 元', price: 1000, image: '/images/field-worker.jpg', type: 'coupon', stock: 20, flag: '体验' }
    ]
  }
]

// ---------------- 优惠券（券面规则，taken 从 0 起） ----------------
const COUPONS = [
  {
    _id: 'cp-new30', name: '新人立减 30', type: 'amount', value: 30, minSpend: 99,
    startAt: Date.now() - 86400000, endAt: Date.now() + 30 * 86400000,
    total: 500, taken: 0, valid: true, scope: 'mall', desc: '商城通用，满 99 可用'
  },
  {
    _id: 'cp-full50', name: '满 299 减 50', type: 'amount', value: 50, minSpend: 299,
    startAt: Date.now() - 86400000, endAt: Date.now() + 15 * 86400000,
    total: 300, taken: 0, valid: true, scope: 'mall', desc: '商城原叶茶与礼盒可用'
  },
  {
    _id: 'cp-exp95', name: '体验 95 折', type: 'discount', value: 0.95, minSpend: 0,
    startAt: Date.now() - 86400000, endAt: Date.now() + 60 * 86400000,
    total: 200, taken: 0, valid: true, scope: 'booking', desc: '仅茶园体验包预约可用'
  }
]

const SEEDS = {
  products: PRODUCTS,
  experiences: EXPERIENCES,
  configs: CONFIGS,
  coupons: COUPONS
}

// ---------------- 工具 ----------------
function errCode(e) {
  return (e && (e.errCode || e.code)) || ''
}
function errMsg(e) {
  return String((e && (e.errMsg || e.message)) || '')
}

/** 建一个集合；已存在视为成功 */
async function ensureOne(name) {
  try {
    await db.createCollection(name)
    return { name, state: 'created' }
  } catch (e) {
    const m = errMsg(e)
    if (errCode(e) === -501001 || /exist/i.test(m)) return { name, state: 'existed' }
    return { name, state: 'failed', err: m.slice(0, 80) }
  }
}

/** 并行写一批文档（每批按 _id set，幂等） */
async function seedOne(coll, docs) {
  const results = await Promise.all(
    docs.map((doc) => {
      const { _id, ...rest } = doc
      return db
        .collection(coll)
        .doc(_id)
        .set({ data: rest })
        .then(() => ({ id: _id, ok: true }))
        .catch((e) => ({ id: _id, ok: false, err: errMsg(e).slice(0, 60) }))
    })
  )
  const bad = results.filter((r) => !r.ok)
  return { total: docs.length, ok: docs.length - bad.length, bad }
}

/** 只读诊断：并行 count，几十个集合也在几百毫秒内跑完 */
async function status() {
  const counts = await Promise.all(
    COLLECTIONS.map((name) =>
      db
        .collection(name)
        .count()
        .then((r) => ({ name, exists: true, count: r.total, reason: '' }))
        .catch((e) => ({
          name,
          exists: false,
          count: 0,
          reason: errCode(e) === -502005 ? '集合不存在' : '读写失败(' + errCode(e) + ')'
        }))
    )
  )

  const rows = counts
  const ready = rows.filter((r) => r.exists).length

  // 写探针与预约计数并行跑：原来串行要等三次往返，冷启动时容易超 3 秒
  let writeOk = false
  let writeMsg = ''
  let sessions = 0
  await Promise.all([
    (async () => {
      try {
        const add = await db.collection('configs').add({ data: { _probe: 1, at: Date.now() } })
        db.collection('configs')
          .doc(add._id)
          .remove()
          .catch(() => {})
        writeOk = true
      } catch (e) {
        writeMsg = errMsg(e).slice(0, 120)
      }
    })(),
    db
      .collection(SESSION)
      .count()
      .then((sc) => {
        sessions = sc.total
      })
      .catch(() => {})
  ])

  const productRow = rows.find((r) => r.name === 'products')
  return {
    env: cloud.DYNAMIC_CURRENT_ENV,
    writeOk,
    writeMsg,
    total: rows.length,
    ready,
    products: productRow ? productRow.count : 0,
    sessions,
    missing: rows.filter((r) => !r.exists).map((r) => r.name),
    rows
  }
}

/** 处理一批集合：建集合 + 有种子数据的顺带写入 */
async function runStep(step) {
  const from = step * BATCH
  const slice = COLLECTIONS.slice(from, from + BATCH)
  if (!slice.length) return { step, done: true, next: null, created: [], existed: [], failed: [], seeded: {} }

  const ensured = await Promise.all(slice.map(ensureOne))
  const created = ensured.filter((x) => x.state === 'created').map((x) => x.name)
  const existed = ensured.filter((x) => x.state === 'existed').map((x) => x.name)
  const failed = ensured.filter((x) => x.state === 'failed').map((x) => ({ name: x.name, err: x.err }))

  const seeded = {}
  for (const name of slice) {
    if (SEEDS[name]) {
      seeded[name] = await seedOne(name, SEEDS[name])
    }
  }
  // 批里有档期集合就顺手把未来 7 天排上
  if (slice.indexOf(SESSION) >= 0) {
    seeded[SESSION] = await seedSessions()
  }

  const next = from + BATCH < COLLECTIONS.length ? step + 1 : null
  return {
    step,
    done: next === null,
    next,
    created,
    existed,
    failed,
    seeded,
    range: [from, from + slice.length - 1]
  }
}

/**
 * 把业务数据全部归零（订单 / 积分 / 预约 / 认养 / 优惠券…），
 * 分批推进：客户端传 step，函数一次只做几步，返回 nextStep。
 * 这样每批都在云函数 3 秒限制内。
 */
const RESET_COLLS = [
  'orders',
  'order_items',
  'payments',
  'refunds',
  'bookings',
  'adoptions',
  'points_log',
  'user_coupons',
  'signins',
  'invites',
  'likes',
  'comments',
  // 调试用：聊天记录与咨询、购物车、地址、帖子也一起清
  'tickets',
  'ticket_msgs',
  'carts',
  'addresses',
  'posts',
  'reviews',
  'reports',
  'b2b_inquiries',
  'tree_logs',
  'redeem_orders'
]

async function resetStep(step) {
  const t0 = Date.now()
  const log = {}
  let i = Number(step) || 0

  while (i < RESET_COLLS.length && Date.now() - t0 < 1600) {
    const name = RESET_COLLS[i]
    try {
      const r = await db.collection(name).where({ _id: _.exists(true) }).remove()
      log[name] = (r && r.stats && r.stats.removed) || 0
    } catch (e) {
      log[name] = 'err'
    }
    i += 1
  }

  // 归零阶段
  if (i >= RESET_COLLS.length && i === RESET_COLLS.length) {
    try {
      await db
        .collection('users')
        .where({ _id: _.exists(true) })
        .update({
          data: {
            points: 0,
            totalSpent: 0,
            growth: 0,
            levelKey: 'normal',
            signInDate: '',
            signInStreak: 0,
            invitedCount: 0,
            inviteBy: ''
          }
        })
      log.users = 'reset'
    } catch (e) {
      log.users = 'err'
    }
    i = RESET_COLLS.length + 1
  }

  if (i === RESET_COLLS.length + 1) {
    try {
      await db.collection('trees').where({ _id: _.exists(true) }).update({ data: { ownerCount: 0 } })
      log.trees = 'reset'
    } catch (e) {
      log.trees = 'err'
    }
    try {
      await db.collection('coupons').where({ _id: _.exists(true) }).update({ data: { taken: 0 } })
      log.coupons = 'reset'
    } catch (e) {
      log.coupons = 'err'
    }
    i = RESET_COLLS.length + 2
  }

  if (i === RESET_COLLS.length + 2) {
    try {
      const sess = await db.collection('exp_sessions').limit(50).get()
      for (const d of sess.data || []) {
        const slots = (d.slots || []).map((x) => Object.assign({}, x, { booked: 0 }))
        await db.collection('exp_sessions').doc(d._id).update({ data: { slots } })
      }
      log.sessions = 'reset'
    } catch (e) {
      log.sessions = 'err'
    }
    i = RESET_COLLS.length + 3
  }

  if (i === RESET_COLLS.length + 3) {
    try {
      await Promise.all(
        PRODUCTS.map((p) =>
          db
            .collection('products')
            .doc(p._id)
            .update({ data: { stock: p.stock, sold: 0, specs: p.specs, updatedAt: Date.now() } })
            .catch(() => null)
        )
      )
      log.products = 'reset'
    } catch (e) {
      log.products = 'err'
    }
    i = RESET_COLLS.length + 4
  }

  const total = RESET_COLLS.length + 4
  return { step, log, next: i >= total ? null : i, done: i >= total, total, at: step }
}

exports.main = async (event) => {
  const action = (event && event.action) || 'init'

  try {
    // 全量归零：客户端循环调用推进 step
    if (action === 'resetAll') {
      if (event.confirm !== 'RESET') {
        return { ok: false, msg: '请传 { action:"resetAll", confirm:"RESET" }' }
      }
      const step = Math.max(0, Number(event.step) || 0)
      const r = await resetStep(step)
      return {
        ok: true,
        data: r,
        msg: r.done ? '已全部归零' : '继续处理 step=' + r.next
      }
    }

    // 数据体检：逐集合数一遍还剩多少条，用来定位「清空后还有 1」
    if (action === 'audit') {
      const colls = [
        'orders', 'order_items', 'payments', 'refunds', 'bookings', 'adoptions',
        'points_log', 'user_coupons', 'signins', 'invites', 'likes', 'comments',
        'tickets', 'ticket_msgs', 'carts', 'addresses', 'posts', 'reviews', 'reports',
        'b2b_inquiries', 'tree_logs', 'users', 'trees', 'coupons', 'products',
        'exp_sessions', 'traces', 'configs', 'admins'
      ]
      const out = []
      for (const name of colls) {
        let total = 0
        try {
          const r = await db.collection(name).count()
          total = Number(r && r.total) || 0
        } catch (e) {
          total = -1
        }
        out.push({ name, total })
      }
      out.sort((a, b) => b.total - a.total)
      return { ok: true, data: { list: out } }
    }

    // 轻量体检：只查商品、档期和一次写探针，用于小程序启动，避免 40 个集合计数把 3 秒耗光
    if (action === 'quick') {
      let products = 0
      let sessions = 0
      let writeOk = false
      await Promise.all([
        db
          .collection('products')
          .count()
          .then((r) => {
            products = Number(r && r.total) || 0
          })
          .catch(() => {}),
        db
          .collection(SESSION)
          .count()
          .then((r) => {
            sessions = Number(r && r.total) || 0
          })
          .catch(() => {}),
        db
          .collection('configs')
          .add({ data: { _probe: 1, at: Date.now() } })
          .then((r) => {
            writeOk = true
            if (r && r._id) {
              db.collection('configs')
                .doc(r._id)
                .remove()
                .catch(() => {})
            }
          })
          .catch(() => {})
      ])
      return {
        ok: true,
        data: { total: 1, ready: products > 0 ? 1 : 0, writeOk, products, sessions }
      }
    }



    if (action === 'status') {
      const t0 = Date.now()
      const s = await status()
      s.ms = Date.now() - t0
      return { ok: true, data: s }
    }

    if (action === 'seedSessions') {
      const r = await seedSessions()
      return { ok: !r.err, data: r, msg: r.err || `补排期 ${r.added} 天（保留 ${r.kept} 天）` }
    }

    // 首个管理员认领：admins 为空时，把当前调用者设为管理员
    // （有人以后，再调就拒绝，避免任何人给自己提权）
    if (action === 'claimAdmin') {
      const { OPENID } = cloud.getWXContext()
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      let total = 0
      try {
        const c = await db.collection('admins').count()
        total = c.total
      } catch (e) {
        return { ok: false, msg: 'admins 集合不存在，请先完成初始化' }
      }
      if (total > 0) {
        const mine = await db.collection('admins').where({ openid: OPENID }).count()
        if (mine.total > 0) return { ok: true, data: { openid: OPENID, already: true } }
        return { ok: false, msg: '管理员已存在。请让现有管理员在 admins 集合里加上你的 openid' }
      }
      await db.collection('admins').add({
        data: { openid: OPENID, role: 'admin', name: '首位管理员', createdAt: Date.now() }
      })
      return { ok: true, data: { openid: OPENID, claimed: true } }
    }

    if (event.confirm !== 'yes') {
      return { ok: false, msg: '请传 { "confirm": "yes" } 后再执行初始化' }
    }

    const step = Math.max(0, Number(event.step) || 0)
    const r = await runStep(step)

    const createdN = r.created.length
    const existedN = r.existed.length
    const seededN = Object.keys(r.seeded).length

    return {
      ok: r.failed.length === 0,
      data: r,
      msg: r.failed.length
        ? `第 ${step + 1} 批：${r.failed.length} 个集合创建失败（${r.failed[0].name}：${r.failed[0].err}）`
        : `第 ${step + 1} 批完成（新建 ${createdN} / 已存在 ${existedN}${seededN ? '，写入 ' + seededN + ' 个集合数据' : ''}）`,
      tip: r.next === null ? '全部集合已处理完' : '继续调用时 step=' + r.next
    }
  } catch (err) {
    console.error('[initDB] error', err)
    return {
      ok: false,
      msg:
        errCode(err) === -502005
          ? '集合不存在，需要先创建：请先完成数据库初始化（initDB），或按 docs/数据库权限与导入.md 手动建'
          : '初始化失败：' + errMsg(err).slice(0, 120)
    }
  }
}
