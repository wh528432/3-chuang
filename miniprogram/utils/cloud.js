// utils/cloud.js
// 云函数调用的统一封装：错误归一 + 数据库自愈重试 + 本地兜底

// 这些提示说明「数据库还没建好」，可以自动修好再重试
const DB_HINT = /集合未(创建|初始化)|数据库集合|未初始化|连接诊断|initDB/

/**
 * 最底层调用：把 success / fail 都归一成 { ok, data, msg }
 */
function rawCall(name, payload, attempt = 1) {
  return new Promise((resolve) => {
    wx.cloud.callFunction({
      name,
      data: payload,
      success(res) {
        const r = (res && res.result) || {}
        resolve(r)
      },
      fail(err) {
        console.warn(`[${name}] 调用失败`, err)
        // 冷启动 / 偶发超时：等 600ms 再试一次，避免页面直接空掉
        if (attempt === 1) {
          setTimeout(() => rawCall(name, payload, 2).then(resolve), 600)
          return
        }
        resolve({ ok: false, msg: '', netFail: true })
      }
    })
  })
}

/**
 * @param {string} name   云函数名
 * @param {object} data   入参
 * @param {object} opts   { mock, loading, silent, _retried }
 *   mock     失败时的兜底返回值（空结构/目录常量，不要放编造数据）
 *   silent   业务失败不弹 toast（查不到属于正常结果的场景）
 *   _retried 内部标记，防止自愈重试无限递归
 * @returns {Promise<any>} 成功返回 result.data，失败返回 opts.mock
 */
async function call(name, data = {}, opts = {}) {
  const app = getApp()
  const payload = Object.assign({}, data)
  if (app && app.globalData && app.globalData.token) payload._token = app.globalData.token

  if (opts.loading) wx.showLoading({ title: '加载中', mask: true })

  try {
    let r = await rawCall(name, payload)

    // 数据库没建好：触发自愈（建集合 + 写目录数据），成功后就地重试一次
    if (!r.ok && !opts._retried && DB_HINT.test(r.msg || '')) {
      console.warn(`[${name}] 数据库未就绪，触发自愈后重试`)
      if (app && typeof app.ensureDB === 'function') {
        const fixed = await app.ensureDB(true)
        if (fixed) {
          r = await rawCall(name, payload)
        }
      }
    }

    if (r.ok) return r.data

    // 网络层失败：静默降级，避免每个页面都弹一次 toast
    if (r.netFail) return opts.mock !== undefined ? opts.mock : null

    console.warn(`[${name}] 业务失败：`, r.msg || r)
    if (!opts.silent) wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
    return opts.mock !== undefined ? opts.mock : null
  } catch (e) {
    console.warn(`[${name}] 调用异常`, e)
    return opts.mock !== undefined ? opts.mock : null
  } finally {
    if (opts.loading) wx.hideLoading()
  }
}

module.exports = { call }