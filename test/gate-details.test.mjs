/**
 * 0.18.0 R2 完成门的结构化拒绝：GATE_BOARD.details.blockers / GATE_PLAN.details.unchecked
 * 带 file:line，并给 ≤5 条可直接照抄的 suggestions；并发写与 REVISION_CONFLICT 的收据。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-gate-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

function mkPlan(cwd, slug, files) {
  const dir = path.join(cwd, '.agents', 'plans', slug)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body, 'utf8')
}

async function boot({ cwd } = {}) {
  const harness = createHarness(cwd ? { cwd } : {})
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

const update = (h, args) => h.toolMap.get('progress_update').definition.execute(args, { agent: h.agent })
const report = (h, args) => h.toolMap.get('progress_goal_report').definition.execute(args, { agent: h.agent })
const command = (h, name, input) => h.commandMap.get(name).handler({ agent: h.agent, rawInput: input })

async function goalOf(h) {
  const res = await callRoute(h, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json().goal
}

test('GATE_BOARD：拒绝时给 blockers 明细 + ≤5 条可照抄 suggestions', async () => {
  const h = await boot()
  await update(h, { changes: [{ title: '未完成甲', status: 'doing', percent: 40 }, { title: '未完成乙', status: 'todo' }] })
  await command(h, 'progress-goal', '把两件事做完')
  const error = await report(h, { status: 'complete', evidence: ['以为做完了'] }).then(() => null, (e) => e)
  assert.ok(error, '板未完成时 complete 必须被拒')
  assert.equal(error.code, 'GATE_BOARD')
  assert.match(error.message, /还有 2 项未完成/)
  const blockers = error.details.blockers
  assert.equal(blockers.length, 2)
  assert.equal(blockers[0].title, '未完成甲')
  assert.equal(blockers[0].status, 'doing')
  assert.equal(blockers[0].percent, 40)
  assert.ok(blockers.every((b) => b.id && typeof b.hint === 'string' && b.hint.length > 0), '每条 blocker 都要带可执行提示')
  assert.equal(typeof error.snapshot.revision, 'number', '拒绝也要带板现状摘要')
  assert.equal(error.snapshot.summary.total, 2)
  const suggestions = error.details.suggestions
  assert.ok(suggestions.length > 0 && suggestions.length <= 5)
  // 建议必须是能直接喂给 applyChanges 的 payload：回放后门真的放行。
  for (const change of suggestions) {
    const applied = await update(h, { changes: [change] })
    assert.equal(applied.ok, true, `suggestion 必须可直接应用：${JSON.stringify(change)}`)
  }
  await report(h, { status: 'complete', evidence: ['按 suggestions 收尾'] })
  assert.equal((await goalOf(h)).phase, 'complete', '按建议收尾后门必须放行')
})

test('GATE_PLAN：tasks.md 余项的 file:line 与 suggestions 能让门放行', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-gate-plan-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n- [ ] task_0.2 乙\n' })
  const h = await boot({ cwd })
  command(h, 'progress', 'plan demo')
  await update(h, { changes: [{ title: 'task_0.1 甲', status: 'done' }, { title: 'task_0.2 乙', status: 'done' }] })
  await command(h, 'progress-goal', '收尾')
  const error = await report(h, { status: 'complete', evidence: ['板全 done'] }).then(() => null, (e) => e)
  assert.ok(error, 'tasks 有余项时不得 complete')
  assert.equal(error.code, 'GATE_PLAN')
  assert.match(error.message, /tasks\.md 还有 2 项未勾/)
  const unchecked = error.details.unchecked
  assert.equal(unchecked.length, 2)
  assert.equal(unchecked[0].file, 'tasks.md')
  assert.equal(typeof unchecked[0].line, 'number')
  assert.ok(unchecked[0].line > 0, 'unchecked 必须带 tasks.md 行号')
  assert.equal(unchecked[0].key, 'task_0.1', 'unchecked 保留任务号，便于与 tasks.md 对照')
  assert.equal(unchecked[0].text, '甲')
  for (const change of error.details.suggestions) {
    const applied = await update(h, { changes: [change] })
    assert.equal(applied.ok, true)
  }
  await report(h, { status: 'complete', evidence: ['余项已明确放弃并写了理由'] })
  assert.equal((await goalOf(h)).phase, 'complete', '余项全 blocked+note 后必须放行')
})

test('REVISION_CONFLICT：回执带当前 revision 与 boardDigest，且不写板', async () => {
  const h = await boot()
  const first = await update(h, { changes: [{ title: '冲突用例', status: 'todo' }] })
  const stale = await update(h, { changes: [{ id: first.changed[0].id, status: 'done' }], expectedRevision: first.revision - 1 })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'REVISION_CONFLICT')
  assert.equal(stale.error.details.revision, first.revision)
  assert.equal(stale.error.details.expectedRevision, first.revision - 1)
  assert.equal(typeof stale.error.details.boardDigest, 'string')
  assert.equal(stale.revision, first.revision, '冲突时不得推进 revision')
})

test('并发写：同 session 两次 applyChanges 都落盘（revision 递增、两批改动都在）', async () => {
  const h = await boot()
  const before = (await update(h, { changes: [] })).revision
  const results = await Promise.all([
    update(h, { changes: [{ title: '并发甲', status: 'todo' }] }),
    update(h, { changes: [{ title: '并发乙', status: 'doing' }] }),
  ])
  assert.ok(results.every((r) => r.ok), '两批都该成功')
  const snap = await callRoute(h, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  const board = snap.json()
  const titles = board.items.map((item) => item.title).sort()
  assert.deepEqual(titles, ['并发乙', '并发甲'].sort(), '两批改动都必须在板上')
  assert.equal(board.revision, before + 2, '两次写各自推一次 revision，不能丢一次')
})
