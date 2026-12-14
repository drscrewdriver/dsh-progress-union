/**
 * 0.18.3 W0 验收：goal 不静默停摆（G-INV）+ 用户插话让路。
 *
 * 现场（session-728bf500）：终态 `phase=active` / `activation=armed` / `currentRound=0`，
 * 22 个回合里 goal 轮消息只出现 1 次 —— 状态说「在跑」、驱动器说「没在跑」，两边都不报错。
 * 本套用例把这种「静默半死」做成红灯：任何「不派发」的出口都必须落到
 * `retryGoalDrive`（可自愈，排定时器）或 `blockGoal`（不可自愈，显式 blocked）。
 *
 * 覆盖：
 *   ① R18 running 期 resume 后丢了 idle 边沿 → 退避补点火，≤60s 出现新一轮；
 *   ② R19 armed+currentRound=0（728bf500 终态）→ watchdog 一个周期内补点火；
 *   ③ R16 用户插话只让路：phase 仍 active，下一 idle 边沿续轮；
 *   ④ R19 G-INV 反例：active+无 attempt+无定时器+补不上火 → 两周期后 blocked('stall:watchdog')；
 *   ⑤ R17 goalPreempt='block' / 旧值 'pause' → 显式 blocked('preempt:user')。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-stall-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

const RECORD_KEY = Buffer.from(SESSION, 'utf8').toString('base64url')
// 退避表第一档 5s；用例等它落地再断言（第二档 15s 太慢，只验第一档）。
const RETRY_FIRST_MS = 5000
const WATCHDOG_MS = 100

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 728bf500 的持久化终态：active + armed + currentRound=0 + 无暂停痕 + 无 attempt。 */
function stalledGoal(overrides = {}) {
  return {
    id: 'goal_stall_fixture',
    objective: '完成计划',
    phase: 'active',
    maxRounds: 256,
    roundsStarted: 1,
    blockedStreak: 0,
    blockedReason: null,
    activation: 'armed',
    currentRound: 0,
    pausedReason: '',
    pausedAt: 0,
    preemptIgnored: 0,
    lastIgnoredKind: '',
    lastIgnoredAt: 0,
    ...overrides,
  }
}

function seededRecords(goal) {
  return {
    [RECORD_KEY]: {
      version: 1,
      sessionId: SESSION,
      revision: 3,
      userRevision: 0,
      agentSeenRevision: 3,
      enabled: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      items: [],
      userChanges: [],
      todoMirror: null,
      planSlug: '',
      goal,
      archiveSeq: 0,
      archiveError: '',
      undoLog: [],
      restoredFrom: null,
    },
  }
}

async function booted({ config = {}, goal = null } = {}) {
  const harness = createHarness({ config, seed: goal ? seededRecords(goal) : {} })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function cmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
}

/** 命令里的点火是 fire-and-forget：等它落完再断言。 */
async function goalCmd(harness, input) {
  const result = await cmd(harness, input)
  await flush()
  await flush()
  return result
}

/** 宿主在回合收尾时把 agent 状态翻到 idle；插件在该边沿派发下一轮。 */
async function idle(harness) {
  for (const listener of harness.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: harness.agent, status: 'idle' })
  }
  await flush()
  await wait(20)
}

function fireInboxInserted(harness, message) {
  for (const l of harness.listeners.filter((x) => x.type === 'agent/inbox/inserted')) {
    l.handler({ agent: harness.agent, message })
  }
}

function fireInboxDiscarded(harness, message) {
  for (const l of harness.listeners.filter((x) => x.type === 'agent/inbox/discarded')) {
    l.handler({ agent: harness.agent, message })
  }
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

/** 起一个已派发第 1 轮、且该轮已被宿主取走的会话（inbox 空、attempt 在内存）。 */
async function runningFirstRound(config = {}) {
  const h = await booted({ config })
  await goalCmd(h, '目标S')
  assert.equal(h.agent.followups.length, 1, '起手应派发第 1 轮')
  h.claim(h.agent.followups[0])
  return h
}

test('① running 期 resume 后丢了 idle 边沿：退避补点火必须续上新一轮（R18）', async () => {
  const h = await runningFirstRound()
  // 那一轮被宿主丢弃（没执行）→ attempt 清空；currentRound 仍是残影。
  fireInboxDiscarded(h, h.agent.followups[0])
  await flush()
  h.agent.status = 'running'

  await goalCmd(h, 'resume')
  assert.equal(h.agent.followups.length, 1, 'running 期不得插队派发')

  // 边沿丢失：宿主没有补发 agent/status idle（重启/异常收尾时的真实形态）。
  h.agent.status = 'idle'
  await wait(RETRY_FIRST_MS + 2500)

  assert.equal(h.agent.followups.length, 2, '丢边沿后必须靠退避补点火续上，不能静默停摆')
  assert.equal(h.agent.followups[1].source.round, 2)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.currentRound, 2)
})

