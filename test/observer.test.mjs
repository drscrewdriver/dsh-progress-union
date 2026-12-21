/**
 * Phase 7 验收：观察者（辅助观察最近输出/清单；板滞后及时补与催办）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, flush, withClock, fullDetail } = await import('./harness.mjs')
const { salienceOf, dlBucketOf, obsFacts } = await import('../index.js')
const { boardShapeSig } = await import('../host/runtime-pure.js')

async function booted(config = {}) {
  const harness = createHarness({ config: fullDetail(config) })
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

async function currentOf(harness, itemId) {
  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  return snap.items.find((x) => x.id === itemId)
}

test('0.14.0 心跳步数下限：距上次写板 3 步即自补，不必等 maxIdleSteps=6', async () => {
  const harness = await booted()
  const added = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
  const itemId = added.changed[0].id
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'render --frames 900' }) })
  for (let i = 0; i < 3; i++) harness.emit('step/start', {})
  await flush()
  const item = await currentOf(harness, itemId)
  assert.match(item.current, /^自动同步：Bash · command=render --frames 900/, '第 3 步必须已自补（默认 heartbeatSteps=3）')
  assert.equal(item.updatedBy, 'observer')
})

test('0.14.0 心跳双边界：2 步 + 50s 不触发，第 3 步才自补', async () => {
  const clock = withClock()
  try {
    const harness = await booted()
    const added = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
    const itemId = added.changed[0].id
    harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'render --frames 900' }) })
    clock.advance(50000)
    for (let i = 0; i < 2; i++) harness.emit('step/start', {})
    await flush()
    let item = await currentOf(harness, itemId)
    assert.equal(item.current, '热身', '未到 100s 且未到 3 步：不得抢跑自补')
    harness.emit('step/start', {})
    await flush()
    item = await currentOf(harness, itemId)
    assert.match(item.current, /^自动同步：Bash/, '第 3 步命中步数下限')
  } finally { clock.restore() }
})

test('0.14.0 心跳时间上限：板静默 100s 后下一步即自补（步数还没到）', async () => {
  const clock = withClock()
  try {
    const harness = await booted({ observer: { heartbeatSteps: 99 } })
    const added = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
    const itemId = added.changed[0].id
    harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'render --frames 900' }) })
    clock.advance(99000)
    harness.emit('step/start', {})
    await flush()
    let item = await currentOf(harness, itemId)
    assert.equal(item.current, '热身', '99s：时间上限未到，不得自补')
    clock.advance(1500)
    harness.emit('step/start', {})
    await flush()
    item = await currentOf(harness, itemId)
    assert.match(item.current, /^自动同步：Bash/, '越过 100s 时间上限必须自补')
  } finally { clock.restore() }
})

test('0.14.0 自补最小间隔：连续步触发的第二次写入被 autoSyncThrottleMs 挡住', async () => {
  const clock = withClock()
  try {
    const harness = await booted({ observer: { heartbeatSteps: 1, autoSyncThrottleMs: 20000 } })
    const added = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', current: '热身' }] })
    const itemId = added.changed[0].id
    harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: '第一次' }) })
    harness.emit('step/start', {})
    await flush()
    let item = await currentOf(harness, itemId)
    assert.match(item.current, /第一次/, '首步即自补（heartbeatSteps=1）')
    clock.advance(5000)
    harness.emit('tool/call', { name: 'Read', arguments: JSON.stringify({ file_path: 'E:/a/b.ts' }) })
    harness.emit('step/start', {})
    await flush()
    item = await currentOf(harness, itemId)
    assert.match(item.current, /第一次/, '距上次自补仅 5s：被最小间隔挡住，不刷屏')
    clock.advance(20000)
    harness.emit('tool/call', { name: 'Write', arguments: JSON.stringify({ file_path: 'E:/a/c.ts' }) })
    harness.emit('step/start', {})
    await flush()
    item = await currentOf(harness, itemId)
    assert.match(item.current, /Write/, '越过最小间隔后恢复自补')
  } finally { clock.restore() }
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
  const harness = createHarness({ config: fullDetail({ observer: { refreshMs: 5000, emitSalience } }) })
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

test('boardShapeSig：只拼 id:status、排序；非数组为空串', () => {
  assert.equal(boardShapeSig([
    { id: 'b', status: 'todo', percent: 80, current: '文本改动' },
    { id: 'a', status: 'done', title: '改标题' },
  ]), 'a:done|b:todo')
  assert.equal(boardShapeSig([{ id: 'b', status: 'todo' }, { id: 'a', status: 'done' }]), boardShapeSig([
    { id: 'a', status: 'done', percent: 100 },
    { id: 'b', status: 'todo', title: '另一标题' },
  ]), '文本字段不影响结构指纹')
  assert.equal(boardShapeSig([]), '')
  assert.equal(boardShapeSig(null), '')
  assert.equal(boardShapeSig({}), '')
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
  assert.equal(snap.observer.heartbeatMaxMs, 100000)
  assert.equal(snap.observer.heartbeatSteps, 3)
  assert.equal(snap.observer.autoSyncThrottleMs, 20000)
  assert.equal(typeof snap.observer.lastScore, 'number')
})

// —— 0.11.0 lean 默认：观察块瘦身 + 滞后催办拆小块 + 档位翻转不再重发大块 ——
async function bootedLean() {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }, { title: '任务乙', status: 'todo' }] })
  return harness
}

test('lean 默认：观察块只有清单 + 官方 todo 一行，无最近输出/动作/失败/改动/助手/叙述噪音', async () => {
  const harness = await bootedLean()
  harness.emit('assistant/message', { message: { content: [{ type: 'text', text: '一些输出' }] } })
  harness.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'git status' }) })
  harness.emit('tool/ptc-dispatch', { name: 'Bash', isError: true, content: [{ type: 'text', text: 'exit code 1' }] })
  const text = observerText(harness)
  assert.match(text, /<progress-observer revision="1">/)
  assert.doesNotMatch(text, /synced="/, 'lean 观察块不带 synced 属性')
  assert.match(text, /- \[~\] 任务甲/)
  assert.match(text, /- \[ \] 任务乙/)
  for (const noise of ['最近输出', '最近动作', '最近失败', '最近改动', '助手审查', '▸ 每步工具前', '⬇']) {
    assert.doesNotMatch(text, new RegExp(noise), `lean 不应含 ${noise}`)
  }
  // 同场景 full 保留全部噪音行（默认改 lean 没有误删 full 的代码路径）
  const full = createHarness({ config: fullDetail() })
  await full.run()
  await callRoute(full, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(full, { changes: [{ title: '任务甲', status: 'doing' }, { title: '任务乙', status: 'todo' }] })
  full.emit('assistant/message', { message: { content: [{ type: 'text', text: '一些输出' }] } })
  full.emit('tool/call', { name: 'Bash', arguments: JSON.stringify({ command: 'git status' }) })
  const fullText = full.contexts.get('progress-union-observer')()
  assert.match(fullText, /最近动作：Bash/)
})

test('lean 档位翻转：无 synced、文本不因档位翻转而变；观察块重渲染时催办内联，无独立 nudge context', async () => {
  const harness = await bootedLean()
  const first = observerText(harness)
  assert.match(first, /^<progress-observer revision="\d+">/)
  assert.doesNotMatch(first, /synced="/)
  assert.equal(harness.contexts.get('progress-union-nudge'), undefined, '不再注册独立催办 context')
  harness.emit('step/start', {})
  assert.equal(observerText(harness), first, 'synced 本回合→近期 不重发')
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  assert.equal(observerText(harness), first, 'synced 近期→滞后本身也不改观察块文本')
  // full 模式保持原样：大块带 synced 与催办行，且无独立小块
  const full = createHarness({ config: fullDetail() })
  await full.run()
  await callRoute(full, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(full, { changes: [{ title: '任务甲', status: 'doing' }] })
  for (let i = 0; i < 6; i++) full.emit('step/start', {})
  const fullText = full.contexts.get('progress-union-observer')()
  assert.match(fullText, /synced="滞后"/)
  assert.match(fullText, /⚠ 进度已滞后（≥6 步未同步）/)
  assert.equal(full.contexts.get('progress-union-nudge'), undefined)
})

test('lean 滞后催办：超静默天花板重渲染时并入观察块，模型同步后重渲染消失', async () => {
  const harness = createHarness({ config: { observer: { refreshMs: 5000, maxIdleMs: 1_000_000 } } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }] })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  const clock = withClock()
  try {
    const lateText = observerText(harness)
    assert.match(lateText, /<progress-nudge>⚠ 进度已滞后（≥6 步未同步）/)
    assert.doesNotMatch(lateText, /synced="/)
    await execUpdate(harness, { changes: [] })
    clock.advance(5000 * 3 + 1000)
    const syncedText = observerText(harness)
    assert.doesNotMatch(syncedText, /<progress-nudge>/, '同步后下次重渲染不再带催办')
    assert.doesNotMatch(syncedText, /滞后/)
  } finally { clock.restore() }
})

test('lean 结构指纹门：同 status 只改 percent/current 不重渲染；status 变化与新增立即重渲染', async () => {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const added = await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing', percent: 0, current: '旧当前' }, { title: '任务乙', status: 'todo' }] })
  const id = added.changed[0].id
  const first = observerText(harness)
  const revOf = async () => (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json().revision
  const rev1 = await revOf()
  await execUpdate(harness, { changes: [{ id, percent: 55, current: '新当前', next: '新下一步' }] })
  const rev2 = await revOf()
  assert.ok(rev2 > rev1, '文本型更新必须产生新 revision')
  const held = observerText(harness)
  assert.equal(held, first, '同 status 的文本型 rev 变化走显著性门：窗内返回旧文本')
  assert.doesNotMatch(held, /新当前/)

  await execUpdate(harness, { changes: [{ id, status: 'done' }] })
  const afterDone = observerText(harness)
  assert.notEqual(afterDone, held)
  assert.match(afterDone, /\[x\] 任务甲/)

  const added2 = await execUpdate(harness, { changes: [{ title: '任务丙', status: 'todo' }] })
  const afterAdd = observerText(harness)
  assert.notEqual(afterAdd, afterDone)
  assert.match(afterAdd, /任务丙/)

  // 删除项（结构变化）立即重渲染；status 回到 todo 也立即重渲染。
  await execUpdate(harness, { changes: [{ id: added2.changed[0].id, remove: true }] })
  const afterRemove = observerText(harness)
  assert.notEqual(afterRemove, afterAdd)
  assert.doesNotMatch(afterRemove, /任务丙/)
  await execUpdate(harness, { changes: [{ id, status: 'todo' }] })
  const afterTodo = observerText(harness)
  assert.notEqual(afterTodo, afterRemove)
  assert.match(afterTodo, /\[ \] 任务甲/)
})

test('lean 结构门：文本型 rev 变化在 refreshMs×3 天花板后重渲染', async () => {
  const harness = createHarness({ config: { observer: { refreshMs: 5000, maxIdleMs: 1_000_000 } } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const added = await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing', percent: 0, current: '旧当前' }, { title: '任务乙', status: 'todo' }] })
  const id = added.changed[0].id
  const first = observerText(harness)
  const clock = withClock()
  try {
    clock.advance(5000 * 3 + 1000)
    await execUpdate(harness, { changes: [{ id, percent: 42, current: '天花板后新文本' }] })
    const out = observerText(harness)
    assert.notEqual(out, first)
    assert.match(out, /天花板后新文本/)
  } finally { clock.restore() }
})

test('lean 催办内联：仅档位变 late 不改文本；结构变化触发重渲染时带催办', async () => {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: [{ title: '任务甲', status: 'doing' }] })
  const first = observerText(harness)
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  assert.equal(observerText(harness), first, '仅档位变 late 本身不改变观察块文本')
  await execUpdate(harness, { changes: [{ title: '任务乙', status: 'todo' }] })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {}) // progress_update 重置了模型同步计数，再次推进到滞后
  const out = observerText(harness)
  assert.notEqual(out, first)
  assert.match(out, /<progress-nudge>⚠ 进度已滞后/)
  assert.match(out, /任务乙/)
})

test('lean 长板窗口：以 doing 为中心上下留 3、总行数 ≤7，隐藏项行内省略号不另起行', async () => {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const changes = Array.from({ length: 12 }, (_, i) => ({
    title: `任务${String(i + 1).padStart(2, '0')}`,
    status: i === 6 ? 'doing' : i < 6 ? 'done' : 'todo',
  }))
  await execUpdate(harness, { changes })
  const text = observerText(harness)
  const rows = text.split('\n').filter((l) => l.startsWith('- '))
  assert.ok(rows.length <= 7, `lean 清单行数应 ≤7，实际 ${rows.length}`)
  // doing 是第 7 项（index 6）：窗口 [3..9] → 任务04..任务10
  assert.match(rows.join('\n'), /- …\[x\] 任务04/)
  assert.match(text, /\[~\] 任务07/)
  assert.match(rows.join('\n'), /任务10.*…$/)
  assert.doesNotMatch(text, /任务03（/, '窗口外上方项不应出现')
  assert.doesNotMatch(text, /任务11（/, '窗口外下方项不应出现')
  assert.doesNotMatch(text, /另有/, '窗口省略号不应另起一行占清单行数')
})

test('lean 短板（≤7 行）不裁剪，无省略号', async () => {
  const harness = await bootedLean() // 2 项
  const text = observerText(harness)
  assert.match(text, /- \[~\] 任务甲/)
  assert.match(text, /- \[ \] 任务乙/)
  assert.doesNotMatch(text, /…/, '短板不应出现省略号')
})

test('lean 窗口：doing 靠近开头/结尾时贴边取满 7 行，不越界', async () => {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(harness, { changes: Array.from({ length: 10 }, (_, i) => ({ title: `T${i}`, status: i === 0 ? 'doing' : 'todo' })) })
  const first = observerText(harness).split('\n').filter((l) => l.startsWith('- '))
  assert.ok(first.length <= 7)
  assert.match(first[0], /- \[~\] T0/, 'doing 在第一项时不应带上方省略号')
  assert.match(first[first.length - 1], /…$/, '下方仍有隐藏项时才带省略号')
})

test('full 模式：[-5, +∞) 相对 doing 开窗，前 5 项 + 后续全列且不受 maxItems 截断', async () => {
  // maxItems 故意设成 3：full 已不再按它截断，若还生效这里会只剩 3 行。
  const harness = createHarness({ config: fullDetail({ observer: { maxItems: 3 } }) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const changes = Array.from({ length: 15 }, (_, i) => ({ title: `任务${i}`, status: i === 6 ? 'doing' : 'todo' }))
  await execUpdate(harness, { changes })
  const rows = harness.contexts.get('progress-union-observer')().split('\n').filter((l) => l.startsWith('- '))
  assert.equal(rows.length, 14, `doing 在第 7 项、前 5 项可见 → 应列 14 行，实际 ${rows.length}`)
  assert.match(rows[0], /^- …\[ \] 任务1/, '被遮蔽的更早项用首行行内 … 标注')
  assert.doesNotMatch(rows.join('\n'), /另有/, '不再另起「另有 N 项」')
  assert.doesNotMatch(rows.join('\n'), /任务0（/, 'doing 前超过 5 项的更早项不应出现')
  assert.match(rows[rows.length - 1], /任务14/, 'doing 之后的剩余项应全部列出')
})

test('full 模式：doing 靠后时窗口贴底，只留 doing 前 5 项', async () => {
  const harness = createHarness({ config: fullDetail() })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const changes = Array.from({ length: 15 }, (_, i) => ({ title: `任务${i}`, status: i === 12 ? 'doing' : i < 12 ? 'done' : 'todo' }))
  await execUpdate(harness, { changes })
  const rows = harness.contexts.get('progress-union-observer')().split('\n').filter((l) => l.startsWith('- '))
  assert.equal(rows.length, 8, `doing 在第 13 项 → [-5,+∞) 应列 8 行，实际 ${rows.length}`)
  assert.match(rows[0], /^- …\[x\] 任务7/, '首行应是 doing 前第 5 项且带省略号')
  assert.match(rows.join('\n'), /\[~\] 任务12/, 'doing 应在窗口内')
  assert.match(rows[rows.length - 1], /任务14/, 'doing 之后的 todo 仍全部列出')
})

test('snapshot 回声 observer.detail：默认 lean，full 显式回显', async () => {
  const lean = await bootedLean()
  const leanSnap = (await callRoute(lean, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  assert.equal(leanSnap.observer.detail, 'lean')
  const full = createHarness({ config: fullDetail() })
  await full.run()
  const fullSnap = (await callRoute(full, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  assert.equal(fullSnap.observer.detail, 'full')
})
test('0.18.1 R3：观察块报「镜像让位（板内保留）」，不让模型以为板项被删', async () => {
  const harness = await booted({ todoSync: 'mirror', todo: { mirrorThrottleMs: 5, maxMirrorItems: 50 } })
  const first = []
  for (let i = 0; i < 50; i += 1) first.push({ title: `已完成-${i}`, status: 'done' })
  const second = [{ title: '当前在做的任务', status: 'doing', current: '跑用例' }]
  for (let i = 0; i < 15; i += 1) second.push({ title: `后补完成-${i}`, status: 'done' })
  await execUpdate(harness, { changes: first })
  await execUpdate(harness, { changes: second })
  await new Promise((resolve) => setTimeout(resolve, 60))
  const written = harness.appends.filter((w) => w.type === 'todo/write').pop()
  assert.ok(written, '镜像应已写入')
  // 回放自家镜像（hash 命中，不触发裁决），只为了让观察块拿到官方 todo 行
  harness.emit('todo/write', { todos: written.data.todos })
  const text = observerText(harness)
  assert.match(text, /\[todo 镜像\] 已同步 rev=\d+ · 50\/66 条/, '截断镜像行必须在')
  assert.match(text, /\[镜像让位\] 16 项 done 未进镜像（板内保留，不是删除）：/, '让位行必须明说板内保留')
  assert.doesNotMatch(text, /删除 16/, '不得把让位说成删除')
})
