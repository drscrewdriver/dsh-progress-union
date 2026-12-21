/**
 * 0.7.0 rc.3 验收：R4 任务板重大（结构性）变更 → 输入队列。
 * 只有 add/remove/order 触发；running 走 agent.steer（next-step 黄档），
 * idle 走 agent.followup（next-turn）；消息 source.kind='user' 才过 isHumanSteer；
 * 同回合合并、同 rev 不重投；关掉开关或板未启用时一条都不发。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

/**
 * @param {{config?: object, detachAgent?: boolean}} [opts] detachAgent=true 让
 * 板已建好但 liveAgentOf 查不到活 agent（会话 id 从 agent 上挪走，两条查找路径同时落空）。
 */
async function booted({ config = {}, detachAgent = false } = {}) {
  const harness = createHarness({ config })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '接数据面', status: 'doing' }, { title: '写面板' }] },
    { agent: harness.agent },
  )
  harness.steers = []
  harness.agent.steer = (message) => { harness.steers.push(message); harness.inbox.nextStep.push(message) }
  if (detachAgent) harness.agent.session.id = 'some-other-session'
  return harness
}

/** 走「用户在面板改板」这条真实入口（origin='user'）。 */
async function userEdit(harness, changes, expectedRevision) {
  const res = await callRoute(harness, '/progress-union/action', jsonReq('POST', '/progress-union/action', { sessionId: SESSION, changes, expectedRevision }))
  return res.json()
}

test('idle + 用户新增项 → followup 落队列，正文带 <progress-major-change rev="N">', async () => {
  const harness = await booted()
  const before = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} }).then((r) => r.json())
  const out = await userEdit(harness, [{ title: '补下载子条' }], before.revision)
  assert.equal(out.ok, true)
  assert.equal(out.notified, true, '/action 必须把服务端是否已落队列告知客户端')
  assert.equal(out.noticeMerged, false, '真的投了一条就不能标 merged')
  assert.equal(harness.followups.length, 1, 'idle 必须走 followup')
  const msg = harness.followups[0]
  assert.equal(msg.role, 'user')
  assert.deepEqual(msg.source, { kind: 'user', producer: 'dsh-progress-union', rev: out.revision })
  assert.equal(msg.content[0].type, 'text')
  const text = msg.content[0].text
  assert.match(text, new RegExp(`<progress-major-change rev="${out.revision}">`))
  assert.match(text, /<\/progress-major-change>/)
  assert.match(text, /\+ 新增：补下载子条/)
  assert.match(text, /- \[~\] 接数据面/, '正文要裹进当前清单，模型不用重新拉板')
  assert.match(text, /不要按旧顺序推进/)
})

test('running + agent.steer → 走 next-step 黄档，不排 followup', async () => {
  const harness = await booted()
  harness.agent.status = 'running'
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const out = await userEdit(harness, [{ id: before.items[1].id, remove: true }], before.revision)
  assert.equal(out.ok, true)
  assert.equal(harness.steers.length, 1, 'running 必须走 steer（本回合 next-step）')
  assert.equal(harness.followups.length, 0, 'running 时不该另起新回合')
  assert.match(harness.steers[0].content[0].text, /- 删除：写面板/)
})

test('只有非结构性改动（current/percent/status）时一条都不发', async () => {
  const harness = await booted()
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const out = await userEdit(harness, [
    { id: before.items[0].id, current: '手工补的当前', percent: 60, status: 'doing' },
  ], before.revision)
  assert.equal(out.ok, true)
  assert.equal(out.changed.length, 1)
  assert.equal(harness.followups.length + harness.steers.length, 0, '改字段不算重大变更')
})

test('同回合连续两次结构性改板 → 合并成一条（同 rev 不重投）', async () => {
  const harness = await booted()
  let rev = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json().revision
  const first = await userEdit(harness, [{ title: 'A' }], rev)
  assert.equal(first.notified, true, '首次结构性改板必须回执 notified=true，客户端据此不再另发 wake 消息')
  rev = first.revision
  const second = await userEdit(harness, [{ title: 'B' }], rev)
  assert.equal(second.notified, false, '同回合第两次被合并，不得假装已投递')
  // 但必须告知客户端「本回合已经提醒过了」——否则客户端会另发一条 wake，
  // 队列里就同时有 R4 提醒与客户端 wake 两条（真机实测偏差）。
  assert.equal(second.noticeMerged, true, '同回合被合并必须回执 noticeMerged=true')
  rev = second.revision
  const third = await userEdit(harness, [{ title: 'C' }], rev)
  assert.equal(third.notified, false)
  assert.equal(third.noticeMerged, true)
  assert.equal(harness.followups.length, 1, '同一回合只提一次')
  // 已发的那条对应第一次的 rev；后续 rev 不再补投
  assert.equal(harness.followups.filter((m) => m.source && m.source.producer === 'dsh-progress-union').length, 1)
})

