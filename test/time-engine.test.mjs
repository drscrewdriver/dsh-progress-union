/**
 * 真源：src/host/time-engine.ts —— 时间/ETA 引擎（事件订阅壳 + 纯派生 computeEta / staleOf）。
 * 这里钉住两种 ETA 基准（board 摊薄 / 内置先验）与陈旧分钟数，同输入同输出。
 */
import assert from 'node:assert/strict'
import test, { after } from 'node:test'

const { createTimeEngine } = await import('../host/time-engine.js')

// 引擎自持 sweep 定时器；用例必须收口，否则 node --test 进程不退。
const sweepTimers = []
after(() => {
  for (const timer of sweepTimers) clearInterval(timer)
})

function engineOf({ cfg = {}, states = new Map(), taskMap = new Map(), now = () => 1000000 } = {}) {
  const handlers = []
  const disposers = []
  const live = {}
  const base = {
    ctx: {
      on(event, fn) { handlers.push({ event, fn }); return () => {} },
      effect(factory) { return factory() },
      get: () => undefined,
    },
    cfg: { fileStaleMs: 120000, ...cfg },
    now,
    states,
    taskMap,
    userTextMap: new Map(),
    lastPromptBySession: new Map(),
    live,
    disposers,
    agents: { list: () => [] },
    ensureState: (sid) => states.get(sid) || { sessionId: sid, items: [] },
    isEnabled: () => true,
    obsOf: () => ({}),
    recordArchiveEvent: () => {},
    captureArchive: () => null,
    pruneAllArchives: () => {},
    archiveTimers: new Map(),
    reconcileCallsThisTurn: new Map(),
    noteCwd: () => {},
    blockGoal: () => undefined,
    driveStateFor: () => ({}),
    driveStatePeekOf: () => undefined,
    goalPreemptMode: () => 'off',
    saveGoal: async () => ({}),
    installAgentHook: () => {},
    maybeSuggestGoal: () => {},
    maybeAskAssistant: async () => {},
    maybeAutoSync: () => {},
    recordTool: () => {},
    recordToolResult: () => {},
    recordOutput: () => {},
    maybeReconcileTodo: async () => {},
    sameGoalSource: () => false,
    requestGoalDrive: async () => {},
    retryGoalDrive: () => undefined,
  }
  const deps = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
    has: () => true,
  })
  const engine = createTimeEngine(deps)
  if (engine.sweepTimer) {
    engine.sweepTimer.unref?.()
    sweepTimers.push(engine.sweepTimer)
  }
  return { engine, handlers, disposers }
}

test('computeEta：板在场且已完成 ≥1 项 → 按每项耗时摊薄剩余（basis=board）', () => {
  const now = 1000000
  const { engine } = engineOf({ now: () => now })
  const startedAt = now - 60000
  const items = [
    { status: 'done' },
    { status: 'done' },
    { status: 'doing' },
    { status: 'blocked' },
  ]
  const eta = engine.computeEta({ startedAt, steps: 3 }, items, now, false)
  assert.equal(eta.etaBasis, 'board', '板有事实就不走先验')
  assert.equal(eta.elapsedSec, 60)
  assert.equal(eta.etaP75Min, 1, 'p75 = max(30, 30×2.2×1)/60 取整')
  assert.equal(eta.overMin, 0)
  assert.ok(eta.etaMin >= 0)
})

test('computeEta：无板无 todo 时退回内置先验（basis=prior），超 p75 报负剩余', () => {
  const now = 1000000
  const { engine } = engineOf({ now: () => now })
  const fresh = engine.computeEta({ startedAt: now - 60000, steps: 1 }, null, now, false)
  assert.equal(fresh.etaBasis, 'prior')
  assert.equal(fresh.etaP75Min, 4, 'priorFor(1).p75=234 → 4 分钟')
  assert.equal(fresh.etaMin, 1)
  assert.equal(fresh.overMin, 0)
  const late = engine.computeEta({ startedAt: now - 600000, steps: 1 }, null, now, false)
  assert.equal(late.overMin > 0, true, '超时给已超预估分钟数')
  assert.equal(late.etaMin, 0, '剩余不给负数')
})

test('computeEta：smoothing=true 时 etaSmooth 落在对象上并被后续复用（同态平滑）', () => {
  const now = 1000000
  const { engine } = engineOf({ now: () => now })
  const t = { startedAt: now - 60000, steps: 1 }
  const first = engine.computeEta(t, null, now, true)
  assert.equal(typeof t.etaSmooth, 'number', '平滑状态写回时间引擎态')
  const second = engine.computeEta(t, null, now, true)
  assert.equal(second.etaBasis, 'prior')
  assert.equal(first.etaMin, second.etaMin, '同输入同镜头两次给同一分钟数')
})

test('staleOf：板在场以 board.updatedAt 计，超 fileStaleMs 才报分钟；否则 0', () => {
  const states = new Map()
  const taskMap = new Map()
  states.set('s1', { enabled: true, updatedAt: 1000000, items: [{}] })
  taskMap.set('s2', { active: true, lastActivityAt: 1000000 })
  const { engine } = engineOf({ states, taskMap, now: () => 1000000 })
  assert.equal(engine.staleOf('s1', 1000000 + 130000), 2, '130 秒 → 2 分钟')
  assert.equal(engine.staleOf('s1', 1000000 + 60000), 0, '未超阈值不报陈旧')
  assert.equal(engine.staleOf('s2', 1000000 + 130000), 2, '板缺席回落自动层 lastActivityAt')
  assert.equal(engine.staleOf('unknown', 1000000), 0, '无参照点给 0')
})

test('staleOf：板已关闭但仍有条目时照常按 updatedAt 报陈旧（暂停会话不得永远显示运行中）', () => {
  const states = new Map()
  const taskMap = new Map()
  states.set('paused', { enabled: false, updatedAt: 1000000, items: [{ status: 'doing', percent: 10 }] })
  states.set('running', { enabled: false, updatedAt: 1000000, items: [{ status: 'doing', percent: 10 }] })
  taskMap.set('running', { active: true, lastActivityAt: 1000000 + 110000 })
  const { engine } = engineOf({ states, taskMap, now: () => 1000000 })
  assert.equal(engine.staleOf('paused', 1000000 + 130000), 2, '关板停摆：130 秒 → 2 分钟，enabled=false 不豁免')
  assert.equal(engine.staleOf('paused', 1000000 + 60000), 0, '关板但仍在阈值内不报陈旧')
  assert.equal(engine.staleOf('running', 1000000 + 130000), 0, '关板但回合还在跑：按 lastActivityAt 计，20 秒不算陈旧')
  assert.equal(engine.staleOf('running', 1000000 + 240000), 2, '回合跑到 130 秒前仍有活动，追平 lastActivityAt')
})

test('构造期：事件订阅进 disposers，sweepTimer 是活的定时器且可清掉', () => {
  const { engine, disposers, handlers } = engineOf()
  assert.ok(disposers.length >= 6, '事件 disposer 都要进卸载栈，实际 ' + disposers.length)
  assert.ok(handlers.some((h) => h.event === 'session/event'), 'session/event 是时间引擎主入口')
  assert.ok(handlers.some((h) => h.event === 'agent/created'))
  assert.ok(engine.sweepTimer, '扫描定时器必须存在')
  clearInterval(engine.sweepTimer)
  assert.equal(engine.buildTask === undefined, false)
})
