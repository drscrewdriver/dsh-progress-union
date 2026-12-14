/**
 * 打包清单：入口的相对 import 必须也在 `files[]` 里（0.26.1）。
 *
 * 为什么钉这条：0.19.0 起 `index.js` 就 `import { planTitleOf } from './plan-title.js'`，
 * 而 `files[]` 里从来没有 `plan-title.js`。结果 0.19.0 / 0.20.1 / 0.22.0 / 0.26.0 四个
 * 已发布版本**全是缺件包**——`index.js` 在，它 import 的模块不在。症状极具误导性：
 *
 *   - 宿主只打一行 `progress-union (dsh-progress-union): failed to import:
 *     ERR_MODULE_NOT_FOUND ... plan-title.js`，随后整个插件（工具 / 斜杠命令 / 页签 /
 *     设置面）一起不出现；
 *   - 农场 `smoke` 只报 `not-activated`，看不出是缺件；
 *   - 仓内 `npm test` 全绿，因为测试是直接 import 仓根文件（磁盘上有），不走打包清单；
 *   - 旧的 `assert-pack.mjs` 也绿，因为它只查 `main` / `exports` / `dsh.*` 声明，
 *     不展开入口自己的相对 import。
 *
 * 断言语义（产品语义，不是当前实现）：**宿主真要加载的每个文件，都必须进包**。
 * 红绿：把 `plan-title.js` 从 `files[]` 删掉 → 本文件转红；加回去 → 复绿。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

/** `files[]` 条目覆盖某个相对路径吗？目录条目（含末尾 `/`）按前缀算。 */
function coveredBy(rel) {
  return (pkg.files || []).some((entry) => {
    const norm = String(entry).replace(/\\/g, '/')
    if (norm.endsWith('/')) return rel.startsWith(norm)
    return norm === rel || rel.startsWith(`${norm}/`)
  })
}

/** 入口声明：main + exports 目标 + dsh 里的一切相对路径。 */
function declaredEntries() {
  const out = new Set()
  const push = (value) => {
    if (typeof value !== 'string' || !value.startsWith('./') || value.endsWith('/')) return
    out.add(value.slice(2))
  }
  push(pkg.main)
  const walk = (node) => {
    if (typeof node === 'string') push(node)
    else if (node && typeof node === 'object') for (const v of Object.values(node)) walk(v)
  }
  walk(pkg.exports)
  walk(pkg.dsh)
  return [...out].sort()
}

/** 从入口递归展开相对 import（纯静态，不 require，不跑 npm pack）。 */
function reachableImports(entries) {
  const seen = new Map()
  const queue = entries.map((e) => e.replace(/\\/g, '/'))
  while (queue.length > 0) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    seen.set(rel, true)
    if (!/\.(?:js|mjs|cjs)$/.test(rel)) continue
    const abs = path.join(ROOT, rel)
    if (!fs.existsSync(abs)) continue
    const src = fs.readFileSync(abs, 'utf8')
    for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const spec = m[1]
      if (!/\.(?:js|mjs|cjs)$/.test(spec)) continue
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)))
    }
  }
  return [...seen.keys()].sort()
}

test('入口的相对 import 全部被 files[] 覆盖（plan-title.js 事故的回归闸）', () => {
  const entries = declaredEntries()
  assert.ok(entries.length > 0, 'package.json 没有声明任何入口')
  const loadable = reachableImports(entries)
  assert.ok(loadable.includes('plan-title.js'), 'index.js 应当 import ./plan-title.js —— 若这条断了，说明真源搬家了，本闸要跟着改')

  // `package.json` 是 npm 无条件入包的文件（不受 files[] 约束），也是 exports 里的
  // 一个入口；把它排除在「清单覆盖」比对之外，否则这条闸永远红。
  const uncovered = loadable.filter((rel) => rel !== 'package.json' && !coveredBy(rel))
  assert.deepEqual(uncovered, [], `以下文件会被宿主加载但不在 files[] 里（装上就是 ERR_MODULE_NOT_FOUND）：\n  - ${uncovered.join('\n  - ')}`)
})

test('每个相对 import 在磁盘上真的存在（构建产物缺件则测试先红）', () => {
  const missing = reachableImports(declaredEntries()).filter((rel) => !fs.existsSync(path.join(ROOT, rel)))
  assert.deepEqual(missing, [], `以下 import 指向的文件不在磁盘上（先 npm run build？）：\n  - ${missing.join('\n  - ')}`)
})
