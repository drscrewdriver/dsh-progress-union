import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'pu-datadir-'))
process.env.DSH_HOME = home

const { createBoardFlow } = await import('../host/board-flow.js')
const runtime = await import('../host/runtime-pure.js')

test.after(() => { rmSync(home, { recursive: true, force: true }) })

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

export {}

test('board flow migrates legacy host KV into dsh-progress/board.json and writes there only', async () => {
  const sid = 'session-migrate-1'
  const legacyDir = join(home, 'storages', 'progress_union', 'sessions')
  mkdirSync(legacyDir, { recursive: true })
  const legacyFile = join(legacyDir, Buffer.from(sid, 'utf8').toString('base64url') + '.json')
  const record = { sessionId: sid, revision: 3, items: [{ id: 'p_a', title: '旧板项', status: 'doing', percent: 10, order: 0 }], enabled: false }
  writeFileSync(legacyFile, JSON.stringify({ version: 1, record }), 'utf8')
  const legacyBefore = readFileSync(legacyFile, 'utf8')

  const flow = await createBoardFlow(flowDeps())
  assert.equal(flow.isPersistent(), true)
  assert.equal(flow.storageErrorOf(), '')
  const state = flow.ensureState(sid)
  assert.equal(state.revision, 3)
  assert.equal(state.items[0].title, '旧板项')

  const boardFile = join(home, 'dsh-progress', 'board.json')
  assert.equal(existsSync(boardFile), true)
  assert.equal(existsSync(join(home, 'dsh-progress', '.migrated-from-kv')), true)
  const saved = JSON.parse(readFileSync(boardFile, 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.states[sid].revision, 3)

  flow.setEnabled(sid, true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(JSON.parse(readFileSync(boardFile, 'utf8')).states[sid].enabled, true)
  assert.equal(readFileSync(legacyFile, 'utf8'), legacyBefore, 'legacy host KV is never written again')
})

test('progress and stats move under dsh-progress and legacy root files are promoted once', () => {
  writeFileSync(join(home, 'dsh-progress.json'), JSON.stringify({ task: '旧任务', session: 's-old', stages: ['a'], steps: ['a'] }), 'utf8')
  writeFileSync(join(home, 'dsh-progress-stats.json'), JSON.stringify({ version: 1, samples: [{ s: 2, r: 100 }] }), 'utf8')
  assert.equal(runtime.PROGRESS_FILE, join(home, 'dsh-progress', 'progress.json'))
  assert.equal(runtime.STATS_FILE, join(home, 'dsh-progress', 'stats.json'))
  assert.equal(runtime.PROGRESS_DIR, join(home, 'dsh-progress'))

  const tasks = runtime.readFileTasks(new Set())
  assert.equal(tasks.some((t) => t.task === '旧任务'), true)
  assert.equal(existsSync(runtime.PROGRESS_FILE), true)
  assert.equal(JSON.parse(readFileSync(runtime.PROGRESS_FILE, 'utf8')).task, '旧任务')

  const stats = runtime.loadStats()
  assert.equal(stats.length, 1)
  assert.equal(existsSync(runtime.STATS_FILE), true)

  runtime.recordSamples([{ s: 3, r: 200 }])
  runtime.flushStats()
  const saved = JSON.parse(readFileSync(runtime.STATS_FILE, 'utf8'))
  assert.equal(saved.samples.some((x) => x.s === 3), true)
  // legacy root files are left untouched
  assert.equal(JSON.parse(readFileSync(join(home, 'dsh-progress-stats.json'), 'utf8')).samples.length, 1)
})
