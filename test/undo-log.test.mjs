/**
 * 0.18.0 R4 统一撤销环验收：
 *  - 旧记录写在 tidyLog 键下：读到即搬进 undoLog，仍可按 batchId 撤销（零迁移脚本）；
 *  - origin=ops 且含 remove：整批写 before 快照，回执带 undoBatchId；
 *  - POST /progress-union/ops/undo 与 /tidy/undo 共用同一条撤销环。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

const OPS = '/progress-union/ops'
const UNDO = '/progress-union/ops/undo'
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

function llmMock(reply) {
  return {
    async *stream() {
      yield { type: 'text-delta', text: reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function booted({ seed, reply = '{}' } = {}) {
  const harness = createHarness({
    seed,
    llm: llmMock(reply),
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
    },
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, ...body }))
  return { status: res.status, json: res.json() }
}

async function undo(harness, batchId) {
  const res = await callRoute(harness, UNDO, jsonReq('POST', UNDO, { sessionId: SESSION, batchId }))
  return { status: res.status, json: res.json() }
}

test('旧板 tidyLog：读到即搬进 undoLog，仍可按 batchId 撤销（零迁移）', async () => {
  const gone = mkItem('旧标题', { id: 'p_old', order: 0 })
  const seed = seeded([], {
    tidyLog: [
      {
        batchId: 'legacy-1',
        at: 1,
        revision: 7,
        origin: 'tidy',
        records: [{ kind: 'remove', itemId: 'p_old', title: '旧标题', before: gone, after: null }],
      },
    ],
  })
  const harness = await booted({ seed })
  const res = await undo(harness, 'legacy-1')
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.undone, 1)

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.items[0].id, 'p_old')

  const rec = harness.records[STORAGE_KEY]
  assert.ok(Array.isArray(rec.undoLog), '落盘必须写新键 undoLog')
  assert.equal(Object.prototype.hasOwnProperty.call(rec, 'tidyLog'), false, '旧键搬完后不再回写')
})

test('origin=ops 含 remove：写 before 快照、回执带 undoBatchId，/ops/undo 还原误删', async () => {
  const keep = mkItem('保留任务', { id: 'p_keep', order: 0 })
  const victim = mkItem('临时任务', { id: 'p_kill', order: 1 })
  const harness = await booted({
    seed: seeded([keep, victim]),
    reply: JSON.stringify({ thinking: '按指令删除', changes: [{ kind: 'remove', id: 'p_kill' }], answer: '已删除 临时任务' }),
  })

  const res = await ops(harness, { op: 'mutate', question: '删除 临时任务' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, true)
  assert.ok(res.json.undoBatchId, 'ops 误删必须给撤销批次号')
  assert.equal((await snapshot(harness)).items.length, 1)

  const log = harness.records[STORAGE_KEY].undoLog
  assert.equal(log.length, 1)
  assert.equal(log[0].origin, 'ops')
  assert.equal(log[0].records[0].kind, 'remove')
  assert.equal(log[0].records[0].before.id, 'p_kill', '删除前必须留整条快照')

  const undone = await undo(harness, res.json.undoBatchId)
  assert.equal(undone.status, 200, JSON.stringify(undone.json))
  assert.equal(undone.json.undone, 1)
  const restored = await snapshot(harness)
  assert.equal(restored.items.length, 2)
  assert.ok(restored.items.some((item) => item.id === 'p_kill'))
})

test('ops 只改不删：不占撤销环（undoBatchId 为空）', async () => {
  const harness = await booted({
    seed: seeded([mkItem('某任务', { id: 'p_one', order: 0 })]),
    reply: JSON.stringify({ thinking: '', changes: [{ id: 'p_one', percent: 40 }], answer: '已更新' }),
  })
  const res = await ops(harness, { op: 'mutate', question: '把某任务改成 40%' })
  assert.equal(res.json.applied, true)
  assert.equal(res.json.undoBatchId, '')
  assert.equal(harness.records[STORAGE_KEY].undoLog.length, 0)
})

test('两条撤销入口共用一条环：tidy 批次可以走 /ops/undo 撤销', async () => {
  const items = Array.from({ length: 3 }, (_, i) => mkItem('重复标题', { order: i, updatedAt: i + 1 }))
  const harness = await booted({ seed: seeded(items) })
  const tidy = await ops(harness, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)
  assert.ok(tidy.json.undoBatchId)
  const undone = await undo(harness, tidy.json.undoBatchId)
  assert.equal(undone.json.ok, true)
  assert.equal(undone.json.undone, 2)
  assert.equal((await snapshot(harness)).items.length, 3)
})
