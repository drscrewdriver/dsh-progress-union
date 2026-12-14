/**
 * 0.18.0 R2 写板路径的结构契约：写一次板不 fetch、不为写板重扫计划；
 * 排障埋点 timing.lastApplyMs 只落存储记录，不进模型上下文。
 *
 * 0.24.0：applyChanges 随板域搬进 src/host/board.ts（仓根 index.js 只剩 re-export），
 * 结构断言改为读真源文件；断言的边界仍是「applyChanges 体 → undoBatch 之前」。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-writepath-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

const indexFile = fileURLToPath(new URL('../src/host/board.ts', import.meta.url))

async function boot() {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

const update = (h, args) => h.toolMap.get('progress_update').definition.execute(args, { agent: h.agent })

function applyChangesSource() {
  const src = fs.readFileSync(indexFile, 'utf8')
  const start = src.indexOf('async function applyChanges({')
  assert.ok(start > 0, 'applyChanges 必须存在')
  const end = src.indexOf('* 0.18.0 R3（Phase 5）：按 batchId', start)
  assert.ok(end > start, 'applyChanges 的边界必须可定位')
  return src.slice(start, end)
}

test('写板路径不发起任何 fetch（写板是纯本地/存储动作）', () => {
  const body = applyChangesSource()
  assert.doesNotMatch(body, /\bfetch\(/, 'applyChanges 内不得出现 fetch 调用')
})

test('写板不重扫计划：applyChanges 内不调用 scanPlan（计划扫描走缓存/别的路径）', () => {
  const body = applyChangesSource()
  assert.doesNotMatch(body, /scanPlan\(/, 'applyChanges 内不得为了写板重扫 tasks.md')
})

test('timing.lastApplyMs 落存储记录且不进快照', async () => {
  const h = await boot()
  await update(h, { changes: [{ title: '计时用例', status: 'todo' }] })
  const record = Object.values(h.records).find((r) => r && r.sessionId === SESSION)
  assert.ok(record, '存储记录必须存在')
  assert.equal(typeof record.timing.lastApplyMs, 'number')
  assert.ok(record.timing.lastApplyMs >= 0)
  assert.equal(typeof record.timing.lastAt, 'number')
  assert.equal(record.timing.lastRecords, 1)
  const res = await callRoute(h, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  const snap = res.json()
  assert.equal('timing' in snap, false, '排障埋点不得进快照（不占模型上下文）')
})
