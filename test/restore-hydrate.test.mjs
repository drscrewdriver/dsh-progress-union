/**
 * v0.6.2 验收（R1/R2）：冷启动从会话归档回灌板。
 * 全部用 archive.js 写盘 + harness 的空 seed / 老 seed 模拟「KV 丢失」「KV 落后于归档」，
 * 不起真宿主；每条都可独立复现。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

// index.js 模块求值时即读 DSH_HOME，必须先钉死再动态引入。
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-hydrate-home-'))
const { archiveDir, writeArchiveVersion, readIndex, archiveVersionPath } = await import('../archive.js')
const { SESSION, createHarness, callRoute, jsonReq, flush } = await import('./harness.mjs')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'union-hydrate-root-'))
const KEY = Buffer.from(SESSION, 'utf8').toString('base64url')
let rootSeq = 0
const root = () => path.join(TMP, 'case-' + ++rootSeq)

function mkItem(i, over = {}) {
  return {
    id: 'p_' + i, title: '任务' + i, status: 'todo', percent: 0, current: '', next: '',
    approach: '', note: '', order: i, unit: '', targetTurns: 2, closedAt: 0, startedTurn: 0, ...over,
  }
}

function makeEntry(rev, items) {
  const n = items.length
  const done = items.filter((i) => i.status === 'done').length
  return {
    version: 1, sessionId: SESSION, seq: 0, revision: rev, at: Date.now(), reason: 'turn',
    task: { title: '回灌测试', goal: { objective: '回灌目标', phase: 'active', roundsStarted: 0 } },
    board: { enabled: true, summary: { total: n, done, doing: 0, todo: n - done, blocked: 0, percent: 0 }, items },
    handoff: { objective: '回灌目标', doneSoFar: [], inFlight: [], nextItems: [], filesTouched: [], openUnits: [], lastTurn: { turn: rev, startSeq: 0, endSeq: 0, summary: '' }, generatedBy: 'rules' },
    truncated: false,
  }
}

function seedVersions(dirRoot, revs, items = [mkItem(0), mkItem(1), mkItem(2)]) {
  const d = archiveDir(dirRoot, SESSION)
  fs.rmSync(d, { recursive: true, force: true })
  const seqs = revs.map((rev) => writeArchiveVersion(d, makeEntry(rev, items.map((i) => ({ ...i })))).seq)
  return { dir: d, seqs }
}

function seedRecord(rev, items) {
  return {
    [KEY]: {
      record: {
        version: 1, sessionId: SESSION, revision: rev, userRevision: 0, agentSeenRevision: 0,
        enabled: true, createdAt: 1, updatedAt: 1, items, userChanges: [], archiveSeq: 0, archiveError: '',
      },
    },
  }
}

async function boot(config = {}) {
  const harness = createHarness({ config })
  await harness.run()
  return harness
}

function snapshot(harness) {
  return callRoute(harness, '/progress-union/snapshot', {
    method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {},
  }).then((res) => res.json())
}

const execUpdate = (harness, args) => harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })

test('KV 缺失 + 归档 rev 7（3 项）→ 快照回灌到 rev 7 / 3 项 / restoredFrom.seq 是 head', async () => {
  const r = root()
  const { seqs } = seedVersions(r, [5, 6, 7])
  const harness = await boot({ archiveRoot: r })
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 7, '版本号从归档 rev 继续，不回到 0')
  assert.equal(snap.items.length, 3)
  assert.equal(snap.items[0].title, '任务0')
  assert.equal(snap.restoredFrom.seq, seqs.at(-1))
  assert.equal(snap.restoredFrom.revision, 7)
  assert.deepEqual(Object.keys(snap.restoredFrom).sort(), ['at', 'degraded', 'items', 'reason', 'revision', 'seq'])
  assert.equal(snap.restoredFrom.items, 3)
  assert.equal(snap.restoredFrom.degraded, false)
  // 回灌必须立刻落盘：下一次重启直接从 KV 拿到接续板
  await flush()
  assert.equal(harness.records[KEY].revision, 7)
  assert.equal(harness.records[KEY].items.length, 3)
  assert.equal(harness.records[KEY].archiveSeq, seqs.at(-1))
})

test('回灌后再写一次板 → revision 8（不从 0 重开）', async () => {
  const r = root()
  seedVersions(r, [7])
  const harness = await boot({ archiveRoot: r })
  assert.equal((await snapshot(harness)).revision, 7)
  await execUpdate(harness, { changes: [{ title: '对账后的新任务', status: 'doing', current: '继续做' }] })
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 8)
  assert.equal(snap.items.length, 4)
})

test('seed rev 3（2 项）+ 归档 rev 9 → 采用归档、revision 9', async () => {
  const r = root()
  seedVersions(r, [9])
  const harness = createHarness({ config: { archiveRoot: r }, seed: seedRecord(3, [mkItem(0), mkItem(1)]) })
  await harness.run()
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 9)
  assert.equal(snap.items.length, 3)
  assert.equal(snap.restoredFrom.revision, 9)
})

test('seed rev 5（2 项）+ 归档 rev 5 → 不回灌，items 保持 seed 内容', async () => {
  const r = root()
  seedVersions(r, [5])
  const items = [mkItem(0, { title: 'seed甲' }), mkItem(1, { title: 'seed乙' })]
  const harness = createHarness({ config: { archiveRoot: r }, seed: seedRecord(5, items) })
  await harness.run()
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 5)
  assert.equal(snap.items.length, 2)
  assert.equal(snap.items[0].title, 'seed甲')
  assert.equal(snap.restoredFrom, null, 'KV 不落后时不得回灌')
})

test('archiveEnabled=false + 归档存在 → 不回灌、不写盘', async () => {
  const r = root()
  seedVersions(r, [7])
  const harness = await boot({ archiveRoot: r, archiveEnabled: false })
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 0)
  assert.equal(snap.items.length, 0)
  assert.equal(snap.restoredFrom, null)
  await flush()
  assert.equal(harness.records[KEY], undefined, '关档时不得写盘')
})

test('head 版 checksum 坏 + head-1 可读 → 回灌 head-1 且 degraded=true', async () => {
  const r = root()
  const { dir, seqs } = seedVersions(r, [11, 12])
  // 破坏 head 的 checksum：改字段但保留旧 checksum
  const headFile = archiveVersionPath(dir, seqs.at(-1))
  const head = JSON.parse(fs.readFileSync(headFile, 'utf8'))
  head.revision = 99
  fs.writeFileSync(headFile, JSON.stringify(head))
  const harness = await boot({ archiveRoot: r })
  const snap = await snapshot(harness)
  assert.equal(snap.revision, 11, 'head 坏则用 head-1 的 revision')
  assert.equal(snap.restoredFrom.seq, seqs.at(-2))
  assert.equal(snap.restoredFrom.degraded, true)
})

test('kickoff：恢复态含「已从上一版会话归档接续」且不含「当前为空」，同进程只催一次', async () => {
  const r = root()
  seedVersions(r, [7])
  const harness = await boot({ archiveRoot: r })
  const kickoff = harness.contexts.get('progress-union-kickoff')
  const first = kickoff()
  assert.match(first, /已从上一版会话归档接续/)
  assert.match(first, /不要从 0 重建计划/)
  assert.doesNotMatch(first, /当前为空/)
  assert.equal(kickoff(), '', '同进程不重复催办')
})

test('captureArchive 之后 KV 的 archiveSeq === index.headSeq', async () => {
  const r = root()
  const harness = createHarness({ config: { archiveRoot: r }, seed: seedRecord(2, [mkItem(0)]) })
  await harness.run()
  harness.emit('turn/end', {})
  await flush()
  const index = readIndex(archiveDir(r, SESSION))
  assert.ok(index && index.headSeq >= 1, '归档已写入')
  await flush()
  assert.equal(harness.records[KEY].archiveSeq, index.headSeq, 'archiveSeq 必须落盘（0.6.1 只写内存）')
})

test('老记录无 restoredFrom 字段：归一不报错，快照回 null', async () => {
  const harness = createHarness({ seed: seedRecord(2, [mkItem(0)]) })
  await harness.run()
  const snap = await snapshot(harness)
  assert.equal(snap.restoredFrom, null)
  assert.equal(snap.revision, 2)
})
