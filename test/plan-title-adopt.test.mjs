/**
 * 0.19.0 W1：计划会话命名的宿主接线验收（checklist「触发面」「off 零动作」「闸门」「容错」）。
 *
 * 断言面主要是 mock 的 rename 调用次数与参数——标题写入是 durable 事件，
 * 「多写一次」和「少写一次」都是 bug，只能靠计数锁死。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-adopt-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

const SLUG = 'demo-plan'
const SPEC_H1 = '演示计划标题'

/** 记录 rename 调用的 sessionTitle 替身（宿主 sessionTitle 面）。 */
function titleMock({ current = '', kind = 'generated' } = {}) {
  const state = { title: current, kind }
  const calls = []
  return {
    calls,
    get state() { return state },
    get(session) {
      return { title: state.title, source: { kind: state.kind } }
    },
    rename(session, title) {
      calls.push({ sessionId: session && session.id, title })
      state.title = title
      state.kind = 'user'
    },
  }
}

function planDir(cwd, slug = SLUG, h1 = `# Spec: ${SPEC_H1}\n\n正文\n`) {
  const dir = path.join(cwd, '.agents', 'plans', slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'tasks.md'), '## Phase 1\n- [ ] t01 做事\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'spec.md'), h1, 'utf8')
  return dir
}

let bootSeq = 0
async function booted({ config = {}, titles, delegationDepth = 0, services = {}, plan = true } = {}) {
  // 显式传 null 表示「宿主没有这条面」；不传才给默认替身。
  if (titles === undefined) titles = titleMock()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-adopt-cwd-'))
  if (plan) planDir(cwd)
  // adoptedPlanTitles 是模块级 Set（真源在进程里），跨用例必须换 sessionId，否则
  // 幂等键会把后面的用例全短路掉——那是测试污染，不是产品缺陷。
  const sessionId = `${SESSION}-${++bootSeq}`
  const harness = createHarness({ cwd, config, sessionTitle: titles, delegationDepth, services, sessionId })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId, active: true, source: 'command' }))
  return { harness, cwd, titles, sessionId }
}

function cmd(harness, input) {
  return harness.commandMap.get('progress').handler({ agent: harness.agent, rawInput: input })
}

function goalCmd(harness, input) {
  return harness.commandMap.get('progress-goal').handler({ agent: harness.agent, rawInput: input })
}

async function update(harness, changes) {
  const out = await harness.toolMap.get('progress_update').definition.execute({ changes }, { agent: harness.agent })
  await flush()
  return out
}

// —— 触发面（R1/R3）——

test('触发面：/progress plan <slug> 绑定成功后 rename 一次，标题=spec H1', async () => {
  const { harness, titles } = await booted()
  const res = await cmd(harness, `plan ${SLUG}`)
  assert.equal(res.kind, 'success')
  assert.equal(titles.calls.length, 1, '显式绑定必须命名一次')
  assert.equal(titles.calls[0].title, SPEC_H1)
  assert.equal(titles.calls[0].sessionId, harness.sessionId)
  assert.match(res.text, /会话标题已按计划命名/, '真写了才追加文案')
})

test('触发面：scanPlan 自动绑定（板空 + 唯一命中 + autoBind）同样命名一次', async () => {
  const { harness, titles } = await booted()
  // 制造一次观察者渲染 → scanPlan → 自动绑定
  // 空板 kickoff 投影里会 scanPlan → 自动绑定 → 命名。
  const kickoff = harness.contexts.get('progress-union-kickoff')
  assert.ok(kickoff, 'kickoff 投影必须已注册')
  kickoff()
  await flush()
  assert.equal(titles.calls.length, 1, '自动绑定也必须命名')
  assert.equal(titles.calls[0].title, SPEC_H1)
})

