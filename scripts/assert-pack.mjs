#!/usr/bin/env node
/**
 * assert-pack.mjs —— 打包清单断言（0.20.0 起）。
 *
 * 产物不入 git 之后，最典型的事故是「忘了 build 就发版」：npm 会老老实实把缺件的
 * 目录打成 tarball，发布成功、用户装上就是坏的。这里真的 `npm pack` 一次，检查宿主
 * 加载面（main / exports / dsh.*）指向的每个文件都在包里。
 *
 * 断言来源是本仓 package.json 自己，不另写一份清单——两份清单必然漂移。
 *
 * 0.26.1 补的第二层：只查 package.json 声明的入口是不够的。**入口自己的相对 import
 * 也是加载面**——0.19.0 起 `index.js` 就 `import './plan-title.js'`，而 `files[]` 里
 * 从来没有 `plan-title.js`；npm 老实打出一个缺件包（0.19.0 / 0.20.1 / 0.22.0 / 0.26.0
 * 全中），装上后宿主 `failed to import: ERR_MODULE_NOT_FOUND`，整插件（工具、命令、
 * 页签、设置面）一起消失，而冒烟只报一句 not-activated。所以这里从入口出发递归展开
 * 相对 import，把「真会被 require 到的文件」全部纳入比对。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

/** 宿主真正会加载的文件：主入口、每个 exports 目标、dsh 里声明的一切相对路径。 */
function requiredFiles() {
  const out = new Set()
  const push = (value) => {
    if (typeof value !== 'string') return
    if (!value.startsWith('./')) return
    if (value.endsWith('/')) return // 目录由打包器自己展开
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

/**
 * `npm pack --json` 的 stdout 并不纯净：`prepare` 钩子（star-version）会往里打一行
 * `star-version: already in sync (x.y.z)`，在 Linux 上 `--ignore-scripts` 也拦不住它。
 * 直接 JSON.parse 整段会炸成「Unexpected token 's', "star-versi"... is not valid JSON」。
 * 所以按「第一个 `{`/`[` 到最后一个对应括号」截取，并显式校验截出来的确实是对象。
 */
function extractJson(raw) {
  const text = String(raw)
  const starts = [text.indexOf('['), text.indexOf('{')].filter((i) => i >= 0)
  if (starts.length === 0) throw new Error(`assert-pack: npm pack 没有输出 JSON：${text.slice(0, 200)}`)
  const start = Math.min(...starts)
  const open = text[start]
  const close = open === '[' ? ']' : '}'
  const end = text.lastIndexOf(close)
  if (end <= start) throw new Error(`assert-pack: npm pack 输出的 JSON 不完整：${text.slice(start, start + 200)}`)
  return JSON.parse(text.slice(start, end + 1))
}

function packList() {
  // Windows 上直接起 npm.cmd 会 EINVAL（Node 的 spawn 不支持 .cmd 直连），CI 是 Linux
  // 却也走同一条代码路径——统一用 shell: true，args 是常量、无插值，不存在注入面。
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    stdio: 'pipe',
    encoding: 'utf8',
    shell: true,
    maxBuffer: 32 * 1024 * 1024,
  })
  const parsed = extractJson(raw)
  const entry = Array.isArray(parsed) ? parsed[0] : parsed
  const files = (entry && entry.files ? entry.files : []).map((f) => String(f.path).replace(/\\/g, '/'))
  if (files.length === 0) throw new Error('assert-pack: npm pack 返回的文件清单是空的')
  return new Set(files)
}

const required = requiredFiles()

/**
 * 从入口递归展开相对 import。只关心 `.js` 家族（本仓是纯 ESM，无扩展名省略的写法），
 * 路径一律按 posix 归一，避免 Windows 反斜杠混进包清单比对。
 */
function expandRelativeImports(entries) {
  const seen = new Set()
  const queue = entries.map((e) => e.replace(/\\/g, '/'))
  while (queue.length > 0) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    seen.add(rel)
    if (!/\.(?:js|mjs|cjs)$/.test(rel)) continue
    const abs = path.join(ROOT, rel)
    // 缺件的入口本身由上面的 required 比对负责报错；这里只展开存在的文件。
    if (!fs.existsSync(abs)) continue
    const src = fs.readFileSync(abs, 'utf8')
    for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const spec = m[1]
      if (!/\.(?:js|mjs|cjs)$/.test(spec)) continue
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)))
    }
  }
  return [...seen].sort()
}

const loadable = expandRelativeImports(required)
const present = packList()
const missing = [...new Set([...required, ...loadable])].filter((f) => !present.has(f))

if (missing.length > 0) {
  console.error(`assert-pack: 打包清单缺少宿主会加载的文件（先 npm run build？或补 files[]）：`)
  for (const f of missing) console.error(`  - ${f}`)
  process.exitCode = 1
} else {
  console.log(`assert-pack: ok — ${required.length} 个声明的入口 + ${loadable.length - required.filter((f) => loadable.includes(f)).length} 个入口内相对 import（共 ${loadable.length} 个加载面文件）都在包里（包内 ${present.size} 个文件）`)
}
