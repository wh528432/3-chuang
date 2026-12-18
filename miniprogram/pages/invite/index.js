// pages/invite/index.js
// 邀请有礼：邀请码 / 邀请统计 / 权益说明 / Canvas 2D 分享海报 / 分享给好友
const { call } = require('../../utils/cloud')

// 邀请权益说明（纯规则文案，数字规则与 member 云函数一致）
const RULES = [
  { key: 'r1', t: '好友填写你的邀请码绑定成功，双方各得 100 积分' },
  { key: 'r2', t: '邀请人数不设上限，获得的积分与消费积分同权使用' },
  { key: 'r3', t: '每个账号只能绑定一位邀请人，绑定后不可更改' }
]

// 海报虚拟画布（560rpx × 800rpx → 280 × 400）
const VW = 576
const VH = 1023
const BG_IMG = '/images/poster-invite.jpg'

const C = {
  paper: '#f4f1ea',
  paper2: '#e9e3d5',
  cream: '#f8f2e6',
  gold: '#b08a4a',
  ink: '#17140f',
  ink2: '#3d372e',
  muted: '#6b6357',
  line: '#c4baa6',
  red: '#9d2f24',
  card: '#ffffff'
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    inviteCode: '',
    hasStats: false,
    invitedCount: 0,
    earnedPoints: 0,
    rules: RULES,
    recent: [],
    dbg: null,
    posterPath: '',
    posterLoading: true,
    inputCode: '',
    bound: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20
    const q = query || {}
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      inputCode: String(q.code || '').toUpperCase()
    })
    this.load()
    this.entered = false
  },

  onShow() {
    if (this.entered) this.load()
    this.entered = true
  },

  onPullDownRefresh() {
    this.load()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/member/index' })
  },

  fmtDay(ts) {
    const d = new Date(Number(ts) || 0)
    const p2 = (n) => (n < 10 ? '0' + n : '' + n)
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
  },

  load() {
    call('member', { action: 'inviteInfo' }, { mock: null }).then((info) => {
      if (!info) {
        this.setData({ hasStats: false, inviteCode: '', invitedCount: 0, earnedPoints: 0 }, () =>
          this.buildPoster()
        )
        wx.stopPullDownRefresh()
        return
      }
      this.setData(
        {
          hasStats: true,
          inviteCode: info.inviteCode || '',
          invitedCount: Number(info.invitedCount) || 0,
          earnedPoints: Number(info.earnedPoints) || 0,
          rules: info.rules && info.rules.length ? info.rules : RULES,
          recent: (info.recent || []).map((r) => ({
            at: r.at,
            text: r.at ? '好友已绑定 · ' + this.fmtDay(r.at) : '好友已绑定'
          })),
          dbg: info.debug || null,
          bound: !!info.boundCode,
          boundCount: Number(info.boundCount) || 0
        },
        () => this.buildPoster()
      )
      wx.stopPullDownRefresh()
    })
  },

  onCopy() {
    const code = this.data.inviteCode
    if (!code) return
    wx.setClipboardData({
      data: code,
      success: () => wx.showToast({ title: '邀请码已复制', icon: 'none' })
    })
  },

  onInput(e) {
    this.setData({ inputCode: e.detail.value })
  },

  onBind() {
    const code = String(this.data.inputCode || '').replace(/\s/g, '').toUpperCase()
    if (!code) {
      wx.showToast({ title: '请填写邀请码', icon: 'none' })
      return
    }
    wx.showLoading({ title: '绑定中', mask: true })
    call('member', { action: 'bindInvite', code }, { mock: null }).then((d) => {
      wx.hideLoading()
      if (!d) return
      const gift = Number(d.gift) || 0
      wx.showToast({ title: gift > 0 ? '绑定成功 +' + gift + ' 积分' : '绑定成功', icon: 'none' })
      this.setData({ inputCode: '', bound: true, boundCount: (this.data.boundCount || 0) + 1 })
      this.load()
    })
  },

  // ---------- 海报 ----------
  buildPoster() {
    const query = wx.createSelectorQuery()
    query
      .select('#poster')
      .fields({ node: true, size: true })
      .exec((res) => {
        const hit = res && res[0]
        if (!hit || !hit.node) {
          this.setData({ posterLoading: false })
          return
        }
        const canvas = hit.node
        const W = Math.floor(hit.width) || VW
        const H = Math.floor(hit.height) || VH
        let dpr = 2
        try {
          const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
          dpr = Math.min(3, info.pixelRatio || 2)
        } catch (e) {
          dpr = 2
        }

        canvas.width = Math.floor(W * dpr)
        canvas.height = Math.floor(H * dpr)
        const ctx = canvas.getContext('2d')
        const k = W / VW
        ctx.scale(dpr * k, dpr * k)

        // 底图是设计稿（含固定图形），邀请码由 canvas 现画
        const img = canvas.createImage()
        img.onload = () => {
          this.drawPoster(ctx, VW, VH, img)
          this.exportPoster(canvas)
        }
        img.onerror = () => {
          // 底图缺失时退回纯代码绘制，避免白屏
          this.drawPoster(ctx, VW, VH, null)
          this.exportPoster(canvas)
        }
        img.src = BG_IMG
      })
  },

  // 单字间距绘制，居中
  drawSpaced(ctx, text, cx, y, gap) {
    const chars = String(text).split('')
    const widths = chars.map((c) => ctx.measureText(c).width)
    let total = -gap
    widths.forEach((w) => {
      total += w + gap
    })
    let x = cx - total / 2
    const align = ctx.textAlign
    ctx.textAlign = 'left'
    chars.forEach((c, i) => {
      ctx.fillText(c, x, y)
      x += widths[i] + gap
    })
    ctx.textAlign = align
  },

  // 双线内框
  // 右对齐 + 字间距
  drawSpacedRight(ctx, text, rx, y, gap) {
    const chars = String(text).split('')
    const widths = chars.map((c) => ctx.measureText(c).width)
    let total = -gap
    widths.forEach((w) => {
      total += w + gap
    })
    const prev = ctx.textAlign
    ctx.textAlign = 'left'
    let x = rx - total
    chars.forEach((c, i) => {
      ctx.fillText(c, x, y)
      x += widths[i] + gap
    })
    ctx.textAlign = prev
  },

  drawFrame(ctx, W, H) {
    ctx.strokeStyle = 'rgba(200,189,166,.9)'
    ctx.lineWidth = 0.6
    ctx.strokeRect(10.5, 10.5, W - 21, H - 21)
    ctx.strokeStyle = 'rgba(200,189,166,.45)'
    ctx.lineWidth = 0.4
    ctx.strokeRect(13.5, 13.5, W - 27, H - 27)
  },

  // 中间带菱形分隔线
  drawRule(ctx, cx, y, half, withDiamond) {
    ctx.strokeStyle = C.line
    ctx.lineWidth = 0.5
    ctx.beginPath()
    ctx.moveTo(cx - half, y)
    ctx.lineTo(cx - (withDiamond ? 7 : 0), y)
    ctx.moveTo(cx + (withDiamond ? 7 : 0), y)
    ctx.lineTo(cx + half, y)
    ctx.stroke()
    if (!withDiamond) return
    ctx.save()
    ctx.translate(cx, y)
    ctx.rotate(Math.PI / 4)
    ctx.fillStyle = C.gold
    ctx.fillRect(-2, -2, 4, 4)
    ctx.restore()
  },

  // 竖排文字
  drawVertical(ctx, text, x, y, step) {
    const chars = String(text).split('')
    chars.forEach((c, i) => {
      ctx.fillText(c, x, y + i * step)
    })
  },

  // 山形水墨（三层）
  drawHills(ctx, W, H) {
    const base = H
    const layers = [
      { color: 'rgba(58,51,42,.11)', k: 0.26, amp: 0.045 },
      { color: 'rgba(58,51,42,.08)', k: 0.19, amp: 0.035 },
      { color: 'rgba(58,51,42,.05)', k: 0.12, amp: 0.025 }
    ]
    layers.forEach((L, idx) => {
      const y0 = base - (0.24 - idx * 0.055) * H
      ctx.beginPath()
      ctx.moveTo(0, y0 + H * L.amp)
      ctx.bezierCurveTo(W * 0.18, y0 - H * L.amp * 1.6, W * 0.34, y0 + H * L.amp, W * 0.52, y0)
      ctx.bezierCurveTo(W * 0.70, y0 - H * L.amp * 1.2, W * 0.86, y0 + H * L.amp * 0.8, W, y0 - H * L.amp * 0.4)
      ctx.lineTo(W, base)
      ctx.lineTo(0, base)
      ctx.closePath()
      ctx.fillStyle = L.color
      ctx.fill()
    })
  },

  // 邀请码在设计稿里的位置（底图 1152×2047 上的实测包围盒，换算成比例）
  codeBox() {
    return { l: 0.283, r: 0.716, t: 0.545, b: 0.6311 }
  },

  drawPoster(ctx, W, H, img) {
    const cx = W / 2
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    if (!img) {
      // 兜底：没有底图时铺纸色，至少不白屏
      const g = ctx.createLinearGradient(0, 0, 0, H)
      g.addColorStop(0, '#f7f3ea')
      g.addColorStop(1, '#e9e2d2')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, W, H)
    } else {
      ctx.drawImage(img, 0, 0, W, H)
    }

    // 用面板底色盖住底图里那串旧码
    const b = this.codeBox()
    const bx = W * b.l
    const by = H * b.t
    const bw = W * (b.r - b.l)
    const bh = H * (b.b - b.t)

    const patch = ctx.createLinearGradient(0, by, 0, by + bh)
    patch.addColorStop(0, '#f7eee3')
    patch.addColorStop(0.5, '#f6eee2')
    patch.addColorStop(1, '#f2e8dc')
    ctx.fillStyle = patch
    ctx.fillRect(bx, by, bw, bh)

    // 重新画标题小字 + 真实邀请码（原稿的静态文字被盖掉了，这里补回来）
    ctx.fillStyle = 'rgba(125,115,100,.92)'
    ctx.font = '600 ' + (bh * 0.095).toFixed(1) + 'px sans-serif'
    this.drawSpaced(ctx, 'MY INVITATION CODE', cx, by + bh * 0.16, bh * 0.05)

    const text = this.data.inviteCode || '待获取'
    const byLen = bw / (Math.max(3, text.length) * 0.66)
    const size = Math.min(byLen, bh * 0.78)
    ctx.fillStyle = '#a32a20'
    ctx.font = '700 ' + size.toFixed(1) + 'px "Songti SC", serif'
    this.drawSpaced(ctx, text, cx, by + bh * 0.585, size * 0.1)
  },

  exportPoster(canvas) {
    // 2d canvas 直接导出整块画布，避免传 width/height 造成裁切
    wx.canvasToTempFilePath(
      {
        canvas,
        fileType: 'png',
        success: (res) => {
          this.setData({ posterPath: res.tempFilePath, posterLoading: false })
        },
        fail: (err) => {
          console.warn('[invite] 海报导出失败', err)
          this.setData({ posterLoading: false })
        }
      },
      this
    )
  },

  onSave() {
    const path = this.data.posterPath
    if (!path) {
      wx.showToast({ title: '海报还在生成，请稍候', icon: 'none' })
      this.buildPoster()
      return
    }
    wx.showLoading({ title: '保存中', mask: true })
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => {
        wx.hideLoading()
        wx.showToast({ title: '已保存到相册', icon: 'none' })
      },
      fail: (err) => {
        wx.hideLoading()
        const msg = String((err && err.errMsg) || '')
        if (msg.indexOf('cancel') >= 0) return
        if (msg.indexOf('auth') >= 0 || msg.indexOf('deny') >= 0 || msg.indexOf('permission') >= 0) {
          wx.showModal({
            title: '需要相册权限',
            content: '保存海报需要「保存到相册」权限。点「去设置」打开后，再保存一次即可。',
            confirmText: '去设置',
            confirmColor: '#a32f26',
            success: (r) => {
              if (r.confirm) wx.openSetting({})
            }
          })
          return
        }
        wx.showToast({ title: '保存失败，可长按海报保存', icon: 'none' })
      }
    })
  },

  onShareAppMessage() {
    const res = {
      title: '积善之家，必有余庆 · 送你 100 积分',
      path: '/pages/invite/index?code=' + (this.data.inviteCode || '')
    }
    if (this.data.posterPath) res.imageUrl = this.data.posterPath
    return res
  }
})