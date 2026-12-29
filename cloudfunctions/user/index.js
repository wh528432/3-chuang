// cloudfunctions/user/index.js
// 用户域：静默登录 / 会员等级 / 成长值 / 签到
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
const USERS = 'users'
const VIP_CARDS = 'vip_cards'
const USER_COUPONS = 'user_coupons'
const TZ = 8 * 3600 * 1000
const DAY = 86400000
const pad2 = (n) => (n < 10 ? '0' + n : '' + n)

// 会员等级与权益（策划书 表 3-1）
const LEVELS = [
  { key: 'normal', name: '普通会员', min: 0, discount: 1, rights: ['消费 1 元 = 1 积分', '新品优先尝鲜', '生日月双倍积分'] },
  { key: 'silver', name: '银卡会员', min: 500, discount: 0.95, rights: ['正价 9.5 折', '生日茶礼', '茶园体验券 ×1/年'] },
  { key: 'gold', name: '金卡会员', min: 2000, discount: 0.9, rights: ['正价 9 折', '专属客服', '体验券 ×2/年'] },
  // 核心会员是邀请制，没有自动升级门槛（之前用 9999999 当占位，会把假数字漏到界面上）
  { key: 'core', name: '核心会员', min: null, invite: true, discount: 0.9, rights: ['专属拼配与包装', '24 小时客服', '年度私享会'] }
]

function resolveLevel(totalSpent) {
  // 只按「有自动门槛」的等级算升级，
  // 邀请制等级（核心会员）不参与计算，避免把占位数字当成真实差额
  const auto = LEVELS.filter((l) => typeof l.min === 'number')
  let cur = auto[0]
  for (const lv of auto) {
    if (totalSpent >= lv.min) cur = lv
  }
  const idx = auto.findIndex((l) => l.key === cur.key)
  const next = auto[idx + 1] || null
  const invite = LEVELS.filter((l) => l.invite && l.min === null)[0] || null

  const percent = next
    ? Math.max(0, Math.min(100, Math.round(((totalSpent - cur.min) / (next.min - cur.min)) * 100)))
    : 100

  let hint = '已达成最高等级'
  if (next) {
    hint = `再消费 ¥${Math.max(0, next.min - totalSpent)} 升${next.name}，享正价 ${next.discount * 10} 折`
  } else if (invite) {
    hint = `${invite.name}为邀请制，由门店邀约开通`
  }

  return {
    levelKey: cur.key,
    levelName: cur.name,
    discount: cur.discount,
    rights: cur.rights,
    nextLevelName: next ? next.name : '',
    gap: next ? Math.max(0, next.min - totalSpent) : 0,
    percent,
    hint
  }
}

// 生日当天登录补发生日券（定时触发器万一没跑，打开小程序也能领到）
async function issueBirthdayIfNeeded(openid, now) {
  try {
    const d = new Date(now + TZ)
    const year = d.getUTCFullYear()
    const md = pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
    const cr = await db.collection(VIP_CARDS).where({ openid }).limit(20).get()
    const card = (cr.data || []).filter((c) => c.birthdayMd === md && Number(c.endAt) >= now)[0]
    if (!card) return false
    const dup = await db
      .collection(USER_COUPONS)
      .where({ openid, source: 'birthday', birthdayYear: year })
      .limit(1)
      .get()
    if (dup.data && dup.data.length) return false
    await db.collection(USER_COUPONS).add({
      data: {
        openid,
        couponId: 'birthday-' + year,
        name: '生日礼券 · 100 元代金券',
        type: 'amount',
        value: 100,
        minSpend: 0,
        scope: 'mall',
        status: 'unused',
        source: 'birthday',
        birthdayYear: year,
        startAt: now,
        endAt: now + 30 * DAY,
        createdAt: now,
        updatedAt: now
      }
    })
    return true
  } catch (e) {
    return false
  }
}

