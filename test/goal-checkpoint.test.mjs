/**
 * goal 轮检查点：`/progress-goal` 续轮里，本回合工具调用达到
 * `goalCheckpointSteps`（默认 30 步）且本轮出现完成信号（板项 done 增加 / tasks.md
 * 勾选增加 / 整个 phase 完成）时，注入一小块「先收段总结」的提示。
 *
 * 断言面是 systemPrompt.context 的渲染结果（progress-union-goal-checkpoint），
 * 信号全部来自板状态与计划勾选事实；每轮只发一次，新轮复位。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-checkpoint-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

async function booted(config = {}) {
  const harness = createHarness({ config })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function update(harness, changes) {
  return harness.toolMap.get('progress_update').definition.execute({ changes }, { agent: harness.agent })
}

async function goalCmd(harness, input) {
  const result = await harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
  await flush()
  await flush()
  return result
}

async function idle(harness) {
  for (const listener of harness.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: harness.agent, status: 'idle' })
  }
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

async function preStep(harness, message) {
  const hook = harness.agentHooks.find((h) => h.type === 'agent/pre-step')
  assert.ok(hook, 'pre-step hook 必须已安装')
  return hook.handler(
    { turn: 1, step: 1, messages: [message] },
    async () => ({ kind: 'enter', messages: [message] }),
  )
}

/** 消费排队的续轮消息进入第 1 轮（真实顺序：turn/start 先到，再 pre-step 认领）。 */
async function startRound(harness) {
  const message = harness.claim(harness.inbox.nextTurn[0])
  assert.ok(message, '应当有一轮排队中的续轮消息')
  harness.emit('turn/start', { turn: 1 })
  await preStep(harness, message)
}

/**
 * 推进 n 个**模型步**。检查点阈值单位是 step，不是工具调用数：一步里可能派发几十
 * 条工具（实测 ops/step≈3.1），用 tool/call 计数会把「30 步」压成「10 步」。
 * 每个 step 里再塞几条工具调用，确保实现退回到按调用数计时测试会转红。
 */
function steps(harness, n) {
  for (let i = 0; i < n; i += 1) {
    harness.emit('step/start', { turn: 1, step: i + 1 })
    harness.emit('tool/call', { name: 'shell', arguments: { command: 'true' } })
    harness.emit('tool/call', { name: 'shell', arguments: { command: 'true' } })
    harness.emit('tool/call', { name: 'shell', arguments: { command: 'true' } })
  }
}

function checkpoint(harness) {
  const render = harness.contexts.get('progress-union-goal-checkpoint')
  assert.ok(render, 'goal 检查点 context section 必须已注册')
  return render()
}

