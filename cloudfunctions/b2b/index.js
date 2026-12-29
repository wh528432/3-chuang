// cloudfunctions/b2b/index.js
// B 端合作：定制茶底询价、样品申请、检测报告
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const INQUIRIES = 'b2b_inquiries'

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
      return { ok: true, data: { list: res.data || [] } }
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