async function getOrCreateUser(openid) {
  const res = await db.collection(USERS).where({ openid }).limit(1).get()
  if (res.data && res.data.length) return res.data[0]

  const now = Date.now()
  const doc = {
    openid,
    nickName: '',
    avatarUrl: '',
    phone: '',
    totalSpent: 0,
    points: 0,
    growth: 0,
    levelKey: 'normal',
    inviteBy: '',
    signInDate: '',
    signInStreak: 0,
    createdAt: now,
    updatedAt: now
  }
  const add = await db.collection(USERS).add({ data: doc })
  return Object.assign({ _id: add._id }, doc)
}

// 老用户没存手机号时，从订单 / 地址簿 / B端合作 / 预约里自动补全
async function phoneFromRecords(openid) {
  const ok = (p) => /^1[3-9]\d{9}$/.test(String(p || ''))
  const pick = async (fn) => {
    try {
      const p = await fn()
      return ok(p) ? String(p) : ''
    } catch (e) {
      return ''
    }
  }
  const [a, b, c, d] = await Promise.all([
    pick(async () => {
      const r = await db.collection('orders').where({ openid }).orderBy('createdAt', 'desc').limit(1).get()
      const o = (r.data || [])[0]
      return o && o.address ? o.address.phone : ''
    }),
    pick(async () => {
      const r = await db.collection('addresses').where({ openid }).limit(1).get()
      return ((r.data || [])[0] || {}).phone || ''
    }),
    pick(async () => {
      const r = await db.collection('b2b_inquiries').where({ openid }).limit(1).get()
      return ((r.data || [])[0] || {}).phone || ''
    }),
    pick(async () => {
      const r = await db.collection('bookings').where({ openid }).limit(1).get()
      const b = (r.data || [])[0] || {}
      return b.contact ? b.contact.phone : ''
    })
  ])
  return a || b || c || d || ''
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
  const action = event.action || 'login'

  try {
    if (action === 'login') {
      const user = await getOrCreateUser(OPENID)
      const lv = resolveLevel(user.totalSpent || 0)

      // 等级变更时回写
      if (lv.levelKey !== user.levelKey) {
        await db.collection(USERS).doc(user._id).update({
          data: { levelKey: lv.levelKey, updatedAt: Date.now() }
        })
      }

      // 手机号：老用户从订单 / 地址 / B端合作 / 预约里自动补全
      let phone = String(user.phone || '')
      if (!phone) {
        phone = await phoneFromRecords(OPENID)
        if (phone) {
          try {
            await db.collection(USERS).doc(user._id).update({ data: { phone, updatedAt: Date.now() } })
          } catch (e) {
            // 忽略
          }
        }
      }

      // 生日券兜底（与定时任务去重，不会重复发）
      try {
        await issueBirthdayIfNeeded(OPENID, Date.now())
      } catch (e) {
        // 不影响登录
      }

      return {
        ok: true,
        data: {
          token: '',
          user: {
            openid: OPENID,
            nickName: user.nickName,
            avatarUrl: user.avatarUrl,
            phone,
            points: user.points,
            totalSpent: user.totalSpent
          },
          member: {
            levelKey: lv.levelKey,
            levelName: lv.levelName,
            discount: lv.discount,
            rights: lv.rights,
            points: user.points,
            growth: Math.round(user.totalSpent),
            percent: lv.percent,
            gap: lv.gap,
            hint: lv.hint
          }
        }
      }
    }

    // 头像内联存储：云存储未开通（STORAGE_BUCKET_NOT_FOUND）时的最后一条路。
    // 客户端先把头像压到 96px、转 base64 传上来，这里直接存成 data URI，
    // 不经过云存储也能在所有页面正常显示。
    if (action === 'saveAvatarInline') {
      const b64 = String(event.base64 || '')
      if (!b64) return { ok: false, msg: '缺少图片数据' }
      if (b64.length > 600 * 1024) return { ok: false, msg: '图片过大，请换一张或稍后开启云存储' }
      const user = await getOrCreateUser(OPENID)
      const dataUri = 'data:image/jpeg;base64,' + b64
      await db.collection(USERS).doc(user._id).update({
        data: { avatarUrl: dataUri, avatarInline: true, updatedAt: Date.now() }
      })
      return { ok: true, data: { avatarUrl: dataUri, inline: true } }
    }

    // 头像兜底上传：客户端 wx.cloud.uploadFile 失败时，把 base64 传上来由云函数写云存储
    // （开发者工具 / 部分安卓机上 chooseAvatar 的临时路径无法直接 uploadFile，走这条路一定能成）
    if (action === 'saveAvatar') {
      const b64 = String(event.base64 || '')
      if (!b64) return { ok: false, msg: '缺少图片数据' }
      if (b64.length > 3 * 1024 * 1024) return { ok: false, msg: '图片太大，请换一张' }
      const user = await getOrCreateUser(OPENID)
      let buf
      try {
        buf = Buffer.from(b64, 'base64')
      } catch (e) {
        return { ok: false, msg: '图片数据解析失败' }
      }
      const ext = /png/i.test(event.ext || '') ? 'png' : 'jpg'
      let up
      try {
        up = await cloud.uploadFile({
          cloudPath: `avatars/${OPENID}-${Date.now()}.${ext}`,
          fileContent: buf
        })
      } catch (e) {
        return { ok: false, msg: '云存储写入失败：' + ((e && e.message) || '') }
      }
      const fileID = up && up.fileID
      if (!fileID) return { ok: false, msg: '云存储未返回 fileID' }
      await db.collection(USERS).doc(user._id).update({
        data: { avatarUrl: fileID, updatedAt: Date.now() }
      })
      return { ok: true, data: { avatarUrl: fileID } }
    }

    if (action === 'profile') {
      const user = await getOrCreateUser(OPENID)
      const data = {}
      if (event.nickName) data.nickName = String(event.nickName).slice(0, 24)
      if (event.avatarUrl) data.avatarUrl = String(event.avatarUrl)
      if (event.phone) data.phone = String(event.phone).slice(0, 20)
      data.updatedAt = Date.now()
      await db.collection(USERS).doc(user._id).update({ data })
      return { ok: true, data: true }
    }

    if (action === 'bindPhone') {
      const user = await getOrCreateUser(OPENID)
      let phone = ''
      if (event.code) {
        try {
          const res = await cloud.openapi.phonenumber.getPhoneNumber({ code: String(event.code) })
          phone = String((res && res.phoneInfo && res.phoneInfo.phoneNumber) || '')
        } catch (e) {
          return { ok: false, msg: '微信手机号授权失败，请手动填写手机号' }
        }
      } else {
        phone = String(event.phone || '').trim()
      }
      if (!/^1[3-9]\d{9}$/.test(phone)) return { ok: false, msg: '手机号格式不正确' }
      await db.collection(USERS).doc(user._id).update({ data: { phone, updatedAt: Date.now() } })
      return { ok: true, data: { phone } }
    }

    if (action === 'signin') {
      const user = await getOrCreateUser(OPENID)
      const today = new Date().toISOString().slice(0, 10)
      if (user.signInDate === today) {
        return { ok: false, msg: '今天已经签过了' }
      }
      const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
      const streak = user.signInDate === yesterday ? (user.signInStreak || 0) + 1 : 1
      const today2 = Number(today.replace(/-/g, ''))
      const gift = Number(String(today2).slice(-2)) % 7 === 0 ? 20 : 10

      await db.collection(USERS).doc(user._id).update({
        data: {
          signInDate: today,
          signInStreak: streak,
          points: _.inc(gift),
          updatedAt: Date.now()
        }
      })
      return { ok: true, data: { gift, streak, points: (user.points || 0) + gift } }
    }

    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[user] error', err)
    if (isNoCollection(err)) return { ok: false, msg: NO_DB_TIP }
    return { ok: false, msg: '服务异常，请稍后重试' }
  }
}
