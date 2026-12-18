// tools/export-data.js
// 从 cloudfunctions/initDB/index.js 里的种子数组导出控制台可直接导入的 JSON Lines 文件
// 用法： node tools/export-data.js
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'cloudfunctions', 'initDB', 'index.js')
const OUT = path.join(ROOT, 'data')

const s = fs.readFileSync(SRC, 'utf8')

/** 从源码里取出 const NAME = [ ... ] 的字面量并求值 */
function grab(name) {
  const start = s.indexOf('const ' + name + ' = [')
  if (start < 0) throw new Error('找不到数组：' + name)
  const i = s.indexOf('[', start)
  let depth = 0
  let inStr = null
  let esc = false
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      inStr = c
      continue
    }
    if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) return eval('(' + s.slice(i, j + 1) + ')')
    }
  }
  throw new Error('括号不匹配：' + name)
}

const sets = {
  products: grab('PRODUCTS'),
  experiences: grab('EXPERIENCES'),
  configs: grab('CONFIGS'),
  coupons: grab('COUPONS')
}

fs.mkdirSync(OUT, { recursive: true })
const summary = {}
for (const [name, arr] of Object.entries(sets)) {
  const text = arr.map((o) => JSON.stringify(o)).join('\n') + '\n'
  fs.writeFileSync(path.join(OUT, name + '.json'), text, 'utf8')
  summary[name] = arr.length
}
fs.writeFileSync(
  path.join(OUT, '_all.json'),
  JSON.stringify(sets, null, 2),
  'utf8'
)
console.log('已导出到 data/：', JSON.stringify(summary))
console.log('控制台导入时选 JSON Lines，冲突处理选 Insert')