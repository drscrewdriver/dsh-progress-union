/**
 * Phase 7 验收：观察者（辅助观察最近输出/清单；板滞后及时补与催办）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, flush, withClock } = await import('./harness.mjs')
const { salienceOf, dlBucketOf, obsFacts } = await import('../index.js')

async function booted() {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function execUpdate(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

function observerText(harness) {
  const fn = harness.contexts.get('progress-union-observer')
  assert.ok(fn, 'progress-union-observer 上下文必须注册')
  return fn()
}

test('观察块：清单标记 + 最近输出 + 最近动作 + 官方 todo 行', async () => {
  const harness = await booted()
  await execUpdate(harness, {
    changes: [
      { title: '接口改造', status: 'done' },
      { title: '补集成测试', status: 'doing', current: '写 observer 用例', next: '跑全量' },
      { title: '发版', status: 'todo' },
    ],
  })
  harness.emit('assistant/message', { message: { content: [{ type: 'text', text: '接口改造已完成，接下来补测试。' }] } })
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'npm test' }) })
  harness.emit('todo/write', { todos: [
    { content: '接口改造', status: 'completed' },
    { content: '补集成测试', status: 'in_progress' },
    { content: '发版', status: 'pending' },
  ] })

  const text = observerText(harness)
  assert.match(text, /<progress-observer revision="1"/)
  assert.match(text, /\[x\] 接口改造/)
  assert.match(text, /\[~\] 补集成测试（0%） · 当前：写 observer 用例 · 下一步：跑全量/)
  assert.match(text, /\[ \] 发版/)
  assert.match(text, /最近输出：「接口改造已完成，接下来补测试。/)
  assert.match(text, /最近动作：Bash/)
  assert.match(text, /\[官方todo\] 完成 1\/3，未完：补集成测试、发版/)
  assert.doesNotMatch(text, /滞后/, '未超阈值不得催办')
})

test('滞后刚需：超 N 步未写板 → 催办出现；模型写板后消失', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '唯一任务', status: 'doing' }] })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  const text = observerText(harness)
  assert.match(text, /⚠ 进度已滞后（≥6 步未同步）/)
  assert.match(text, /synced="滞后"/, 'synced 属性档位化：不再报原始步数')
  assert.match(text, /先调用 progress_update 同步再继续/)

  // 模型自己同步（无变化确认也算）→ 催办消失
  await execUpdate(harness, { changes: [] })
  assert.doesNotMatch(observerText(harness), /滞后/)
})

test('观察者自动补 current：事实性最近动作写入 doing 项（updatedBy=observer），不抵消催办', async () => {
  const harness = await booted()
  const added = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
  const itemId = added.changed[0].id
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'render --frames 900' }) })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  await flush()

  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const item = snap.items.find((x) => x.id === itemId)
  assert.match(item.current, /^自动同步：Bash · command=render --frames 900/)
  assert.equal(item.updatedBy, 'observer')
  assert.equal(item.status, 'doing', '观察者不得改状态')
  assert.ok(snap.revision >= 2)

  // 自动补不重置\"模型同步\"计数：催办仍在（状态/百分比仍需模型确认）
  assert.match(observerText(harness), /⚠ 进度已滞后/)
})

test('progress_update 拉通道：返回 inFlight 明细 + time 字段', async () => {
  const harness = await booted()
  const r = await execUpdate(harness, {
    changes: [
      { title: '甲', status: 'done' },
      { title: '乙', status: 'doing', current: '做乙', next: '做丙' },
      { title: '丙', status: 'blocked', note: '等确认' },
    ],
  })
  assert.equal(r.inFlight.length, 2)
  assert.deepEqual(r.inFlight.map((x) => x.status), ['doing', 'blocked'])
  assert.equal(typeof r.time.etaBasis, 'string')
  assert.equal(typeof r.time.steps, 'number')
  assert.equal(typeof r.time.staleMin, 'number')
})

test('最近改动：带路径的工具调用入块，同路径去重、只留最近 4 个', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '改代码', status: 'doing' }] })
  const call = (file, tool = 'Edit') => harness.emit('tool/call', { name: tool, arguments: JSON.stringify({ file_path: file }) })
  call('E:\\proj\\src\\a.ts')
  call('E:\\proj\\src\\b.ts', 'Write')
  call('E:\\proj\\src\\a.ts') // 同路径去重，留最新
  call('E:\\proj\\src\\c.ts')
  call('E:\\proj\\src\\d.ts')
  call('E:\\proj\\src\\e.ts')

  const text = observerText(harness)
  const line = text.split('\n').find((l) => l.startsWith('最近改动：'))
  assert.ok(line, '最近改动行必须存在')
  assert.equal((line.match(/（/g) || []).length, 4, '最多 4 条')
  assert.doesNotMatch(line, /b\.ts/, '被后 4 条挤出（上限保留最近）')
  assert.match(line, /a\.ts（Edit）/, '同路径重写后保留最新一条')
  assert.equal((line.match(/a\.ts/g) || []).length, 1, '同路径只出现一次（去重）')
})

test('清单对比：todo 与板完成数漂移才出对比行（算术，非语义）', async () => {
  const harness = await booted()
  await execUpdate(harness, {
    changes: [{ title: '甲', status: 'done' }, { title: '乙', status: 'doing' }, { title: '丙', status: 'todo' }],
  })
  harness.emit('todo/write', { todos: [
    { content: '甲', status: 'completed' },
    { content: '乙', status: 'completed' },
    { content: '丙', status: 'pending' },
  ] })
  const drifted = observerText(harness)
  assert.match(drifted, /对比：官方 todo 完成 2\/3 · 板完成 1\/3（进度不一致/)

  // 对齐后不再出对比行
  await execUpdate(harness, { changes: [{ title: '乙', status: 'done' }] })
  assert.doesNotMatch(observerText(harness), /对比：/)
})

test('观察者自补的 current 在块里标注待确认', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'render' }) })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  await flush()
  assert.match(observerText(harness), /当前：自动同步：Bash · command=render（观察者补，待确认）/)
})

test('门控：关板/全完成/空板时观察块为空（0 token）', async () => {
  const harness = createHarness()
  await harness.run()
  assert.equal(observerText(harness), '', '未启用不得注入')

  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  assert.equal(observerText(harness), '', '空板不注入（kickoff 负责）')

  await execUpdate(harness, { changes: [{ title: '唯一任务', status: 'done' }] })
  assert.equal(observerText(harness), '', '全完成不打扰')
})

test('可关：observer.enabled=false 时零注入', async () => {
  const harness = createHarness({ config: { observer: { enabled: false } } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: [{ title: '任务', status: 'doing' }] })
  assert.equal(observerText(harness), '')
})

test('防抖（0.9.2）：同 rev 同档位窗口内逐字复用上次文本，板写入立即重渲染', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }, { title: '任务乙', status: 'todo' }] })
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'git status' }) })
  const first = observerText(harness)
  assert.ok(first)
  // 窗口内的事件流（新输出/新工具）不得改变渲染文本——宿主把每次文本变化落一条快照消息，
  // 逐工具抖字就是「注入量偏大」的根源。
  harness.emit('assistant/message', { message: { content: [{ type: 'text', text: '新输出不应立刻进块' }] } })
  harness.emit('tool/call', { name: 'Read', arguments: JSON.stringify({ file_path: 'E:/x/y.ts' }) })
  assert.equal(observerText(harness), first, '同 rev 同档位：refreshMs 窗口内逐字复用上次的观察块')
  // 板写入（rev 变化）立即重渲染
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'done' }] })
  const third = observerText(harness)
  assert.notEqual(third, first)
  assert.match(third, /\[x\] 任务甲/)
})

// —— 0.10.0 显著性门（salience gate） ——
function bootedSalience(emitSalience = 0.8) {
  const harness = createHarness({ config: { observer: { refreshMs: 5000, emitSalience } } })
  return harness.run().then(async () => {
    await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
    await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }] })
    harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'git status' }) })
    return harness
  })
}

test('salienceOf/dlBucketOf/obsFacts：纯函数权重与同态', () => {
  assert.equal(dlBucketOf(null), 'none')
  assert.equal(dlBucketOf(10), 'a')
  assert.equal(dlBucketOf(60), 'c')
  assert.equal(dlBucketOf(100), 'e')
  const base = { toolErrSig: '', noteSig: '', dlBucket: '', toolSig: 'Bash|x' }
  assert.equal(salienceOf(base, { ...base }), 0, '无变化 → 0')
  assert.equal(salienceOf(base, { ...base, toolSig: 'Read|y' }), 0.3, '仅动作漂移')
  assert.equal(salienceOf(base, { ...base, toolErrSig: 'Bash boom' }), 0.8, '工具失败单帧即达门阈')
  assert.equal(salienceOf(null, base), 1, '无基线 → 显著')
  assert.equal(salienceOf(base, { ...base, toolErrSig: 'e', noteSig: 'n', dlBucket: 'b', toolSig: 'r' }), 1, 'clamp 上限 1')
  // 同输入两次调用逐字节相等（确定性）
  const o = { tools: [{ name: 'Bash', brief: 'b' }], lastToolError: null, assistantNote: 'x' }
  const f = obsFacts(o, { active: true, percent: 60 })
  assert.deepEqual(f, { toolErrSig: '', noteSig: 'x', dlBucket: 'c', toolSig: 'Bash|b' })
  assert.deepEqual(obsFacts(o, { active: true, percent: 60 }), f)
})

test('显著性门：超窗但只换工具动作（score=0.3<0.8）→ 攒住不发新快照', async () => {
  const harness = await bootedSalience(0.8)
  const first = observerText(harness)
  assert.match(first, /最近动作：Bash/)
  const clock = withClock()
  try {
    clock.advance(6000) // 过 refreshMs 窗，未达兜底上限
    harness.emit('tool/call', { name: 'Read', arguments: JSON.stringify({ file_path: 'E:/a/b.ts' }) })
    const held = observerText(harness)
    assert.equal(held, first, '低显著分：门住，复用上次的观察块')
    assert.doesNotMatch(held, /Read/, '新动作不应立刻进块')
  } finally { clock.restore() }
})

test('显著性门：工具失败（score=0.8≥阈值）→ 立即发出（假阴性最小化）', async () => {
  const harness = await bootedSalience(0.8)
  const first = observerText(harness)
  const clock = withClock()
  try {
    clock.advance(6000)
    harness.emit('tool/ptc-dispatch', { name: 'Bash', isError: true, content: [{ type: 'text', text: 'exit code 1' }] })
    const out = observerText(harness)
    assert.notEqual(out, first, '工具失败跨阈 → 发新快照')
    assert.match(out, /最近失败：Bash · exit code 1/)
  } finally { clock.restore() }
})

test('显著性门兜底：静默触达 refreshMs×3 上限，即便低分也强发', async () => {
  const harness = await bootedSalience(0.8)
  const first = observerText(harness)
  const clock = withClock()
  try {
    clock.advance(5000 * 3 + 1000) // ≥ 15000 兜底上限
    harness.emit('tool/call', { name: 'Read', arguments: JSON.stringify({ file_path: 'E:/a/b.ts' }) })
    const out = observerText(harness)
    assert.notEqual(out, first, '触达静默上限 → 兜底强发')
    assert.match(out, /Read/)
  } finally { clock.restore() }
})

test('显著性门关闭（emitSalience=0）：超窗即重渲染，退回 0.9.2 行为', async () => {
  const harness = await bootedSalience(0)
  const first = observerText(harness)
  const clock = withClock()
  try {
    clock.advance(6000)
    harness.emit('tool/call', { name: 'Read', arguments: JSON.stringify({ file_path: 'E:/a/b.ts' }) })
    const second = observerText(harness)
    assert.notEqual(second, first, '阈值为 0：不门控，超窗重渲染，新动作进块')
    assert.match(second, /Read/)
  } finally { clock.restore() }
})

test('snapshot 回声 observer 门字段（0.10.0，只读不新建 observer）', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }] })
  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  assert.equal(snap.observer.enabled, true)
  assert.equal(snap.observer.emitSalience, 0.8)
  assert.equal(snap.observer.refreshMs, 100000)
  assert.equal(snap.observer.autoSyncThrottleMs, 170000)
  assert.equal(typeof snap.observer.lastScore, 'number')
})