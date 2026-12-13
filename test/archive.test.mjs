/**
 * Phase 1/2 验收：归档契约 + 存储（形状 / 路径 / 校验和 / 原子序 / 保留策略 / 裁剪）。
 * 纯函数 + 临时目录，不起宿主。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  ARCHIVE_VERSION, ARCHIVE_ROUTES, ARCHIVE_KEEP_VERSIONS, ARCHIVE_KEEP_DAYS,
  isArchive, archiveDir, archiveVersionPath, computeChecksum, verifyChecksum,
  writeArchiveVersion, readIndex, readArchiveVersion, pickRestoreTarget,
  pruneArchives, truncateArchive, archiveLine, listVersionSeqs,
} from '../archive.js'

const SID = 'session-archive-test'
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-'))
const DAY = 86400000

function makeEntry(over = {}) {
  return {
    version: ARCHIVE_VERSION,
    sessionId: SID,
    seq: 0,
    revision: 1,
    at: Date.now(),
    reason: 'turn',
    task: { title: '归档测试', goal: { objective: '把会话归档做完', phase: 'active', roundsStarted: 0 } },
    board: {
      enabled: true,
      summary: { total: 2, done: 1, doing: 1, todo: 0, blocked: 0, percent: 50 },
      items: [{ id: 'p_1', title: '一', status: 'done', percent: 100, current: '', next: '', order: 0, unit: '', targetTurns: 2, closedAt: 1 }],
    },
    handoff: {
      objective: '把会话归档做完',
      doneSoFar: ['一'],
      inFlight: [{ title: '二', current: 'c', next: 'n' }],
      nextItems: ['三'],
      filesTouched: ['archive.js'],
      openUnits: [],
      lastTurn: { turn: 1, startSeq: 0, endSeq: 0, summary: '开工' },
      generatedBy: 'rules',
    },
    truncated: false,
    ...over,
  }
}

function freshDir(name) {
  const d = path.join(TMP, name)
  fs.mkdirSync(d, { recursive: true })
  return d
}

test('契约常量：版本 1、三条路由、30 版 / 7 天', () => {
  assert.equal(ARCHIVE_VERSION, 1)
  assert.deepEqual(Object.keys(ARCHIVE_ROUTES).sort(), ['latest', 'version', 'versions'])
  // 0.18.0 R4：10→30（天数优先，条数兜底）。
  assert.equal(ARCHIVE_KEEP_VERSIONS, 30)
  assert.equal(ARCHIVE_KEEP_DAYS, 7)
})

test('isArchive 宽松校验：必备骨架齐即过，新增字段不为难，坏 board 判否', () => {
  assert.equal(isArchive(makeEntry()), true)
  assert.equal(isArchive(makeEntry({ futureField: { x: 1 } })), true, '新增字段不失败')
  assert.equal(isArchive(makeEntry({ handoff: undefined })), false, '缺 handoff')
  assert.equal(isArchive(makeEntry({ board: { enabled: true, summary: { total: 1 } } })), false, 'summary 缺 percent')
  assert.equal(isArchive(makeEntry({ seq: '7' })), false, 'seq 非数字')
  assert.equal(isArchive(null), false)
})

test('archiveDir：sha256 前 16 hex；同 sid 稳定、不同 sid 不同、目录名无非法字符', () => {
  const home = path.join(TMP, 'home')
  const a = archiveDir(home, SID)
  const b = archiveDir(home, SID)
  assert.equal(a, b)
  assert.notEqual(archiveDir(home, 'session-other'), a)
  assert.equal(path.dirname(a), path.join(home, 'dsh-progress-archive'))
  const seg = path.basename(a)
  assert.match(seg, /^[0-9a-f]{16}$/)
  // 原始 sessionId 里的 ':' '..' '\\\\' 一律不进路径
  const evil = archiveDir(home, 'session:../..\\evil')
  assert.equal(path.basename(evil), path.basename(archiveDir(home, 'session:../..\\evil')))
  assert.match(path.basename(evil), /^[0-9a-f]{16}$/)
  assert.deepEqual(Array.from(new Set([seg, path.basename(evil)])).length, 2)
})

test('archiveVersionPath：6 位零填充，字典序即版本序', () => {
  const d = path.join(TMP, 'any')
  assert.ok(archiveVersionPath(d, 7).endsWith('v000007.json'))
  assert.ok(archiveVersionPath(d, 123456).endsWith('v123456.json'))
  assert.ok(archiveVersionPath(d, 7) < archiveVersionPath(d, 8))
})

test('checksum：稳定序列化（键序无关）+ 改字段即失效', () => {
  const a = makeEntry()
  const b = makeEntry()
  b.checksum = computeChecksum(b)
  assert.equal(verifyChecksum(b), true)
  // 键序打乱不影响
  const reordered = { board: b.board, handoff: b.handoff, at: b.at, revision: b.revision, seq: b.seq, sessionId: b.sessionId, version: b.version, task: b.task, truncated: false, reason: b.reason, checksum: b.checksum }
  assert.equal(verifyChecksum(reordered), true)
  b.board.summary.percent = 99
  assert.equal(verifyChecksum(b), false, '改 percent 后校验失败')
  assert.equal(verifyChecksum(makeEntry()), false, '无 checksum 视为坏版')
})

test('写入顺序：先版本文件后索引；索引写入失败时磁盘留孤儿版本但索引不脏', () => {
  const d = freshDir('atomic')
  const prev = makeEntry({ at: Date.now() - 1000 })
  const first = writeArchiveVersion(d, prev)
  assert.equal(first.seq, 1)
  assert.equal(readIndex(d).headSeq, 1)
  assert.ok(fs.existsSync(archiveVersionPath(d, 1)))
  assert.ok(fs.existsSync(path.join(d, 'v000001.md')), '人读版同时落地')

  // 让 index.json 落不下来：清掉旧索引后在该路径放同名目录 → rename 必失败
  fs.unlinkSync(path.join(d, 'index.json'))
  fs.mkdirSync(path.join(d, 'index.json'))
  assert.throws(() => writeArchiveVersion(d, makeEntry({ revision: 2 })))
  assert.ok(fs.existsSync(archiveVersionPath(d, 2)), '版本文件已先落地（孤儿可接受）')
  assert.equal(readIndex(d), null, '索引没有指向半成品')
  assert.deepEqual(listVersionSeqs(d), [1, 2])
  fs.rmdirSync(path.join(d, 'index.json'))
})

test('读回：head 可读、checksum 坏版 readArchiveVersion 仍返形状但 verify 判否', () => {
  const d = freshDir('readback')
  const w = writeArchiveVersion(d, makeEntry())
  const entry = readArchiveVersion(d, w.seq)
  assert.equal(isArchive(entry), true)
  assert.equal(verifyChecksum(entry), true)
  // 损坏文件
  const file = archiveVersionPath(d, w.seq)
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  parsed.board.summary.percent = 3
  fs.writeFileSync(file, JSON.stringify(parsed))
  assert.equal(verifyChecksum(readArchiveVersion(d, w.seq)), false)
})

test('pickRestoreTarget：head → head-1 → null', () => {
  assert.equal(pickRestoreTarget({ headSeq: 7, versions: [] }, [7]), 7)
  assert.equal(pickRestoreTarget({ headSeq: 7, versions: [] }, [6]), 6)
  assert.equal(pickRestoreTarget({ headSeq: 7, versions: [] }, [5]), null)
  assert.equal(pickRestoreTarget({ headSeq: 1, versions: [] }, [1]), 1)
  assert.equal(pickRestoreTarget({ headSeq: 1, versions: [] }, []), null)
  assert.equal(pickRestoreTarget(null, [1]), null)
  assert.equal(pickRestoreTarget({ headSeq: 7, versions: [] }, (seq) => seq === 6), 6)
})

test('prune：14 版（8 条 8 天前 + 6 条 5 天内）→ 留 head、head-1 与 5 天内版本，总数 ≤10', () => {
  const d = freshDir('prune-14')
  const now = Date.now()
  for (let i = 1; i <= 14; i += 1) {
    const at = i <= 8 ? now - 8 * DAY : now - 5 * DAY
    writeArchiveVersion(d, makeEntry({ at, revision: i }))
  }
  assert.equal(listVersionSeqs(d).length, 14)
  const result = pruneArchives(d, 10, 7, now)
  const left = listVersionSeqs(d)
  assert.ok(left.length <= 10, '总数 ≤10，实际 ' + left.length)
  assert.ok(left.includes(14), 'head 保留')
  assert.ok(left.includes(13), 'head-1 无条件保留')
  assert.ok(left.every((seq) => seq >= 9), '超过 7 天的 1..8 全部清理（只留 head/head-1 的 13/14）')
  assert.equal(left.filter((seq) => seq === 14 || seq === 13).length, 2)
  assert.deepEqual(result.removed.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8])
  const index = readIndex(d)
  assert.deepEqual(index.versions.map((v) => v.seq).sort((a, b) => a - b), left, 'index 同步裁剪')
  assert.equal(index.headSeq, 14)
})

test('prune：全部版本 >7 天 → 只剩 head 与 head-1（2 版）', () => {
  const d = freshDir('prune-old')
  const now = Date.now()
  for (let i = 1; i <= 5; i += 1) writeArchiveVersion(d, makeEntry({ at: now - 30 * DAY, revision: i }))
  pruneArchives(d, 10, 7, now)
  assert.deepEqual(listVersionSeqs(d), [4, 5])
  assert.deepEqual(readIndex(d).versions.map((v) => v.seq), [4, 5])
})

test('prune：keep=3 生效；keepDays=0 只剩 head+head-1', () => {
  const d = freshDir('prune-keep3')
  const now = Date.now()
  for (let i = 1; i <= 6; i += 1) writeArchiveVersion(d, makeEntry({ at: now - i * 1000, revision: i }))
  pruneArchives(d, 3, 7, now)
  const left = listVersionSeqs(d)
  assert.ok(left.length <= 3, 'keep=3，实际 ' + left.length)
  assert.ok(left.includes(6) && left.includes(5))

  const d2 = freshDir('prune-0days')
  for (let i = 1; i <= 5; i += 1) writeArchiveVersion(d2, makeEntry({ at: now - i * 1000, revision: i }))
  pruneArchives(d2, 10, 0, now + 1000)
  assert.deepEqual(listVersionSeqs(d2), [4, 5])
})

test('truncateArchive：40 项板 + 20 个路径 → 先砍 doneSoFar/filesTouched，标 truncated 且 ≤ 上限', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({
    id: 'p_' + i, title: '步骤 ' + i + ' ' + 'x'.repeat(60), status: i % 3 === 0 ? 'done' : 'doing',
    percent: 40, current: 'c'.repeat(80), next: 'n'.repeat(80), order: i, unit: '', targetTurns: 2, closedAt: 0,
  }))
  const entry = makeEntry({
    board: { enabled: true, summary: { total: 40, done: 14, doing: 26, todo: 0, blocked: 0, percent: 40 }, items },
    handoff: {
      objective: '大板', doneSoFar: Array.from({ length: 20 }, (_, i) => 'done ' + i + ' ' + 'y'.repeat(80)),
      inFlight: [], nextItems: Array.from({ length: 10 }, (_, i) => 'next ' + i), filesTouched: Array.from({ length: 20 }, (_, i) => '/tmp/file-' + i + '-' + 'z'.repeat(60) + '.js'),
      openUnits: [], lastTurn: { turn: 3, startSeq: 0, endSeq: 0, summary: 's' }, generatedBy: 'rules',
    },
  })
  assert.ok(Buffer.byteLength(JSON.stringify(entry)) > 8192, '原始超过 8KB（实测 ' + Buffer.byteLength(JSON.stringify(entry)) + '）')
  const small = truncateArchive(entry, 4096)
  assert.equal(small.truncated, true)
  assert.ok(Buffer.byteLength(JSON.stringify(small)) <= 4096, '裁剪后 ≤ 上限（实测 ' + Buffer.byteLength(JSON.stringify(small)) + '）')
  assert.ok(small.handoff.doneSoFar.length < entry.handoff.doneSoFar.length, '先砍 doneSoFar')
  const roomy = truncateArchive(entry, 32768)
  assert.ok(Buffer.byteLength(JSON.stringify(roomy)) <= 32768)
})

test('archiveLine：rev/百分比/年龄三段；坏形状返回空串', () => {
  const now = Date.now()
  const line = archiveLine(makeEntry({ revision: 12, at: now - 2 * 3600 * 1000 }))
  assert.match(line, /^rev 12 · 50% 1\/2 · 2h前$/)
  assert.equal(archiveLine({}), '')
})


// ── 0.18.0 R4：保留策略天数优先、条数兜底 ────────────────────────────────
test('R4 保留：7 天内 15 版一版不丢；超期只留 head 与 head-1', () => {
  const d = freshDir('keep-30')
  const now = Date.now()
  for (let i = 1; i <= 15; i += 1) writeArchiveVersion(d, makeEntry({ at: now - (15 - i) * 1000, revision: i }))
  const kept = pruneArchives(d, ARCHIVE_KEEP_VERSIONS, ARCHIVE_KEEP_DAYS, now)
  assert.ok(kept.kept.includes(1), '首版必须还在（10→30 的意义）')
  assert.equal(kept.kept.length, 15, '7 天内的版本全留')
  assert.equal(ARCHIVE_KEEP_VERSIONS, 30)

  const d2 = freshDir('keep-stale')
  for (let i = 1; i <= 5; i += 1) writeArchiveVersion(d2, makeEntry({ at: now - 8 * DAY, revision: i }))
  const stale = pruneArchives(d2, ARCHIVE_KEEP_VERSIONS, ARCHIVE_KEEP_DAYS, now)
  assert.deepEqual(stale.kept, [4, 5], '超期只留 head/head-1')
})
