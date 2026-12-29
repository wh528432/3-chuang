// cloudfunctions/trace/index.js
// 一物一码溯源：码查询、批次、扫码计数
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
const TRACES = 'traces'
const BATCHES = 'batches'
const PRODUCT_CODES = 'product_codes'

function shape(t) {
  return {
    code: t.code,
    productName: t.productName || '',
    batch: t.batch || '',
    pickDate: t.pickDate || '',
    plot: t.plot || '',
    checkResult: t.checkResult || '',
    scanCount: (t.scanCount || 0) + 1,
    timeline: t.timeline || [],
    origin: t.origin || {},
    checks: t.checks || [],
    reportNo: t.reportNo || ''
  }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'get'

  try {
    if (action === 'get') {
      const code = String(event.code || '').trim().toUpperCase()
      if (!code) return { ok: false, msg: '请输入或扫描溯源码' }

      let doc = null
      try {
        const res = await db.collection(TRACES).where({ code }).limit(1).get()
        doc = (res.data || [])[0] || null
      } catch (e) {
        return { ok: false, msg: '溯源集合未初始化，请先执行 initDB' }
      }

      if (!doc) {
        // 库存商品唯一码（product_codes）：每个包装一个码
        try {
          const pc = await db.collection(PRODUCT_CODES).where({ code }).limit(1).get()
          const item = (pc.data || [])[0]
          if (item) {
            try {
              await db.collection(PRODUCT_CODES).doc(item._id).update({
                data: { scanCount: _.inc(1), lastScanAt: Date.now(), lastScanBy: OPENID || '', updatedAt: Date.now() }
              })
            } catch (e) {
              console.warn('[trace] 商品码扫码计数失败', e.message)
            }
            return { ok: true, data: shape(Object.assign({}, item, { checkResult: '' })) }
          }
        } catch (e) {
          // 集合未建或查询失败都按查不到处理
        }
        return { ok: false, msg: '没有查到这枚溯源码，请核对包装上的编号' }
      }

      // 记录扫码：次数 + 首扫时间 + 最近扫码人
      try {
        await db.collection(TRACES).doc(doc._id).update({
          data: {
            scanCount: _.inc(1),
            lastScanAt: Date.now(),
            lastScanBy: OPENID || ''
          }
        })
      } catch (e) {
        console.warn('[trace] 扫码计数失败', e.message)
      }

      return { ok: true, data: shape(doc) }
    }

    if (action === 'batch') {
      const batchNo = String(event.batch || '').trim()
      if (!batchNo) return { ok: false, msg: '缺少批次号' }
      const res = await db.collection(BATCHES).where({ batchNo }).limit(1).get()
      const doc = (res.data || [])[0]
      if (!doc) return { ok: false, msg: '批次不存在' }
      return { ok: true, data: doc }
    }

    if (action === 'listMine') {
      if (!OPENID) return { ok: false, msg: '未登录' }
      const res = await db.collection(TRACES).where({ lastScanBy: OPENID }).orderBy('lastScanAt', 'desc').limit(20).get()
      const list = (res.data || []).map((t) => ({
        code: t.code,
        productName: t.productName,
        pickDate: t.pickDate,
        checkResult: t.checkResult
      }))
      return { ok: true, data: { list } }
    }

    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[trace] error', err)
    if (isNoCollection(err)) return { ok: false, msg: NO_DB_TIP }
    return { ok: false, msg: '溯源服务异常，请稍后重试' }
  }
}