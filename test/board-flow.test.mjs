/**
 * 真源：src/host/board-flow.ts —— 板核心（KV 落盘 / revision / 公开快照 / 卸载收口）。
 * 这里从工厂侧直接驱动，注入内存 KV，不依赖真宿主。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const { createBoardFlow } = await import('../host/board-flow.js')

function memoryStorage(hooks = {}) {
  const records = {}
  const puts = []
  let closed = 0
  const unit = {
    async loadAll() { return { tables: { sessions: { ...records } } } },
    async putRecord(table, key, record) { puts.push({ table, key, record }); records[key] = record },
    async close() { closed += 1 },
  }
  const storage = { backend: { names: () => ['json'], get: () => ({ kv: { open: async () => unit } }) } }
  return { storage, puts, records, closed: () => closed, hooks }
}

function flowDeps(overrides = {}) {
  const base = {
    cfg: { planSync: 'read', archiveEnabled: false, todoSync: 'off', observer: {}, assistant: {}, download: {}, ops: {}, toolGloss: {}, todo: {} },
    now: () => 1000,
    states: new Map(),
    pendingArchiveHint: new Map(),
    archiveHeadCache: new Map(),
    loadLatestArchive: () => ({ archive: null, degraded: false }),
    enforceGoalComplete: () => false,
    opsTidyNow: () => ({ auto: false }),
    goalView: () => ({ phase: 'idle' }),
    obsOf: () => ({}),
    downloadView: () => ({ active: false }),
    liveAssistant: () => ({ mode: '' }),
    assistantReady: () => false,
    obsErrorOfLive: () => '',
    parseProposal: () => null,
    toolLabel: () => '',
    observersOf: () => new Map(),
    assistantTimeoutPlan: () => 0,
    assistantRegistration: async () => '',
    buildAssistantChain: () => [],
    directChatRequest: async () => ({}),
    applyAssistantSlotChanges: () => ({}),
    assistantTimeoutError: () => new Error('timeout'),
    normalizeStatus: () => undefined,
    maybeNotifyMajorChange: () => '',
    scheduleArchive: () => {},
    notifyAnchor: () => {},
    archiveMemoOf: () => ({}),
    maybeEchoBack: () => 0,
    writeDiag: () => '',
    diagClip: () => '',
    diagError: () => ({}),
    diagRoute: () => ({}),
    noteBoardWrite: () => {},
    renderChecklist: () => [],
    sessionOfAgent: () => 's1',
    UNIT_NAME: 'progress_union',
    TODO_RECONCILE_SYSTEM: '',
    llm: {},
    ...overrides,
  }
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
    has: () => true,
  })
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

test('ensureState：新会话建默认板（未启用 / revision 0 / 空清单 / goal idle）', async () => {
  const memory = memoryStorage()
  const flow = await createBoardFlow(flowDeps({ storage: memory.storage }))
  const state = flow.ensureState('s1')
  assert.equal(state.sessionId, 's1')
  assert.equal(state.enabled, false, '默认不启用，必须 /progress 显式开')
  assert.equal(state.revision, 0)
  assert.deepEqual(state.items, [])
  assert.equal(state.goal.phase, 'idle')
  assert.equal(flow.ensureState('s1'), state, '同一会话复用同一状态对象')
  assert.equal(flow.isPersistent(), true)
  assert.equal(flow.storageErrorOf(), '')
})

test('setEnabled + persist：写板到 dsh-progress/board.json，快照回显 enabled/revision', async () => {
  const memory = memoryStorage()
  const flow = await createBoardFlow(flowDeps({ storage: memory.storage }))
  flow.setEnabled('s1', true)
  assert.equal(flow.isEnabled('s1'), true)
  await tick()
  assert.equal(memory.puts.length, 0, '不再写宿主 KV（storages）')
  const file = join(process.env.DSH_HOME, 'dsh-progress', 'board.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.states.s1.enabled, true)
  assert.equal(saved.states.s1.sessionId, 's1')
  const snapshot = flow.publicSnapshot(flow.ensureState('s1'))
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.enabled, true)
  assert.equal(snapshot.revision, 0)
  assert.equal(snapshot.persistent, true)
  assert.equal(snapshot.storageError, null)
  assert.deepEqual(snapshot.items, [])
  assert.equal(snapshot.summary.total, 0)
})

test('无宿主 storage 服务：文件存储照常可用，快照 persistent=true', async () => {
  const flow = await createBoardFlow(flowDeps({ storage: undefined }))
  assert.equal(flow.isPersistent(), true)
  assert.equal(flow.storageErrorOf(), '')
  const snapshot = flow.publicSnapshot(flow.ensureState('s2'))
  assert.equal(snapshot.persistent, true)
  assert.equal(snapshot.storageError, null)
  assert.equal(flow.isEnabled('s2'), false)
})

test('closeStorage：文件存储下为无声空操作', async () => {
  const memory = memoryStorage()
  const flow = await createBoardFlow(flowDeps({ storage: memory.storage }))
  flow.closeStorage()
  assert.equal(memory.closed(), 0)
  const bare = await createBoardFlow(flowDeps({ storage: undefined }))
  bare.closeStorage()
})
