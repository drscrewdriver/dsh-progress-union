#!/usr/bin/env node
/**
 * assert-pack.mjs —— 打包清单断言（0.20.0 起）。
 *
 * 产物不入 git 之后，最典型的事故是「忘了 build 就发版」：npm 会老老实实把缺件的
 * 目录打成 tarball，发布成功、用户装上就是坏的。这里真的 `npm pack` 一次，检查宿主
 * 加载面（main / exports / dsh.*）指向的每个文件都在包里。
 *
 * 断言来源是本仓 package.json 自己，不另写一份清单——两份清单必然漂移。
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
  const parsed = JSON.parse(raw)
  const entry = Array.isArray(parsed) ? parsed[0] : parsed
  const files = (entry && entry.files ? entry.files : []).map((f) => String(f.path).replace(/\\/g, '/'))
  return new Set(files)
}

const required = requiredFiles()
const present = packList()
const missing = required.filter((f) => !present.has(f))

if (missing.length > 0) {
  console.error(`assert-pack: 打包清单缺少宿主会加载的文件（先 npm run build？）：`)
  for (const f of missing) console.error(`  - ${f}`)
  process.exitCode = 1
} else {
  console.log(`assert-pack: ok — ${required.length} 个宿主加载面文件都在包里（共 ${present.size} 个文件）`)
}
