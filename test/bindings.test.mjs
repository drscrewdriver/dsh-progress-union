/**
 * 真源：src/host/bindings.ts —— 工具/命令/注入面的注册壳。
 * 钉住注册面（两个工具 + 三条命令）、when 门控、prompt section 绑定与卸载兜底
 * （enabled 会话补一版 dispose 归档、清定时器）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { registerBindings } = await import('../host/bindings.js')
const board = await import('../host/board.js')

function makeCtx() {
  const effects = []
  const handlers = new Map()
  return {
    effects,
    handlers,
    effect(factory, label) {
      const off = factory()
      effects.push({ label, off })
      return () => {}
    },
    on(event, fn) {
      handlers.set(event, fn)
      return () => {}
    },
    get: () => undefined,
  }
}

function makeAgent(sessionId) {
  const sections = []
  return {
    session: { id: sessionId },
    sections,
    ctx: {
      effect(factory) { return factory() },
      systemPrompt: {
        section(definition) { sections.push({ kind: 'section', definition }); return () => {} },
        context(definition) { sections.push({ kind: 'context', definition }); return () => {} },
      },
    },
  }
}

function bindingsOf(overrides = {}) {
  const ctx = makeCtx()
  const toolDefs = []
  const commandDefs = []
  const tools = {
    register(definition, options) {
      toolDefs.push({ definition, options })
      return () => {}
    },
  }
  const commands = {
    register(definition) {
      commandDefs.push(definition)
      return () => {}
    },
  }
  const states = new Map()
  const agentOfSession = new Map()
  const captured = []
  const archiveTimers = new Map([['s1', setTimeout(() => {}, 50)]])
  const archiveHeadCache = new Map()
  const base = {
    ctx,
    tools,
    commands,
    agents: { list: () => [] },
    states,
    now: () => 1000,
    agentOfSession,
    sessionOfAgent: (agent) => String((agent && agent.session && agent.session.id) || 's1'),
    isEnabled: (sid) => sid === 's1',
    applyChanges: async () => ({}),
    captureArchive: (sid, reason) => { captured.push([sid, reason]); return null },
    applyGoalReport: async () => ({ phase: 'active' }),
    performWrapUp: async () => ({ archiveSeq: 1, compaction: 'off', segmentSummary: '收段' }),
    loadLatestArchive: () => ({ archive: null, degraded: false }),
    archiveDirOf: () => '/tmp/arch',
    renderResumeBlock: (loaded) => 'BLOCK:' + loaded.archive.seq,
    isObject: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
    disposers: [],
    registerProgressCommand: (d) => d.commands.register({ name: 'progress', handler: () => ({}) }),
    registerProgressGoalCommand: (d) => d.commands.register({ name: 'progress-goal', handler: () => ({}) }),
    archiveTimers,
    archiveHeadCache,
    ...overrides,
    MAX_CHANGES: board.MAX_CHANGES,
    // 允许用 hostile 文本覆写策略正文（字面量透传用例需要）；默认仍是 POLICY_TEXT。
    PROGRESS_POLICY: overrides.PROGRESS_POLICY ?? 'POLICY_TEXT',
  }
  const deps = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
    has: () => true,
  })
  registerBindings(deps)
  return { ctx, toolDefs, commandDefs, states, archiveTimers, archiveHeadCache, captured }
}

test('两个工具都注册，when 门控直接反映 isEnabled（未开板不加载工具）', () => {
  const { toolDefs } = bindingsOf()
  assert.deepEqual(toolDefs.map((t) => t.definition.name), ['progress_update', 'progress_goal_report'])
  const update = toolDefs[0]
  assert.equal(update.definition.parameters.properties.changes.maxItems, board.MAX_CHANGES, 'MAX_CHANGES 从外部量注入')
  assert.equal(update.options.when({ agent: { session: { id: 's1' } } }), true)
  assert.equal(update.options.when({ agent: { session: { id: 's2' } } }), false)
  const report = toolDefs[1]
  assert.deepEqual(report.definition.parameters.required, ['status'])
  assert.equal(report.options.when({ agent: { session: { id: 's2' } } }), false)
})

test('progress_goal_report.execute：无 agent 直接抛；wrapUp 走 performWrapUp 并回声', async () => {
  const { toolDefs } = bindingsOf()
  const report = toolDefs[1].definition
  await assert.rejects(() => report.execute({ status: 'continue' }, {}), /只能在 Agent 会话中调用/)
  const plain = await report.execute({ status: 'continue' }, { agent: { session: { id: 's1' } } })
  assert.equal(plain.ok, true)
  assert.equal(plain.goal.phase, 'active')
  const wrapped = await report.execute({ status: 'continue', wrapUp: true, segmentSummary: '收段' }, { agent: { session: { id: 's1' } } })
  assert.equal(wrapped.wrappedUp, true)
  assert.equal(wrapped.archiveSeq, 1)
  assert.equal(typeof report.output.render({}, { ok: true })[0].text, 'string', 'render 给 text block')
})

test('注册顺序面：progress → progress-resume → progress-goal（命令壳各一条）', () => {
  const { commandDefs } = bindingsOf()
  assert.deepEqual(commandDefs.map((c) => c.name), ['progress', 'progress-resume', 'progress-goal'])
})

test('/progress-resume：无归档给错误文案，指定 seq 命中时回归档块', () => {
  const empty = bindingsOf()
  const resume = empty.commandDefs[1]
  const none = resume.handler({ agent: { session: { id: 's1' } }, rawInput: '' })
  assert.equal(none.kind, 'error')
  assert.ok(none.text.includes('还没有归档'), '空归档要明说而不是空串：' + none.text)
  const bad = bindingsOf({ readArchiveVersion: () => null })
  const miss = bad.commandDefs[1].handler({ agent: { session: { id: 's1' } }, rawInput: '7' })
  assert.equal(miss.kind, 'error')
  assert.ok(miss.text.includes('seq=7'))
  const hit = bindingsOf({ readArchiveVersion: () => ({ seq: 7, revision: 3 }) })
  const ok = hit.commandDefs[1].handler({ agent: { session: { id: 's1' } }, rawInput: '7' })
  assert.equal(ok.kind, 'success')
  assert.equal(ok.text, 'BLOCK:7', 'renderResumeBlock 收到 {archive, degraded} 形状')
})

test('agent 绑定：created 时装 1 个 policy section + 6 个 context，disposed 时全部卸载', () => {
  const { ctx } = bindingsOf()
  const agent = makeAgent('s1')
  ctx.handlers.get('agent/created')({ agent })
  assert.equal(agent.sections.length, 7, '1 section + 6 context，实际 ' + agent.sections.length)
  const names = agent.sections.map((s) => s.definition.name)
  assert.deepEqual(names, [
    'progress-union-policy',
    'progress-union-user-edits',
    'progress-union-kickoff',
    'progress-union-resume',
    'progress-union-observer',
    'progress-union-goal-checkpoint',
    'progress-union-supervisor',
  ])
  const policy = agent.sections[0]
  assert.equal(policy.kind, 'section')
  assert.equal(policy.definition.order, 520)
  assert.equal(policy.definition.text(), 'POLICY_TEXT', '开板会话才给策略文本')
  const dup = makeAgent('s1')
  ctx.handlers.get('agent/created')({ agent: dup })
  assert.equal(dup.sections.length, 0, '同一会话重复绑定直接短路')
})

test('卸载兜底：enabled 且归档头落后于 revision 的会话补一版 dispose 归档，清定时器', () => {
  const state = { sessionId: 's1', enabled: true, revision: 5, items: [] }
  const { ctx, states, archiveTimers, archiveHeadCache, captured } = bindingsOf()
  states.set('s1', state)
  archiveHeadCache.set('s1', { revision: 4 })
  archiveHeadCache.set('s2', { revision: 9 })
  const unload = ctx.effects[ctx.effects.length - 1]
  assert.equal(unload.label, 'progress-union: timers and listeners')
  unload.off()
  assert.deepEqual(captured, [['s1', 'dispose']], '只补写落后于归档头的 elidable 会话')
  assert.equal(archiveTimers.size, 0, '定时器全部清掉')
})

test('prompt 贡献全部声明为字面量：含 {{...}} 的用户文本逐字节透传（宿主不插值）', () => {
  // 四类形态都要原样保留：报错原文（名字不符 ^[a-z][a-z0-9_]*$）、合法变量名、空引用、未闭合。
  const hostile = "{{ position: 'relative', display: 'inline-flex' }} / {{model}} / {{}} / {{ unclosed"
  const { ctx } = bindingsOf({
    isEnabled: (sid) => sid === 's99',
    PROGRESS_POLICY: hostile,
    pendingContext: () => hostile,
    kickoffContext: () => hostile,
    resumeContext: () => hostile,
    observerContext: () => hostile,
    goalCheckpointContext: () => hostile,
    supervisorContext: () => hostile,
  })
  const agent = makeAgent('s99')
  ctx.handlers.get('agent/created')({ agent })
  assert.equal(agent.sections.length, 7, '1 section + 6 context 数量不变')
  assert.deepEqual(agent.sections.map((s) => s.definition.name), [
    'progress-union-policy',
    'progress-union-user-edits',
    'progress-union-kickoff',
    'progress-union-resume',
    'progress-union-observer',
    'progress-union-goal-checkpoint',
    'progress-union-supervisor',
  ])
  for (const { kind, definition } of agent.sections) {
    assert.equal(definition.interpolate, false, definition.name + '（kind=' + kind + '）必须显式声明 interpolate:false')
    assert.equal(definition.text(), hostile, definition.name + ' 的文本必须逐字节等于原文，不得转义/清洗')
  }
})
