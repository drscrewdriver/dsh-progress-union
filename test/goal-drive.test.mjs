/**
 * /progress-goal 自动续轮驱动器验收（回归 session-3353b1ac 的「设了目标却不续轮」）：
 * - 建目标即点火，经 agent.followup 派发一轮带自有 source 的续轮消息；
 * - 回合收尾（agent/status idle）→ 派发下一轮；同轮未消费时不得连排两轮；
 * - pre-step 身份栅栏：自己派发/重启遗留的轮次放行，伪造轮次丢弃；
 * - 重启自愈：进程重启后内存 attempt 丢失，排队中的一轮仍能被收养（不静默丢）；
 * - 重启自愈：armed 目标在会话重新挂载时补点火，不依赖用户再发一条消息；
 * - 预算到顶转 blocked；官方目标 active 时让路。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-drive-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

const GOAL_SOURCE_KIND = 'plugin:progress-goal-goal'

async function booted(config = {}, options = {}) {
  const harness = createHarness({ config, ...options })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function cmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
}

/** 命令里的点火是 fire-and-forget 的异步派发：等它落完再断言。 */
async function goalCmd(harness, input) {
  const result = await cmd(harness, input)
  await flush()
  await flush()
  return result
}

function update(harness, changes) {
  return harness.toolMap.get('progress_update').definition.execute({ changes }, { agent: harness.agent })
}

/** 宿主在回合收尾时把 agent 状态翻到 idle；插件在该边沿派发下一轮。 */
async function idle(harness) {
  for (const listener of harness.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: harness.agent, status: 'idle' })
  }
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

async function preStep(harness, message) {
  const hook = harness.agentHooks.find((h) => h.type === 'agent/pre-step')
  assert.ok(hook, 'pre-step hook 必须已安装')
  return hook.handler(
    { turn: 1, step: 1, messages: [message] },
    async () => ({ kind: 'enter', messages: [message] }),
  )
}

/** 模拟一次完整回合：take 走排队消息 → pre-step 认领 → 回合收尾 → idle 边沿。 */
async function runTurn(harness) {
  const message = harness.claim(harness.inbox.nextTurn[0])
  assert.ok(message, '应当有一轮排队中的续轮消息')
  const decision = await preStep(harness, message)
  assert.equal(decision.kind, 'enter')
  await idle(harness)
  return message
}

test('建目标即点火：立刻派发第 1 轮并落盘 roundsStarted=1', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing', percent: 40 }])
  await goalCmd(h, '把活干完')

  assert.equal(h.agent.followups.length, 1, '建目标必须立刻点火，不能等用户再发一条消息')
  const message = h.agent.followups[0]
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, GOAL_SOURCE_KIND)
  assert.equal(message.source.round, 1)
  assert.equal(typeof message.source.goalId, 'string')
  assert.match(message.content[0].text, /<progress_goal_round>/)
  assert.match(message.content[0].text, /Objective: "把活干完"/)
  assert.match(message.content[0].text, /Round: 1\/25/)
  assert.match(message.content[0].text, /progress_goal_report/)

  const snap = await snapshotOf(h)
  assert.equal(snap.goal.roundsStarted, 1, '轮次计数必须落盘，避免重复派发')
  assert.equal(snap.goal.phase, 'active')
})

test('回合收尾派发下一轮；同一轮未消费时不得连排两轮', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标A')

  // 第 1 轮还排在 inbox 里（没被取走）→ idle 边沿不得再排一轮
  await idle(h)
  assert.equal(h.agent.followups.length, 1, '同轮未消费时连排两轮会白烧预算')

  await runTurn(h)
  assert.equal(h.agent.followups.length, 2, '回合收尾后应派发第 2 轮')
  assert.equal(h.agent.followups[1].source.round, 2)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.roundsStarted, 2)
})

test('没有目标时 idle 不派发、不抛错', async () => {
  const h = await booted()
  await idle(h)
  assert.equal(h.agent.followups.length, 0)
})

test('pre-step 身份栅栏：自己的轮次放行，伪造轮次只丢这一条', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标X')

  const message = h.claim(h.agent.followups[0])
  const decision = await preStep(h, message)
  assert.equal(decision.kind, 'enter', '插件自己派发的轮次必须放行')

  // 伪造：轮次号对不上当前 roundsStarted
  const forged = { ...message, id: 'forged', source: { ...message.source, round: 99 } }
  const rejected = await preStep(h, forged)
  assert.equal(rejected.kind, 'reject')
})

test('孤儿轮次只丢自己：同一步里的用户消息不能被连坐 reject', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标O')
  const stale = h.claim(h.agent.followups[0])
  const forged = { ...stale, id: 'stale-round', source: { ...stale.source, round: 42 } }
  const user = { id: 'u-1', role: 'user', content: [{ type: 'text', text: '我自己的话' }], source: { kind: 'user' } }

  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  const decision = await hook.handler(
    { turn: 1, step: 1, messages: [user, forged] },
    async () => ({ kind: 'enter', messages: [user, forged] }),
  )
  assert.equal(decision.kind, 'enter')
  assert.deepEqual(decision.messages.map((m) => m.id), ['u-1'], '用户消息必须留下，孤儿轮次被摘掉')
})

