// cloudfunctions/b2b/index.js
// B 端合作：定制茶底询价、样品申请、检测报告
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const INQUIRIES = 'b2b_inquiries'
const PRODUCTS = 'products'
const ORDERS = 'orders'

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

function genNo(prefix) {
  const d = new Date()
  const s = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `${prefix}${s}${Math.floor(1000 + Math.random() * 9000)}`
}

function checkPhone(p) {
  return /^1[3-9]\d{9}$/.test(String(p || ''))
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'submit'

  try {
    if (action === 'submit') {
      const company = String(event.company || '').trim().slice(0, 60)
      const contact = String(event.contact || '').trim().slice(0, 20)
      const phone = String(event.phone || '').trim()
      const demand = String(event.demand || '').trim().slice(0, 500)
      const qty = String(event.qty || '').trim().slice(0, 30)
      const coopType = String(event.coopType || '').trim().slice(0, 20)
      const city = String(event.city || '').trim().slice(0, 30)
      const type = event.type === 'sample' ? 'sample' : 'inquiry'

      if (!contact) return { ok: false, msg: '请填写联系人' }
      if (!checkPhone(phone)) return { ok: false, msg: '手机号格式不正确' }
      if (type === 'inquiry' && !demand) return { ok: false, msg: '请简单描述你的需求' }

      const now = Date.now()
      const doc = {
        inquiryNo: genNo(type === 'sample' ? 'S' : 'B'),
        type,
        openid: OPENID || '',
        company,
        contact,
        phone,
        city,
        coopType,
        demand,
        qty,
        status: 'NEW',
        createdAt: now,
        updatedAt: now
      }

      try {
        const add = await db.collection(INQUIRIES).add({ data: doc })
        return {
          ok: true,
          data: {
            _id: add._id,
            inquiryNo: doc.inquiryNo,
            tip: '招商专员将在 1-3 个工作日内与您联系'
          }
        }
      } catch (e) {
        return { ok: false, msg: '提交失败，请先创建 b2b_inquiries 集合' }
      }
    }

    if (action === 'listMine') {
      if (!OPENID) return { ok: false, msg: '未登录' }
      const res = await db
        .collection(INQUIRIES)
        .where({ openid: OPENID })
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get()
      const rows = res.data || []
      // 带上账单（普通订单）的状态，客户端据此显示「去付款 / 已付款 / 可重新报价」
      const orderIds = []
      rows.forEach((q) => {
        if (q.orderId && orderIds.indexOf(q.orderId) < 0) orderIds.push(q.orderId)
      })
      const omap = {}
      if (orderIds.length) {
        try {
          const ores = await db
            .collection(ORDERS)
            .where({ _id: _.in(orderIds) })
            .limit(20)
            .get()
          ;(ores.data || []).forEach((o) => {
            omap[o._id] = o
          })
        } catch (e) {
          // 订单集合异常不影响看提交记录
        }
      }
      const list = rows.map((q) => {
        const o = q.orderId ? omap[q.orderId] : null
        return Object.assign({}, q, {
          order: o
            ? {
                orderNo: o.orderNo || '',
                status: o.status || '',
                payAmount: round2(o.payAmount),
                payRequested: !!(o.payRequestedAt || o.claimedPaid),
                orderType: o.orderType || ''
              }
            : null
        })
      })
      return { ok: true, data: { list } }
    }

    // 客户提交报价：选定商品 + 数量 + 期望单价（客服跟进后才能提交）
    if (action === 'submitQuote') {
      if (!OPENID) return { ok: false, msg: '未登录' }
      const id = String(event.inquiryId || event.id || '').trim()
      if (!id) return { ok: false, msg: '缺少提交记录' }
      let q = null
      try {
        const r = await db.collection(INQUIRIES).doc(id).get()
        q = r && r.data
      } catch (e) {
        q = null
      }
      if (!q) return { ok: false, msg: '提交记录不存在' }
      if (q.openid !== OPENID) return { ok: false, msg: '只能为自己的申请提交报价' }
      if (q.status !== 'FOLLOWED') return { ok: false, msg: '客服跟进后才能提交报价' }

      // 已有未结束的账单：不能重复报价，直接去付款
      if (q.orderId) {
        let od = null
        try {
          const or = await db.collection(ORDERS).doc(q.orderId).get()
          od = or && or.data
        } catch (e) {
          od = null
        }
        if (od && ['PENDING', 'PAID', 'SHIPPED', 'DONE', 'REFUNDING', 'REFUNDED'].indexOf(od.status) >= 0) {
          return { ok: false, msg: '报价已确认并生成账单，请直接付款' }
        }
      }

      const productId = String(event.productId || '').trim()
      const qty = Math.floor(Number(event.qty) || 0)
      const unitPrice = round2(event.price)
      if (!productId) return { ok: false, msg: '请选择商品' }
      if (qty < 1 || qty > 9999) return { ok: false, msg: '请填写正确的数量' }
      if (!(unitPrice > 0)) return { ok: false, msg: '请填写报价单价' }
      if (unitPrice > 1000000) return { ok: false, msg: '报价单价过大' }

      let p = null
      try {
        const pr = await db.collection(PRODUCTS).doc(productId).get()
        p = pr && pr.data
      } catch (e) {
        p = null
      }
      if (!p) return { ok: false, msg: '商品不存在' }
      if (p.onSale === false) return { ok: false, msg: '商品已下架' }
      const specs = Array.isArray(p.specs) ? p.specs : []
      const spec = specs.filter((s) => s.name === String(event.specName || ''))[0] || specs[0] || null
      const specName = (spec && spec.name) || '默认规格'
      const listPrice = round2(spec && spec.price != null ? spec.price : p.price)

      const now = Date.now()
      const quote = {
        productId: p._id,
        name: p.name || '',
        image: p.image || '',
        specName,
        unit: p.unit || '',
        qty,
        unitPrice,
        amount: round2(unitPrice * qty),
        listPrice,
        note: String(event.note || '').trim().slice(0, 200),
        by: 'user',
        at: now,
        updatedAt: now
      }
      await db
        .collection(INQUIRIES)
        .doc(id)
        .update({ data: { quote, quoteStatus: 'pending', updatedAt: now } })
      return { ok: true, data: { _id: id, quote } }
    }

    if (action === 'reports') {
      // 检测报告只能来自真实录入（集合 reports，管理端上传后写入，fileID 存云存储）。
      // 没有录入就返回空数组，前台显示「暂无公开报告」，绝不编造报告号。
      try {
        const res = await db
          .collection('reports')
          .where({ public: true })
          .orderBy('date', 'desc')
          .limit(20)
          .get()
        const list = (res.data || []).map((r) => ({
          no: r.no,
          name: r.name,
          date: r.date,
          items: r.items || '',
          fileId: r.fileId || ''
        }))
        return { ok: true, data: { list } }
      } catch (e) {
        return { ok: true, data: { list: [] } }
      }
    }

    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[b2b] error', err)
    return { ok: false, msg: '服务异常，请稍后重试' }
  }
}
