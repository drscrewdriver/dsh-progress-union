#!/usr/bin/env node
/**
 * 现场验收脚本（task_24 / task_25 的可执行替代）：
 * 读宿主进程真实落盘的 progress_union 会话记录，核对「镜像条数 = 板项数」与轮提示形态。
 *
 * 用法：
 *   node scripts/verify-live-mirror.mjs                 # 检查全部会话
 *   node scripts/verify-live-mirror.mjs --session <sid> # 只看某个会话
 *   node scripts/verify-live-mirror.mjs --min-items 20  # 只检查板项 >= N 的会话（默认 20）
 *
 * 退出码：0 = 新版形态且镜像条数正确；1 = 发现问题（旧版形态 / 条数不符 / 无样本）。
 *
 * 为什么这样验：镜像写入只在真实 agent 回合里发生，单元测试只能证明函数逻辑；
 * 本脚本读的是宿主进程**实际写下的**记录，因此能区分「进程仍是旧代码」与「新代码没生效」。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
function argOf(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const onlySession = argOf('--session', '')
const minItems = Number(argOf('--min-items', '20')) || 20
const MIRROR_LIMIT_HINT = 50

const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const dir = path.join(home, 'storages', 'progress_union', 'sessions')

function decodeName(file) {
  const base = file.replace(/\.json$/, '')
  try {
    const sid = Buffer.from(base + '==='.slice(0, (4 - (base.length % 4)) % 4), 'base64').toString('utf8')
    return /^session-/.test(sid) ? sid : ''
  } catch (_err) { return '' }
}

if (!fs.existsSync(dir)) {
  console.log(JSON.stringify({ ok: false, reason: 'storage-dir-missing', dir }, null, 2))
  process.exit(1)
}

const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
const rows = []
for (const name of files) {
  const sid = decodeName(name)
  if (onlySession && sid !== onlySession) continue
  let rec = null
  try { rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).record } catch (_err) { continue }
  if (!rec || !Array.isArray(rec.items)) continue
  const total = rec.items.length
  if (total < minItems) continue
  const m = rec.todoMirror || {}
  const hasNewShape = Object.prototype.hasOwnProperty.call(m, 'total')
  const expect = Number(m.limit) > 0 ? Math.min(total, Number(m.limit)) : Math.min(total, MIRROR_LIMIT_HINT)
  rows.push({
    sessionId: sid,
    file: name,
    revision: rec.revision,
    boardItems: total,
    mirrorCount: Number(m.count) || 0,
    mirrorTotal: hasNewShape ? Number(m.total) || 0 : null,
    mirrorTruncated: hasNewShape ? Boolean(m.truncated) : null,
    mirrorError: hasNewShape ? String(m.error || '') : null,
    mirroredAt: Number(m.at) || 0,
    expectCount: expect,
    newShape: hasNewShape,
    countOk: (Number(m.count) || 0) === expect,
  })
}

if (rows.length === 0) {
  console.log(JSON.stringify({ ok: false, reason: 'no-board-with-' + minItems + '-items', dir }, null, 2))
  process.exit(1)
}

const bad = rows.filter((r) => !r.newShape || !r.countOk)
console.log(JSON.stringify({ ok: bad.length === 0, checked: rows.length, rows, bad: bad.map((r) => r.sessionId) }, null, 2))
process.exit(bad.length === 0 ? 0 : 1)
