/**
 * v0.3.0 验收：板 → 官方 todo 镜像 + 助手冲突裁决。
 * - 映射（done→completed / 首条 doing→in_progress / todo+blocked→pending、content 唯一）；
 * - 200ms 去抖单次写入、回环不触发裁决、off 不写、无 append 静默降级；
 * - 三种 resolution 落地与助手失败两侧不改。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')

async function booted(config = {}) {
  const harness = createHarness({ config: fullDetail({ ...config, todo: { mirrorThrottleMs: 5, ...(config.todo || {}) } }) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function execUpdate(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function stubFetch(handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(url, init, calls.length)
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

function proposal(content) {
  return { ok: true, status: 200, async json() { return { choices: [{ message: { content } }] } } }
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

test('映射：done→completed、仅首条 doing→in_progress、todo/blocked→pending、content 去重、in_progress≤1', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [
    { title: '甲', status: 'done' },
    { title: '乙', status: 'doing' },
    { title: '丙', status: 'doing' },
    { title: '丁', status: 'blocked' },
    { title: '乙', status: 'todo' }, // 重复标题，需去重
  ] })
  await settle()
  const writes = harness.appends.filter((w) => w.type === 'todo/write')
  assert.equal(writes.length, 1, '去抖后只写一次')
  const todos = writes[0].data.todos
  // 0.18.0 R2：状态优先选片（doing > blocked > todo > done），content 带百分比/阻塞标记。
  assert.deepEqual(todos.map((t) => t.status), ['in_progress', 'pending', 'pending', 'completed'])
  assert.deepEqual(todos.map((t) => t.content), ['丙 · 0%', '丁 · 阻塞', '乙', '甲'])
  assert.equal(todos.filter((t) => t.status === 'in_progress').length, 1)
  assert.equal((await snapshot(harness)).todo.sync, 'reconcile')
})

test('去抖与回环：连续写板 5 次只镜像一次；自家 hash 命中不触发裁决', async () => {
  const harness = await booted({
    assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
  })
  const stub = stubFetch(() => proposal('{"resolution":"keep-board","note":"no-op"}'))
  try {
    for (let i = 0; i < 5; i += 1) await execUpdate(harness, { changes: [{ title: `任务${i}`, status: i === 0 ? 'doing' : 'todo' }] })
    await settle(50)
    const writes = harness.appends.filter((w) => w.type === 'todo/write')
    assert.equal(writes.length, 1, '5 次写板 → 1 次镜像')
    // 把镜像内容当自家事件回灌：hash 命中，零裁决
    harness.emit('todo/write', { todos: writes[0].data.todos })
    await settle()
    assert.equal(stub.calls.length, 0, '自家写入不得触发裁决')
  } finally {
    stub.restore()
  }
})

test('reconcile 三支：adopt-todo 覆盖板、keep-board 重镜像、merge 增量落地', async () => {
  for (const [resolution, body, expected] of [
    ['adopt-todo', '{"resolution":"adopt-todo","board":{"changes":[]},"note":"todo 更新"}', (snap) => assert.deepEqual(snap.items.map((i) => i.title).sort(), ['新任务'])],
    ['keep-board', '{"resolution":"keep-board","board":{"changes":[]},"note":"板为准"}', (snap) => assert.equal(snap.items[0].title, '原任务')],
    ['merge', '{"resolution":"merge","board":{"changes":[{"id":"__SELF__","percent":80}]},"note":"合并"}', (snap) => assert.equal(snap.items[0].percent, 80)],
  ]) {
    const harness = await booted({
      assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
      todo: { maxReconcileIntervalMs: 0 },
    })
    const added = await execUpdate(harness, { changes: [{ title: '原任务', status: 'doing', percent: 10 }] })
    const selfId = added.changed[0].id
    await settle() // 先镜像落定
    const stub = stubFetch(() => proposal(body.replace('__SELF__', selfId)))
    try {
      harness.emit('todo/write', { todos: [
        { content: resolution === 'adopt-todo' ? '新任务' : '外部任务', status: 'in_progress' },
      ] })
      await settle(60)
      const snap = await snapshot(harness)
      expected(snap)
      assert.match(harness.contexts.get('progress-union-observer')(), /todo 裁决：/)
    } finally {
      stub.restore()
    }
  }
})

test('助手失败/坏 JSON/未配置：两侧均不改，观察块出现漂移行', async () => {
  const harness = await booted({
    assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
    todo: { maxReconcileIntervalMs: 0 },
  })
  await execUpdate(harness, { changes: [{ title: '原任务', status: 'doing', percent: 10 }] })
  await settle()
  const snapBefore = await snapshot(harness)
  const stub = stubFetch(() => ({ ok: false, status: 503, async json() { return {} } }))
  try {
    harness.emit('todo/write', { todos: [
      { content: '外部任务', status: 'in_progress' },
      { content: '外部任务2', status: 'completed' },
    ] })
    await settle(60)
    const snapAfter = await snapshot(harness)
    assert.deepEqual(snapAfter.items, snapBefore.items, '失败不改板')
    assert.equal(harness.appends.length, 1, '失败不重新镜像')
    assert.match(harness.contexts.get('progress-union-observer')(), /\[todo 漂移\]/)
    assert.match(harness.contexts.get('progress-union-observer')(), /助手审查失败：.*HTTP 503/)
  } finally {
    stub.restore()
  }
})

test('todoSync=off 零写入；宿主无 session.append 静默降级', async () => {
  const off = await booted({ todoSync: 'off' })
  await execUpdate(off, { changes: [{ title: '任务', status: 'doing' }] })
  await settle(30)
  assert.equal(off.appends.length, 0, 'off 时零 todo/write')

  const harness = createHarness({ config: { todo: { mirrorThrottleMs: 5 } } })
  delete harness.agent.session.append // 旧宿主：无 append
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: [{ title: '任务', status: 'doing' }] })
  await settle(30)
  assert.equal((await snapshot(harness)).items.length, 1, '板不受影响')
  assert.equal((await snapshot(harness)).todo.unsupported, true, '快照标记 unsupported')
})

test('镜像在途窗口：镜像写入晚于官方 todo 事件时不出 [todo 漂移]（15s 内）', async () => {
  const harness = await booted({ todo: { maxReconcileIntervalMs: 60_000 } })
  // 官方 todo 先落一个「都没完成」的旧状态（时间早于镜像）
  harness.emit('todo/write', { todos: [{ content: '旧一', status: 'pending' }, { content: '旧二', status: 'pending' }] })
  await settle(10)
  await execUpdate(harness, { changes: [{ title: '新任务', status: 'done' }, { title: '还在做', status: 'doing' }] })
  await settle(40) // 200ms→5ms 镜像已写
  const text = harness.contexts.get('progress-union-observer')()
  assert.match(text, /对比：官方 todo 完成 0\/2 · 板完成 1\/2/, '算术对比行照旧')
  assert.doesNotMatch(text, /\[todo 漂移\]/, '镜像在途窗口内不得制造假漂移')
})

test('0.18.1 R3 回灌防护：板超镜像上限（66 项）→ prune 也 0 个 remove、板项数不变、3 连写不抖振', async () => {
  const { todoItemsToBoardChanges } = await import('../index.js')
  const { buildMirror } = await import('../mirror.js')
  const items = []
  for (let i = 0; i < 66; i += 1) {
    items.push({
      id: `p_${i}`,
      key: `k_${i}`,
      title: i === 0 ? '当前在做的任务' : `已完成任务-${i}`,
      status: i === 0 ? 'doing' : 'done',
      percent: i === 0 ? 40 : 100,
      order: i,
      updatedAt: i,
    })
  }
  const state = { items }
  const mirror = buildMirror(state, 50)
  assert.equal(mirror.listed, 50)
  assert.equal(mirror.hidden, 16)
  assert.equal(mirror.evictedTotal, 16, '被 cap 挡掉的 done 应逐条计数')
  // 截断的镜像回灌：即使调用方传 prune:true，也不得删掉任何一个缺席项。
  const changes = todoItemsToBoardChanges(state, mirror.todos, { prune: true })
  assert.equal(changes.filter((change) => change.remove === true).length, 0, '截断镜像不得产生 remove')
  assert.equal(changes.filter((change) => change.title && !change.id).length, 0, '不得把镜像当成新任务')
  // 板项数不变：套用回灌结果后仍是 66 项（无新增、无删除）
  const after = new Map(state.items.map((item) => [item.id, { ...item }]))
  for (const change of changes) {
    if (change.remove) after.delete(change.id)
    else if (after.has(change.id)) after.get(change.id).status = change.status
    else after.set(`new_${change.title}`, { title: change.title, status: change.status })
  }
  assert.equal(after.size, 66)
  // 确定性：同一批镜像连写 3 次，evicted 明细完全一致（不随 updatedAt 抖振）
  const sig = () => JSON.stringify(buildMirror(state, 50).evicted)
  const first = sig()
  assert.equal(sig(), first)
  assert.equal(sig(), first)
  assert.equal(JSON.parse(first).length, 8)
  // 新任务进板：镜像仍 50 条、新任务照常进（活动项优先于被让位的 done），done 让位数不变
  const withNew = { items: items.concat([{ id: 'p_new', key: 'k_new', title: '新加的任务', status: 'todo', percent: 0, order: 66 }]) }
  const next = buildMirror(withNew, 50)
  assert.equal(next.listed, 50)
  assert.equal(next.total, 67)
  assert.ok(next.todos.some((todo) => todo.content.startsWith('新加的任务')), '新任务必须进镜像')
  // 上限固定 50：多一条活动项 = 多让位一条 done（16 → 17），但仍只隐藏不删
  assert.equal(next.evictedTotal, 17)
  assert.equal(next.evictedTotal, next.hiddenByStatus.done, '让位总数与 hiddenByStatus.done 同口径')
})