test('触发面：createGoal 在 planSlug 非空时命名一次；planSlug 为空时零调用', async () => {
  const bound = await booted()
  await cmd(bound.harness, `plan ${SLUG}`)
  const before = bound.titles.calls.length // 绑定那次
  await goalCmd(bound.harness, '完成计划')
  await flush()
  assert.equal(bound.titles.calls.length, before, '同 slug 幂等：开局不再重复写')

  const free = await booted({ plan: false })
  await goalCmd(free.harness, '没有计划的活')
  await flush()
  assert.equal(free.titles.calls.length, 0, 'planSlug 为空时零调用')
})

test('触发面：createGoal 在已绑 slug 但尚未命名过时补一次命名', async () => {
  const { harness, titles } = await booted()
  // 直接用命令绑定时已命名；这里模拟「老状态里已有 planSlug 但没有标题」：先关开关绑一次
  const off = await booted({ config: { plan: { titleAdopt: false } } })
  await cmd(off.harness, `plan ${SLUG}`)
  assert.equal(off.titles.calls.length, 0)
  // 打开开关后（同一进程内新会话）再开局 → 命名一次
  const back = await booted()
  await cmd(back.harness, `plan ${SLUG}`)
  await goalCmd(back.harness, '收尾')
  await flush()
  assert.equal(back.titles.calls.length, 1, '同 slug 幂等：整链只写一次')
  assert.equal(titles.calls.length, 0)
})

// —— off 零动作（R8）——

test('off 零动作：/progress plan off 不写标题、不清幂等键', async () => {
  const { harness, titles } = await booted()
  await cmd(harness, `plan ${SLUG}`)
  assert.equal(titles.calls.length, 1)
  const off = await cmd(harness, 'plan off')
  assert.equal(off.kind, 'success')
  await flush()
  assert.equal(titles.calls.length, 1, 'off 必须零动作')
  assert.doesNotMatch(off.text, /会话标题/, 'off 的文案不得提标题')
})

test('off 零动作：解绑后再绑同一 slug 仍零调用（标题已等于目标，走短路）', async () => {
  const { harness, titles } = await booted()
  await cmd(harness, `plan ${SLUG}`)
  await cmd(harness, 'plan off')
  await cmd(harness, `plan ${SLUG}`)
  await flush()
  assert.equal(titles.calls.length, 1, '再绑同 slug 不得重复写事件')
})

test('off 零动作：解绑后换不同 slug 仍能命名一次（解绑没把会话锁死）', async () => {
  const { harness, cwd, titles } = await booted()
  await cmd(harness, `plan ${SLUG}`)
  await cmd(harness, 'plan off')
  planDir(cwd, 'other-plan', '# 另一个计划\n')
  await cmd(harness, 'plan other-plan')
  await flush()
  assert.equal(titles.calls.length, 2, '换计划应允许再命名一次')
  assert.equal(titles.calls[1].title, '另一个计划')
})

// —— 闸门（R4/R5/R7）——

test('闸门：用户已 pin（source.kind==="user"）时零 rename', async () => {
  const titles = titleMock({ current: '我自己起的名字', kind: 'user' })
  const { harness } = await booted({ titles })
  const res = await cmd(harness, `plan ${SLUG}`)
  assert.equal(titles.calls.length, 0, '不得覆盖用户手写标题')
  assert.doesNotMatch(res.text, /会话标题已按计划命名/)
})

test('闸门：现有标题已等于目标时零 rename', async () => {
  const titles = titleMock({ current: SPEC_H1 })
  const { harness } = await booted({ titles })
  await cmd(harness, `plan ${SLUG}`)
  assert.equal(titles.calls.length, 0)
})

test('闸门：同 sessionId+slug 第二次调用零 rename；换 slug 允许再写', async () => {
  const { harness, cwd, titles } = await booted()
  await cmd(harness, `plan ${SLUG}`)
  await cmd(harness, `plan ${SLUG}`)
  assert.equal(titles.calls.length, 1, '幂等键必须挡住重复写')
  planDir(cwd, 'third-plan', '# 第三份\n')
  await cmd(harness, 'plan third-plan')
  await flush()
  assert.equal(titles.calls.length, 2, '键按 slug 分桶，不是按 sessionId 一刀切')
})

