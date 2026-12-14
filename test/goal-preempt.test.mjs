/**
 * 0.18.1 R2 验收：抢占来源白名单（越权暂停 progress-goal）+ 0.18.3 R16 让路语义。
 * - `tool-jobs`（后台任务完成）不得暂停目标，只累加 preemptIgnored；
 * - `agent-instructions`（指令注入）同上；
 * - `kind === 'user'` 只让路：phase 仍 active、attempt 让出、排一个等 idle 边沿的定时器；
 * - 插件自身 producer 的消息直接放行（不让路、不计 ignored）；
 * - 无 source 的未知消息不暂停（宁可少暂停）；
 * - 控制面 / 命令两条真实入口的暂停仍生效（回归）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-preempt-'))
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

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

function fireInboxInserted(harness, message) {
  for (const l of harness.listeners.filter((x) => x.type === 'agent/inbox/inserted')) {
    l.handler({ agent: harness.agent, message })
  }
}

/** 目标 active 且有一轮正在跑（attempt 已建立）的会话。 */
async function running(objective) {
  const h = await booted()
  const r = await cmd(h, objective)
  assert.match(r.text, /Status: active/)
  assert.equal(h.agent.followups.length, 1, '起手应派发第 1 轮')
  await flush()
  return h
}

test('tool-jobs：后台任务完成不得暂停目标，只记 preemptIgnored', async () => {
  const h = await running('目标tool-jobs')
  fireInboxInserted(h, { id: 'm1', role: 'user', content: [{ type: 'text', text: '任务跑完了' }], source: { kind: 'tool-jobs', producer: 'host' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active', 'tool-jobs 不应把目标打成 paused')
  assert.equal(snap.goal.pausedReason, '', '不应留下暂停原因')
  assert.equal(snap.goal.preemptIgnored, 1)
  assert.equal(snap.goal.lastIgnoredKind, 'tool-jobs')
  assert.ok(snap.goal.lastIgnoredAt > 0, '应记录最后一次被挡下的时间')
})

test('agent-instructions：指令注入不得暂停目标，累计 ignored', async () => {
  const h = await running('目标agent-instructions')
  fireInboxInserted(h, { id: 'm2', role: 'user', content: [{ type: 'text', text: '指令注入' }], source: { kind: 'agent-instructions' } })
  fireInboxInserted(h, { id: 'm3', role: 'user', content: [{ type: 'text', text: '又一次' }], source: { kind: 'tool-jobs' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.preemptIgnored, 2, '两次非用户消息都应累计')
  assert.equal(snap.goal.lastIgnoredKind, 'tool-jobs')
})

test('user：真实用户消息只让路不暂停（0.18.3 R16），phase 仍 active', async () => {
  const h = await running('目标user')
  fireInboxInserted(h, { id: 'm4', role: 'user', content: [{ type: 'text', text: '插一句' }], source: { kind: 'user' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active', '插话不等于放弃目标')
  assert.equal(snap.goal.currentRound, 0, '只让出当前 attempt')
  assert.equal(snap.goal.pausedReason, '', '事件路径不得写 paused')
  assert.equal(snap.goal.stallReason, 'preempt:user')
  assert.equal(snap.goal.preemptIgnored, 0, '白名单实例不记 ignored')
  assert.ok(snap.goal.nextKickAt > 0, '让路必须留一个等 idle 边沿的定时器（G-INV 第 2 条）')
})

test('插件自身 producer 的消息：不暂停也不计 ignored', async () => {
  const h = await running('目标producer')
  fireInboxInserted(h, { id: 'm5', role: 'user', content: [{ type: 'text', text: '板已更新' }], source: { kind: 'user', producer: 'dsh-progress-union' } })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.preemptIgnored, 0)
})

test('无 source 的未知消息：不暂停（宁可少暂停）', async () => {
  const h = await running('目标无source')
  fireInboxInserted(h, { id: 'm6', role: 'user', content: [{ type: 'text', text: '来历不明' }] })
  await flush()
  const snap = await snapshotOf(h)
  assert.equal(snap.goal.phase, 'active')
  assert.equal(snap.goal.preemptIgnored, 1)
  assert.equal(snap.goal.lastIgnoredKind, 'unknown')
})

test('回归：控制面与命令暂停仍生效，pausedReason 可归因', async () => {
  const h1 = await running('目标control')
  const res = await callRoute(h1, '/progress-union/goal', jsonReq('POST', '/progress-union/goal', { sessionId: SESSION, action: 'pause' }))
  assert.equal(res.status, 200)
  await flush()
  let snap = await snapshotOf(h1)
  assert.equal(snap.goal.phase, 'paused')
  assert.equal(snap.goal.pausedReason, 'control-plane')

  const h2 = await running('目标command')
  const r = await cmd(h2, 'pause')
  assert.match(r.text, /Status: paused/)
  await flush()
  snap = await snapshotOf(h2)
  assert.equal(snap.goal.pausedReason, 'command')
})
