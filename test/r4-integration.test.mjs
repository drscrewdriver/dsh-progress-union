/**
 * 0.18.0 R4 集成复核（替代真机手工六条中的可自动化四条）：
 *  ① /ops 能看到长板深处的 B9（相关命中先占额度）；
 *  ③ tidy 可撤销（确定性整理 → 回执批次号 → undo 还原）；
 *  ⑤ 开思考后纠错指令不删项（remove 被 guardRemovals 丢弃并回执）；
 *  ⑥ 明确删除后 /ops/undo 能还原。
 * ② 镜像含 doing、④ complete 报错可照抄修复，分别由 mirror-fidelity.test.mjs /
 *   gate-details.test.mjs 套件覆盖（同一断言口径，不重复跑）。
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
let seq = 0
function mkItem(title, extra = {}) {
  seq += 1
  return {
    id: 'p_' + seq, title, status: 'todo', percent: 0, current: '', next: '', approach: '', note: '', group: '',
    order: seq, updatedAt: seq, updatedBy: 'agent', closedAt: 0, unit: '', targetTurns: 2, startedTurn: 0, touchedRound: 0,
    ...extra,
  }
}

function llmMock(reply, calls) {
  return {
    async *stream(options) {
      calls.push(options)
      yield { type: 'text-delta', text: reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function booted({ seed, reply = '{}', calls = [] } = {}) {
  const base = { version: 1, sessionId: SESSION, revision: 7, userRevision: 0, agentSeenRevision: 0, enabled: true, createdAt: 1, updatedAt: 1, items: [], userChanges: [], todoMirror: null, planSlug: '', archiveSeq: 0, archiveError: '', restoredFrom: null }
  const harness = createHarness({
    seed: { [SESSION]: { ...base, ...(seed || {}) } },
    llm: llmMock(reply, calls),
    config: { assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 }, ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] } },
  })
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

test('① 长板深处的 B9 必须出现在 /ops 的提示词里（相关命中先占额度）', async () => {
  const items = []
  for (let i = 0; i < 55; i += 1) items.push(mkItem('普通任务 ' + i, { order: i }))
  items.push(mkItem('B9 全量回归测试', { id: 'p_b9', order: 55, status: 'doing', percent: 40, current: '跑 tc 用例' }))
  const calls = []
  const harness = await booted({ seed: { items }, calls, reply: JSON.stringify({ answer: 'B9 正在跑 40%' }) })
  const res = await ops(harness, { op: 'ask', question: 'B9 现在什么状态？' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  const prompt = JSON.stringify(calls[0] || {})
  assert.match(prompt, /B9 全量回归测试/, '/ops 提示词必须带上 B9（不能只喂板头几项）')
})

test('③ tidy 可撤销：确定性整理 → undoBatchId → 逐字还原', async () => {
  const items = Array.from({ length: 6 }, (_, i) => mkItem('C2-1 镜像预算改状态优先', { order: i, updatedAt: i + 1 }))
  const harness = await booted({ seed: { items } })
  const tidy = await ops(harness, { op: 'tidy' })
  assert.equal(tidy.json.applied, true)
  assert.equal(tidy.json.changes.length, 5)
  assert.ok(tidy.json.undoBatchId)
  const undone = await callRoute(harness, UNDO, jsonReq('POST', UNDO, { sessionId: SESSION, batchId: tidy.json.undoBatchId }))
  assert.equal(undone.json().undone, 5)
  assert.equal((await snapshot(harness)).items.length, 6)
})

test('⑤ 纠错指令不删项：remove 被丢弃，回执说清', async () => {
  const victim = mkItem('临时任务', { id: 'p_v', order: 1 })
  const harness = await booted({
    seed: { items: [mkItem('保留任务', { id: 'p_k', order: 0 }), victim] },
    reply: JSON.stringify({ thinking: '这些任务已落后，清理掉', changes: [{ kind: 'remove', id: 'p_v' }], answer: '已同步' }),
  })
  const res = await ops(harness, { op: 'mutate', question: '这些任务都已经完成了，把进度同步一下' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.applied, false, '纠错不许变成删除')
  assert.equal((res.json.droppedRemoves || []).length, 1)
  assert.ok((await snapshot(harness)).items.some((item) => item.id === 'p_v'))
})

test('⑥ 明确删除后 /ops/undo 能还原', async () => {
  const harness = await booted({
    seed: { items: [mkItem('保留任务', { id: 'p_k', order: 0 }), mkItem('废弃任务', { id: 'p_rm', order: 1 })] },
    reply: JSON.stringify({ thinking: '按指令删除', changes: [{ kind: 'remove', id: 'p_rm' }], answer: '已删除 废弃任务' }),
  })
  const res = await ops(harness, { op: 'mutate', question: '删除 废弃任务' })
  assert.equal(res.json.applied, true, JSON.stringify(res.json))
  assert.ok(res.json.undoBatchId)
  assert.equal((await snapshot(harness)).items.length, 1)
  const undone = await callRoute(harness, UNDO, jsonReq('POST', UNDO, { sessionId: SESSION, batchId: res.json.undoBatchId }))
  assert.equal(undone.json().undone, 1)
  const items = (await snapshot(harness)).items
  assert.equal(items.length, 2)
  assert.ok(items.some((item) => item.id === 'p_rm'))
})