test('开新回合后可以再提（提醒窗口按回合走）', async () => {
  const harness = await booted()
  let rev = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json().revision
  rev = (await userEdit(harness, [{ title: 'A' }], rev)).revision
  assert.equal(harness.followups.length, 1)
  rev = (await userEdit(harness, [{ title: 'B' }], rev)).revision
  assert.equal(harness.followups.length, 1, '同回合仍只一条')
  harness.emit('turn/start', {})
  await userEdit(harness, [{ title: 'C' }], rev)
  assert.equal(harness.followups.length, 2, '新回合必须能再提醒')
  const revs = harness.followups.map((m) => m.source.rev)
  assert.equal(new Set(revs).size, 2, '同 rev 绝不重投')
})

test('notifyMajorChanges:false 一条都不发（逐字退回 0.6.x 行为）', async () => {
  const harness = await booted({ config: { notifyMajorChanges: false } })
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const out = await userEdit(harness, [{ title: '关掉提醒' }], before.revision)
  assert.equal(out.ok, true, '改板本身必须照常成功')
  assert.equal(out.notified, false, '开关关掉时 notified 必为 false，客户端 wake 行为退回 0.6.x')
  assert.equal(out.noticeMerged, false, '开关关掉不算「已合并」')
  assert.equal(harness.followups.length + harness.steers.length, 0)
})

test('板未启用（关板）时不发；主模型自己写板（origin=agent）也不发', async () => {
  const harness = await booted()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: false, source: 'command' }))
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const out = await userEdit(harness, [{ title: '关板后新增' }], before.revision)
  assert.equal(out.ok, true, '关板后改板本身仍要照常落盘')
  assert.equal(out.notified, false)
  assert.equal(out.noticeMerged, false, '关板是“没递”，不是“已合并”，客户端仍应保留 wake')
  assert.equal(out.items.some((i) => i.title === '关板后新增'), true)
  assert.equal(harness.followups.length + harness.steers.length, 0, '关板不该往队列里丢东西')

  const h2 = await booted()
  await h2.toolMap.get('progress_update').definition.execute({ changes: [{ title: '模型自己新增的项' }] }, { agent: h2.agent })
  assert.equal(h2.followups.length + h2.steers.length, 0, '主模型知道刚写了什么，不要回灌给它')
})

test('没有活着的 agent / steer 抛错：只吞不炸，改板照常落盘', async () => {
  const harness = await booted({ detachAgent: true })
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const out = await userEdit(harness, [{ title: '无 agent 也要能改板' }], before.revision)
  assert.equal(out.ok, true)
  assert.equal(out.items.some((i) => i.title === '无 agent 也要能改板'), true)
  assert.equal(harness.followups.length, 0)

  const h2 = await booted()
  h2.agent.status = 'running'
  h2.agent.steer = () => { throw new Error('inbox 满了') }
  const b2 = (await callRoute(h2, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  const r2 = await userEdit(h2, [{ title: '派发失败也要落盘' }], b2.revision)
  assert.equal(r2.ok, true, '提醒失败绝不能连带让改板失败')
  assert.equal(r2.items.some((i) => i.title === '派发失败也要落盘'), true)
  assert.equal(h2.followups.length, 0, 'steer 抛错后不得退回 followup 补发（避免同一变更两条队列消息）')
})

test('提醒只占一条队列消息，不叠加催办也不接管滞后面板计时', async () => {
  // 该用例断言的是 full 模式的 synced 档位文案（lean 已按新契约不带 synced）。
  const harness = await booted({ config: { observer: { detail: 'full' } } })
  for (let i = 0; i < 3; i += 1) harness.emit('step/start', {})
  const before = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  assert.match(harness.contexts.get('progress-union-observer')(), /synced="近期"/)

  const out = await userEdit(harness, [{ title: '用户插入一项' }], before.revision)
  assert.equal(out.ok, true)
  assert.equal(harness.followups.length, 1, '只那一条重大变更提醒，不得叠加自动催办')
  assert.equal(harness.inbox.nextTurn.length, 1, '提醒之外不另起轮次')
  // 用户写板本身把 stepsSinceModel 归零（origin='user' 算一次同步），提醒不能再额外减步；
  // 0.9.2 档位化后 1 步仍属「近期」（不报原始步数，也不回到「本回合」）。
  harness.emit('step/start', {})
  assert.match(harness.contexts.get('progress-union-observer')(), /synced="近期"/)
})
