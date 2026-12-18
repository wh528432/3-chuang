// cloudfunctions/product/index.js
// 商品域：首页聚合 / 列表 / 详情
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()

// 集合未创建时给一句能照做的提示，而不是「服务异常」
function isNoCollection(err) {
  const code = err && (err.errCode || err.code)
  const msg = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || /collection.*not exist|Db or Table not exist/i.test(msg)
}
const NO_DB_TIP = '数据库集合尚未创建：请打开「我的 → 连接诊断」点「一键初始化」'

const _ = db.command
const PRODUCTS = 'products'
const CONFIGS = 'configs'

// 数据库主键是 _id，前端按 id 用；统一补一层映射，避免 id 为 undefined
function shape(p) {
  return Object.assign({}, p, { id: p._id })
}

async function getConfig(id) {
  try {
    const res = await db.collection(CONFIGS).doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

exports.main = async (event) => {
  const action = event.action || 'home'

  try {
    if (action === 'config') {
      // 运营配置（客服微信 / 电话 / 邮箱…），未配置返回空对象，前端据此隐藏展示
      const key = String(event.key || 'kefu')
      const cfg = await getConfig(key)
      return { ok: true, data: cfg || {} }
    }

    if (action === 'home') {
      // 一次聚合 4 个区块，控制单次请求耗时
      const [cfg, list] = await Promise.all([
        getConfig('home'),
        db.collection(PRODUCTS).where({ onSale: true }).orderBy('sort', 'asc').limit(8).get()
      ])
      const products = (list.data || []).map(shape)
      const hotIds = ['p-lemon', 'p-lengpao', 'p-rose', 'p-midautumn']
      const hotProducts = hotIds
        .map((id) => products.find((p) => p._id === id))
        .filter(Boolean)

      return {
        ok: true,
        data: {
          banner: cfg && cfg.banner,
          figures: cfg && cfg.figures,
          hotProducts: hotProducts.length ? hotProducts : products.slice(0, 4)
        }
      }
    }

    if (action === 'list') {
      const { category = 'all', keyword = '', page = 1, size = 20 } = event
      const where = { onSale: true }
      if (category !== 'all') where.category = category
      if (keyword) where.name = db.RegExp({ regexp: String(keyword).slice(0, 20), options: 'i' })

      const res = await db
        .collection(PRODUCTS)
        .where(where)
        .orderBy('sort', 'asc')
        .skip((page - 1) * size)
        .limit(Math.min(size, 50))
        .get()

      return { ok: true, data: { list: (res.data || []).map(shape), page } }
    }

    if (action === 'detail') {
      const id = String(event.id || '')
      if (!id || id === 'undefined' || id === 'null') {
        return { ok: false, msg: '缺少商品 ID' }
      }
      let doc = null
      try {
        const res = await db.collection(PRODUCTS).doc(id).get()
        doc = res && res.data
      } catch (e) {
        // 文档不存在 ≠ 集合不存在，如实说商品没了
        return { ok: false, msg: '这个商品不存在或已下架' }
      }
      if (!doc) return { ok: false, msg: '这个商品不存在或已下架' }
      return { ok: true, data: shape(doc) }
    }

    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[product] error', err)
    if (isNoCollection(err)) return { ok: false, msg: NO_DB_TIP }
    return { ok: false, msg: '商品服务异常' }
  }
}
