/**
 * 浮窗暂停/继续（目标控制面）验收：
 * - POST /progress-union/goal {action:'pause'} → 落 paused + 撤回排队中的续轮 + 中断运行中的回合；
 * - {action:'resume'} → 重新武装 + 立刻点火，下一轮真的被派发（不是只改状态）；
 * - {action:'status'} → 只读回声；
 * - 非法 action / 缺 sessionId → 400；
 * - 暂停后不会偷偷再跑一轮（idle 边沿不会派发）；继续后能接上前进。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-control-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

async function booted() {
  const harness = createHarness({})
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function cmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
}

async function goalCmd(harness, input) {
  const result = await cmd(harness, input)
  await flush()
  await flush()
  return result
}

async function update(harness, changes) {
  const r = await harness.toolMap.get('progress_update').definition.execute({ changes }, { agent: harness.agent })
  return r
}

async function goalControl(harness, action, sessionId = SESSION) {
  const res = await callRoute(harness, '/progress-union/goal', jsonReq('POST', '/progress-union/goal', { sessionId, action }))
  return { status: res.status, body: res.json() }
}

async function idle(harness) {
  for (const listener of harness.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: harness.agent, status: 'idle' })
  }
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

test('/progress-union/goal pause：落 paused 并撤掉排队中的续轮', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标P')
  assert.equal(h.agent.followups.length, 1)
  assert.equal(h.inbox.nextTurn.length, 1, '第 1 轮应先排进 inbox')

  const { status, body } = await goalControl(h, 'pause')
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.goal.phase, 'paused')
  assert.equal(body.goal.activation, 'disarmed')
  assert.equal(h.inbox.nextTurn.length, 0, '暂停必须撤回已排队的续轮，不能暂停后偷偷再跑一轮')

  await idle(h)
  assert.equal(h.agent.followups.length, 1, '暂停后 idle 边沿不得再派发')
})

test('/progress-union/goal resume：重新武装并立刻派发下一轮（主动继续）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标Q')
  h.claim(h.agent.followups[0]) // 第 1 轮跑掉
  await goalControl(h, 'pause')

  const before = h.agent.followups.length
  const { status, body } = await goalControl(h, 'resume')
  await flush()
  await flush()
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.goal.phase, 'active')
  assert.equal(body.goal.activation, 'armed')
  assert.equal(h.agent.followups.length, before + 1, 'resume 必须立刻点火，而不是等用户再发一条消息')
  const round = h.agent.followups[h.agent.followups.length - 1]
  assert.equal(round.source.round, 2)
  assert.equal(h.inbox.nextTurn.length, 1)
})

test('resume 后回合收尾能继续推进（恢复的是循环，不是一次性）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标R')
  h.claim(h.agent.followups[0])
  await goalControl(h, 'pause')
  await goalControl(h, 'resume')
  const queued = h.claim(h.inbox.nextTurn[0])
  assert.ok(queued)

  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  const decision = await hook.handler(
    { turn: 1, step: 1, messages: [queued] },
    async () => ({ kind: 'enter', messages: [queued] }),
  )
  assert.equal(decision.kind, 'enter', '恢复后的轮次必须被身份栅栏放行')
  await idle(h)
  assert.equal(h.agent.followups.length, 3, '回合收尾后应继续派发下一轮')
})

test('/progress-union/goal status：只读回声，不改状态', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标S')
  const { status, body } = await goalControl(h, 'status')
  assert.equal(status, 200)
  assert.equal(body.goal.phase, 'active')
  assert.equal(body.goal.objective, '目标S')
  assert.equal(h.inbox.nextTurn.length, 1, 'status 不得动 inbox')
})

test('非法 action / 缺 sessionId → 400', async () => {
  const h = await booted()
  await goalCmd(h, '目标T')
  let r = await goalControl(h, 'explode')
  assert.equal(r.status, 400)
  assert.match(String(r.body.error), /pause\/resume\/status/)
  r = await goalControl(h, 'pause', '')
  assert.equal(r.status, 400)
  assert.match(String(r.body.error), /sessionId/)
})

test('暂停时回合正在跑：中断该回合', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标U')
  h.agent.status = 'running'
  let cancelled = null
  h.agent.cancel = (cause, options) => { cancelled = { cause, options } }
  const { body } = await goalControl(h, 'pause')
  assert.equal(body.goal.phase, 'paused')
  assert.ok(cancelled, '暂停必须中断运行中的回合')
  assert.equal(cancelled.options.keepInbox, true, '中断保留用户排队消息，别把用户输入一起丢了')
  h.agent.status = 'idle'
})
