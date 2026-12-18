// utils/config.js
// 运营配置读取（客服微信 / 电话 / 邮箱 / 服务时间）
// 一律从云端 configs 集合读，读不到就返回空——页面据此隐藏相关展示，
// 绝不在代码里硬编码一个假的客服微信号。

let cache = null

function load() {
  if (cache) return Promise.resolve(cache)
  return new Promise((resolve) => {
    wx.cloud.callFunction({
      name: 'product',
      data: { action: 'config', key: 'kefu' },
      success(res) {
        const r = (res && res.result) || {}
        cache = r.ok ? r.data || {} : {}
        resolve(cache)
      },
      fail() {
        cache = {}
        resolve(cache)
      }
    })
  })
}

/** 返回 { wechat, phone, email, hours }，未配置时各字段为空字符串 */
function getKefu() {
  return load()
}

/** 客服号的一行文案；没配置就给引导语，不编造号码 */
function kefuText(cfg) {
  const c = cfg || cache || {}
  if (c.wechat) return '客服微信：' + c.wechat
  return '请点「联系客服」在小程序内联系我们'
}

module.exports = { getKefu, kefuText }