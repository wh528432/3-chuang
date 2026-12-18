// cloudfunctions/address/index.js
// 收货地址簿：按 openid 隔离，真实地址来自「地图选点」或「微信收货地址导入」
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COLL = 'addresses'

function fail(msg) {
  return { ok: false, msg }
}
function errMsg(e) {
  return String((e && (e.errMsg || e.message)) || '')
}
function shape(d) {
  return {
    id: d._id,
    name: d.name || '',
    phone: d.phone || '',
    region: d.region || '',
    detail: d.detail || '',
    poiName: d.poiName || '',
    tag: d.tag || '',
    latitude: d.latitude || 0,
    longitude: d.longitude || 0,
    isDefault: !!d.isDefault,
    updatedAt: d.updatedAt || 0
  }
}

const PHONE = /^1[3-9]\d{9}$/

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return fail('无法获取用户身份')
  const action = event.action || 'list'

  try {
    if (action === 'list') {
      const r = await db.collection(COLL).where({ openid: OPENID }).limit(50).get()
      const list = (r.data || []).map(shape)
      // 默认地址排最前，其余按更新时间倒序（避免依赖复合索引）
      list.sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
        return (b.updatedAt || 0) - (a.updatedAt || 0)
      })
      return { ok: true, data: { list } }
    }

    if (action === 'save') {
      const a = event.address || {}
      const name = String(a.name || '').trim().slice(0, 20)
      const phone = String(a.phone || '').trim()
      const region = String(a.region || '').trim().slice(0, 60)
      const detail = String(a.detail || '').trim().slice(0, 120)
      const poiName = String(a.poiName || '').trim().slice(0, 60)
      const tag = String(a.tag || '').trim().slice(0, 6)

      if (!name) return fail('请填写收货人姓名')
      if (!PHONE.test(phone)) return fail('手机号格式不对，请检查')
      if (!region && !poiName) return fail('请先在地图上选择收货地址')
      if (!detail) return fail('请填写门牌号（例如 3 栋 502）')

      const data = {
        name,
        phone,
        region,
        detail,
        poiName,
        tag,
        latitude: Number(a.latitude) || 0,
        longitude: Number(a.longitude) || 0,
        updatedAt: Date.now()
      }

      let id = String(a.id || '')
      let isNew = false
      if (id) {
        // 只允许改自己的地址
        const own = await db
          .collection(COLL)
          .where({ _id: id, openid: OPENID })
          .count()
        if (!own.total) return fail('地址不存在或无权修改')
        await db.collection(COLL).doc(id).update({ data })
      } else {
        const cnt = await db.collection(COLL).where({ openid: OPENID }).count()
        if (cnt.total >= 20) return fail('最多保存 20 个地址')
        data.openid = OPENID
        data.createdAt = Date.now()
        data.isDefault = cnt.total === 0 // 第一个地址自动默认
        const add = await db.collection(COLL).add({ data })
        id = add._id
        isNew = true
      }

      if (a.isDefault) {
        await setDefault(OPENID, id)
      }

      const r = await db.collection(COLL).doc(id).get()
      return { ok: true, data: { address: shape(r.data), isNew } }
    }

    if (action === 'setDefault') {
      const id = String(event.id || '')
      if (!id) return fail('缺少地址 ID')
      const own = await db.collection(COLL).where({ _id: id, openid: OPENID }).count()
      if (!own.total) return fail('地址不存在')
      await setDefault(OPENID, id)
      return { ok: true, data: { id } }
    }

    if (action === 'remove') {
      const id = String(event.id || '')
      if (!id) return fail('缺少地址 ID')
      const own = await db.collection(COLL).where({ _id: id, openid: OPENID }).count()
      if (!own.total) return fail('地址不存在')
      await db.collection(COLL).doc(id).remove()
      return { ok: true, data: { id } }
    }

    return fail('不支持的操作：' + action)
  } catch (err) {
    console.error('[address] error', action, err)
    const m = errMsg(err)
    if (m.indexOf('collection') >= 0 || m.indexOf('not exist') >= 0) {
      return fail('集合未初始化：请打开「我的 → 连接诊断」点一键初始化')
    }
    return fail('地址服务异常，请稍后重试')
  }
}

/** 把某个地址设为唯一默认 */
async function setDefault(openid, id) {
  await db
    .collection(COLL)
    .where({ openid, _id: _.neq(id) })
    .update({ data: { isDefault: false } })
  await db.collection(COLL).doc(id).update({ data: { isDefault: true } })
}