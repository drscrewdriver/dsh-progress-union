/**
 * 0.18.0 R2 写板语义：删除方言归一、零改动自证、写板收据（effectState/verified）。
 * 事故：schema 写着 kind:remove 等价 remove:true，实现只认后者 → kind:'remove' 掉进编辑
 * 分支静默 noop；模型以为删了，下一步照旧引用该任务。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, callRoute, jsonReq } = await import('./harness.mjs')

async function booted({ seed } = {}) {
  const harness = createHarness(seed ? { seed } : {})
  await harness.run()
  await callRoute(harness, '/progress-union/active', { method: 'POST', url: '/progress-union/active', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, active: true, source: 'command' }) })
  return harness
}

const execUpdate = (harness, args) => harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

test('删除方言：kind:"remove" 与 remove:true 等价（都真的删掉并计数）', async () => {
  const harness = await booted()
  const added = await execUpdate(harness, { changes: [{ title: '删除方言用例', status: 'todo' }] })
  const id = added.changed[0].id
  const byKind = await execUpdate(harness, { changes: [{ id, kind: 'remove' }] })
  assert.equal(byKind.effectState, 'applied', 'kind:remove 必须被当成删除，不得静默 noop')
  assert.equal(byKind.verified.removed, 1)
  assert.equal(byKind.changed[0].removed, true)
  assert.equal((await snapshot(harness)).items.length, 0)
  // 旧方言仍然有效（不能为了新写法砍掉既有契约）
  await execUpdate(harness, { changes: [{ title: '旧方言用例', status: 'todo' }] })
  const id2 = (await snapshot(harness)).items[0].id
  const byFlag = await execUpdate(harness, { changes: [{ id: id2, remove: true }] })
  assert.equal(byFlag.verified.removed, 1)
  assert.equal((await snapshot(harness)).items.length, 0)
})

test('零改动：ok:true 但 effectState=noop + warning，revision 不动', async () => {
  const harness = await booted()
  const added = await execUpdate(harness, { changes: [{ title: '零改动用例', status: 'todo' }] })
  const id = added.changed[0].id
  const revBefore = added.revision
  const noop = await execUpdate(harness, { changes: [{ id }] })
  assert.equal(noop.ok, true)
  assert.equal(noop.effectState, 'noop', '只传 id 没有任何字段变化时必须自报 noop')
  assert.equal(noop.revision, revBefore, 'noop 不得推进 revision')
  assert.deepEqual(noop.verified, { added: 0, edited: 0, removed: 0, boardDigest: noop.verified.boardDigest })
  assert.ok(noop.warnings.some((w) => w.includes('没有字段变化')), '必须提示零改动并指向 remove:true')
  assert.ok(noop.warnings.some((w) => w.includes('remove:true')), 'warning 要给出删除的正确写法')
})

test('changes:[] 是「确认已看板」：不报零改动 warning', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '确认用例', status: 'todo' }] })
  const ack = await execUpdate(harness, { changes: [] })
  assert.equal(ack.ok, true)
  assert.equal(ack.effectState, 'noop')
  assert.deepEqual(ack.warnings, [], '空确认不该背上「没有字段变化」的噪音')
})

test('写板收据：计数与快照一致，boardDigest 稳定且随板变化', async () => {
  const harness = await booted()
  const one = await execUpdate(harness, { changes: [{ title: '收据用例 A', status: 'todo' }, { title: '收据用例 B', status: 'todo' }] })
  assert.equal(one.verified.added, 2)
  assert.equal(one.verified.edited, 0)
  assert.equal(one.verified.removed, 0)
  const snap = await snapshot(harness)
  assert.equal(one.verified.added, snap.items.length)
  const a = snap.items.find((item) => item.title === '收据用例 A')
  // 同一块板：再写一次同样内容 → digest 不变（digest 只看板状态，不看写了什么）
  const noop = await execUpdate(harness, { changes: [{ id: a.id }] })
  assert.equal(noop.verified.boardDigest, one.verified.boardDigest)
  // 板变了 → digest 变
  const edited = await execUpdate(harness, { changes: [{ id: a.id, status: 'doing', percent: 40 }] })
  assert.equal(edited.verified.edited, 1)
  assert.notEqual(edited.verified.boardDigest, one.verified.boardDigest)
})

test('HTTP /action 同样回写板收据（侧栏调用方不必 diff 快照）', async () => {
  const harness = await booted()
  const res = await callRoute(harness, '/progress-union/action', jsonReq('POST', '/progress-union/action', { sessionId: SESSION, changes: [{ title: 'HTTP 收据用例', status: 'todo' }] }))
  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.effectState, 'applied')
  assert.equal(body.verified.added, 1)
  assert.equal(typeof body.verified.boardDigest, 'string')
})

test('失败是返回值：{ok:false,error:{code,message,details}} 且带板现状，不写半批', async () => {
  const harness = await booted()
  const before = await execUpdate(harness, { changes: [{ title: '失败形状用例', status: 'todo' }] })
  const res = await execUpdate(harness, { changes: [{ id: 'ghost', percent: 50 }] })
  assert.equal(res.ok, false, '失败必须回 ok:false，不再抛给宿主')
  assert.equal(res.effectState, 'failed')
  assert.equal(res.error.code, 'ID_NOT_FOUND')
  assert.match(res.error.message, /找不到 id 为「ghost」的任务/)
  assert.equal(typeof res.revision, 'number', '失败也要回板 revision')
  assert.equal(res.summary.total, before.summary.total, '失败批次不得留下半应用条目')
  // 未知/缺省的 coded 错误统一兜成 BAD_ARGUMENTS，而不是 undefined code。
  const bad = await execUpdate(harness, { changes: 'nope' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'INVALID_CHANGES')
})
