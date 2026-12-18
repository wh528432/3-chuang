// cloudfunctions/service/index.js
// 售后客服：关键词规则机器人 + 人工工单
//
// 约定：
//   - 机器人只回「知识库里有的话术」，不编造订单状态
//   - 涉及具体订单（退款到哪一步、物流单号）时才去查真实订单，查不到就说查不到
//   - 转人工 = 建工单，管理员在后台回复，用户在小程序里看
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const ORDERS = 'orders'
const BOOKINGS = 'bookings'
const TICKETS = 'tickets'
const TICKET_MSGS = 'ticket_msgs'

const ok = (data) => ({ ok: true, data })
const fail = (msg) => ({ ok: false, msg })

/** 知识库：关键词 → 话术。改这里就能改机器人回答，不用动前端 */
const FAQ = [
  {
    key: 'refund',
    q: '怎么申请退款',
    words: ['退款', '退钱', '退货', '售后', '不想要'],
    a: '在「我的 → 我的订单」打开这一单，点「申请售后」填写原因即可。已发货的订单需要先确认收货再申请。提交后我们会在 1 个工作日内处理。'
  },
  {
    key: 'ship',
    q: '什么时候发货',
    words: ['发货', '几天', '什么时候发', '寄出'],
    a: '客服确认收款后 48 小时内从英德茶厂发出，默认顺丰或中通。发货后订单详情里会出现物流单号。'
  },
  {
    key: 'logistics',
    q: '物流到哪了',
    words: ['物流', '快递', '单号', '到哪'],
    a: '物流单号在「订单详情」里，点单号可以复制去快递官网查。如果显示已签收但你没收到，请转人工，我们帮你去问快递。'
  },
  {
    key: 'pay',
    q: '怎么付款',
    words: ['付款', '支付', '转账', '怎么付'],
    a: '个人主体小程序无法开通在线支付，下单后在付款页选择「线下转账」，按页面显示的客服微信转账，转账后点「我已转账，通知客服」，客服确认收款后进入发货流程。'
  },
  {
    key: 'booking',
    q: '预约怎么取消',
    words: ['预约', '取消预约', '改期', '核销'],
    a: '出行日前一天 18:00 前可在「我的预约」自助取消，余量会自动释放；当天取消请联系我们人工处理。到园后出示核销码给工作人员即可入园。'
  },
  {
    key: 'adopt',
    q: '认养怎么生效',
    words: ['认养', '茶树', '我的树'],
    a: '认养提交后先生成账单，付款并等客服确认收款，认养才会正式生效，之后认养页会显示「已认养」并可以查看认养编号。'
  },
  {
    key: 'invoice',
    q: '能开发票吗',
    words: ['发票', '开票', '报销'],
    a: '可以开电子普票。请在工单里提供订单号、抬头和税号，财务会在 3 个工作日内发到你留的邮箱。'
  },
  {
    key: 'keep',
    q: '茶叶怎么保存',
    words: ['保存', '存放', '保质期', '受潮'],
    a: '英红九号建议密封、避光、防潮存放，开封后 3 个月内喝完风味最好。散茶可放陶罐，长期存放可冷藏但需密封防串味。'
  }
]

const GREETING =
  '你好，我是积庆新茶的售后助手。可以点下面的常见问题，也可以直接输入关键词。需要真人处理时，随时点「转人工」。'

// 集合不存在时自动建，避免第一次建工单直接失败
async function ensureColl(name) {
  try {
    await db.createCollection(name)
  } catch (e) {
    // 已存在会报错，忽略
  }
}

function nowMs() {
  return Date.now()
}

function toStr(v, max) {
  return String(v == null ? '' : v)
    .trim()
    .slice(0, max || 500)
}

