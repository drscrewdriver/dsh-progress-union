/**
 * 0.18.0 R2 镜像保真：富 content（百分比/当前/阻塞）、状态优先选片、预算自证、回灌不新增。
 * 取证素材：test/fixtures/board-f4a3.json（88 项；6 doing、5 blocked、10 todo、67 done）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, callRoute, jsonReq, fullDetail } = await import('./harness.mjs')
const { mirrorContent, parseMirrorContent, selectMirrorItems, buildMirror } = await import('../mirror.js')

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).record
const itemsOf = (name) => fixture(name).items

test('mirrorContent：doing 带百分比与当前动作、blocked 带阻塞、done 只有标题', () => {
  assert.equal(mirrorContent({ title: 'B9 校验', status: 'doing', percent: 40, current: '跑测试' }), 'B9 校验 · 40% · 当前：跑测试')
  assert.equal(mirrorContent({ title: 'B9 校验', status: 'blocked' }), 'B9 校验 · 阻塞')
  assert.equal(mirrorContent({ title: 'B9 校验', status: 'done' }), 'B9 校验')
  // 超长标题先截标题，标记必须保留且总长 ≤120
  const long = mirrorContent({ title: '很长的标题'.repeat(40), status: 'doing', percent: 55, current: '继续' })
  assert.ok(long.length <= 120, `len=${long.length}`)
  assert.match(long, / · 55% · 当前：继续$/)
})

test('parseMirrorContent：富串可逆，纯标题不臆造字段', () => {
  const doing = { title: 'B9 校验 Actions', status: 'doing', percent: 40, current: '跑测试' }
  assert.deepEqual(parseMirrorContent(mirrorContent(doing)), { title: 'B9 校验 Actions', percent: 40, current: '跑测试' })
  assert.deepEqual(parseMirrorContent(mirrorContent({ title: 'B9 阻塞项', status: 'blocked' })), { title: 'B9 阻塞项', blocked: true })
  assert.deepEqual(parseMirrorContent('普通标题'), { title: '普通标题' })
})

test('selectMirrorItems：doing 全部入选（不被条数预算挤出），done 按 order 升序占剩余额度并逐条报让位', () => {
  const items = []
  for (let i = 0; i < 80; i += 1) items.push({ id: `d${i}`, key: `k-d${i}`, title: `done-${i}`, status: 'done', percent: 100, order: i, updatedAt: i })
  for (let i = 0; i < 10; i += 1) items.push({ id: `t${i}`, title: `todo-${i}`, status: 'todo', percent: 0, order: 100 + i, updatedAt: 0 })
  for (let i = 0; i < 5; i += 1) items.push({ id: `b${i}`, title: `blocked-${i}`, status: 'blocked', percent: 0, order: 110 + i, updatedAt: 0 })
  for (let i = 0; i < 5; i += 1) items.push({ id: `p${i}`, title: `doing-${i}`, status: 'doing', percent: 10 * i, order: 120 + i, updatedAt: 0 })
  const selection = selectMirrorItems({ items }, 50)
  assert.equal(selection.selected.length, 50)
  assert.equal(selection.selected.filter((item) => item.status === 'doing').length, 5)
  assert.equal(selection.selected.filter((item) => item.status === 'blocked').length, 5)
  assert.equal(selection.selected.filter((item) => item.status === 'todo').length, 10)
  const doneSelected = selection.selected.filter((item) => item.status === 'done')
  assert.equal(doneSelected.length, 30)
  // 0.18.1 R3：order 升序（确定性），不再按 updatedAt 降序
  assert.equal(doneSelected[0].title, 'done-0')
  assert.equal(doneSelected[29].title, 'done-29')
  assert.equal(selection.hiddenByStatus.done, 50)
  assert.equal(Object.values(selection.hiddenByStatus).reduce((a, b) => a + b, 0), selection.hidden)
  // 让位逐条可指认：arrays 上限 8 条、总数 50、口径与 hiddenByStatus.done 一致
  assert.equal(selection.evictedTotal, 50)
  assert.equal(selection.evicted.length, 8)
  assert.deepEqual(selection.evicted[0], { id: 'd30', key: 'k-d30', title: 'done-30' })
  assert.equal(selection.selected.length + selection.hidden, selection.total)
})

test('buildMirror(f4a3, 50)：6 个 doing 全在镜像内、in_progress ≤1、报告和恒等于 total-listed', () => {
  const state = { items: itemsOf('board-f4a3.json') }
  const built = buildMirror(state, 50)
  const doingTodos = built.todos.filter((t) => t.status === 'in_progress' || / · \d{1,3}%/.test(t.content))
  assert.equal(doingTodos.length, 6)
  assert.ok(built.todos.filter((t) => t.status === 'in_progress').length <= 1)
  assert.equal(built.listed, 50)
  assert.equal(built.hidden, 38)
  assert.equal(Object.values(built.hiddenByStatus).reduce((a, b) => a + b, 0), 38)
  assert.equal(built.hiddenByStatus.doing, 0)
  // 0.18.1 R3：让位明细透传，条数口径与 hiddenByStatus.done 一致
  assert.equal(built.evictedTotal, built.hiddenByStatus.done)
  assert.equal(built.evicted.length, Math.min(8, built.hiddenByStatus.done))
})

test('回灌（todoItemsToBoardChanges）：富镜像串不产生新增项，doing 不被降级', async () => {
  const { todoItemsToBoardChanges } = await import('../index.js')
  const items = itemsOf('board-f4a3.json')
  const state = { items }
  const built = buildMirror(state, items.length)
  const changes = todoItemsToBoardChanges(state, built.todos, { prune: false })
  assert.equal(changes.filter((change) => change.title && !change.id).length, 0, '不得把自家镜像当成新任务')
  // 回灌同样受 MAX_CHANGES=50 约束；doing 状态优先入选，前 50 条已覆盖全部 doing。
  assert.equal(changes.length, 50)
  const doingIds = new Set(items.filter((item) => item.status === 'doing').map((item) => item.id))
  for (const change of changes) {
    if (!doingIds.has(change.id)) continue
    assert.equal(change.status, 'doing', `doing 被降级：${change.id}`)
  }
  // 用户把某条 doing 的勾选改回 pending 且抹掉标记 → 才降级成 todo（短标题便于构造）
  const mini = { items: [{ id: 'x', key: 'tag:t9', title: '短标题任务', status: 'doing', percent: 40, current: '跑', order: 0 }] }
  const afterEdit = todoItemsToBoardChanges(mini, [{ content: '短标题任务', status: 'pending' }], { prune: false })
  assert.deepEqual(afterEdit, [{ id: 'x', status: 'todo' }])
})

test('快照 mirrorReport：listed/hidden/hiddenByStatus 一致（写入后 200ms 内落镜像）', async () => {
  const harness = createHarness({ config: fullDetail({ todoSync: 'mirror', todo: { mirrorThrottleMs: 5, maxMirrorItems: 50 } }) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const update = (args) => harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
  const batch = []
  for (let i = 0; i < 30; i += 1) batch.push({ title: `甲-${i}`, status: i < 5 ? 'doing' : 'todo', percent: i < 5 ? 10 * i : 0 })
  const batch2 = []
  for (let i = 0; i < 30; i += 1) batch2.push({ title: `乙-${i}`, status: 'done', percent: 100 })
  await update({ changes: batch })
  await update({ changes: batch2 })
  await new Promise((resolve) => setTimeout(resolve, 80))
  const snap = await (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const report = snap.todo.mirrorReport
  assert.equal(report.listed, 50)
  assert.equal(report.hidden, 10)
  assert.equal(Object.values(report.hiddenByStatus).reduce((a, b) => a + b, 0), 10)
  assert.equal(report.listed + report.hidden, 60)
  // 0.18.1 R3：让位明细进快照（被 cap 挡掉的 done 逐条可指认，板内保留）
  assert.equal(report.evictedTotal, report.hiddenByStatus.done)
  assert.equal(report.evictedTotal, 10)
  assert.equal(report.evicted.length, 8)
  assert.ok(report.evicted.every((entry) => entry.title && entry.id), '每条让位必须带 id 与标题')
  const written = harness.appends.filter((w) => w.type === 'todo/write').pop()
  assert.equal(report.listed, written.data.todos.length)
})