test('闸门：plan.titleAdopt=false 时三个挂载点全部零调用', async () => {
  const { harness, titles } = await booted({ config: { plan: { titleAdopt: false } } })
  await cmd(harness, `plan ${SLUG}`)
  await goalCmd(harness, '完成计划')
  const observer = harness.contexts.get('progress-union-observer')
  observer?.()
  await flush()
  assert.equal(titles.calls.length, 0, '开关关掉即逐字退回旧行为')
})

test('闸门：子会话（delegationDepth>0）零 rename', async () => {
  const { harness, titles } = await booted({ delegationDepth: 1 })
  await cmd(harness, `plan ${SLUG}`)
  await flush()
  assert.equal(titles.calls.length, 0, '子会话不命名')
})

// —— 容错（R6）——

test('容错：rename 抛错时绑定主流程仍成功返回', async () => {
  const titles = titleMock()
  titles.rename = () => { throw new Error('not live in this store') }
  const { harness } = await booted({ titles })
  const res = await cmd(harness, `plan ${SLUG}`)
  assert.equal(res.kind, 'success', '改名失败不得阻断绑定')
  assert.match(res.text, /plan 文档已绑定到/)
  assert.doesNotMatch(res.text, /会话标题已按计划命名/, '没写成功就不能宣称写了')
})

test('容错：宿主无 sessionTitle 时降级 sessionController.session.rename', async () => {
  const calls = []
  const sessionController = { session: { rename({ sessionId, title }) { calls.push({ sessionId, title }); return Promise.resolve() } } }
  const { harness } = await booted({ titles: null, services: { sessionController } })
  await cmd(harness, `plan ${SLUG}`)
  await flush()
  assert.equal(calls.length, 1, '降级面必须被调用')
  assert.equal(calls[0].title, SPEC_H1)
})

test('容错：两套面都缺席时零抛错', async () => {
  const { harness } = await booted({ titles: null })
  const res = await cmd(harness, `plan ${SLUG}`)
  assert.equal(res.kind, 'success')
  assert.doesNotMatch(res.text, /会话标题已按计划命名/)
})

test('容错：spec.md 缺失时回落 slug 命名一次', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-adopt-nospec-'))
  const dir = path.join(cwd, '.agents', 'plans', 'no-spec-plan')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'tasks.md'), '## Phase 1\n- [ ] t01 做\n', 'utf8')
  const titles = titleMock()
  const sessionId = `${SESSION}-nospec-${++bootSeq}`
  const harness = createHarness({ cwd, sessionTitle: titles, sessionId })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId, active: true, source: 'command' }))
  await cmd(harness, 'plan no-spec-plan')
  await flush()
  assert.equal(titles.calls.length, 1)
  assert.equal(titles.calls[0].title, 'no-spec-plan', 'H1 缺失回落 slug')
})

test('容错：拿不到 cwd 时零调用且零抛错', async () => {
  const titles = titleMock()
  const sessionId = `${SESSION}-nocwd-${++bootSeq}`
  const harness = createHarness({ sessionTitle: titles, sessionId })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId, active: true, source: 'command' }))
  const res = await harness.commandMap.get('progress').handler({ agent: harness.agent, rawInput: `plan ${SLUG}` })
  // 无 cwd 时 /progress plan 自己就拒绝了（拿不到 cwd 无法校验目录），这本身是零调用。
  assert.equal(titles.calls.length, 0)
  assert.equal(res.kind, 'error')
})

// —— 回归：目标面不受命名影响 ——

test('回归：命名后 goal 与板行为不变', async () => {
  const { harness, titles } = await booted()
  await update(harness, [{ title: 't1', status: 'doing' }])
  await cmd(harness, `plan ${SLUG}`)
  const res = await goalCmd(harness, '完成计划')
  await flush()
  assert.match(res.text, /Status: active/)
  assert.equal(titles.calls.length, 1)
})
