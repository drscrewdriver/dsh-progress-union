#!/usr/bin/env node
/**
 * typecheck.mjs —— 两半类型检查的总入口。
 *
 * 宿主半（tsconfig.json）永远检查；浏览器半（tsconfig.client.json）只有在
 * `src/client/` 里真的存在 TS 源时才检查。
 *
 * 为什么需要这层判断：`tsc` 的 include 匹配不到任何文件会直接报 TS18003，
 * 而客户端半要到 0.22.0 才从手写的 `client.js`（单 factory 闭包）搬进 `src/client/`。
 * 与其塞一个假占位文件把闸门骗绿，不如在这里**明说**当前还没迁、并且不假装检查过。
 *
 * 退出码：任何一半失败 → 非 0（CI 直接红）。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 直接走 typescript 的 JS 入口（node tsc）：Windows 上 execFileSync 起不了 .cmd，
// 报错还是空 stdout/stderr（EINVAL），排查成本远高于绕开它。
const TSC_ENTRY = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')

function hasClientSources() {
  const dir = path.join(ROOT, 'src', 'client')
  if (!fs.existsSync(dir)) return false
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (/\.tsx?$/.test(entry.name)) return true
    }
  }
  return false
}

function run(label, project) {
  process.stdout.write(`typecheck: ${label} (${project}) … `)
  const res = spawnSync(process.execPath, [TSC_ENTRY, '-p', project, '--noEmit'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'pipe',
  })
  if (res.status === 0) {
    process.stdout.write('ok\n')
    return true
  }
  process.stdout.write('FAILED\n')
  const out = [res.stdout, res.stderr].filter(Boolean).map(String).join('\n').trim()
  if (out) process.stderr.write(`${out}\n`)
  else process.stderr.write(`typecheck: ${label} exited ${res.status} ${res.signal || ''} with no output\n`)
  return false
}

let ok = run('host', 'tsconfig.json')
if (hasClientSources()) {
  ok = run('client', 'tsconfig.client.json') && ok
} else {
  // 0.20.0–0.21.x 的真实状态：浏览器半仍是手写 client.js，没有可检查的 TS 源。
  // 这一行必须留在输出里，避免「typecheck 全绿」被误读成「客户端半也过了类型检查」。
  console.log('typecheck: client SKIPPED — src/client/ 还没有 TS 源（0.22.0 起接入）')
}
process.exitCode = ok ? 0 : 1
