/**
 * 0.18.2 R1 验收：/ops op:prune =「清理已完成」集合动作。
 * 现场：板 27 项全 done、镜像 50 槽占满，用户一句「清理旧完成todo槽」被
 * ① guardRemovals（要逐项点名）② ops 单次 8 条上限 一起挡死。
 * 这里锁死：集合语义一次落盘、只清 done、可撤销、零 LLM、ops 关着也能用。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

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

const doneBoard = (n) => Array.from({ length: n }, (_, i) => mkItem('done-' + i, { status: 'done', percent: 100, order: i, closedAt: 1000 + i }))

test('op:prune：66 项 done 单批清空（超过模型面 50 条上限也不打折），doing/todo/blocked 原样', async () => {
  const items = [
    ...doneBoard(66),
    mkItem('在跑', { status: 'doing', percent: 40, order: 200 }),
    mkItem('待办', { status: 'todo', order: 201 }),
    mkItem('受阻', { status: 'blocked', order: 202 }),
  ]
  const calls = []
  const harness = await booted({ seed: seeded(items), calls })

  const res = await ops(harness, { op: 'prune' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, true)
  assert.equal(res.json.changes.length, 66, '66 项 done 必须一次清完')
  assert.ok(res.json.changes.every((change) => change.removed === true))
  assert.ok(res.json.undoBatchId, '集合删除必须带撤销批次号')
  assert.equal(calls.length, 0, 'prune 是本地确定性动作，零 LLM')

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 3)
  assert.deepEqual(snap.items.map((item) => item.status).sort(), ['blocked', 'doing', 'todo'])
  assert.equal(snap.revision, 8)
})

test('op:prune：无 done 时 applied:false、revision 不动、不伪造撤销批次', async () => {
  const harness = await booted({ seed: seeded([mkItem('在跑', { status: 'doing' }), mkItem('待办')]) })
  const before = await snapshot(harness)
  const res = await ops(harness, { op: 'prune' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, false)
  assert.equal(res.json.changes.length, 0)
  assert.equal(res.json.undoBatchId, undefined)
  assert.match(String(res.json.answer), /没有已完成项/)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision)
  assert.equal(after.items.length, before.items.length)
})

test('undo：prune 的批次可逐字还原 66 项（id/title/status/order 全一致）', async () => {
  const items = doneBoard(66)
  const harness = await booted({ seed: seeded(items) })
  const before = (await snapshot(harness)).items
  const res = await ops(harness, { op: 'prune' })
  assert.equal(res.json.applied, true)
  assert.equal((await snapshot(harness)).items.length, 0)

  const back = await undo(harness, res.json.undoBatchId)
  assert.equal(back.status, 200, JSON.stringify(back.json))
  assert.equal(back.json.ok, true)
  assert.equal(back.json.undone, 66)
  assert.deepEqual(back.json.partial, [])

  const pick = (item) => ({ id: item.id, title: item.title, status: item.status, percent: item.percent, order: item.order })
  assert.deepEqual(
    (await snapshot(harness)).items.map(pick).sort((a, b) => a.order - b.order),
    before.map(pick).sort((a, b) => a.order - b.order),
  )
  assert.equal(harness.records[STORAGE_KEY].undoLog.length, 0, '撤销后该批次必须出环')
})

test('op:prune 幂等：连清两次，第二次 0 变更', async () => {
  const harness = await booted({ seed: seeded(doneBoard(12)) })
  const first = await ops(harness, { op: 'prune' })
  assert.equal(first.json.changes.length, 12)
  const second = await ops(harness, { op: 'prune' })
  assert.equal(second.json.applied, false)
  assert.equal(second.json.changes.length, 0)
  assert.equal(second.json.stats.done, 0)
})

test('op:prune：dryRun 只回清单不落盘，板与 revision 都不动', async () => {
  const harness = await booted({ seed: seeded(doneBoard(5)) })
  const before = await snapshot(harness)
  const res = await ops(harness, { op: 'prune', dryRun: true })
  assert.equal(res.json.ok, true)
  assert.equal(res.json.applied, false)
  assert.equal(res.json.changes.length, 5)
  assert.equal(res.json.undoBatchId, '')
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision)
  assert.equal(after.items.length, 5)
})

test('op:prune：keep 保留最近 N 条 done，只清更早的', async () => {
  const harness = await booted({ seed: seeded(doneBoard(6)) })
  const res = await ops(harness, { op: 'prune', keep: 2 })
  assert.equal(res.json.changes.length, 4)
  assert.equal(res.json.stats.kept, 2)
  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 2)
  assert.deepEqual(snap.items.map((item) => item.title).sort(), ['done-4', 'done-5'])
})

test('mutate 的集合语义：一句「清理旧完成todo槽 todo槽50顶满了」→ 本地 prune，模型零调用', async () => {
  const items = [
    ...doneBoard(27),
    mkItem('正在收尾', { status: 'doing', percent: 90, order: 300 }),
  ]
  const calls = []
  const harness = await booted({ seed: seeded(items), calls })

  const res = await ops(harness, { op: 'mutate', question: '清理旧完成todo槽 todo槽50顶满了' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.via, 'prune', '集合语义必须走本地 prune，不许绕去 LLM')
  assert.equal(res.json.applied, true)
  assert.equal(res.json.changes.length, 27)
  assert.equal(calls.length, 0, '集合动作不花 token')
  assert.match(String(res.json.answer), /本地执行|未调用模型/)

  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.items[0].status, 'doing', '进行中的一项不许被清')
})

test('op:prune 属于本地动作：ops.enabled=false 也照常可用（不再整块 403）', async () => {
  const harness = await booted({ seed: seeded(doneBoard(3)), config: { ops: { enabled: false } } })
  const res = await ops(harness, { op: 'prune' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.applied, true)
  // 对照：真正的 LLM 动作仍被 403 挡住
  const blocked = await ops(harness, { op: 'refine', question: '拆细一点' })
  assert.equal(blocked.status, 403)
})

test('prune 后宿主 todo 镜像写回 0 条（板空则镜像空）', async () => {
  const harness = await booted({ seed: seeded(doneBoard(4)) })
  await ops(harness, { op: 'prune' })
  // 镜像走 200ms 去抖：等到出现一条 todos=[] 的 todo/write 为止（最多 2s）。
  const deadline = Date.now() + 2000
  let empty = null
  while (Date.now() < deadline) {
    empty = harness.appends.find((entry) => entry.type === 'todo/write' && Array.isArray(entry.data && entry.data.todos) && entry.data.todos.length === 0)
    if (empty) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(empty, '清理完必须把空清单推回宿主镜像（不能留着 4 条 done 占槽）')
})
