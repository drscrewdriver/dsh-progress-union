/**
 * 真源：src/host/anchor-view.ts —— progressAnchor 只读锚点面（service + sessionProjection
 * 双平面共用同一 builder）。钉住字段集、inFlight 过滤、userEdits 硬约束与 notify 去重。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { createAnchorView } = await import('../host/anchor-view.js')
const { isObject, finiteNumber } = await import('../host/util.js')

const ANCHOR_VERSION = 1

function build(overrides = {}) {
  const states = new Map()
  const taskMap = new Map()
  const observers = new Map([['s1', { turnCalls: 4, turnSteps: 9 }]])
  const provided = []
  const injections = []
  const disposers = []
  const ctx = {
    provide(name, api) {
      provided.push({ name, api })
      return () => { provided.length = 0 }
    },
    inject(names, fn) {
      injections.push({ names, fn })
    },
  }
  const state = {
    sessionId: 's1',
    enabled: true,
    revision: 3,
    updatedAt: 1700000000000,
    planSlug: 'plan-a',
    archiveSeq: 2,
    agentSeenRevision: 5,
    items: [
      { id: 'i2', title: '乙', status: 'todo', order: 2, percent: 0 },
      { id: 'i1', title: '甲', status: 'doing', order: 1, percent: 40, current: '写', next: '测' },
    ],
    userChanges: Array.from({ length: 8 }, (_, i) => ({
      revision: i + 1,
      at: i,
      kind: 'patch',
      itemId: 'i' + i,
      title: 't' + i,
      fields: [{ field: 'order', from: 1, to: 2 }, { field: 'title', from: 'a', to: 'b' }],
    })),
    goal: { roundsStarted: 2, objective: '收口' },
    ...overrides.state,
  }
  states.set('s1', state)
  taskMap.set('s1', { startedAt: 1000, active: false, steps: 5, todoDone: 2, todoTotal: 4, ...overrides.task })
  const view = createAnchorView({
    ctx,
    states,
    taskMap,
    now: () => 2000,
    summarize: (items) => ({ total: items.length }),
    compactValue: (value) => value,
    archiveViewOf: (sid) => (sid === 's1' ? { handoff: { segmentSummary: '段摘要' }, seq: 2 } : null),
    staleOf: () => 7,
    computeEta: () => ({ elapsedSec: 12, etaMin: 3, etaBasis: 'board', etaP75Min: 7, overMin: 0 }),
    observers,
    isPersistent: () => true,
    disposers,
    finiteNumber,
    isObject,
    ANCHOR_VERSION,
  })
  return { view, state, states, provided, injections, disposers, ctx }
}

test('buildAnchor：字段集 + 排序后的 inFlight + 段/归档头回声', () => {
  const { view } = build()
  const anchor = view.buildAnchor('s1', 2000)
  assert.equal(anchor.version, 1)
  assert.equal(anchor.sessionId, 's1')
  assert.equal(anchor.revision, 3)
  assert.equal(anchor.updatedAt, 1700000000000)
  assert.equal(anchor.planSlug, 'plan-a')
  assert.equal(anchor.persistent, true)
  assert.equal(anchor.slotTrail, null, '预留位恒 null')
  assert.deepEqual(anchor.board.inFlight.map((item) => item.id), ['i1'], '只 doing/blocked 进 inFlight')
  assert.deepEqual(anchor.board.inFlight[0], { id: 'i1', title: '甲', status: 'doing', percent: 40, current: '写', next: '测' })
  assert.equal(anchor.board.segment.index, 2)
  assert.equal(anchor.board.segment.steps, 9)
  assert.equal(anchor.board.segment.ops, 4)
  assert.equal(anchor.board.segment.summary, '段摘要')
  assert.equal(anchor.board.segment.archiveSeq, 2)
  assert.equal(anchor.board.pendingUserChanges, 3, '8 条用户改动 − 已看 5 = 3')
  assert.equal(anchor.userEdits.length, 3, '只含未确认（revision > agentSeenRevision）的改动')
  assert.deepEqual(anchor.userEdits[0].fields, [{ field: 'title', from: 'a', to: 'b' }], 'order 字段被硬约束过滤')
  assert.deepEqual(anchor.archive, { handoff: { segmentSummary: '段摘要' }, seq: 2 })
})

test('buildAnchor：userEdits 只留最近 20 条；无在场任务时时间层给零值 + etaBasis=none', () => {
  const changes = Array.from({ length: 25 }, (_, i) => ({ revision: i + 1, at: i, kind: 'patch', itemId: 'i', title: 't', fields: [] }))
  const { view } = build({ state: { agentSeenRevision: 0, userChanges: changes } })
  const anchor = view.buildAnchor('s1', 2000)
  assert.equal(anchor.userEdits.length, 20)
  assert.equal(anchor.userEdits[0].revision, 6, '最早 5 条被截掉')
  assert.equal(anchor.time.startedAt, 0)
  assert.equal(anchor.time.elapsedSec, 0)
  assert.equal(anchor.time.etaBasis, 'none', '不在场不给伪 ETA')
  assert.equal(anchor.time.steps, 5, '上一回合步数仍可参考')
  assert.equal(anchor.time.staleMin, 7)
})

test('buildAnchor：在场时走 computeEta 注入（同 builder 双平面）', () => {
  const { view } = build({ task: { startedAt: 1000, active: true, steps: 3, todoDone: 1, todoTotal: 2 } })
  const time = view.buildAnchor('s1', 2000).time
  assert.equal(time.startedAt, 1000)
  assert.equal(time.elapsedSec, 12)
  assert.equal(time.etaMin, 3)
  assert.equal(time.etaBasis, 'board')
  assert.equal(time.etaP75Min, 7)
  assert.equal(time.overMin, 0)
})

test('service 平面：provide 注册对象，get/list/handoff 走同一 builder，subscribe 按 revision 去重', () => {
  const built = build()
  const { provided, disposers, view } = built
  assert.equal(provided.length, 1)
  const service = provided[0].api
  assert.equal(provided[0].name, 'progressAnchor')
  assert.equal(service.version, 1)
  assert.equal(service.get('s1').sessionId, 's1')
  assert.equal(service.list(2000).length, 1)
  assert.equal(service.handoff('s1').segmentSummary, '段摘要')
  assert.equal(disposers.length, 1, 'provide 的 disposer 进卸载收集器')

  const seen = []
  const off = service.subscribe((event) => seen.push(event.revision), 's1')
  view.notifyAnchor('s1', 4)
  view.notifyAnchor('s1', 4)
  assert.deepEqual(seen, [4], '同 revision 只推一次')
  view.notifyAnchor('s1', 5)
  assert.deepEqual(seen, [4, 5], 'revision 变化继续推')
  off()
  view.notifyAnchor('s1', 6)
  assert.deepEqual(seen, [4, 5], '退订后不再收')
  const nonFunction = service.subscribe(null)
  assert.equal(typeof nonFunction, 'function', '非函数订阅者给空 disposer，不抛')
})

test('sessionProjection 平面：注册 progressAnchor 定义，状态按 sessionId 排序且 parse 校验形状', () => {
  const { injections, disposers } = build()
  assert.equal(injections.length, 1)
  assert.deepEqual(injections[0].names, ['sessionProjections'])
  const registered = []
  injections[0].fn({ sessionProjections: { register: (definition) => { registered.push(definition); return () => {} } } })
  assert.equal(registered.length, 1)
  const definition = registered[0]
  assert.equal(definition.key, 'progressAnchor')
  const state = definition.init()
  assert.equal(state.version, 1)
  assert.equal(typeof state.agg, 'number')
  assert.deepEqual(state.sessions.map((s) => s.sessionId), ['s1'])
  assert.equal(definition.stateSchema.parse(state), state)
  assert.throws(() => definition.stateSchema.parse({ version: 1 }), /形状不符/)
  assert.throws(() => definition.stateSchema.parse([]), /期望普通对象/)
  assert.equal(definition.apply(state), state, 'agg 未变时复用同一对象')
  assert.equal(disposers.length, 2, 'provide + projection 两个 disposer 都进卸载收集器')
})
