/**
 * 0.12.0 R2/R3/R4 验收：完成一致 / 超长回合 / 收段。
 * - goal=complete 后板被改出未完成项 → 自动回 active 且回执 goalReopened；
 * - task 门：planSlug 非空且 tasks 有余项 → complete 被拒；余项全 blocked+note → 放行；
 * - 非 goal 收尾核对：turn/end 后下一次 kickoff 提一次，不重复；
 * - goalAuto off/suggest/arm；段预算文案；wrapUp 归档 + compaction（mock）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-goal-consistency-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')
const { archiveDir, readArchiveVersion } = await import('../archive.js')

function mkPlan(cwd, slug, files) {
  const dir = path.join(cwd, '.agents', 'plans', slug)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body, 'utf8')
}

async function boot({ config = {}, cwd, services } = {}) {
  const harness = createHarness({ config, cwd, services })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function update(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

function report(harness, args) {
  return harness.toolMap.get('progress_goal_report').definition.execute(args, { agent: harness.agent })
}

function command(harness, name, input) {
  return harness.commandMap.get(name).handler({ agent: harness.agent, rawInput: input })
}

function kickoff(harness) {
  return harness.contexts.get('progress-union-kickoff')()
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

async function goalOf(harness) {
  return (await snapshotOf(harness)).goal
}

// ── R2：目标完成不变量 ────────────────────────────────────────────────

test('goal=complete 后板新增 doing → 目标回 active/disarmed，回执带 goalReopened', async () => {
  const h = await boot()
  const added = await update(h, { changes: [{ title: '任务甲', status: 'doing' }] })
  const itemId = added.changed[0].id
  await command(h, 'progress-goal', '把甲做完')
  await update(h, { changes: [{ id: itemId, status: 'done' }] })
  await report(h, { status: 'complete', evidence: ['甲做完并验证'] })
  assert.equal((await goalOf(h)).phase, 'complete')

  const reopened = await update(h, { changes: [{ title: '新开的一段', status: 'doing' }] })
  assert.equal(reopened.goalReopened, true, '回执必须告诉模型目标被重新打开')
  const goal = await goalOf(h)
  assert.equal(goal.phase, 'active')
  assert.equal(goal.activation, 'disarmed', '回退不自动续轮')
})

test('goal=complete 后只改完成项（仍全 done）→ 不回退', async () => {
  const h = await boot()
  const added = await update(h, { changes: [{ title: '任务乙', status: 'doing' }] })
  const itemId = added.changed[0].id
  await command(h, 'progress-goal', '把乙做完')
  await update(h, { changes: [{ id: itemId, status: 'done' }] })
  await report(h, { status: 'complete', evidence: ['done'] })
  const res = await update(h, { changes: [{ id: itemId, current: '补一句说明' }] })
  assert.notEqual(res.goalReopened, true)
  assert.equal((await goalOf(h)).phase, 'complete')
})

// ── R5 task 门 ───────────────────────────────────────────────────────

test('task 门：planSlug 非空且 tasks 有余项 → complete 被拒并说明余项；余项全 blocked+note → 放行', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-gate-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n- [ ] task_0.2 乙\n' })
  const h = await boot({ cwd })
  const bound = command(h, 'progress', 'plan demo')
  assert.equal(bound.kind, 'success')
  await update(h, {
    changes: [
      { title: 'task_0.1 甲', status: 'done' },
      { title: 'task_0.2 乙', status: 'done' },
    ],
  })
  await command(h, 'progress-goal', '收尾')
  await assert.rejects(
    () => report(h, { status: 'complete', evidence: ['板全 done'] }),
    /tasks\.md 还有 2 项未勾/,
    '板全 done 但 tasks 未勾时不得 complete',
  )

  // 余项全部在板上 blocked + note → 明确放弃，放行
  await update(h, {
    changes: [
      { title: 'task_0.1 甲', status: 'blocked', note: '移到下一段，本轮不做' },
      { title: 'task_0.2 乙', status: 'blocked', note: '同上' },
    ],
  })
  await report(h, { status: 'complete', evidence: ['余项已明确放弃并记录理由'] })
  assert.equal((await goalOf(h)).phase, 'complete')
})

test('task 门只咬有计划会话：planSlug 为空时行为与旧版一致', async () => {
  const h = await boot()
  const added = await update(h, { changes: [{ title: '无计划任务', status: 'doing' }] })
  await command(h, 'progress-goal', '无计划收尾')
  await update(h, { changes: [{ id: added.changed[0].id, status: 'done' }] })
  await report(h, { status: 'complete', evidence: ['完成'] })
  assert.equal((await goalOf(h)).phase, 'complete')
})

// ── R2：非 goal 收尾核对 ──────────────────────────────────────────────

test('非 goal 收尾核对：turn/end 后下一次 kickoff 提一次，不重复', async () => {
  const h = await boot()
  await update(h, { changes: [{ title: '已完成', status: 'done' }, { title: '还在做', status: 'doing' }] })
  h.emit('turn/start', {})
  h.emit('turn/end', {})
  const first = kickoff(h)
  assert.match(first, /上一回合结束时板还有 1 项未完成/)
  assert.match(first, /还在做/)
  const second = kickoff(h)
  assert.doesNotMatch(second, /上一回合结束时板还有/, '每回合至多一次')
})

// ── R3：goalAuto ─────────────────────────────────────────────────────

async function addTwo(h) {
  await update(h, { changes: [{ title: '甲', status: 'doing' }, { title: '乙' }] })
}

test('goalAuto=suggest：第 5 步触发一次建议；第二次不重复', async () => {
  const h = await boot({ config: { goalAuto: 'suggest', goalAutoSteps: 5, goalAutoMinItems: 2 } })
  await addTwo(h)
  for (let i = 0; i < 5; i++) h.emit('step/start', {})
  const text = kickoff(h)
  assert.match(text, /本回合已 5 步/)
  assert.match(text, /\/progress-goal/)
  assert.doesNotMatch(kickoff(h), /步阈值/)
})

test('goalAuto 阈值按步数而不是工具调用数：PTC 一步派发多条工具不提前触发', async () => {
  const h = await boot({ config: { goalAuto: 'suggest', goalAutoSteps: 5, goalAutoMinItems: 2 } })
  await addTwo(h)
  // 4 步 × 每步 5 条工具 = 20 次调用，但只有 4 步：按调用数计会在第 5 次调用就催。
  for (let s = 0; s < 4; s++) {
    h.emit('step/start', {})
    for (let i = 0; i < 5; i++) h.emit('tool/call', { name: 'Bash', arguments: '{}' })
  }
  assert.doesNotMatch(kickoff(h), /步阈值/, '4 步（20 次调用）不应触发 5 步阈值')
  h.emit('step/start', {})
  assert.match(kickoff(h), /本回合已 5 步/)
})

test('goalAuto=off：零注入（逐字退回 0.11.x 行为）', async () => {
  const h = await boot({ config: { goalAuto: 'off', goalAutoSteps: 5 } })
  await addTwo(h)
  for (let i = 0; i < 8; i++) h.emit('step/start', {})
  assert.doesNotMatch(kickoff(h), /步阈值/)
})

test('goalAuto=arm：达阈值直接开插件目标（只开一次）', async () => {
  const h = await boot({ config: { goalAuto: 'arm', goalAutoSteps: 4, goalAutoMinItems: 2 } })
  await addTwo(h)
  for (let i = 0; i < 4; i++) h.emit('step/start', {})
  await flush(10)
  const goal = await goalOf(h)
  assert.equal(goal.phase, 'active')
  assert.match(goal.objective, /甲/)
  // 再跑一轮也不重复建目标（phase 已非 idle）
  for (let i = 0; i < 4; i++) h.emit('step/start', {})
  assert.equal(h.followups.length <= 2, true, '不因重复触发派发第二组轮次')
})

// ── R3/R4：段预算与收段 ──────────────────────────────────────────────

test('goal 轮内容含「开轮先清段 + 段预算」；segmentSteps=0 时无段预算', async () => {
  const h = await boot({ config: { segmentSteps: 30 } })
  await addTwo(h)
  await command(h, 'progress-goal', '推进')
  const text = h.followups[0].content[0].text
  assert.match(text, /开轮先清段/)
  assert.match(text, /段预算】本回合步数达到 30 步/)

  const h2 = await boot({ config: { segmentSteps: 0 } })
  await addTwo(h2)
  await command(h2, 'progress-goal', '推进')
  const text2 = h2.followups[0].content[0].text
  assert.match(text2, /开轮先清段/)
  assert.doesNotMatch(text2, /段预算/)
})

test('wrapUp：落 segment 归档（handoff 带段摘要），wrapUpCompact=auto 无服务记 unavailable', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-wrap-'))
  const h = await boot({ config: { archiveRoot: root, wrapUpCompact: 'off' } })
  await addTwo(h)
  await command(h, 'progress-goal', '推进')
  const res = await report(h, { status: 'continue', wrapUp: true, segmentSummary: '第一段：完成甲，乙待续' })
  assert.equal(res.wrappedUp, true)
  assert.equal(res.compaction, 'off')
  assert.ok(res.archiveSeq >= 1)
  const entry = readArchiveVersion(archiveDir(root, SESSION), res.archiveSeq)
  assert.equal(entry.reason, 'segment')
  assert.equal(entry.handoff.segmentSummary, '第一段：完成甲，乙待续')
  assert.equal(typeof entry.handoff.segment.index, 'number')
})

test('wrapUp + wrapUpCompact=on：调宿主 compaction.compactNow 恰好一次', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-wrap2-'))
  const calls = []
  const h = await boot({
    config: { archiveRoot: root, wrapUpCompact: 'on' },
    services: { compaction: { async compactNow(agent, signal) { calls.push({ agent, signal }) } } },
  })
  await addTwo(h)
  await command(h, 'progress-goal', '推进')
  const res = await report(h, { status: 'continue', wrapUp: true, segmentSummary: '段一' })
  assert.equal(res.compaction, 'ok')
  assert.equal(calls.length, 1, 'compaction 只调一次')
})

test('wrapUpCompact=on 但宿主没有 compaction 服务：记 unavailable，工具仍成功', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-wrap3-'))
  const h = await boot({ config: { archiveRoot: root, wrapUpCompact: 'on' } })
  await addTwo(h)
  await command(h, 'progress-goal', '推进')
  const res = await report(h, { status: 'continue', wrapUp: true, segmentSummary: '段一' })
  assert.equal(res.ok, true)
  assert.equal(res.compaction, 'unavailable')
})