test('② armed + currentRound=0（728bf500 终态）：watchdog 一个周期内补点火（R19）', async () => {
  const h = await booted({ config: { goalWatchdogMs: WATCHDOG_MS }, goal: stalledGoal() })
  assert.equal(h.agent.followups.length, 0)

  await wait(WATCHDOG_MS * 4)

  assert.equal(h.agent.followups.length, 1, 'active+armed 却零轮在途时必须自己补点火')
  assert.equal(h.agent.followups[0].source.round, 2, '从 roundsStarted=1 续到第 2 轮')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.currentRound, 2)
})

test('③ 用户插话只让路不暂停：phase 仍 active，下一 idle 边沿续轮（R16）', async () => {
  const h = await runningFirstRound()
  h.agent.status = 'running'
  fireInboxInserted(h, { id: 'u-1', role: 'user', content: [{ type: 'text', text: '插一句' }], source: { kind: 'user' } })
  await flush()

  let snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active', '插话不等于放弃目标')
  assert.equal(snap.goal.activation, 'armed')
  assert.equal(snap.goal.pausedReason, '', '事件路径不得写 paused')
  assert.equal(snap.goal.currentRound, 0, '让出当前 attempt')

  h.agent.status = 'idle'
  await idle(h)
  snap = await snapshotOf(h)
  assert.equal(h.agent.followups.length, 2, '让路后下一 idle 边沿必须续轮')
  assert.equal(h.agent.followups[1].source.round, 2)
  assert.equal(snap.goal.phase, 'active')
})

test('④ G-INV 反例：补不上火连续两周期 → blocked(stall:watchdog)（R19）', async () => {
  const h = await booted({ config: { goalWatchdogMs: WATCHDOG_MS }, goal: stalledGoal() })
  // 回合一直在跑 → watchdog 无法补点火，也不是「有在途轮次」的合法态。
  h.agent.status = 'running'

  await wait(WATCHDOG_MS * 5)

  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked', '静默半死必须升级成可见的 blocked')
  assert.match(String(snap.goal.blockedReason), /stall:watchdog/)
  assert.equal(snap.goal.activation, 'disarmed')
  assert.equal(snap.goal.currentRound, 0)
  assert.equal(h.agent.followups.length, 0)
})

test('⑤ goalPreempt=block：用户插话显式 blocked(preempt:user)，可一键继续（R17）', async () => {
  const h = await runningFirstRound({ goalPreempt: 'block' })
  h.agent.status = 'running'
  fireInboxInserted(h, { id: 'u-2', role: 'user', content: [{ type: 'text', text: '插话' }], source: { kind: 'user' } })
  await flush()

  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.equal(snap.goal.blockedReason, 'preempt:user')
  assert.equal(snap.goal.activation, 'disarmed')
  assert.notEqual(snap.goal.pausedReason, 'preempt:user', 'block 语义下不写 pausedReason')

  const resumed = await goalCmd(h, 'resume')
  assert.match(resumed.text, /Status: active/)
})

test('⑤b 旧值 goalPreempt=pause 运行期按 block 处理（迁移不报错）', async () => {
  const h = await runningFirstRound({ goalPreempt: 'pause' })
  h.agent.status = 'running'
  fireInboxInserted(h, { id: 'u-3', role: 'user', content: [{ type: 'text', text: '插话' }], source: { kind: 'user' } })
  await flush()

  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked', '旧值 pause 迁移为 block，不再写 paused')
  assert.equal(snap.goal.blockedReason, 'preempt:user')
})
