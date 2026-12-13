/**
 * 0.18.0 R3（Phase 5）op:tidy 落地验收：
 *  - /ops op:tidy 走确定性 planTidy + validateTidy，零 LLM；
 *  - 8 条重复项落成 1 条，回执带 undoBatchId；
 *  - tidyLog 撤销环保留最近 10 批（纯函数 12 → 10）；
 *  - /progress-union/tidy/undo 逐字还原整批；批后被改过的项记 undo-partial 不覆盖。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { appendTidyBatch } = await import('../index.js')
const { archiveDir, readIndex, readArchiveVersion, isArchive } = await import('../archive.js')

const OPS = '/progress-union/ops'
const UNDO = '/progress-union/tidy/undo'
const STORAGE_KEY = Buffer.from(SESSION, 'utf8').toString('base64url')

let seq = 0
function mkItem(title, extra = {}) {
  seq += 1
  return {
    id: 'p_' + seq,
    title,
    status: 'todo',
    percent: 0,
    current: '',
    next: '',
    approach: '',
    note: '',
    group: '',
    order: seq,
    updatedAt: seq,
    updatedBy: 'agent',
    closedAt: 0,
    unit: '',
    targetTurns: 2,
    startedTurn: 0,
    touchedRound: 0,
    ...extra,
  }
}

function seeded(items, extra = {}) {
  return {
    [SESSION]: {
      version: 1,
      sessionId: SESSION,
      revision: 7,
      userRevision: 0,
      agentSeenRevision: 0,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      items,
      userChanges: [],
      todoMirror: null,
      planSlug: '',
      archiveSeq: 0,
      archiveError: '',
      restoredFrom: null,
      ...extra,
    },
  }
}

function llmMock(calls) {
  return {
    async *stream(options) {
      calls.push(options)
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function booted({ seed, calls = [], config = {} } = {}) {
  const harness = createHarness({ seed, llm: llmMock(calls), config: { ops: { enabled: false }, ...config } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, ...body }))
  return { status: res.status, json: res.json() }
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}

async function undo(harness, batchId) {
  const res = await callRoute(harness, UNDO, jsonReq('POST', UNDO, { sessionId: SESSION, batchId }))
  return { status: res.status, json: res.json() }
}

test('op:tidy：8 条 C2-1 重复项落成 1 条，零 LLM，回执带 undoBatchId', async () => {
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const calls = []
  const harness = await booted({ seed: seeded(items), calls })

  const res = await ops(harness, { op: 'tidy' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, true)
  assert.equal(res.json.changes.length, 7, '8 条相同标题应删掉 7 条')
  assert.ok(res.json.changes.every((change) => change.removed === true))
  assert.ok(res.json.undoBatchId, '回执必须带撤销批次号')
  assert.equal(calls.length, 0, 'tidy 是本地确定性动作，不许调用 LLM')

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.revision, 8)

  // 撤销环已落盘（persist 写的是 clone，读回存储记录确认结构）
  const log = harness.records[STORAGE_KEY].undoLog
  assert.equal(log.length, 1)
  assert.equal(log[0].batchId, res.json.undoBatchId)
  assert.equal(log[0].records.length, 7)
  assert.ok(log[0].records.every((record) => record.before && record.before.title === 'C2-1 镜像预算改状态优先'))
})

test('undo：按 batchId 逐字还原整批（7 条删掉的项原样回来），重复撤销报 BATCH_NOT_FOUND', async () => {
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const harness = await booted({ seed: seeded(items) })
  const before = (await snapshot(harness)).items

  const tidy = await ops(harness, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)
  const after = await snapshot(harness)
  assert.equal(after.items.length, 1)

  const res = await undo(harness, tidy.json.undoBatchId)
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.undone, 7)
  assert.deepEqual(res.json.partial, [])

  const restored = await snapshot(harness)
  assert.equal(restored.items.length, 8)
  assert.equal(restored.revision, after.revision + 1)
  // 逐字还原：id/title/status/percent/order 全部一致
  const pick = (item) => ({ id: item.id, title: item.title, status: item.status, percent: item.percent, order: item.order })
  assert.deepEqual(restored.items.map(pick).sort((a, b) => a.order - b.order), before.map(pick).sort((a, b) => a.order - b.order))
  assert.equal(harness.records[STORAGE_KEY].undoLog.length, 0, '撤销后该批次必须出环')

  const again = await undo(harness, tidy.json.undoBatchId)
  assert.notEqual(again.status, 200)
  assert.equal(again.json.ok, false)
  assert.match(String(again.json.error), /找不到该整理批次/)
})

test('undo-partial：批后被改过的项不覆盖，回执列出它', async () => {
  // done 孪生：同标题一条 done 一条 todo → tidy 把 todo close 成 done（edit 记录）
  const harness = await booted({
    seed: seeded([
      mkItem('C2-1 镜像预算改状态优先', { status: 'done', percent: 100, order: 0 }),
      mkItem('C2-1 镜像预算改状态优先', { order: 1 }),
    ]),
  })
  const tidy = await ops(harness, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)
  assert.equal(tidy.json.changes.length, 1)
  const editedId = tidy.json.changes[0].id

  // 整理之后，用户又把这层进度改成 60%：撤销不许把它抹回 done/100
  const act = await callRoute(harness, '/progress-union/action', jsonReq('POST', '/progress-union/action', { sessionId: SESSION, changes: [{ id: editedId, current: '整理之后又补的一句' }] }))
  assert.equal(act.json().ok, true)

  const res = await undo(harness, tidy.json.undoBatchId)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.undone, 0)
  assert.equal(res.json.partial.length, 1)
  assert.equal(res.json.partial[0].id, editedId)
  assert.equal(res.json.partial[0].reason, 'changed-after-tidy')

  const snap = await snapshot(harness)
  const item = snap.items.find((entry) => entry.id === editedId)
  assert.equal(item.current, '整理之后又补的一句', '批后改动必须原样保留')
})

test('op:tidy 无可整理项：ok:true / applied:false / 零改动，且不动 revision', async () => {
  const harness = await booted({ seed: seeded([mkItem('唯一项')]) })
  const res = await ops(harness, { op: 'tidy' })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, false)
  assert.deepEqual(res.json.changes, [])
  assert.equal(res.json.answer, '没有可整理项')
  assert.equal((await snapshot(harness)).revision, 7)
})

test('撤销环（appendTidyBatch）：连续 12 批只留最近 10 批', () => {
  let log = []
  for (let i = 1; i <= 12; i += 1) log = appendTidyBatch(log, { batchId: 'b' + i })
  assert.equal(log.length, 10)
  assert.deepEqual(log.map((batch) => batch.batchId), ['b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11', 'b12'])
})

test('撤销环随 persist 落盘：重启（用存储记录重建）后仍能按 batchId 撤销', async () => {
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const first = await booted({ seed: seeded(items) })
  const tidy = await ops(first, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)

  // 重启：把落盘记录当 seed 重新起一个 harness
  const restarted = createHarness({ seed: first.records, llm: llmMock([]), config: { ops: { enabled: false } } })
  await restarted.run()
  const snap = await snapshot(restarted)
  assert.equal(snap.items.length, 1, '落盘后板上仍是 1 条')

  const res = await undo(restarted, tidy.json.undoBatchId)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.undone, 7)
  assert.equal((await snapshot(restarted)).items.length, 8)
})

test('归档：整理批次落 reason:tidy 并带 batchId', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-'))
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const harness = await booted({ seed: seeded(items), config: { archiveRoot: root } })
  const tidy = await ops(harness, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)

  // 归档写盘走 200ms 去抖
  await new Promise((resolve) => setTimeout(resolve, 350))
  await new Promise((resolve) => setImmediate(resolve))

  const dir = archiveDir(root, SESSION)
  const index = readIndex(dir)
  assert.ok(index && index.versions.length >= 1, '整理后必须落一版归档')
  assert.equal(index.versions[index.versions.length - 1].reason, 'tidy')
  const entry = readArchiveVersion(dir, index.headSeq)
  assert.equal(entry.reason, 'tidy')
  assert.equal(entry.tidy.batchId, tidy.json.undoBatchId)
  // 0.18.0 R4：追加 undo 摘要（batchId + origin + 前 20 条变更），版本握手不破。
  assert.equal(isArchive(entry), true, '追加字段后仍必须过 isArchive')
  assert.equal(entry.undo.batchId, tidy.json.undoBatchId)
  assert.equal(entry.undo.origin, 'tidy')
  assert.equal(entry.undo.changes.length, 7, '7 条删除都要留 kind/itemId/title')
  assert.ok(entry.undo.changes.every((change) => change.kind === 'remove' && change.itemId && change.title))
})

function observerTick(harness) {
  const fn = harness.contexts.get('progress-union-observer')
  assert.ok(fn, 'progress-union-observer 上下文必须注册')
  return fn()
}

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 30))
  await new Promise((resolve) => setImmediate(resolve))
}

test('后台自动整理 auto=false：只存 pendingTidy，板一个字不动', async () => {
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const harness = await booted({
    seed: seeded(items),
    config: { ops: { enabled: false, tidy: { auto: false, everyMs: 0 } } },
  })
  observerTick(harness)
  await settle()

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 8, 'auto=false 不得改板')
  assert.equal(snap.revision, 7)
  assert.equal(snap.tidy.pending, true)
  assert.equal(snap.tidy.pendingCount, 7)
  assert.equal(snap.tidy.undoable, 0, '没落盘就没有可撤销批次')
})

test('后台自动整理 auto=true：落盘且回执可撤销（batchId 在快照里）', async () => {
  const items = Array.from({ length: 8 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const harness = await booted({
    seed: seeded(items),
    config: { ops: { enabled: false, tidy: { auto: true, everyMs: 0 } } },
  })
  observerTick(harness)
  await settle()

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.revision, 8)
  assert.equal(snap.tidy.pending, false)
  assert.equal(snap.tidy.undoable, 1)
  assert.ok(snap.tidy.lastBatchId, '自动整理也必须留在撤销环里')

  const res = await undo(harness, snap.tidy.lastBatchId)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.undone, 7)
  assert.equal((await snapshot(harness)).items.length, 8)
})

test('用户手改优先：updatedBy=user 的项在 tidy 前后一字不动', async () => {
  const before = mkItem('C2-1 镜像预算改状态优先', { order: 0, updatedBy: 'agent', updatedAt: 5 })
  const userItem = mkItem('C2-1 镜像预算改状态优先', { order: 1, updatedBy: 'user', updatedAt: 9, percent: 40, current: '用户自己写的' })
  const harness = await booted({ seed: seeded([before, userItem]) })
  const snapshotBefore = (await snapshot(harness)).items.find((item) => item.id === userItem.id)

  const res = await ops(harness, { op: 'tidy' })
  assert.equal(res.json.ok, true)
  // 同标题但重复项是用户手改过的那条 → 跳过，而不是覆盖
  assert.equal(res.json.ops, 0)
  assert.equal(res.json.skipped[0].reason, 'user-edited')

  const snapshotAfter = (await snapshot(harness)).items.find((item) => item.id === userItem.id)
  assert.deepEqual(snapshotAfter, snapshotBefore, '用户手改项必须逐字段不变')
})
