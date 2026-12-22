/**
 * /progress-goal 迷你目标域验收：
 * - create/status/budget/pause/resume/clear 命令；
 * - progress_goal_report 的 complete(证据+全板)/blocked(连续3次)/continue；
 * - 预算到顶转 blocked；followup 续轮身份与注入避让。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { buildConfig, DEFAULT_CONFIG } = await import('../host/config.js')
const { resolveGoalMaxRounds, GOAL_DEFAULT_MAX_ROUNDS, GOAL_MAX_ROUNDS_LIMIT } = await import('../host/board.js')
const RECORD_KEY = Buffer.from(SESSION, 'utf8').toString('base64url')

async function booted(config = {}) {
  const harness = createHarness({ config })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function cmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
}

function report(harness, args) {
  return harness.toolMap.get('progress_goal_report').definition.execute(args, { agent: harness.agent })
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

test('create/status/budget/pause/resume/clear 全命令链', async () => {
  const h = await booted()
  let r = await cmd(h, '把插件改完并测试')
  assert.equal(r.kind, 'success')
  assert.match(r.text, /Status: active/)
  // v0.5.3：建目标即点火派发第 1 轮，轮次计数立刻为 1（旧版要等下一次回合收尾才动）。
  assert.match(r.text, /Rounds: 1\/25/)

  r = await cmd(h, 'budget 3')
  assert.match(r.text, /Rounds: 1\/3/)

  r = await cmd(h, 'status')
  assert.match(r.text, /Objective: "把插件改完并测试"/)

  r = await cmd(h, 'pause')
  assert.match(r.text, /Status: paused/)
  r = await cmd(h, 'resume')
  assert.match(r.text, /Status: active/)

  r = await cmd(h, 'clear')
  assert.equal(r.text, '目标已清除。')
  r = await cmd(h, 'status')
  assert.match(r.text, /没有目标/)
})

test('预算默认 25：budget 被默认上限截断，非法值返回 error', async () => {
  assert.equal(DEFAULT_CONFIG.goalMaxRounds, 25)
  assert.equal(buildConfig(undefined, undefined).cfg.goalMaxRounds, 25)
  const h = await booted()
  let r = await cmd(h, '目标预算默认')
  assert.match(r.text, /Rounds: 1\/25/)
  for (const [arg, want] of [['26', 25], ['100', 25], ['25', 25], ['3', 3]]) {
    r = await cmd(h, `budget ${arg}`)
    assert.equal(r.kind, 'success')
    assert.match(r.text, new RegExp(`Rounds: 1/${want}`))
  }
  for (const bad of ['0', '1.5', 'abc']) {
    r = await cmd(h, `budget ${bad}`)
    assert.equal(r.kind, 'error', `budget ${bad} 必须被拒绝`)
    assert.match(r.text, /预算必须是 ≥1 的整数/)
  }
})

test('goalMaxRounds 可调：50/8/100 决定新目标预算与 budget 上限', async () => {
  for (const item of [
    { cap: 50, budgets: [['100', 50], ['3', 3]] },
    { cap: 8, budgets: [['26', 8]] },
    { cap: 100, budgets: [['101', 100], ['100000', 100]] },
  ]) {
    const h = await booted({ goalMaxRounds: item.cap })
    let r = await cmd(h, `目标上限${item.cap}`)
    assert.match(r.text, new RegExp(`Rounds: 1/${item.cap}`), `新目标应默认取当前上限 ${item.cap}`)
    for (const [arg, want] of item.budgets) {
      r = await cmd(h, `budget ${arg}`)
      assert.equal(r.kind, 'success')
      assert.match(r.text, new RegExp(`Rounds: 1/${want}`))
    }
  }
})

test('resolveGoalMaxRounds：非法回落 25，超过 100 截到 100', () => {
  assert.equal(GOAL_DEFAULT_MAX_ROUNDS, 25)
  assert.equal(GOAL_MAX_ROUNDS_LIMIT, 100)
  for (const bad of [undefined, null, '50', 0, -1, 1.5, NaN, Infinity]) {
    assert.equal(resolveGoalMaxRounds(bad), 25, `非法上限 ${String(bad)} 应回落 25`)
  }
  assert.equal(resolveGoalMaxRounds(1), 1)
  assert.equal(resolveGoalMaxRounds(50), 50)
  assert.equal(resolveGoalMaxRounds(100), 100)
  assert.equal(resolveGoalMaxRounds(101), 100, '绕过 schema 的 101 必须在运行期截到 100')
})

test('edit 换成新目标 = 目标切换：从阻塞态重开并按住当前上限重算预算（轮数清零）', async () => {
  // 旧目标：25 轮预算已用尽 → blocked；上限调到 50 后 edit 成新目标，应按 50 重算并从第 1 轮开始。
  const h = await bootedWithGoal({ goalMaxRounds: 50 }, {
    maxRounds: 25,
    roundsStarted: 25,
    phase: 'blocked',
    activation: 'disarmed',
    blockedReason: '达到预算上限 25 轮',
  })
  let r = await cmd(h, 'status')
  assert.match(r.text, /Status: blocked/)
  assert.ok(r.text.includes('Rounds: 25/25'), r.text)
  r = await cmd(h, 'edit 新目标：做另一件事')
  assert.equal(r.kind, 'success', r.text)
  assert.ok(r.text.includes('Objective: "新目标：做另一件事"'), r.text)
  assert.match(r.text, /Status: active/)
  assert.ok(r.text.includes('Rounds: 1/50'), '换目标必须按当前上限 50 重算预算并立即点火第 1 轮：' + r.text)
  let snap = await snapshotOf(h)
  assert.notEqual(snap.goal.id, 'goal_budget_fixture', '换目标应生成新的 goal id')
  assert.equal(snap.goal.maxRounds, 50)
  assert.equal(snap.goal.roundsStarted, 1)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.activation, 'armed')
  assert.equal(snap.goal.blockedStreak, 0)
  assert.equal(snap.goal.blockedReason, null)
  assert.equal(snap.goal.currentRound, 1)
  const switchedId = snap.goal.id

  // 换完目标后可用指定数量调整当前目标预算（受总上限 50 约束）。
  r = await cmd(h, 'budget 7')
  assert.equal(r.kind, 'success')
  assert.ok(r.text.includes('Rounds: 1/7'), r.text)
  r = await cmd(h, 'budget 80')
  assert.ok(r.text.includes('Rounds: 1/50'), 'budget 指定数量不得超过总目标轮次预算上限 50：' + r.text)

  r = await cmd(h, 'budget 9')
  assert.ok(r.text.includes('Rounds: 1/9'), r.text)
  // 同一目标文本再 edit 不算切换：不重算预算、不换 id。
  r = await cmd(h, 'edit 新目标：做另一件事')
  assert.ok(r.text.includes('Rounds: 1/9'), '同一目标的 edit 不得重置预算：' + r.text)
  snap = await snapshotOf(h)
  assert.equal(snap.goal.id, switchedId, '同一目标的 edit 不得换 goal id')
  assert.equal(snap.goal.maxRounds, 9)
})

function seededRecords(goalOverrides = {}) {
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
      goal: {
        id: 'goal_budget_fixture',
        objective: '验证预算上限',
        phase: 'active',
        maxRounds: 256,
        roundsStarted: 0,
        blockedStreak: 0,
        blockedReason: null,
        activation: 'armed',
        currentRound: 0,
        pausedReason: '',
        pausedAt: 0,
        preemptIgnored: 0,
        lastIgnoredKind: '',
        lastIgnoredAt: 0,
        ...goalOverrides,
      },
      archiveSeq: 0,
      archiveError: '',
      undoLog: [],
      restoredFrom: null,
    },
  }
}

async function bootedWithGoal(config = {}, goal = {}) {
  const harness = createHarness({ config, seed: seededRecords(goal) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function fireIdle(harness) {
  for (const listener of harness.listeners.filter((l) => l.type === 'agent/status')) {
    listener.handler({ agent: harness.agent, status: 'idle' })
  }
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

test('旧状态归一：默认上限把 256 压到 25，超限 active 目标 blocked 且不重置轮数', async () => {
  const h = await bootedWithGoal({}, { maxRounds: 256, roundsStarted: 30 })
  let r = await cmd(h, 'status')
  assert.match(r.text, /Rounds: 30\/25/)
  await fireIdle(h)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(String(snap.goal.blockedReason), /达到预算上限 25 轮/)
  assert.equal(snap.goal.roundsStarted, 30, '归一不得静默重置已用轮数')
  assert.equal(h.agent.followups.length, 0)
})

test('配置 goalMaxRounds=50：256→50，roundsStarted=30 的目标可继续派发第 31 轮', async () => {
  const h = await bootedWithGoal({ goalMaxRounds: 50 }, { maxRounds: 256, roundsStarted: 30 })
  let r = await cmd(h, 'status')
  assert.match(r.text, /Rounds: 30\/50/)
  await fireIdle(h)
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.maxRounds, 50)
  assert.equal(snap.goal.roundsStarted, 31)
  assert.equal(h.agent.followups.length, 1)
  assert.equal(h.agent.followups[0].source.round, 31)
})

test('buildConfig：goalMaxRounds live ref 25→50→8 即时反映', () => {
  let cap = 25
  const { cfg } = buildConfig({ goalMaxRounds: { get: () => cap } }, undefined)
  assert.equal(cfg.goalMaxRounds, 25)
  cap = 50
  assert.equal(cfg.goalMaxRounds, 50)
  cap = 8
  assert.equal(cfg.goalMaxRounds, 8)
})

test('goalMaxRounds 热生效：调低即时压低并 blocked，调高只影响新目标与 budget', async () => {
  let cap = 50
  const h = await bootedWithGoal({ goalMaxRounds: { get: () => cap } }, { maxRounds: 50, roundsStarted: 30 })
  let r = await cmd(h, 'status')
  assert.match(r.text, /Rounds: 30\/50/)
  cap = 25
  r = await cmd(h, 'status')
  assert.match(r.text, /Rounds: 30\/25/, '调低上限后下一次 ensureState 必须立即压低已有目标')
  await fireIdle(h)
  let snap = await snapshotOf(h)
  assert.equal(snap.goal.maxRounds, 25)
  assert.equal(snap.goal.phase, 'blocked')
  assert.match(String(snap.goal.blockedReason), /达到预算上限 25 轮/)
  assert.equal(snap.goal.roundsStarted, 30)

  cap = 50
  r = await cmd(h, 'status')
  assert.match(r.text, /Rounds: 30\/25/, '调高上限不得自动延长旧目标')
  r = await cmd(h, 'budget 50')
  assert.match(r.text, /Rounds: 30\/50/, '旧目标可用 budget 手动加回')

  await cmd(h, 'clear')
  r = await cmd(h, '新目标按当前上限')
  assert.match(r.text, /Rounds: 1\/50/)
  snap = await snapshotOf(h)
  assert.equal(snap.goal.maxRounds, 50)
})

test('progress_goal_report: complete 需证据 + 全板完成', async () => {
  const h = await booted()
  await cmd(h, '目标A')
  // 无证据 → 拒
  let err = null
  try { await report(h, { status: 'complete' }) } catch (e) { err = e }
  assert.ok(err && /evidence/.test(err.message))
  // 建板但不全完成 → 拒
  await h.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: 't1', status: 'doing', percent: 50 }, { title: 't2', status: 'todo' }] },
    { agent: h.agent },
  )
  err = null
  try { await report(h, { status: 'complete', evidence: ['x'] }) } catch (e) { err = e }
  // 0.18.0 R2：拒绝理由结构化（GATE_BOARD + details.blockers），不再只回一句「尚未全部完成」。
  assert.ok(err && /还有 2 项未完成/.test(err.message))
  assert.equal(err.code, 'GATE_BOARD')
  assert.equal(err.details.blockers.length, 2)
  // 全部 done → 成功
  await h.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: 't1', status: 'done' }, { title: 't2', status: 'done' }] },
    { agent: h.agent },
  )
  const r = await report(h, { status: 'complete', evidence: ['测试通过'] })
  assert.equal(r.goal.phase, 'complete')
})

test('blocked 连续 3 轮同因才落 phase，continue 清零', async () => {
  const h = await booted()
  await cmd(h, '目标B')
  let r = await report(h, { status: 'blocked', blocker: '等API' })
  assert.equal(r.goal.phase, 'active')
  assert.equal(r.goal.blockedStreak, 1)
  r = await report(h, { status: 'blocked', blocker: '等API' })
  assert.equal(r.goal.blockedStreak, 2)
  r = await report(h, { status: 'blocked', blocker: '等API' })
  assert.equal(r.goal.phase, 'blocked')
  await cmd(h, 'resume')
  r = await report(h, { status: 'blocked', blocker: '别的' })
  assert.equal(r.goal.blockedStreak, 1, '换原因重新计数')
  await report(h, { status: 'continue' })
  r = await report(h, { status: 'blocked', blocker: '别的' })
  assert.equal(r.goal.blockedStreak, 1, 'continue 清零 streak')
})

test('快照回显 goal 子对象', async () => {
  const h = await booted()
  await cmd(h, '目标C')
  await cmd(h, 'budget 7')
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.objective, '目标C')
  assert.equal(snap.goal.maxRounds, 7)
  assert.equal(snap.goal.phase, 'active')
})


// —— F4：progress_update 回声误判为抢占 → 目标异常 paused（红绿对照见 checklist）——
function fireInboxInserted(harness, message) {
  for (const l of harness.listeners.filter((x) => x.type === 'agent/inbox/inserted')) {
    l.handler({ agent: harness.agent, message })
  }
}

async function goalStatus(harness) {
  const r = await cmd(harness, 'status')
  return r.text
}

test('F4：插件自身 progress_update 回声不抢占 active 目标（仍 active）', async () => {
  const h = await booted()
  await cmd(h, '目标F4')
  assert.match(await goalStatus(h), /Status: active/)
  // 目标是 active 且有 attempt 在跑时，注入一条 producer=dsh-progress-union 的 user 回声
  fireInboxInserted(h, { id: 'echo-1', role: 'user', content: [{ type: 'text', text: '板已更新' }], source: { kind: 'user', producer: 'dsh-progress-union', rev: 7 } })
  assert.match(await goalStatus(h), /Status: active/, '插件回声不应把目标打成 paused')
})

test('F4：真实用户消息只让路不暂停（0.18.3 R16）', async () => {
  const h = await booted()
  await cmd(h, '目标F4B')
  fireInboxInserted(h, { id: 'real-1', role: 'user', content: [{ type: 'text', text: '停下' }], source: { kind: 'user', producer: 'external' } })
  assert.match(await goalStatus(h), /Status: active/, '插话不等于放弃目标')
  const snap = await goalSnapshot(h)
  assert.equal(snap.goal.stallReason, 'preempt:user')
  assert.equal(snap.goal.currentRound, 0, '只让出当前 attempt')
  assert.equal(snap.goal.pausedReason, '')
})

test('F4：paused 态下 continue 收尾上报不再抛「只有 active 目标可上报」', async () => {
  const h = await booted()
  await cmd(h, '目标F4C')
  // 用命令 pause 落 paused（currentRound 归零），再报 continue 收尾
  await cmd(h, 'pause')
  assert.match(await goalStatus(h), /Status: paused/)
  let err = null
  try { await report(h, { status: 'continue', summary: '收段' }) } catch (e) { err = e }
  assert.equal(err, null, 'paused 态 continue 收尾应被放行')
})

// —— F5：paused 必须留痕（谁暂停的）——
async function goalSnapshot(h) {
  const res = await callRoute(h, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

test('F5：命令 pause 记 pausedReason=command，resume 后清痕', async () => {
  const h = await booted()
  await cmd(h, '目标F5A')
  await cmd(h, 'pause')
  let snap = await goalSnapshot(h)
  assert.equal(snap.goal.phase, 'paused')
  assert.equal(snap.goal.pausedReason, 'command', '命令暂停必须留痕')
  assert.ok(snap.goal.pausedAt > 0, 'pausedAt 必须写入')
  assert.match(await goalStatus(h), /Paused by: command/)
  await cmd(h, 'resume')
  snap = await goalSnapshot(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.pausedReason, '', '恢复后必须清痕，不残留上一次原因')
  assert.equal(snap.goal.pausedAt, 0)
})

test('F5：控制面 pause 记 pausedReason=control-plane', async () => {
  const h = await booted()
  await cmd(h, '目标F5B')
  await callRoute(h, '/progress-union/goal', jsonReq('POST', '/progress-union/goal', { sessionId: SESSION, action: 'pause' }))
  const snap = await goalSnapshot(h)
  assert.equal(snap.goal.phase, 'paused')
  assert.equal(snap.goal.pausedReason, 'control-plane')
})

test('F5：goalPreempt=block 时抢占落 blocked(preempt:user)，且拒绝文本带出原因', async () => {
  const h = await booted({ goalPreempt: 'block' })
  await cmd(h, '目标F5C')
  fireInboxInserted(h, { id: 'real-f5', role: 'user', content: [{ type: 'text', text: '停' }], source: { kind: 'user', producer: 'external' } })
  const snap = await goalSnapshot(h)
  assert.equal(snap.goal.phase, 'blocked')
  assert.equal(snap.goal.blockedReason, 'preempt:user')
  assert.equal(snap.goal.pausedReason, '', 'block 语义不写 pausedReason')
  let err = null
  try { await report(h, { status: 'complete', evidence: ['x'] }) } catch (e) { err = e }
  assert.ok(err && /阻塞原因：preempt:user/.test(err.message), '拒绝文本必须带出阻塞原因，实际：' + (err && err.message))
})
