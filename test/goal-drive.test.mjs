/**
 * /progress-goal 自动续轮驱动器验收（回归 session-3353b1ac 的「设了目标却不续轮」）：
 * - agent/status idle → 必须经 agent.followup 派发一轮带自有 source 的续轮消息；
 * - driveGoal 必须拿到 agent（driveStateFor 的 live state 带 agent），否则 TypeError 被静默吞掉；
 * - pre-step 身份栅栏：自己派发的轮次放行，伪造/过期轮次 reject；
 * - 预算到顶转 blocked；官方目标 active 时让路不排队。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-drive-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

const GOAL_SOURCE_KIND = 'plugin:progress-goal-goal'

async function booted(config = {}) {
  const harness = createHarness({ config })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function cmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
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

test('idle 派发一轮续轮消息（回归：driveGoal 拿不到 agent）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing', percent: 40 }])
  await cmd(h, '把活干完')
  assert.equal(h.agent.followups.length, 0)

  await idle(h)

  assert.equal(h.agent.followups.length, 1, 'idle 必须派发一轮')
  const message = h.agent.followups[0]
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, GOAL_SOURCE_KIND)
  assert.equal(message.source.round, 1)
  assert.equal(typeof message.source.goalId, 'string')
  assert.match(message.content[0].text, /<progress_goal_round>/)
  assert.match(message.content[0].text, /Objective: "把活干完"/)
  assert.match(message.content[0].text, /Round: 1\/256/)
  assert.match(message.content[0].text, /progress_goal_report/, '续轮消息必须交代收尾/受阻的上报口径')

  const snap = await snapshotOf(h)
  assert.equal(snap.goal.roundsStarted, 1, '轮次计数必须落盘，避免重复派发')
  assert.equal(snap.goal.phase, 'active')
})

test('没有目标时 idle 不派发、不抛错', async () => {
  const h = await booted()
  await idle(h)
  assert.equal(h.agent.followups.length, 0)
})

test('pre-step 身份栅栏：自己的轮次放行，伪造/过期轮次 reject', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await cmd(h, '目标X')
  await idle(h)
  const message = h.agent.followups[0]

  const decision = await preStep(h, message)
  assert.equal(decision.kind, 'enter', '插件自己派发的轮次必须放行')

  // 伪造：round 对不上当前 roundsStarted
  const forged = { ...message, id: 'forged', source: { ...message.source, round: 99 } }
  const rejected = await preStep(h, forged)
  assert.equal(rejected.kind, 'reject')
})

test('预算到顶转 blocked，不再派发', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await cmd(h, '目标Y')
  await cmd(h, 'budget 1')

  await idle(h)
  assert.equal(h.agent.followups.length, 1)

  await idle(h)
  assert.equal(h.agent.followups.length, 1, '预算用尽后不得再派发')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(snap.goal.blockedReason, /预算上限 1 轮/)
})

test('官方目标 active 时让路：不排队', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await cmd(h, '目标Z')
  const original = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => (name === 'goals' ? { get: () => ({ phase: 'active', activation: 'armed' }) } : original(name))
  await idle(h)
  assert.equal(h.agent.followups.length, 0, '官方目标在跑时不得抢轮')
})
