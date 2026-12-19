/**
 * connect（trae / workbuddy）API 异常 → 停止 /progress-goal 自动续轮（落 blocked + 原因）。
 *
 * 识别只走会话事件（`request/header` / `model/selection` + `assistant/attempt` + `turn/end`），
 * 不依赖 `agent/request-error`——那个 waterfall 会被 dsh-session-guard 短接。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-connect-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

async function booted(config = {}) {
  const harness = createHarness({ config })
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

function update(harness, changes) {
  return harness.toolMap.get('progress_update').definition.execute({ changes }, { agent: harness.agent })
}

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
  return hook.handler({ turn: 1, step: 1, messages: [message] }, async () => ({ kind: 'enter', messages: [message] }))
}

/** 取走排队中的续轮消息并认领（模拟宿主开始这一轮）。 */
async function claimRound(harness) {
  const message = harness.claim(harness.inbox.nextTurn[0])
  assert.ok(message, '应当有一轮排队中的续轮消息')
  const decision = await preStep(harness, message)
  assert.equal(decision.kind, 'enter', '插件自己派发的轮次必须放行')
  return message
}

async function goalControl(harness, action) {
  const res = await callRoute(harness, '/progress-union/goal', jsonReq('POST', '/progress-union/goal', { sessionId: SESSION, action }))
  await flush()
  await flush()
  return { status: res.status, body: res.json() }
}

/** 一次失败回合：开回合 → 请求头（真实 provider）→ 失败尝试 → 回合以 error 收尾。 */
function failTurn(harness, { turn, provider, code, status, message }) {
  harness.emit('turn/start', { turn })
  harness.emit('request/header', { turn, header: { config: { provider } } })
  harness.emit('assistant/attempt', {
    turn,
    stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure: { code, status, message } } } }],
  })
  harness.emit('turn/end', { turn, reason: { kind: 'error', error: { code, status, message } } })
}

test('trae RATE_LIMIT 429：落 blocked + 原因含 provider/code，不再派发下一轮', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing', percent: 40 }])
  await goalCmd(h, '把活干完')
  assert.equal(h.agent.followups.length, 1)
  const snap0 = await snapshotOf(h)
  assert.equal(snap0.goal.roundsStarted, 1)

  await claimRound(h)
  failTurn(h, { turn: 1, provider: 'trae', code: 'RATE_LIMIT', status: 429, message: 'Trae throttled the SOLO channel (Trae code 4011)' })
  await idle(h)

  assert.equal(h.agent.followups.length, 1, 'connect 异常回合后不得再派发下一轮')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.equal(snap.goal.activation, 'disarmed')
  assert.match(String(snap.goal.blockedReason), /trae/)
  assert.match(String(snap.goal.blockedReason), /RATE_LIMIT/)
  assert.equal(snap.goal.roundsStarted, 1, 'blocked 后 roundsStarted 不得增加')

  // 用户显式 resume 仍可重新纪律性地试一轮
  const before = h.agent.followups.length
  const resume = await goalControl(h, 'resume')
  assert.equal(resume.status, 200)
  assert.equal(resume.body.ok, true)
  assert.equal(h.agent.followups.length, before + 1, 'resume 必须立刻点火')
  assert.equal((await snapshotOf(h)).goal.phase, 'active')
})

test('workbuddy-global AUTH 403（account_restricted）：同样落 blocked', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标W')
  await claimRound(h)
  failTurn(h, { turn: 1, provider: 'workbuddy-global', code: 'AUTH', status: 403, message: 'account_restricted (code 11140)' })
  await idle(h)

  assert.equal(h.agent.followups.length, 1)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(String(snap.goal.blockedReason), /workbuddy-global:AUTH/)
  assert.equal(snap.goal.roundsStarted, 1)
})

test('SERVER 502 与 TRANSPORT 也算异常（不只看永久码）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标S')
  await claimRound(h)
  failTurn(h, { turn: 1, provider: 'workbuddy', code: 'SERVER', status: 502 })
  await idle(h)
  assert.equal(h.agent.followups.length, 1)
  assert.equal((await snapshotOf(h)).goal.phase, 'blocked')
})

test('非 connect provider 的 error 不 block，正常派发下一轮', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标N')
  await claimRound(h)
  failTurn(h, { turn: 1, provider: 'deepseek-official', code: 'RATE_LIMIT', status: 429 })
  await idle(h)

  assert.equal(h.agent.followups.length, 2, '非 connect 失败不应停止续轮')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.roundsStarted, 2)
})

test('豁免码 CONTEXT_WINDOW_EXCEEDED 不 block（压缩恢复仍可继续）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标C')
  await claimRound(h)
  failTurn(h, { turn: 1, provider: 'trae', code: 'CONTEXT_WINDOW_EXCEEDED' })
  await idle(h)
  assert.equal(h.agent.followups.length, 2)
  assert.equal((await snapshotOf(h)).goal.phase, 'active')
})

test('失败尝试后回合以 completed 收尾：不 block，正常继续', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标R')
  await claimRound(h)
  h.emit('turn/start', { turn: 1 })
  h.emit('request/header', { turn: 1, header: { config: { provider: 'trae' } } })
  h.emit('assistant/attempt', { turn: 1, stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } } }] })
  h.emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await idle(h)
  assert.equal(h.agent.followups.length, 2, '被恢复的回合不得被判成停轮')
  assert.equal((await snapshotOf(h)).goal.phase, 'active')
})

test('provider 中途切换：以本次请求的 provider 判定（不沿用旧值）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标切换')
  await claimRound(h)
  // 第 1 回合：trae 但成功了（只证明 provider 被跟踪，不 block）
  h.emit('turn/start', { turn: 1 })
  h.emit('request/header', { turn: 1, header: { config: { provider: 'trae' } } })
  h.emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await idle(h)
  assert.equal((await snapshotOf(h)).goal.phase, 'active')
  // 第 2 回合切到 workbuddy-global 失败：原因必须记 workbuddy-global，而不是 trae
  await claimRound(h)
  h.emit('turn/start', { turn: 2 })
  h.emit('model/selection', { provider: 'workbuddy-global' })
  h.emit('assistant/attempt', { turn: 2, stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', status: 403 } } } }] })
  h.emit('turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', status: 403 } } })
  await idle(h)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(String(snap.goal.blockedReason), /workbuddy-global:AUTH/)
})

test('turn 不匹配的失败记录不消费（只在同回合生效）', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标T')
  await claimRound(h)
  h.emit('turn/start', { turn: 1 })
  h.emit('request/header', { turn: 1, header: { config: { provider: 'trae' } } })
  h.emit('assistant/attempt', { turn: 9, stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } } }] })
  h.emit('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'RATE_LIMIT' } } })
  await idle(h)
  assert.equal((await snapshotOf(h)).goal.phase, 'active', 'turn 不匹配不得停轮')
  assert.equal(h.agent.followups.length, 2)
})

test('没有尝试事件（旧宿主/缺事件）fail-open：不误 block', async () => {
  const h = await booted()
  await update(h, [{ title: 't1', status: 'doing' }])
  await goalCmd(h, '目标F')
  await claimRound(h)
  h.emit('turn/start', { turn: 1 })
  h.emit('request/header', { turn: 1, header: { config: { provider: 'trae' } } })
  h.emit('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'RATE_LIMIT' } } })
  await idle(h)
  assert.equal(h.agent.followups.length, 2)
  assert.equal((await snapshotOf(h)).goal.phase, 'active')
})
