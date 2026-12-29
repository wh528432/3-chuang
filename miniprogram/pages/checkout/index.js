// pages/checkout/index.js
// 结算：地址 / 商品清单 / 备注 / 金额明细 / 提交订单
// 金额只做展示，服务端会重算；地址只来自用户微信授权，不预填演示地址。
const { call } = require('../../utils/cloud')

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

const FREE_FREIGHT_AT = 99
const FREIGHT_FEE = 10

// 地址簿存在云端 addresses 集合（address 云函数，按 openid 隔离）；
// 本地只记「上次选中的那一条」，方便下次进来直接选中。
const ADDR_PICK_KEY = 'jq_address_selected'
const PHONE_RE = /^1[3-9]\d{9}$/

const EMPTY_EDITOR = {
  visible: false,
  id: '',
  name: '',
  phone: '',
  region: '',
  detail: '',
  poiName: '',
  tag: '',
  regionArr: [],
  latitude: 0,
  longitude: 0,
  isDefault: false
}

function toast(t) {
  wx.showToast({ title: t, icon: 'none' })
}

Page({
  data: {
    statusBarHeight: 20,
    navTotal: 64,
    addresses: [],
    addrId: '',
    address: null,
    editor: Object.assign({}, EMPTY_EDITOR),
    savingAddr: false,
    loadingAddr: false,
    items: [],
    remark: '',
    goodsAmount: 0,
    goodsAmountText: '0.00',
    freight: 0,
    freightText: '0.00',
    discount: 0,
    discountText: '0.00',
    payAmount: 0,
    payAmountText: '0.00',
    couponList: [],
    couponOpen: false,
    couponId: '',
    couponLabel: '暂无可用',
    couponDiscount: 0,
    couponDiscountText: '0.00',
    hasDiscount: false,
    rate: 1,
    levelText: '',
    submitting: false
  },

  onLoad(query) {
    const app = getApp()
    const statusBarHeight = (app && app.globalData.statusBarHeight) || 20

    // 折扣只用于「展示」，最终以服务端 users.levelKey 计算为准
    const member = (app && app.globalData && app.globalData.member) || null
    const rate = member && member.discount ? member.discount : 1
    const levelText = (member && member.levelName) || ''
    this.setData({
      statusBarHeight,
      navTotal: statusBarHeight + 44,
      rate,
      levelText,
      hasDiscount: rate < 1
    })

    const q = query || {}
    if (q.productId) this.loadBuyNow(q)
    else this.loadFromCart()

    this.loadAddresses()
    this.loadCoupons()
  },

  onBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/mall/index' })
  },

  // —— 立即购买：单品直接结算 ——
  loadBuyNow(q) {
    call('product', { action: 'detail', id: q.productId }, { mock: null }).then((product) => {
      if (!product) {
        this.setData({ items: [] })
        return
      }
      const specs = Array.isArray(product.specs) && product.specs.length ? product.specs : []
      const spec = specs.filter((s) => s.name === q.specName)[0] || specs[0] || null
      const price = round2(spec && spec.price != null ? spec.price : product.price)
      const item = {
        key: `${product._id || product.id}_${(spec && spec.name) || '默认'}`,
        productId: product._id || product.id,
        specName: (spec && spec.name) || '默认规格',
        qty: Math.max(1, Number(q.qty) || 1),
        name: product.name,
        image: product.image,
        price,
        priceText: price.toFixed(2)
      }
      item.lineTotalText = round2(item.price * item.qty).toFixed(2)
      this.applyItems([item])
    })
  },

  // —— 购物车结算：只取已勾选 ——
  loadFromCart() {
    call('order', { action: 'cartList' }, { mock: null }).then((d) => {
      const rows = (d && d.list) || []
      const picked = rows.filter((it) => it.checked !== false && !it.offSale)
      const items = picked.map((it) => {
        const price = round2(it.price)
        const qty = Math.max(1, Number(it.qty) || 1)
        return {
          key: `${it.productId}_${it.specName}`,
          productId: it.productId,
          specName: it.specName,
          qty,
          name: it.name,
          image: it.image,
          price,
          priceText: price.toFixed(2),
          lineTotalText: round2(price * qty).toFixed(2)
        }
      })
      this.applyItems(items)
    })
  },

  applyItems(items) {
    let goods = 0
    items.forEach((it) => {
      goods += it.price * it.qty
    })
    goods = round2(goods)

    const rate = this.data.rate
    const payGoods = round2(goods * rate)
    const discount = round2(goods - payGoods)
    const freight = items.length === 0 ? 0 : goods >= FREE_FREIGHT_AT ? 0 : FREIGHT_FEE

    // 选中的券：不满足门槛自动失效
    const picked = this.data.couponList.filter((c) => c._id === this.data.couponId)[0] || null
    let couponDiscount = 0
    if (picked && payGoods >= picked.minSpend) {
      couponDiscount =
        picked.type === 'discount'
          ? round2(payGoods - round2(payGoods * Number(picked.value || 1)))
          : round2(Number(picked.value) || 0)
      if (couponDiscount > payGoods) couponDiscount = payGoods
    }
    const payAmount = round2(payGoods - couponDiscount + freight)

    // 选了券却抵扣 0：说明门槛不满足或数据异常，页面要能看出来
    let couponLabel = this.data.couponLabel
    if (picked) {
      couponLabel = couponDiscount > 0 ? '已抵 ' + picked.name : '不满足使用条件'
    } else if (this.data.couponList.length) {
      couponLabel = this.data.couponList.length + ' 张可用'
    }

    this.setData({
      items,
      goodsAmount: goods,
      goodsAmountText: goods.toFixed(2),
      freight,
      freightText: round2(freight).toFixed(2),
      discount,
      discountText: discount.toFixed(2),
      couponDiscount,
      couponDiscountText: round2(couponDiscount).toFixed(2),
      couponLabel,
      payAmount,
      payAmountText: payAmount.toFixed(2)
    })
  },

  // ---------- 优惠券 ----------
  loadCoupons() {
    call('member', { action: 'myCoupons', status: 'unused' }, { mock: null, silent: true }).then((d) => {
      const list = (Array.isArray(d) ? d : (d && d.list) || []).filter((c) => (c.scope || 'mall') === 'mall').map((c) => {
        // value 是原始面值；老数据可能没有这个字段，退回 faceValue
        const value = Number(c.value) || Number(c.faceValue) || 0
        const minSpend = Number(c.minSpend) || 0
        const payGoods = round2(this.data.goodsAmount * this.data.rate)
        const amountOk = payGoods >= minSpend
        return Object.assign({}, c, {
          value,
          minSpend,
          amountOk,
          needText: round2(minSpend - payGoods).toFixed(2),
          faceValue: c.faceValue || (c.type === 'discount' ? '' : value),
          faceUnit: c.faceUnit || (c.type === 'discount' ? '折' : '元')
        })
      })
      this.setData({ couponList: list, couponLabel: list.length ? list.length + ' 张可用' : '暂无可用' }, () => {
        this.applyItems(this.data.items)
      })
    })
  },

  onCouponOpen() {
    if (!this.data.couponList.length) this.loadCoupons()
    this.setData({ couponOpen: true })
  },

  onCouponClose() {
    this.setData({ couponOpen: false })
  },

  onPickCoupon(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.couponList.filter((c) => c._id === id)[0]
    if (!hit) return
    const payGoods = round2(this.data.goodsAmount * this.data.rate)
    if (payGoods < hit.minSpend) {
      wx.showToast({ title: '还差 ¥' + round2(hit.minSpend - payGoods).toFixed(2) + ' 可用', icon: 'none' })
      return
    }
    this.setData({ couponId: id, couponOpen: false, couponLabel: '已抵 ' + hit.name }, () => {
      this.applyItems(this.data.items)
    })
  },

  onCouponClear() {
    this.setData({ couponId: '', couponOpen: false, couponLabel: this.data.couponList.length + ' 张可用' }, () => {
      this.applyItems(this.data.items)
    })
  },

  onRemark(e) {
    this.setData({ remark: e.detail.value })
  },

  /** 拉取云端地址簿；没有就空态，不预置任何样例地址 */
  loadAddresses() {
    this.setData({ loadingAddr: true })
    return call('address', { action: 'list' }, { mock: null, silent: true }).then((d) => {
      const list = (d && d.list) || []
      let picked = ''
      try {
        picked = wx.getStorageSync(ADDR_PICK_KEY) || ''
      } catch (e) {
        picked = ''
      }
      const selected =
        list.filter((a) => a.id === picked)[0] ||
        list.filter((a) => a.isDefault)[0] ||
        list[0] ||
        null
      this.setData({
        loadingAddr: false,
        addresses: list,
        addrId: selected ? selected.id : '',
        address: selected
      })
    })
  },

  onPickAddress(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.addresses.filter((a) => a.id === id)[0]
    if (!hit) return
    try {
      wx.setStorageSync(ADDR_PICK_KEY, id)
    } catch (err) {
      // 选中态本次仍然生效
    }
    this.setData({ addrId: id, address: hit })
  },

  onAddAddress() {
    this.openEditor(null)
  },

  onEditAddress(e) {
    const id = e.currentTarget.dataset.id
    const hit = this.data.addresses.filter((a) => a.id === id)[0] || null
    this.openEditor(hit)
  },

  openEditor(a) {
    const editor = a
      ? {
          visible: true,
          id: a.id,
          name: a.name || '',
          phone: a.phone || '',
          region: a.region || '',
          detail: a.detail || '',
          poiName: a.poiName || '',
          tag: a.tag || '',
          regionArr: [],
          latitude: a.latitude || 0,
          longitude: a.longitude || 0,
          isDefault: !!a.isDefault
        }
      : Object.assign({}, EMPTY_EDITOR, { visible: true })
    this.setData({ editor })
  },

  closeEditor() {
    this.setData({ 'editor.visible': false })
  },

  noop() {},

  /**
   * 地图选点：和地图 App 一样搜索/拖动选真实位置，
   * 返回 POI 名称、详细地址、经纬度（微信内置能力，无需第三方地图 key）
   */
  onPickLocation() {
    const ed = this.data.editor
    const opt = {
      success: (res) => {
        const addr = String(res.address || '').trim()
        const poi = String(res.name || '').trim()
        this.setData({
          'editor.region': addr || poi,
          'editor.poiName': poi,
          'editor.latitude': res.latitude || 0,
          'editor.longitude': res.longitude || 0
        })
      },
      fail: (err) => {
        const m = String((err && err.errMsg) || '')
        if (m.indexOf('cancel') >= 0) return
        wx.showModal({
          title: '地图选点打不开',
          content:
            m +
            '\n\n需要在 app.json 里声明 requiredPrivateInfos: ["chooseLocation"]，并允许位置信息权限。',
          showCancel: false
        })
      }
    }
    if (ed.latitude && ed.longitude) {
      opt.latitude = ed.latitude
      opt.longitude = ed.longitude
    }
    wx.chooseLocation(opt)
  },

  /**
   * 手动填写：省市区用系统 picker 选，详细地址自己敲。
   * 这是「自己添加」的主路径，不依赖任何第三方地图。
   */
  /** 切到手动填写：清掉地图带来的 POI 与坐标，改用省市区 picker */
  onManualMode() {
    this.setData({
      'editor.manual': true,
      'editor.poiName': '',
      'editor.latitude': 0,
      'editor.longitude': 0
    })
  },

  onRegionChange(e) {
    const arr = (e.detail && e.detail.value) || []
    this.setData({
      'editor.regionArr': arr,
      'editor.region': arr.filter(Boolean).join(''),
      'editor.poiName': ''
    })
  },

  onPickTag(e) {
    const tag = e.currentTarget.dataset.tag || ''
    this.setData({ 'editor.tag': this.data.editor.tag === tag ? '' : tag })
  },

  onEditorInput(e) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    this.setData({ ['editor.' + field]: e.detail.value })
  },

  onToggleDefault() {
    this.setData({ 'editor.isDefault': !this.data.editor.isDefault })
  },

  onSaveAddress() {
    if (this.data.savingAddr) return
    const ed = this.data.editor
    const name = String(ed.name || '').trim()
    const phone = String(ed.phone || '').trim()
    const region = String(ed.region || '').trim()
    const detail = String(ed.detail || '').trim()
    if (!name) return toast('请填写收货人姓名')
    if (!PHONE_RE.test(phone)) return toast('手机号格式不对，请检查')
    if (!region && !ed.poiName) return toast('请先在地图上选择收货地址')
    if (!detail) return toast('请填写门牌号，例如 3 栋 502')

    this.setData({ savingAddr: true })
    call(
      'address',
      {
        action: 'save',
        address: {
          id: ed.id || '',
          name,
          phone,
          region,
          detail,
          poiName: ed.poiName,
          tag: ed.tag,
          latitude: ed.latitude,
          longitude: ed.longitude,
          isDefault: !!ed.isDefault
        }
      },
      { mock: null }
    ).then((d) => {
      this.setData({ savingAddr: false })
      if (!d || !d.address) return
      const id = d.address.id
      try {
        wx.setStorageSync(ADDR_PICK_KEY, id)
      } catch (e) {
        // 忽略
      }
      this.setData({ 'editor.visible': false })
      wx.showToast({ title: d.isNew ? '地址已保存' : '地址已更新', icon: 'success' })
      this.loadAddresses().then(() => {
        const hit = this.data.addresses.filter((a) => a.id === id)[0]
        if (hit) this.setData({ addrId: id, address: hit })
        // 保存地址是由「提交订单」触发的：保存完直接下单
        if (this.pendingSubmit) {
          this.pendingSubmit = false
          if (hit) this.onSubmit()
        }
      })
    })
  },

  onRemoveAddress() {
    const ed = this.data.editor
    if (!ed.id) return
    wx.showModal({
      title: '删除这个地址？',
      content: '删除后不可恢复',
      confirmText: '删除',
      confirmColor: '#A32F26',
      success: (r) => {
        if (!r.confirm) return
        call('address', { action: 'remove', id: ed.id }, { mock: null }).then((d) => {
          if (!d) return
          this.setData({ 'editor.visible': false })
          toast('已删除')
          this.loadAddresses()
        })
      }
    })
  },

  onSubmit() {
    if (this.data.submitting) return
    if (!this.data.items.length) {
      wx.showToast({ title: '没有可结算的商品', icon: 'none' })
      return
    }
    const addr = this.data.address
    if (!addr || !addr.name) {
      // 地址表单已经填好、只是没点保存：先保存再自动继续下单，别让用户白填
      const ed = this.data.editor || {}
      if (ed.visible && this.editorReady()) {
        this.pendingSubmit = true
        this.onSaveAddress()
        return
      }
      wx.showToast({
        title: ed.visible ? '请先补全收货信息并保存' : '请先填写收货地址',
        icon: 'none'
      })
      return
    }
    // 下单时把地址拍平成快照，服务端只认这份，改地址簿不影响历史订单
    const address = {
      name: addr.name,
      phone: addr.phone,
      region: addr.region || '',
      detail: addr.detail || '',
      poiName: addr.poiName || '',
      latitude: addr.latitude || 0,
      longitude: addr.longitude || 0,
      full: [addr.region, addr.detail, addr.poiName ? '（' + addr.poiName + '）' : '']
        .filter(Boolean)
        .join(' ')
    }

    this.setData({ submitting: true })
    wx.showLoading({ title: '提交中', mask: true })

    const items = this.data.items.map((it) => ({
      productId: it.productId,
      specName: it.specName,
      qty: it.qty
    }))

    call(
      'order',
      {
        action: 'create',
        items,
        address,
        remark: this.data.remark,
        couponId: this.data.couponId || ''
      },
      { mock: null }
    )
      .then((order) => {
        wx.hideLoading()
        this.setData({ submitting: false })
        if (!order || !order.orderNo) return
        // 订单已提交但还没付钱：直接进支付页，由用户付款后再谈确认收款
        wx.redirectTo({
          url:
            `/pages/pay/index?orderNo=${order.orderNo}` +
            `&amount=${order.payAmountText || this.data.payAmountText}` +
            `&from=checkout`
        })
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ submitting: false })
        wx.showToast({ title: '网络异常，请重试', icon: 'none' })
      })
  },

  goMall() {
    wx.switchTab({ url: '/pages/mall/index' })
  }
})
