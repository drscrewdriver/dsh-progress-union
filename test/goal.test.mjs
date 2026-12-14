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
  assert.match(r.text, /Rounds: 1\/256/)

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

