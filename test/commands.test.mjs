/**
 * 真源：src/host/commands.ts —— /progress 与 /progress-goal 的命令体。
 * 注册壳在 bindings.ts，这里只驱动 handler，钉住「输入 → 副作用 + 回执文案」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { registerProgressCommand, registerProgressGoalCommand } = await import('../host/commands.js')

function capture() {
  const defs = []
  const commands = { register(def) { defs.push(def); return () => { defs.pop() } } }
  return { defs, commands }
}

function progressDeps(overrides = {}) {
  const calls = { enabled: [], persisted: [], invalidated: [], adopted: [] }
  const state = { planSlug: 'seed' }
  const deps = {
    commands: null,
    sessionOfAgent: () => 's1',
    readDiagRecent: () => ({ dir: '', entries: [] }),
    ensureState: () => state,
    persist: (sid) => { calls.persisted.push(sid) },
    invalidatePlan: (sid) => { calls.invalidated.push(sid) },
    planDirCandidates: () => [],
    sessionCwd: () => '/tmp/work',
    maybeAdoptPlanTitle: (sid, slug) => { calls.adopted.push([sid, slug]); return true },
    setEnabled: (sid, enabled) => { calls.enabled.push([sid, enabled]) },
    ...overrides,
  }
  return { deps, calls, state }
}

test('/progress：无参/on 启板，off 关板，副作用走注入的 setEnabled', () => {
  const { defs, commands } = capture()
  const { deps, calls } = progressDeps()
  registerProgressCommand({ ...deps, commands })
  assert.equal(defs.length, 1)
  const handler = defs[0].handler
  assert.equal(defs[0].name, 'progress')
  const on = handler({ agent: {}, rawInput: '' })
  assert.equal(on.kind, 'success')
  assert.ok(on.text.includes('已启用'))
  assert.deepEqual(calls.enabled, [['s1', true]])
  const off = handler({ agent: {}, rawInput: 'off' })
  assert.ok(off.text.includes('已关闭'))
  assert.deepEqual(calls.enabled[1], ['s1', false])
})

test('/progress diag：日志未启用给明确错误；有记录时逐行回声', () => {
  const { defs, commands } = capture()
  const off = progressDeps({ readDiagRecent: () => ({ dir: '', entries: [] }) })
  registerProgressCommand({ ...off.deps, commands })
  const handler = defs[0].handler
  assert.equal(handler({ agent: {}, rawInput: 'diag' }).kind, 'error')
  assert.ok(handler({ agent: {}, rawInput: 'diag' }).text.includes('诊断日志未启用'))

  defs.length = 0
  const { defs: defs2, commands: c2 } = capture()
  const withEntries = progressDeps({
    readDiagRecent: (limit) => ({
      dir: '/tmp/diag',
      limit,
      entries: [{ at: '2026-12-15T10:11:12.000Z', phase: 'ops', route: { provider: 'p', model: 'm' }, elapsedMs: 7, error: { name: 'E', message: 'boom' } }],
    }),
  })
  registerProgressCommand({ ...withEntries.deps, commands: c2 })
  const text = defs2[0].handler({ agent: {}, rawInput: 'diag 9' }).text
  assert.ok(text.includes('/tmp/diag'))
  assert.ok(text.includes('10:11:12 ops p/m 7ms'), '时间戳/阶段/路由/耗时逐项回声：' + text)
  assert.ok(text.includes('E: boom'))
})

test('/progress plan：无 cwd 报错；slug 不在候选里报错并列出可用；命中则绑定 + 回勾标题', () => {
  const { defs, commands } = capture()
  const noCwd = progressDeps({ sessionCwd: () => '' })
  registerProgressCommand({ ...noCwd.deps, commands })
  const handler = defs[0].handler
  const noCwdResult = handler({ agent: {}, rawInput: 'plan a' })
  assert.equal(noCwdResult.kind, 'error')
  assert.ok(noCwdResult.text.includes('拿不到本会话 cwd'))

  defs.length = 0
  const { defs: defs2, commands: c2 } = capture()
  const { deps, calls, state } = progressDeps({ planDirCandidates: () => [{ slug: 'alpha' }, { slug: 'beta' }] })
  registerProgressCommand({ ...deps, commands: c2 })
  const h2 = defs2[0].handler
  const miss = h2({ agent: {}, rawInput: 'plan gamma' })
  assert.equal(miss.kind, 'error')
  assert.ok(miss.text.includes('找不到计划 "gamma"'))
  assert.ok(miss.text.includes('alpha、beta'), '列出可用 slug')
  const hit = h2({ agent: {}, rawInput: 'plan alpha' })
  assert.equal(hit.kind, 'success')
  assert.equal(state.planSlug, 'alpha')
  assert.deepEqual(calls.invalidated, ['s1'])
  assert.deepEqual(calls.adopted, [['s1', 'alpha']])
  assert.ok(hit.text.includes('会话标题已按计划命名'), 'rename 成功才追加后缀')
  const unbind = h2({ agent: {}, rawInput: 'plan off' })
  assert.equal(state.planSlug, '')
  assert.ok(unbind.text.includes('已解绑'))
})

test('/progress-goal：status/clear/pause/resume/budget/edit/新目标各自路由到对应动作', async () => {
  const { defs, commands } = capture()
  const calls = []
  const view = { phase: 'active', objective: 'o', roundsStarted: 1 }
  const deps = {
    commands,
    sessionOfAgent: () => 's1',
    goalView: () => ({ phase: 'idle' }),
    renderGoalViewText: (v) => 'VIEW(' + v.phase + ')',
    clearGoal: async (sid) => { calls.push(['clear', sid]); return view },
    pauseGoal: async (sid, reason) => { calls.push(['pause', sid, reason]); return view },
    resumeGoal: async (sid) => { calls.push(['resume', sid]); return view },
    setGoalBudget: async (sid, v) => { calls.push(['budget', sid, v]); return view },
    editGoal: async (sid, v) => { calls.push(['edit', sid, v]); return view },
    createGoal: async (sid, v) => { calls.push(['create', sid, v]); return view },
  }
  registerProgressGoalCommand(deps)
  const handler = defs[0].handler
  assert.equal(defs[0].name, 'progress-goal')

  const idle = await handler({ agent: {}, rawInput: 'status' })
  assert.ok(idle.text.includes('没有目标'), 'idle 时 status 给用法而不是空 VIEW')
  const cleared = await handler({ agent: {}, rawInput: 'clear' })
  assert.equal(cleared.text, '没有目标可清除。')
  const paused = await handler({ agent: {}, rawInput: 'pause' })
  assert.ok(paused.text.includes('目标已暂停') && paused.text.includes('VIEW(active)'))
  const resumed = await handler({ agent: {}, rawInput: 'resume' })
  assert.ok(resumed.text.includes('目标已恢复'))
  const budget = await handler({ agent: {}, rawInput: 'budget 12' })
  assert.ok(budget.text.includes('预算已更新'))
  const edited = await handler({ agent: {}, rawInput: 'edit 新目标' })
  assert.ok(edited.text.includes('目标已更新'))
  const created = await handler({ agent: {}, rawInput: '把仓库收口' })
  assert.ok(created.text.includes('目标已创建'))
  assert.deepEqual(calls, [
    ['pause', 's1', 'command'],
    ['resume', 's1'],
    ['budget', 's1', 12],
    ['edit', 's1', '新目标'],
    ['create', 's1', '把仓库收口'],
  ])
})

test('/progress-goal：动作抛错时回执是 error，不往上抛给宿主', async () => {
  const { defs, commands } = capture()
  registerProgressGoalCommand({
    commands,
    sessionOfAgent: () => 's1',
    goalView: () => ({ phase: 'active' }),
    renderGoalViewText: () => '',
    clearGoal: async () => { throw new Error('板已损坏') },
    pauseGoal: async () => ({}),
    resumeGoal: async () => ({}),
    setGoalBudget: async () => ({}),
    editGoal: async () => ({}),
    createGoal: async () => ({}),
  })
  const result = await defs[0].handler({ agent: {}, rawInput: 'clear' })
  assert.equal(result.kind, 'error')
  assert.equal(result.text, '板已损坏')
})