test('低于步数阈值时不注入', async () => {
  const h = await booted({ goalCheckpointSteps: 5 })
  await update(h, [{ title: 't1', status: 'doing', percent: 20 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 4)
  assert.equal(checkpoint(h), '')
})

test('达到步数且板有完成增量时注入收段提示（只发一次）', async () => {
  const h = await booted({ goalCheckpointSteps: 5 })
  await update(h, [{ title: 't1', status: 'doing', percent: 20 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 5)
  // 完成信号还没出现：低于 2× 阈值时先不催。
  assert.equal(checkpoint(h), '')
  await update(h, [{ title: 't1', status: 'done', percent: 100 }])
  const text = checkpoint(h)
  assert.match(text, /^<progress-goal-checkpoint>/)
  assert.match(text, /板完成 \+1 项/)
  assert.match(text, /wrapUp:true/)
  // 同一轮再跑更多步：文本保持第一次的（不刷快照）。
  steps(h, 5)
  assert.equal(checkpoint(h), text)
})

test('没有完成信号时，跑到 2× 阈值兜底注入', async () => {
  const h = await booted({ goalCheckpointSteps: 3 })
  await update(h, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 6)
  const text = checkpoint(h)
  assert.match(text, /已跑满步数上限/)
})

test('goalCheckpointSteps=0 时整块关闭', async () => {
  const h = await booted({ goalCheckpointSteps: 0 })
  await update(h, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 50)
  await update(h, [{ title: 't1', status: 'done', percent: 100 }])
  assert.equal(checkpoint(h), '')
})

test('新轮派发后检查点复位（第 2 轮可再次触发）', async () => {
  const h = await booted({ goalCheckpointSteps: 3 })
  await update(h, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 6)
  assert.match(checkpoint(h), /^<progress-goal-checkpoint>/)
  // 回合收尾 → idle 边沿派发第 2 轮。
  await idle(h)
  const second = h.inbox.nextTurn.find((m) => m && m.source && m.source.round === 2)
  assert.ok(second, '第 2 轮应当已排队')
  // 新轮起点之前不发。
  assert.equal(checkpoint(h), '')
  h.claim(second)
  h.emit('turn/start', { turn: 2 })
  await preStep(h, second)
  steps(h, 3)
  await update(h, [{ title: 't1', status: 'done', percent: 100 }])
  assert.match(checkpoint(h), /^<progress-goal-checkpoint>/)
})

test('goalCheckpointMode=suggest 是建议不是强制，require 才改措辞', async () => {
  const soft = await booted({ goalCheckpointSteps: 3 })
  await update(soft, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(soft, '把活干完')
  await startRound(soft)
  steps(soft, 6)
  const softText = checkpoint(soft)
  assert.match(softText, /可以考虑先收段/)
  // 强措辞（直接命令收段）不得出现在建议档里。
  assert.doesNotMatch(softText, /。先收段再开新方向/)

  const hard = await booted({ goalCheckpointSteps: 3, goalCheckpointMode: 'require' })
  await update(hard, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(hard, '把活干完')
  await startRound(hard)
  steps(hard, 6)
  assert.match(checkpoint(hard), /先收段再开新方向/)
})

test('goalCheckpointMode=off 与 goalCheckpointSteps=0 等价（整块关）', async () => {
  const h = await booted({ goalCheckpointSteps: 3, goalCheckpointMode: 'off' })
  await update(h, [{ title: 't1', status: 'doing', percent: 10 }])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 20)
  await update(h, [{ title: 't1', status: 'done', percent: 100 }])
  assert.equal(checkpoint(h), '')
})

/**
 * 历史有用度门：工作集（未完成项 title+status）自本轮起点没换过，说明这几十步
 * 一直在啃同一批料，历史原文大概还在用——此时 1× 阈值不催收段，只等 2× 兜底。
 * 工作集换过则本身就是「旧料不再引用」的证据，1× 阈值即可催。
 */
test('工作集没换过时 1× 阈值不催，2× 阈值才兜底', async () => {
  const h = await booted({ goalCheckpointSteps: 3 })
  await update(h, [
    { title: 't1', status: 'doing', percent: 10 },
    { title: 't2', status: 'todo', percent: 0 },
  ])
  await goalCmd(h, '把活干完')
  await startRound(h)
  // 3 步到阈值，但工作集与轮次起点一致（t1 仍 doing、t2 仍 todo）：不催。
  steps(h, 3)
  assert.equal(checkpoint(h), '')
  // 5 步仍没换工作集，也没到 2×（6）：还是不催。
  steps(h, 2)
  assert.equal(checkpoint(h), '')
  // 到 2× 兜底：轻提示出现。
  steps(h, 1)
  assert.match(checkpoint(h), /已跑满步数上限/)
})

test('工作集换过时 1× 阈值即催，文案点明旧料不再引用', async () => {
  const h = await booted({ goalCheckpointSteps: 3 })
  await update(h, [
    { title: 't1', status: 'doing', percent: 10 },
    { title: 't2', status: 'todo', percent: 0 },
  ])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 3)
  assert.equal(checkpoint(h), '')
  // 换料：t2 开工（t1 仍 doing，没有任何项标 done）。
  await update(h, [{ title: 't2', status: 'doing', percent: 5 }])
  const text = checkpoint(h)
  assert.match(text, /^<progress-goal-checkpoint>/)
  assert.match(text, /工作集已换/)
})

test('关掉历史门后，工作集换过也不算信号（退回严格口径）', async () => {
  const h = await booted({ goalCheckpointSteps: 3, goalCheckpointHistoryGate: false })
  await update(h, [
    { title: 't1', status: 'doing', percent: 10 },
    { title: 't2', status: 'todo', percent: 0 },
  ])
  await goalCmd(h, '把活干完')
  await startRound(h)
  steps(h, 3)
  await update(h, [{ title: 't2', status: 'doing', percent: 5 }])
  // 没有完成信号、又没过 2×：关掉历史门就不催。
  assert.equal(checkpoint(h), '')
  steps(h, 3)
  assert.match(checkpoint(h), /已跑满步数上限/)
})