function makeTicketNo() {
  const t = new Date(nowMs() + 8 * 3600 * 1000)
  const p2 = (n) => (n < 10 ? '0' + n : '' + n)
  const day = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`
  return 'TK' + day + String(Math.floor(Math.random() * 900000) + 100000)
}

/** 关键词命中：按词长优先，避免「退款」被「款」抢走 */
function matchFaq(text) {
  const s = String(text || '').toLowerCase()
  if (!s) return null
  let best = null
  let bestLen = 0
  for (const item of FAQ) {
    for (const w of item.words) {
      if (s.indexOf(w) >= 0 && w.length > bestLen) {
        best = item
        bestLen = w.length
      }
    }
  }
  return best
}

/** 机器人回答：知识库优先，其次看是不是在问自己某张订单 */
async function ask(openid, event) {
  const text = toStr(event.text, 200)
  if (!text) return fail('说点什么吧')

  const hit = matchFaq(text)
  if (hit) {
    return ok({
      reply: hit.a,
      source: 'faq',
      key: hit.key,
      suggestHuman: hit.key === 'refund' || hit.key === 'logistics'
    })
  }

  // 问订单细节：查真实订单，查到才答，查不到就说查不到
  if (/订单|单号|发货|到货/.test(text)) {
    const orderNo = (text.match(/JQ\d{8,}/) || [])[0]
    if (orderNo) {
      try {
        const res = await db.collection(ORDERS).where({ openid, orderNo }).limit(1).get()
        const order = (res.data || [])[0]
        if (order) {
          const st = order.status
          const map = {
            PENDING: '待付款（还没确认收款）',
            PAID: '待发货（已收款）',
            SHIPPED: '已发货，等待收货',
            DONE: '已完成',
            REFUNDING: '售后处理中',
            REFUNDED: '已退款'
          }
          return ok({
            reply: `订单 ${orderNo} 当前状态：${map[st] || st}。如需进一步处理，点「转人工」建个工单，我们会跟进。`,
            source: 'order'
          })
        }
      } catch (e) {
        // 落到默认回复
      }
    }
  }

  return ok({
    reply:
      '这个问题我暂时答不上来，怕说错耽误你时间。点下面的「转人工」建个工单，我看到会尽快回复；也可以直接描述得更具体一点，比如「订单 JQ2026... 什么时候发货」。',
    source: 'fallback',
    suggestHuman: true
  })
}

async function createTicket(openid, event) {
  const subject = toStr(event.subject, 60) || '售后咨询'
  const first = toStr(event.text, 500)
  const orderNo = toStr(event.orderNo, 40)

  await ensureColl(TICKETS)
  await ensureColl(TICKET_MSGS)

  const now = nowMs()
  let ticketNo = makeTicketNo()
  for (let i = 0; i < 3; i++) {
    const dup = await db.collection(TICKETS).where({ ticketNo }).limit(1).get()
    if (!(dup.data || []).length) break
    ticketNo = makeTicketNo()
  }

  const add = await db.collection(TICKETS).add({
    data: {
      openid,
      ticketNo,
      subject,
      orderNo,
      status: 'open',
      lastText: first || subject,
      unreadForAdmin: 1,
      unreadForUser: 0,
      createdAt: now,
      updatedAt: now
    }
  })

  if (first) {
    await db.collection(TICKET_MSGS).add({
      data: { openid, ticketId: add._id, role: 'user', text: first, createdAt: now }
    })
  }

  return ok({ id: add._id, ticketNo })
}

async function myTickets(openid) {
  const res = await db
    .collection(TICKETS)
    .where({ openid })
    .orderBy('updatedAt', 'desc')
    .limit(20)
    .get()
  const list = (res.data || []).map((t) => ({
    id: t._id,
    ticketNo: t.ticketNo,
    subject: t.subject,
    orderNo: t.orderNo || '',
    status: t.status,
    statusText: t.status === 'open' ? '处理中' : t.status === 'replied' ? '已回复' : '已关闭',
    lastText: t.lastText || '',
    unread: Number(t.unreadForUser) || 0,
    updatedAt: t.updatedAt || 0
  }))
  return ok({ list })
}

async function ticketDetail(openid, event) {
  const id = toStr(event.id, 40)
  if (!id) return fail('缺少工单 ID')
  let t = null
  try {
    const res = await db.collection(TICKETS).doc(id).get()
    t = res && res.data
  } catch (e) {
    t = null
  }
  if (!t || t.openid !== openid) return fail('工单不存在')

  const msgs = await db
    .collection(TICKET_MSGS)
    .where({ ticketId: id })
    .orderBy('createdAt', 'asc')
    .limit(100)
    .get()

  // 打开即已读
  if (Number(t.unreadForUser) > 0) {
    try {
      await db.collection(TICKETS).doc(id).update({ data: { unreadForUser: 0 } })
    } catch (e) {
      // 忽略
    }
  }

  return ok({
    ticket: {
      id: t._id,
      ticketNo: t.ticketNo,
      subject: t.subject,
      orderNo: t.orderNo || '',
      status: t.status,
      statusText: t.status === 'open' ? '处理中' : t.status === 'replied' ? '已回复' : '已关闭'
    },
    messages: (msgs.data || []).map((m) => ({
      id: m._id,
      role: m.role,
      text: m.text,
      createdAt: m.createdAt || 0
    }))
  })
}

async function sendMessage(openid, event) {
  const id = toStr(event.id, 40)
  const text = toStr(event.text, 500)
  if (!id || !text) return fail('请输入内容')

  let t = null
  try {
    const res = await db.collection(TICKETS).doc(id).get()
    t = res && res.data
  } catch (e) {
    t = null
  }
  if (!t || t.openid !== openid) return fail('工单不存在')
  if (t.status === 'closed') return fail('这个工单已关闭，可以新建一个')

  const now = nowMs()
  await db.collection(TICKET_MSGS).add({
    data: { openid, ticketId: id, role: 'user', text, createdAt: now }
  })
  await db
    .collection(TICKETS)
    .doc(id)
    .update({
      data: {
        status: 'open',
        lastText: text,
        unreadForAdmin: _.inc(1),
        updatedAt: now
      }
    })
  return ok({ id })
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext()
  const OPENID = wxContext.OPENID
  const action = String(event.action || '')

  try {
    if (action === 'faq') {
      return ok({
        greeting: GREETING,
        questions: FAQ.map((f) => ({ key: f.key, q: f.q }))
      })
    }
    if (action === 'ask') return await ask(OPENID, event)

    if (!OPENID) return fail('请先登录')
    if (action === 'createTicket') return await createTicket(OPENID, event)
    if (action === 'myTickets') return await myTickets(OPENID)
    if (action === 'ticketDetail') return await ticketDetail(OPENID, event)
    if (action === 'sendMessage') return await sendMessage(OPENID, event)

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[service] error', action, err)
    return fail('服务异常：' + String((err && err.message) || '').slice(0, 100))
  }
}