test('重启自愈：内存 attempt 丢失后，排队中的一轮被收养而不是静默丢弃', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标R')
  const message = h.agent.followups[0]

  // 用同一份持久化记录重开宿主 = 重启；内存 attempt 必然为空。
  const restarted = await booted({}, { seed: h.records })
  restarted.agent.inbox.nextTurn.push(message)
  const decision = await preStep(restarted, message)
  assert.equal(decision.kind, 'enter', '重启后排队中的一轮必须被收养，否则白烧一轮预算')
})

test('重启自愈：armed 目标在会话重新挂载时自动补点火（无需用户先发消息）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标K')
  h.claim(h.agent.followups[0]) // 上一轮已被消费掉，inbox 空；模拟崩在回合收尾前

  const restarted = await booted({}, { seed: h.records })
  assert.equal(restarted.agent.followups.length, 0)
  // 重挂载的点火有 2.5s 抖动窗口（等宿主把回合基础设施铺好）
  await new Promise((resolve) => setTimeout(resolve, 2800))
  assert.equal(restarted.agent.followups.length, 1, '重启后必须自己续上，不能等用户说话')
  assert.equal(restarted.agent.followups[0].source.round, 2)
})

test('重启自愈：上一次进程遗留的排队轮次被清掉并重排（否则它既不跑又挡新轮）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标S')
  const stranded = h.claim(h.agent.followups[0]) // 崩在「已排队、未执行」之间

  // 用同一份持久化记录重开宿主：attempt 空，但 inbox 里还留着上一轮
  const restarted = await booted({}, { seed: h.records })
  restarted.agent.inbox.nextTurn.push(stranded)
  await new Promise((resolve) => setTimeout(resolve, 2800))

  assert.equal(restarted.agent.followups.length, 1, '重启后必须重排一轮')
  assert.equal(restarted.agent.inbox.nextTurn.includes(stranded), false, '孤儿轮次必须被撤掉')
  assert.equal(restarted.agent.inbox.nextTurn.length, 1)
  assert.notEqual(restarted.agent.inbox.nextTurn[0].id, stranded.id)
})

test('resume 接受 active：重新武装 + 点火', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标M')
  h.claim(h.agent.followups[0])
  await idle(h)

  const before = h.agent.followups.length
  const text = (await goalCmd(h, 'resume')).text
  assert.match(text, /Status: active/)
  assert.match(text, /Activation: armed/)
  assert.ok(h.agent.followups.length >= before, 'resume 必须至少不倒退')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.activation, 'armed')
})

test('预算到顶转 blocked，不再派发', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标Y')
  await goalCmd(h, 'budget 1')

  await runTurn(h) // round 1 用完，回合收尾 → 预算已到顶
  assert.equal(h.agent.followups.length, 1, '预算用尽后不得再派发')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(snap.goal.blockedReason, /预算上限 1 轮/)
})

test('官方目标 active 时让路：不排队', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  const original = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => (name === 'goals' ? { get: () => ({ phase: 'active', activation: 'armed' }) } : original(name))
  await goalCmd(h, '目标Z')
  assert.equal(h.agent.followups.length, 0, '官方目标在跑时不得抢轮')
})

test('续轮异常：turn/end blocked 且本回合没有任何模型步 → 目标立刻 blocked，不再连烧预算', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标E')
  await runTurn(h) // round 1 正常（enter + idle）→ 派发 round 2
  assert.equal(h.agent.followups.length, 2)
  h.emit('turn/start', { turn: 2 })
  h.emit('turn/end', { turn: 2, reason: { kind: 'blocked' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(snap.goal.blockedReason, /续轮异常/)
  assert.equal(snap.goal.roundsStarted, 2)
  await idle(h)
  assert.equal(h.agent.followups.length, 2, '异常落 blocked 后 idle 不得再派下一轮')
})

test('续轮异常：正常走完模型步（有 step/start）的回合收尾不误标异常', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标N')
  await runTurn(h)
  h.emit('turn/start', { turn: 2 })
  h.emit('step/start', { turn: 2, step: 1 })
  h.emit('turn/end', { turn: 2, reason: { kind: 'blocked' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active', '有过模型步的 blocked 回合不走「续轮异常」标记')
})

test('孤儿轮次剥离后只剩上下文提醒：整步 reject，不得让模型只见环境不见任务', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标M')
  const stale = h.claim(h.agent.followups[0])
  const forged = { ...stale, id: 'stale-round-m', source: { ...stale.source, round: 42 } }
  const reminders = ['agent-instructions', 'runtime-context', 'skill-catalog'].map((kind) => ({
    id: 'rem-' + kind, role: 'user', content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }], source: { kind },
  }))
  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  const decision = await hook.handler(
    { turn: 1, step: 1, messages: [forged] },
    async () => ({ kind: 'enter', messages: [forged, ...reminders] }),
  )
  assert.equal(decision.kind, 'reject', '剥离后只剩提醒时不能 enter')
})
