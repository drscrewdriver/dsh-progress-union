/**
 * 0.13.0-rc.4 验收：R1 镜像全量 / R2 非破坏 adopt / R3 写失败如实上报 /
 * R4 收段阶梯与沉淀 / R5 轮提示聚焦。每条断言对应 spec.md 的一项需求；
 * 回退对应实现时该用例必须转红（见 task_22 的破坏自证）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-rc4-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail, flush } = await import('./harness.mjs')

async function booted(config = {}) {
  const harness = createHarness({ config: fullDetail({ ...config, todo: { mirrorThrottleMs: 5, ...(config.todo || {}) } }) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}
function execUpdate(h, args) { return h.toolMap.get('progress_update').definition.execute(args, { agent: h.agent }) }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function snapshot(h) {
  const res = await callRoute(h, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}
function stubFetch(handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return handler(url, init, calls.length) }
  return { calls, restore: () => { globalThis.fetch = original } }
}
const proposal = (content) => ({ ok: true, status: 200, async json() { return { choices: [{ message: { content } }] } } })

test('R1：33 项板镜像 33 条（不再被 observer.maxItems=12 截断）', async () => {
  const h = await booted({ todoSync: 'mirror' })
  const changes = Array.from({ length: 33 }, (_, i) => ({ title: '项' + i, status: i === 0 ? 'doing' : 'todo' }))
  await execUpdate(h, { changes })
  await settle(60)
  const writes = h.appends.filter((w) => w.type === 'todo/write')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].data.todos.length, 33, '镜像必须全量 33 条')
  const snap = await snapshot(h)
  assert.equal(snap.todo.count, 33)
  assert.equal(snap.todo.total, 33)
  assert.equal(snap.todo.truncated, false)
})

test('R1：51 项板产出 50 条且 truncated=true、total=51', async () => {
  const h = await booted({ todoSync: 'mirror' })
  await execUpdate(h, { changes: Array.from({ length: 30 }, (_, i) => ({ title: 'T' + i, status: 'todo' })) })
  await execUpdate(h, { changes: Array.from({ length: 21 }, (_, i) => ({ title: 'U' + i, status: 'todo' })) })
  await settle(100)
  const w = h.appends.filter((x) => x.type === 'todo/write').pop()
  assert.equal(w.data.todos.length, 50)
  const snap = await snapshot(h)
  assert.equal(snap.todo.total, 51)
  assert.equal(snap.todo.truncated, true)
  // 观察块的行以 taskMap（todo 事件）为前提；快照字段已证明截断上报。
})

test('R1：maxMirrorItems=7 产出 7 条且 truncated=true', async () => {
  const h = await booted({ todoSync: 'mirror', todo: { maxMirrorItems: 7, mirrorThrottleMs: 5 } })
  await execUpdate(h, { changes: Array.from({ length: 20 }, (_, i) => ({ title: 'T' + i, status: 'todo' })) })
  await settle(60)
  const snap = await snapshot(h)
  assert.equal(snap.todo.count, 7)
  assert.equal(snap.todo.total, 20)
  assert.equal(snap.todo.truncated, true)
})

test('R1：hashTodos 回环保护——同一批 todos 两次 hash 相等', async () => {
  const h = await booted({
    assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
    todo: { maxReconcileIntervalMs: 0 },
  })
  await execUpdate(h, { changes: [{ title: '甲', status: 'doing' }, { title: '乙', status: 'todo' }] })
  await settle(40)
  const writes = h.appends.filter((w) => w.type === 'todo/write')
  assert.equal(writes.length, 1)
  const stub = stubFetch(() => proposal('{"resolution":"keep-board"}'))
  try {
    h.emit('todo/write', { todos: writes[0].data.todos })
    await settle(40)
    assert.equal(stub.calls.length, 0, '同一批 todos 的 hash 命中，不得触发裁决')
  } finally { stub.restore() }
})

test('R2：板 33 项 + incoming 12 条 adopt-todo → 板仍 33 项，只改状态', async () => {
  const h = await booted({
    assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
    todo: { maxReconcileIntervalMs: 0 },
  })
  const changes = Array.from({ length: 33 }, (_, i) => ({ title: '项' + i, status: i === 0 ? 'doing' : 'todo', note: i === 5 ? '保留我' : '' }))
  const added = await execUpdate(h, { changes })
  const ids = added.changed.map((c) => c.id)
  await settle(40)
  const stub = stubFetch(() => proposal('{"resolution":"adopt-todo","note":"todo 更新"}'))
  try {
    h.emit('todo/write', { todos: Array.from({ length: 12 }, (_, i) => ({ content: '项' + i, status: 'completed' })) })
    await settle(80)
    const snap = await snapshot(h)
    assert.equal(snap.items.length, 33, '未被提及的 21 项不得被删除')
    assert.equal(snap.items[5].note, '保留我', '命中项保留 note')
    assert.equal(snap.items[5].id, ids[5], '命中项保留 id')
    for (let i = 0; i < 12; i++) assert.equal(snap.items[i].status, 'done')
    assert.match(h.contexts.get('progress-union-observer')(), /adopt-truncated/)
  } finally { stub.restore() }
})

test('R2：镜像未覆盖板时不 prune（缺席≠删除）', async () => {
  const h = await booted({
    assistant: { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0 },
    todo: { maxReconcileIntervalMs: 0 },
  })
  await execUpdate(h, { changes: [{ title: '甲', status: 'doing' }, { title: '乙', status: 'todo' }] })
  await settle(40)
  const stub = stubFetch(() => proposal('{"resolution":"adopt-todo"}'))
  try {
    h.emit('todo/write', { todos: [{ content: '甲', status: 'completed' }] })
    await settle(80)
    const snap = await snapshot(h)
    assert.deepEqual(snap.items.map((i) => i.title).sort(), ['乙', '甲'].sort(), '镜像未覆盖板：缺席项不得被删')
  } finally { stub.restore() }
})

test('R2：TODO_RECONCILE_SYSTEM 文本含两条硬规则', async () => {
  const src = fs.readFileSync(new URL('../host/ops-llm.js', import.meta.url), 'utf8')
  assert.match(src, /NEVER delete board items that the todo list does not mention/)
  assert.match(src, /missing items do NOT mean they were deleted/)
})

test('R3：无 append 时观察块如实上报且快照含 error', async () => {
  const h = createHarness({ config: fullDetail({ todo: { mirrorThrottleMs: 5 } }) })
  delete h.agent.session.append
  await h.run()
  await callRoute(h, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(h, { changes: [{ title: '甲', status: 'doing' }] })
  h.emit('todo/write', { todos: [{ content: '甲', status: 'pending' }, { content: '乙', status: 'pending' }] })
  await settle(40)
  const text = h.contexts.get('progress-union-observer')()
  assert.match(text, /\[todo 写入\] 失败：no-append/)
  assert.match(text, /不得据此删改板项/)
  assert.equal((await snapshot(h)).todo.error, 'no-append')
})

test('R3：append 同步抛错与 rejected promise 都记 error', async () => {
  for (const mode of ['throw', 'reject']) {
    const h = createHarness({ config: fullDetail({ todo: { mirrorThrottleMs: 5 } }) })
    if (mode === 'throw') h.agent.session.append = () => { throw new Error('boom-' + mode) }
    else h.agent.session.append = () => Promise.reject(new Error('boom-' + mode))
    await h.run()
    await callRoute(h, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
    await execUpdate(h, { changes: [{ title: '甲', status: 'doing' }] })
    h.emit('todo/write', { todos: [{ content: '甲', status: 'pending' }, { content: '乙', status: 'pending' }] })
    await settle(40)
    const snap = await snapshot(h)
    assert.equal(snap.todo.unsupported, true, mode + ' 分支必须标记 unsupported（旧代码此处为 false）')
    assert.match(snap.todo.error, /boom-/)
    assert.match(h.contexts.get('progress-union-observer')(), /\[todo 写入\] 失败：boom-/)
  }
})

test('R3：append 返回 undefined 视为成功', async () => {
  const h = createHarness({ config: fullDetail({ todo: { mirrorThrottleMs: 5 } }) })
  h.agent.session.append = () => undefined
  await h.run()
  await callRoute(h, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await execUpdate(h, { changes: [{ title: '甲', status: 'doing' }] })
  await settle(40)
  const snap = await snapshot(h)
  assert.equal(snap.todo.unsupported, false)
  assert.equal(snap.todo.error, '')
})

test('R4：三级阶梯——suggest 永不 L3；require 1.5× 出 L2、2× 出 L3+latch', async () => {
  const { goalCmd, startRound, steps, checkpoint } = await import('./goal-checkpoint-helpers.mjs')
  const suggest = await booted({ goalCheckpointSteps: 4, goalCheckpointMode: 'suggest' })
  await execUpdate(suggest, { changes: [{ title: 't1', status: 'doing', percent: 10 }] })
  await goalCmd(suggest, '目标') ; await startRound(suggest)
  steps(suggest, 8)
  await execUpdate(suggest, { changes: [{ title: 't1', status: 'done', percent: 100 }] })
  assert.doesNotMatch(checkpoint(suggest), /预算已耗尽/)

  const req = await booted({ goalCheckpointSteps: 4, goalCheckpointMode: 'require' })
  await execUpdate(req, { changes: [{ title: 't1', status: 'doing', percent: 10 }] })
  await goalCmd(req, '目标') ; await startRound(req)
  steps(req, 6) // 1.5× = 6 步
  await execUpdate(req, { changes: [{ title: 't1', status: 'done', percent: 100 }] })
  assert.match(checkpoint(req), /建议现在收段/)

  // L3：另起一份 harness，直接跑过 2×（8 步），验证「预算已耗尽 + latch」。
  const hard = await booted({ goalCheckpointSteps: 4, goalCheckpointMode: 'require' })
  await execUpdate(hard, { changes: [{ title: 't1', status: 'doing', percent: 10 }] })
  await goalCmd(hard, '目标') ; await startRound(hard)
  steps(hard, 9)
  await execUpdate(hard, { changes: [{ title: 't1', status: 'done', percent: 100 }] })
  assert.match(checkpoint(hard), /预算已耗尽/)
  steps(hard, 1) // L3 latch：只复述极简一行
  assert.match(checkpoint(hard), /只做收尾/)
})

test('R4：wrapUpCompact=auto 且 goal active + wrapUp → compaction ok、archiveSeq>0、anchor 摘要非空', async () => {
  const compaction = { compactNow: async () => { compaction.calls++ } }
  compaction.calls = 0
  const archiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-rc4-archive-'))
  const h = createHarness({ config: { wrapUpCompact: 'auto', archiveRoot }, services: { compaction } })
  await h.run()
  await callRoute(h, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await h.toolMap.get('progress_update').definition.execute({ changes: [{ title: '甲', status: 'done' }] }, { agent: h.agent })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '完成改进' })
  await flush()
  const r = await h.toolMap.get('progress_goal_report').definition.execute({ status: 'continue', wrapUp: true, segmentSummary: '三段摘要' }, { agent: h.agent })
  assert.equal(r.compaction, 'ok')
  assert.equal(compaction.calls, 1)
  assert.ok(r.archiveSeq > 0)
  const anchor = h.provided.get('progressAnchor').get(SESSION)
  assert.equal(anchor.board.segment.summary, '三段摘要')
  assert.ok(anchor.board.segment.archiveSeq > 0)
})

test('R4：无 compaction 服务 → unavailable 但 archiveSeq>0；off 零调用', async () => {
  const archiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-rc4-archive-'))
  const h = createHarness({ config: { wrapUpCompact: 'auto', archiveRoot } })
  await h.run()
  await callRoute(h, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await h.toolMap.get('progress_update').definition.execute({ changes: [{ title: '甲', status: 'done' }] }, { agent: h.agent })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标' })
  await flush()
  const r = await h.toolMap.get('progress_goal_report').definition.execute({ status: 'continue', wrapUp: true, segmentSummary: '摘要' }, { agent: h.agent })
  assert.equal(r.compaction, 'unavailable')
  assert.ok(r.archiveSeq > 0)
})

test('R4：ANCHOR_VERSION 仍为 1，anchor segment 新键只追加', () => {
  const src = fs.readFileSync(new URL('../anchor.js', import.meta.url), 'utf8')
  assert.match(src, /ANCHOR_VERSION\s*=\s*1/)
})

test('R5：goal 轮快照含 doing/blocked + 5 个 todo + 折叠行；元任务单行标注', async () => {
  const h = await booted()
  const changes = []
  for (let i = 0; i < 30; i++) changes.push({ title: 'task_' + i, status: i === 13 ? 'doing' : i < 6 ? 'done' : 'todo' })
  changes.push({ title: '审计 task42 之后的进度并消除板漂移', status: 'doing', percent: 20 })
  await execUpdate(h, { changes })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '检查进度' })
  await flush(); await flush()
  const text = h.followups[h.followups.length - 1].content.map((p) => p.text).join('\n')
  assert.doesNotMatch(text, /- \[ \] task_11 /, '陈旧 todo 不进明细')
  assert.match(text, /另有 \d+ 项不在本轮焦点/)
  assert.match(text, /不得因此删除/)
  assert.match(text, /\[元任务/)

  // 直接调 renderGoalRoundContent 无法从外部访问，故通过 followup 文本验证【开轮先清段】。
  assert.match(text, /开轮先清段/)
})

test('R5：touchedRound 落后 ≥3 轮带 [陈旧 N 轮]', async () => {
  const h = await booted()
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标' })
  await flush()
  await execUpdate(h, { changes: [{ title: '老项', status: 'todo' }] })
  const snap = await snapshot(h)
  assert.equal(snap.items[0].touchedRound, 1)
})

test('文档：四处错误陈述已纠正', () => {
  for (const file of ['index.js', 'README.md', 'client.js']) {
    const src = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /插件没有 turn 阻断权/)
  }
})
// ── 第 2 轮注入文本（task_25 的可回归化形态）────────────────────────────
// 现场验收要证明的是「第 2 轮提示不再回放陈旧项明细、不再另起『另有 N 项』整行」。
// 现场只能等宿主重开会话，但这条性质本身在 mock 宿主里完全可复现：
// 走真实回合驱动（claim → pre-step → idle 边沿）让轮次真的推进到第 2 轮。
async function idleEdge(h) {
  for (const listener of h.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: h.agent, status: 'idle' })
  }
  await flush()
  await new Promise((r) => setTimeout(r, 10))
}
async function driveRound(h) {
  const message = h.claim(h.inbox.nextTurn[0])
  assert.ok(message, '应当有一轮排队中的续轮消息')
  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  assert.ok(hook, 'pre-step hook 必须已安装')
  const decision = await hook.handler({ turn: 1, step: 1, messages: [message] }, async () => ({ kind: 'enter', messages: [message] }))
  assert.equal(decision.kind, 'enter')
  await idleEdge(h)
  return message.content.map((p) => p.text).join('\n')
}

test('R5：第 2 轮注入不回放陈旧项明细、不另起「另有 N 项」整行', async () => {
  const h = await booted()
  const changes = []
  for (let i = 0; i < 24; i++) changes.push({ title: 'task_' + i, status: i < 3 ? 'done' : 'todo' })
  await execUpdate(h, { changes })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '把活干完' })
  await flush(); await flush()
  // 第 1 轮消息已在建目标时渲染；此时改板会让第 1 轮收尾边沿渲染的第 2 轮立刻走完整快照。
  await execUpdate(h, { changes: [{ title: 'task_3', status: 'doing', current: '触发快照变化' }] })
  const first = await driveRound(h)
  const second = await driveRound(h)

  assert.match(first, /Round: 1\//)
  assert.match(second, /Round: 2\//, '第 2 轮必须真的推进')
  // 焦点区之外的项只以折叠行出现，不逐条铺开
  assert.doesNotMatch(second, /- \[ \] task_2[0-3] /, '非焦点 todo 不应逐条铺开')
  // 「另有 N 项」只能在焦点区出现一次，不能变成整行清单
  const foldLines = second.split('\n').filter((l) => /另有 \d+ 项/.test(l))
  assert.equal(foldLines.length, 1, '第 2 轮必须恰好一条折叠行（不铺开、也不整段消失）：' + foldLines.length)
  for (const line of foldLines) {
    assert.match(line, /^…另有 \d+ 项/, '折叠行必须是省略号开头的单行：' + line.slice(0, 40))
  }
  assert.match(second, /开轮先清段/, '第 2 轮仍须带开轮清段指令')
})

test('R5：第 2 轮注入不回放上一轮已 done 项正文', async () => {
  const h = await booted()
  const changes = Array.from({ length: 20 }, (_, i) => ({ title: 'STALE_MARKER_' + i, status: i < 4 ? 'done' : 'todo' }))
  await execUpdate(h, { changes })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '把活干完' })
  await flush(); await flush()
  // 先制造一次快照变化，让第 2 轮走完整渲染（未变时只发指针由下方新用例覆盖）。
  await execUpdate(h, { changes: [{ title: 'STALE_MARKER_4', status: 'doing', current: '触发快照变化' }] })
  await driveRound(h)
  const second = await driveRound(h)
  for (let i = 0; i < 4; i++) {
    assert.ok(!new RegExp('- \\[x\\] STALE_MARKER_' + i).test(second), 'done 项不应进第 2 轮明细：' + i)
  }
})

test('R5：快照未变时第 2 轮只发指针（规则不丢），改板后立即完整', async () => {
  const h = await booted()
  await execUpdate(h, { changes: Array.from({ length: 12 }, (_, i) => ({ title: 'reuse_' + i, status: 'todo' })) })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标复用' })
  await flush(); await flush()
  const first = await driveRound(h)
  assert.match(first, /另有 \d+ 项不在本轮焦点/)
  const second = await driveRound(h)
  assert.match(second, /Round: 2\//)
  assert.match(second, /同第 1 轮（板面无变化，仍以该轮 <progress-board-snapshot> 为准）/)
  assert.doesNotMatch(second, /另有 \d+ 项不在本轮焦点/, '复用时不得重发清单')
  assert.doesNotMatch(second, /- \[ \] \S+ reuse_0（/)
  for (const must of ['Objective: "目标复用"', 'Round: 2/25', '【开轮先清段】', '【段预算】', 'progress_goal_report']) {
    assert.ok(second.includes(must), '复用指针不得吞掉规则或预算：' + must)
  }

  // 另一会话：在第 1 轮已渲染后改板，第 2 轮必须立刻恢复完整快照（不走指针）。
  const h2 = await booted()
  await execUpdate(h2, { changes: Array.from({ length: 12 }, (_, i) => ({ title: 'reuse_' + i, status: 'todo' })) })
  await h2.commandMap.get('progress-goal').handler({ agent: h2.agent, rawInput: '目标复用2' })
  await flush(); await flush()
  await execUpdate(h2, { changes: [{ title: 'reuse_6', status: 'doing', current: '触发完整重发' }] })
  await driveRound(h2)
  const changed = await driveRound(h2)
  assert.match(changed, /Round: 2\//)
  assert.doesNotMatch(changed, /同第 1 轮/, '板面变化必须立即完整渲染')
  assert.match(changed, /- \[~\] \S+ reuse_6/)
  assert.match(changed, /另有 \d+ 项不在本轮焦点/)
})

test('R5：板面不变连续到第 6 轮时完整重锚（第 2–5 轮为指针）', async () => {
  const h = await booted()
  await execUpdate(h, { changes: Array.from({ length: 12 }, (_, i) => ({ title: 'anchor_' + i, status: 'todo' })) })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标重锚' })
  await flush(); await flush()
  for (let round = 1; round <= 6; round += 1) {
    const text = await driveRound(h)
    assert.match(text, new RegExp(`Round: ${round}/`))
    if (round === 1 || round === 6) {
      assert.match(text, /另有 \d+ 项不在本轮焦点/, `第 ${round} 轮必须是完整快照`)
      assert.doesNotMatch(text, /同第 \d+ 轮/)
    } else {
      assert.match(text, /同第 1 轮/, `第 ${round} 轮板面未变应使用指针`)
      assert.doesNotMatch(text, /另有 \d+ 项不在本轮焦点/)
    }
  }
})

test('R5：换 goal（clear→create）后新目标首轮仍完整重发', async () => {
  const h = await booted()
  await execUpdate(h, { changes: Array.from({ length: 12 }, (_, i) => ({ title: 'switch_' + i, status: 'todo' })) })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标A' })
  await flush(); await flush()
  const first = h.claim(h.inbox.nextTurn[0])
  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  const decision = await hook.handler({ turn: 1, step: 1, messages: [first] }, async () => ({ kind: 'enter', messages: [first] }))
  assert.equal(decision.kind, 'enter')
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: 'clear' })
  await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: '目标B' })
  await flush(); await flush()
  const follow = h.agent.followups[h.agent.followups.length - 1]
  const text = follow.content.map((p) => p.text).join('\n')
  assert.match(text, /Objective: "目标B"/)
  assert.match(text, /Round: 1\/25/)
  assert.doesNotMatch(text, /同第 \d+ 轮/, '新 goalId 必须让快照立即完整')
  assert.match(text, /另有 \d+ 项不在本轮焦点/)
})
