/**
 * scripts/verify-live-mirror.mjs 的断言：现场验收工具自己必须可判真伪。
 *
 * 背景：task_24 要求「真实宿主里 todoMirror.count 等于板项数」。这条只能读宿主
 * 实际落盘的会话记录来判断，所以把判断逻辑做成脚本后，脚本本身要有用例兜住——
 * 否则旧形态记录（只有 count=12、没有 total/truncated）会被误判成通过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, '..', 'scripts', 'verify-live-mirror.mjs')

function makeHome(records) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pu-live-'))
  const dir = path.join(home, 'storages', 'progress_union', 'sessions')
  fs.mkdirSync(dir, { recursive: true })
  for (const rec of records) {
    const key = Buffer.from(rec.sessionId).toString('base64').replace(/=+$/, '')
    fs.writeFileSync(path.join(dir, key + '.json'), JSON.stringify({ version: 1, record: rec }), 'utf8')
  }
  return home
}

function run(home, extra = []) {
  const res = spawnSync(process.execPath, [SCRIPT, ...extra], {
    env: { ...process.env, DSH_HOME: home },
    encoding: 'utf8',
  })
  let parsed = null
  try { parsed = JSON.parse(res.stdout) } catch (_err) {}
  return { code: res.status, out: parsed, raw: res.stdout }
}

function boardOf(n, mirror) {
  return {
    sessionId: 'session-00000000-0000-4000-8000-000000000001',
    revision: 3,
    items: Array.from({ length: n }, (_, i) => ({ id: 'i' + i, title: 'task_' + i, status: 'todo' })),
    todoMirror: mirror,
  }
}

test('新版形态且条数正确 → ok:true、退出码 0', () => {
  const home = makeHome([boardOf(33, { hash: 'h', at: 1, count: 33, total: 33, truncated: false, error: '' })])
  const r = run(home)
  assert.equal(r.code, 0, r.raw)
  assert.equal(r.out.ok, true)
  assert.equal(r.out.rows[0].boardItems, 33)
  assert.equal(r.out.rows[0].mirrorCount, 33)
  assert.equal(r.out.rows[0].newShape, true)
  fs.rmSync(home, { recursive: true, force: true })
})

test('旧形态（无 total/truncated、count 停在 12）→ ok:false、退出码 1', () => {
  const home = makeHome([boardOf(33, { hash: 'h', at: 1, count: 12, unsupported: false })])
  const r = run(home)
  assert.equal(r.code, 1, r.raw)
  assert.equal(r.out.ok, false)
  assert.equal(r.out.rows[0].newShape, false)
  assert.equal(r.out.rows[0].countOk, false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('超上限：68 项板 + 镜像 50 条 truncated=true → 视为正确', () => {
  const home = makeHome([boardOf(68, { hash: 'h', at: 1, count: 50, total: 68, truncated: true, error: '' })])
  const r = run(home)
  assert.equal(r.code, 0, r.raw)
  assert.equal(r.out.ok, true)
  assert.equal(r.out.rows[0].expectCount, 50)
  assert.equal(r.out.rows[0].mirrorTruncated, true)
  fs.rmSync(home, { recursive: true, force: true })
})

test('板项不足 min-items 时不作样本 → ok:false、reason 指明无样本', () => {
  const home = makeHome([boardOf(5, { hash: 'h', at: 1, count: 5, total: 5, truncated: false, error: '' })])
  const r = run(home)
  assert.equal(r.code, 1, r.raw)
  assert.equal(r.out.ok, false)
  assert.match(String(r.out.reason), /no-board-with-20-items/)
  fs.rmSync(home, { recursive: true, force: true })
})
