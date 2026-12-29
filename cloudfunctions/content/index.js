// cloudfunctions/content/index.js
// 内容社区：列表 / 详情 / 发帖 / 点赞 / 评论 / 话题 / 删除 / 举报
// 内容安全走 security.msgSecCheck + security.imgSecCheck（见 config.json 权限）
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
const $ = db.command.aggregate

const POSTS = 'posts'
const COMMENTS = 'comments'
const LIKES = 'likes'
const TOPICS = 'topics'
const USERS = 'users'
const POINTS = 'points_log'
const ADMINS = 'admins'
const REPORTS = 'reports'

// 话题榜兜底（控制台还没建 topics 时用它，保证界面不空）
const DEFAULT_TOPICS = [
  '寻找英红九号基因',
  '积庆微醺时刻',
  '冷后浑实验',
  '亲子研学',
  '茶园慢生活',
  '一日游打卡',
  '茶器与茶席',
  '我的第一饼茶',
  '茶点搭配',
  '节气喝茶'
]
const POST_POINTS = 20 // 发布一条动态 +20 积分
const VIOLATION = 87014 // 微信内容安全：违规
const MAX_TEXT = 500
const MAX_COMMENT = 300
const MAX_IMAGES = 9

/** 话题名统一去掉前导 #，存库与查询都用纯名字 */
function stripHash(name) {
  return String(name || '')
    .replace(/^#+/, '')
    .trim()
    .slice(0, 30)
}

/** 作者信息：优先实时 users，其次发帖时快照，最后兜底「茶友」 */
async function getUserBrief(openid) {
  try {
    const res = await db.collection(USERS).where({ openid }).limit(1).get()
    const u = res.data && res.data[0]
    if (u) return { nickName: u.nickName || '茶友', avatarUrl: u.avatarUrl || '' }
  } catch (e) {
    // users 集合未初始化：不影响发帖
  }
  return { nickName: '茶友', avatarUrl: '' }
}

/** 批量补作者昵称/头像，避免列表里出现空作者 */
async function attachAuthors(rows) {
  const list = rows || []
  if (!list.length) return list
  const uniq = Array.from(new Set(list.map((p) => p.openid).filter(Boolean)))
  let users = []
  if (uniq.length) {
    try {
      const res = await db.collection(USERS).where({ openid: _.in(uniq) }).limit(100).get()
      users = res.data || []
    } catch (e) {
      users = []
    }
  }
  const map = {}
  users.forEach((u) => {
    map[u.openid] = u
  })
  return list.map((p) => {
    const u = map[p.openid] || {}
    const snap = p.author || {}
    return Object.assign({}, p, {
      author: {
        nickName: u.nickName || snap.nickName || '茶友',
        avatarUrl: u.avatarUrl || snap.avatarUrl || ''
      }
    })
  })
}

/** 当前用户对这批帖子的点赞状态 */
async function likedMap(openid, ids) {
  const map = {}
  if (!openid || !ids || !ids.length) return map
  try {
    const res = await db
      .collection(LIKES)
      .where({ openid, postId: _.in(ids.slice(0, 100)) })
      .limit(100)
      .get()
    ;(res.data || []).forEach((d) => {
      map[d.postId] = true
    })
  } catch (e) {
    // likes 集合未初始化：一律视为未赞
  }
  return map
}

/** 输出形状：计数不为负、时间统一毫秒 */
function shapePost(p, liked, openid) {
  const images = Array.isArray(p.images) ? p.images.filter(Boolean) : []
  return {
    id: p._id,
    text: p.text || '',
    images,
    topic: p.topic || '',
    likes: Math.max(0, Number(p.likes) || 0),
    comments: Math.max(0, Number(p.comments) || 0),
    liked: !!liked,
    mine: !!openid && p.openid === openid,
    status: p.status || 'pass',
    createdAt: Number(p.createdAt) || Number(p.updatedAt) || 0,
    author: p.author || { nickName: '茶友', avatarUrl: '' }
  }
}

function shapeComment(c) {
  return {
    id: c._id,
    text: c.text || '',
    createdAt: Number(c.createdAt) || 0,
    author: c.author || { nickName: '茶友', avatarUrl: '' }
  }
}

async function fetchComments(postId, page, size) {
  let rows = []
  try {
    const res = await db
      .collection(COMMENTS)
      .where({ postId, status: 'pass' })
      .orderBy('createdAt', 'desc')
      .skip((page - 1) * size)
      .limit(size)
      .get()
    rows = res.data || []
  } catch (e) {
    rows = []
  }
  const withAuthor = await attachAuthors(rows)
  return { list: withAuthor.map(shapeComment), hasMore: rows.length >= size, page }
}

/** 文本内容安全：pass 通过 / reject 违规 / unavailable 接口不可用 */
async function checkText(content) {
  try {
    const res = await cloud.openapi.security.msgSecCheck({ content: String(content).slice(0, 2500) })
    const code = res && res.errCode
    if (code === 0) return 'pass'
    return code === VIOLATION ? 'reject' : 'unavailable'
  } catch (err) {
    const code = err && (err.errCode !== undefined ? err.errCode : err.errcode)
    console.warn('[content] msgSecCheck 不可用', code, err && (err.errMsg || err.message))
    return code === VIOLATION ? 'reject' : 'unavailable'
  }
}

/** 图片内容安全：逐张下载后送检；非云文件（本地演示图）直接放过 */
async function checkImage(fileID) {
  const id = String(fileID || '')
  if (id.indexOf('cloud://') !== 0) return 'pass'
  try {
    const file = await cloud.downloadFile({ fileID: id })
    const res = await cloud.openapi.security.imgSecCheck({
      media: { contentType: 'image/jpeg', value: file.fileContent }
    })
    const code = res && res.errCode
    if (code === 0) return 'pass'
    return code === VIOLATION ? 'reject' : 'unavailable'
  } catch (err) {
    const code = err && (err.errCode !== undefined ? err.errCode : err.errcode)
    console.warn('[content] imgSecCheck 不可用', code, err && (err.errMsg || err.message))
    return code === VIOLATION ? 'reject' : 'unavailable'
  }
}

/** 发帖成功 +20 积分：写 points_log 并累加 users.points（尽力而为，不阻断发帖） */
async function awardPostPoints(openid, postId) {
  const now = Date.now()
  try {
    await db.collection(POINTS).add({
      data: { openid, type: 'earn', amount: POST_POINTS, reason: '发布茶友动态', refId: postId, createdAt: now }
    })
    const res = await db.collection(USERS).where({ openid }).limit(1).get()
    const u = res.data && res.data[0]
    if (u) {
      await db.collection(USERS).doc(u._id).update({ data: { points: _.inc(POST_POINTS), updatedAt: now } })
    }
  } catch (e) {
    console.warn('[content] 积分流水写入失败', e && (e.errCode || e.message))
  }
}

/** 话题热度增减，count 不小于 0 */
async function bumpTopic(name, step) {
  const topic = stripHash(name)
  if (!topic) return
  const now = Date.now()
  const delta = step || 1
  try {
    const res = await db.collection(TOPICS).where({ name: topic }).limit(1).get()
    const hit = res.data && res.data[0]
    if (hit) {
      if (delta < 0) {
        await db.collection(TOPICS).where({ _id: hit._id, count: _.gt(0) }).update({ data: { count: _.inc(delta), updatedAt: now } })
      } else {
        await db.collection(TOPICS).doc(hit._id).update({ data: { count: _.inc(delta), updatedAt: now } })
      }
    } else if (delta > 0) {
      await db.collection(TOPICS).add({ data: { name: topic, count: 1, hot: false, createdAt: now, updatedAt: now } })
    }
  } catch (e) {
    // topics 集合未初始化：从帖子聚合兜底，这里忽略
  }
}

async function isAdmin(openid) {
  try {
    const res = await db.collection(ADMINS).where({ openid }).limit(1).get()
    return !!(res.data && res.data.length)
  } catch (e) {
    return false
  }
}

async function getPost(id) {
  try {
    const res = await db.collection(POSTS).doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

// ---------------------------------------------------------------- actions

async function actionList(event, openid) {
  const tab = event.tab || 'recommend'
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 10))
  const topic = stripHash(event.topic)

  const where = {}
  if (tab === 'mine') {
    where.openid = openid
    where.status = _.in(['pass', 'review'])
  } else {
    where.status = 'pass'
  }
  if (topic && topic !== '推荐') where.topic = topic

  let rows = []
  const coll = db.collection(POSTS).where(where)
  try {
    // 推荐按热度；多字段排序在没建复合索引时可能报错，降级为纯时间排序
    const ordered =
      tab === 'recommend'
        ? coll.orderBy('likes', 'desc').orderBy('createdAt', 'desc')
        : coll.orderBy('createdAt', 'desc')
    const res = await ordered.skip((page - 1) * size).limit(size).get()
    rows = res.data || []
  } catch (e) {
    console.warn('[content] list 排序降级', e && (e.errCode || e.message))
    try {
      const res = await db
        .collection(POSTS)
        .where(where)
        .orderBy('createdAt', 'desc')
        .skip((page - 1) * size)
        .limit(size)
        .get()
      rows = res.data || []
    } catch (e2) {
      console.error('[content] list 失败', e2 && (e2.errCode || e2.message))
      return { ok: false, msg: NO_DB_TIP }
    }
  }

  const withAuthor = await attachAuthors(rows)
  const liked = await likedMap(openid, withAuthor.map((p) => p._id))
  return {
    ok: true,
    data: {
      list: withAuthor.map((p) => shapePost(p, liked[p._id], openid)),
      page,
      hasMore: rows.length >= size
    }
  }
}

async function actionDetail(event, openid) {
  const id = event.id
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  const post = await getPost(id)
  if (!post || post.status === 'deleted') return { ok: false, msg: '帖子不存在或已删除' }
  if (post.status === 'reject') return { ok: false, msg: '帖子未通过审核' }
  if (post.status !== 'pass' && post.openid !== openid) return { ok: false, msg: '帖子审核中，通过后才展示' }

  const withAuthor = await attachAuthors([post])
  const liked = await likedMap(openid, [post._id])
  const comments = await fetchComments(post._id, 1, 20)
  return {
    ok: true,
    data: {
      post: shapePost(withAuthor[0], liked[post._id], openid),
      comments: comments.list,
      hasMore: comments.hasMore
    }
  }
}

async function actionCreate(event, openid) {
  const text = String(event.text || '').trim()
  const images = Array.isArray(event.images) ? event.images.filter(Boolean).slice(0, MAX_IMAGES) : []
  const topic = stripHash(event.topic)

  if (!text && !images.length) return { ok: false, msg: '写点什么再发吧' }
  if (text.length > MAX_TEXT) return { ok: false, msg: `正文最多 ${MAX_TEXT} 字` }

  // 先审后发：文本 + 逐张图片
  let verdict = 'pass'
  if (text) {
    const tv = await checkText(text)
    if (tv === 'reject') return { ok: false, msg: '内容含违规信息，请修改后再发' }
    if (tv === 'unavailable') verdict = 'review'
  }
  for (let i = 0; i < images.length; i += 1) {
    if (verdict === 'reject') break
    const iv = await checkImage(images[i])
    if (iv === 'reject') verdict = 'reject'
    else if (iv === 'unavailable' && verdict === 'pass') verdict = 'review'
  }
  if (verdict === 'reject') return { ok: false, msg: '内容含违规信息，请修改后再发' }

  const now = Date.now()
  // 所有新帖都必须经过后台审核：安全接口返回 pass 也只写入 review，不自动公开
  const status = 'review'
  const doc = {
    openid,
    author: await getUserBrief(openid),
    text,
    images,
    topic,
    likes: 0,
    comments: 0,
    status,
    createdAt: now,
    updatedAt: now
  }

  let add = null
  try {
    add = await db.collection(POSTS).add({ data: doc })
  } catch (e) {
    console.error('[content] create 写入失败', e && (e.errCode || e.message))
    return { ok: false, msg: '内容服务未初始化，请稍后再试' }
  }

  return {
    ok: true,
    data: {
      id: add._id,
      status,
      pendingReview: true,
      points: 0,
      msg: '已提交，审核通过后展示'
    }
  }
}

async function actionLike(event, openid) {
  const id = event.id
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  const post = await getPost(id)
  if (!post || post.status !== 'pass') return { ok: false, msg: '帖子不存在或暂不可点赞' }

  let liked = false
  try {
    const exist = await db.collection(LIKES).where({ postId: id, openid }).limit(1).get()
    const hit = exist.data && exist.data[0]
    if (hit) {
      await db.collection(LIKES).doc(hit._id).remove()
      // 条件更新防负数
      await db
        .collection(POSTS)
        .where({ _id: id, likes: _.gt(0) })
        .update({ data: { likes: _.inc(-1), updatedAt: Date.now() } })
      liked = false
    } else {
      try {
        await db.collection(LIKES).add({ data: { postId: id, openid, createdAt: Date.now() } })
      } catch (e) {
        // 并发重复点赞：唯一复合冲突，按已赞处理，不再重复加数
        return { ok: true, data: { liked: true, likes: Math.max(0, Number(post.likes) || 0) } }
      }
      await db.collection(POSTS).doc(id).update({ data: { likes: _.inc(1), updatedAt: Date.now() } })
      liked = true
    }
  } catch (e) {
    console.error('[content] like 失败', e && (e.errCode || e.message))
    return { ok: false, msg: '点赞失败，请稍后重试' }
  }

  const after = await getPost(id)
  return {
    ok: true,
    data: { liked, likes: Math.max(0, Number(after && after.likes) || 0) }
  }
}

async function actionComment(event, openid) {
  const id = event.id
  const text = String(event.text || '').trim()
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  if (!text) return { ok: false, msg: '写点什么再发吧' }
  if (text.length > MAX_COMMENT) return { ok: false, msg: `评论最多 ${MAX_COMMENT} 字` }

  const post = await getPost(id)
  if (!post || post.status !== 'pass') return { ok: false, msg: '帖子暂不可评论' }

  const now = Date.now()
  // 防重复：同一人 60 秒内相同内容视为手抖重复提交
  try {
    const dup = await db
      .collection(COMMENTS)
      .where({ postId: id, openid, text, createdAt: _.gt(now - 60000) })
      .limit(1)
      .get()
    if (dup.data && dup.data.length) return { ok: false, msg: '评论重复了，稍后再试' }
  } catch (e) {
    // comments 集合未初始化：交给下面 add 兜底
  }

  const verdict = await checkText(text)
  if (verdict === 'reject') return { ok: false, msg: '评论含违规信息，请修改后再发' }
  const status = verdict === 'unavailable' ? 'review' : 'pass'
  const doc = { postId: id, openid, author: await getUserBrief(openid), text, status, createdAt: now }

  let add = null
  try {
    add = await db.collection(COMMENTS).add({ data: doc })
    if (status === 'pass') {
      await db.collection(POSTS).doc(id).update({ data: { comments: _.inc(1), updatedAt: now } })
    }
  } catch (e) {
    console.error('[content] comment 写入失败', e && (e.errCode || e.message))
    return { ok: false, msg: '评论失败，请稍后重试' }
  }

  return {
    ok: true,
    data: {
      pendingReview: status !== 'pass',
      comment: shapeComment(Object.assign({ _id: add && add._id }, doc))
    }
  }
}

async function actionComments(event) {
  const id = event.id
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  const page = Math.max(1, Number(event.page) || 1)
  const size = Math.min(20, Math.max(1, Number(event.size) || 20))
  const res = await fetchComments(id, page, size)
  return { ok: true, data: res }
}

async function actionTopics() {
  let rows = []
  try {
    const res = await db.collection(TOPICS).orderBy('count', 'desc').limit(20).get()
    rows = res.data || []
  } catch (e) {
    rows = []
  }

  // topics 集合为空/缺失：先从已公开帖子聚合一次
  if (!rows.length) {
    try {
      const agg = await db
        .collection(POSTS)
        .aggregate()
        .match({ status: 'pass' })
        .group({ _id: '$topic', count: $.sum(1) })
        .sort({ count: -1 })
        .limit(20)
        .end()
      rows = (agg.list || [])
        .filter((x) => x._id)
        .map((x) => ({ name: x._id, count: x.count }))
    } catch (e) {
      rows = []
    }
  }

  const order = {}
  DEFAULT_TOPICS.forEach((name, i) => {
    order[name] = i
  })
  const map = {}
  rows.forEach((t) => {
    const name = stripHash(t.name)
    if (!name || map[name]) return
    map[name] = {
      name,
      count: Math.max(0, Number(t.count) || 0),
      hot: !!t.hot,
      // 未在默认列表里的历史话题放后面
      order: order[name] === undefined ? 999 : order[name]
    }
  })
  DEFAULT_TOPICS.forEach((name) => {
    if (map[name]) {
      map[name].order = order[name]
      return
    }
    map[name] = { name, count: 0, hot: order[name] < 2, order: order[name] }
  })

  const list = Object.keys(map)
    .map((k) => map[k])
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .slice(0, 20)
    .map((t) => ({ name: t.name, count: t.count, hot: !!t.hot || t.order < 2 }))

  return { ok: true, data: list.filter((t) => t.name) }
}

async function actionRemove(event, openid) {
  const id = event.id
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  const post = await getPost(id)
  if (!post || post.status === 'deleted') return { ok: false, msg: '帖子不存在或已删除' }

  const admin = await isAdmin(openid)
  if (post.openid !== openid && !admin) return { ok: false, msg: '只能删除自己发布的内容' }

  try {
    await db.collection(POSTS).doc(id).update({ data: { status: 'deleted', updatedAt: Date.now() } })
    // 待审核帖子还没进话题计数，不能误减
    if (post.topic && post.status === 'pass') await bumpTopic(post.topic, -1)
  } catch (e) {
    return { ok: false, msg: '删除失败，请稍后重试' }
  }
  return { ok: true, data: { id, deleted: true } }
}

async function actionReport(event, openid) {
  const id = event.id
  if (!id) return { ok: false, msg: '缺少帖子 ID' }
  const reason = String(event.reason || '').slice(0, 200)
  try {
    await db.collection(REPORTS).add({ data: { postId: id, openid, reason, createdAt: Date.now() } })
  } catch (e) {
    // reports 集合未创建：举报仍算提交成功，不阻断
    console.warn('[content] reports 集合未初始化，举报未落库', e && (e.errCode || e.message))
  }
  return { ok: true, data: { msg: '已收到举报，我们会在 24 小时内处理' } }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'list'

  try {
    if (action === 'list') return await actionList(event, OPENID)
    if (action === 'detail') return await actionDetail(event, OPENID)
    if (action === 'create') {
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      return await actionCreate(event, OPENID)
    }
    if (action === 'like') {
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      return await actionLike(event, OPENID)
    }
    if (action === 'comment') {
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      return await actionComment(event, OPENID)
    }
    if (action === 'comments') return await actionComments(event)
    if (action === 'topics') return await actionTopics()
    if (action === 'remove') {
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      return await actionRemove(event, OPENID)
    }
    if (action === 'report') {
      if (!OPENID) return { ok: false, msg: '无法获取用户身份' }
      return await actionReport(event, OPENID)
    }
    return { ok: false, msg: '不支持的操作：' + action }
  } catch (err) {
    console.error('[content] error', err)
    return { ok: false, msg: '内容服务异常，请稍后再试' }
  }
}