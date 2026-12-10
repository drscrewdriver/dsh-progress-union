/**
 * Phase 2/4 验收：采集钩子（turn / revision 去抖 / dispose 兜底）+ 一次性注入 + 命令 + 失败不阻断。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ARCHIVE_VERSION, archiveDir, archiveVersionPath, writeArchiveVersion, readIndex, readArchiveVersion, isArchive, verifyChecksum } from '../archive.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'union-inject-'))
const { SESSION, createHarness, jsonReq, callRoute, flush } = await import('./harness.mjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function boot(config = {}) {
  const harness = createHarness({ config: { archiveRoot: TMP, ...config } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function execUpdate(harness, args) {
  const tool = harness.toolMap.get('progress_update')
  return tool.definition.execute(args, { agent: harness.agent })
}

function dirOf(root) {
  return archiveDir(root, SESSION)
}

test('turn/end：microtask 后落一版 reason=turn（index + md + checksum 全对）', async () => {
  const root = path.join(TMP, 'turn')
  const harness = await boot({ archiveRoot: root })
  await execUpdate(harness, { changes: [{ title: '步骤一', status: 'doing', current: '做', next: '继续' }, { title: '步骤二' }] })
  harness.emit('turn/end', {})
  await flush()
  const dir = dirOf(root)
  const index = readIndex(dir)
  assert.ok(index, 'index.json 已落地')
  assert.equal(index.headSeq, 1)
  assert.equal(index.sessionId, SESSION)
  const entry = readArchiveVersion(dir, 1)
  assert.equal(isArchive(entry), true)
  assert.equal(verifyChecksum(entry), true)
  assert.equal(entry.reason, 'turn')
  assert.equal(entry.version, ARCHIVE_VERSION)
  assert.equal(entry.board.summary.total, 2)
  assert.equal(entry.board.items.length, 2)
  assert.deepEqual(Object.keys(entry.handoff).sort(), ['doneSoFar', 'filesTouched', 'generatedBy', 'inFlight', 'lastTurn', 'nextItems', 'objective', 'openUnits', 'segment'])
  assert.equal(entry.handoff.generatedBy, 'rules', '有 turn 事件时走规则抽取')
  assert.equal(typeof entry.handoff.segment.index, 'number', '0.12.0 R4：段序随归档落地')
  assert.equal(typeof entry.handoff.segment.ops, 'number')
  assert.ok(fs.existsSync(path.join(dir, 'v000001.md')), '人读版存在')
  // 同 revision 的 revision 去抖版本被跳过：等过 200ms 仍只有 1 版
  await sleep(260)
  assert.equal(readIndex(dir).versions.length, 1)
})

test('revision 去抖：连续 3 次 progress_update 只产出 1 版且 revision 为最后一次', async () => {
  const root = path.join(TMP, 'debounce')
  const harness = await boot({ archiveRoot: root })
  await execUpdate(harness, { changes: [{ title: '甲' }] })
  await execUpdate(harness, { changes: [{ title: '乙' }] })
  await execUpdate(harness, { changes: [{ title: '丙', status: 'doing' }] })
  await sleep(320)
  const dir = dirOf(root)
  const index = readIndex(dir)
  assert.ok(index, '去抖后落盘')
  assert.equal(index.versions.length, 1, '3 次改板合并成 1 版')
  const entry = readArchiveVersion(dir, index.headSeq)
  assert.equal(entry.reason, 'revision')
  assert.equal(entry.revision, 3)
})

test('重启注入一次：首请求含 <progress_resume>（objective/正在做/涉及文件），第二请求为空', async () => {
  const root = path.join(TMP, 'resume-once')
  const first = await boot({ archiveRoot: root })
  await execUpdate(first, {
    changes: [
      { title: '实现归档', status: 'doing', current: '写 archive.js', next: '接钩子' },
      { title: '补测试' },
    ],
  })
  first.emit('tool/call', { name: 'write', arguments: JSON.stringify({ file_path: 'E:/repo/archive.js' }) })
  first.emit('turn/end', {})
  await flush()

  // 模拟重启：新插件实例、同一归档目录
  const second = await boot({ archiveRoot: root })
  const text = second.contexts.get('progress-union-resume')
  assert.equal(typeof text, 'function')
  const block = text()
  assert.match(block, /<progress_resume seq="1" revision="1" reason="turn"/)
  assert.match(block, /任务目标：实现归档|任务目标：.*实现归档/)
  assert.match(block, /正在做：实现归档 — current: 写 archive\.js/)
  assert.match(block, /涉及文件：E:\/repo\/archive\.js/)
  assert.equal(first.contexts.get('progress-union-resume') && true, true)
  assert.equal(text(), '', '第二请求不再注入')
  assert.equal(text(), '', '后续请求同样为空')
})

test('degraded：head 坏 → 注入上一版并显式标注「可能落后」', async () => {
  const root = path.join(TMP, 'degraded')
  const first = await boot({ archiveRoot: root })
  await execUpdate(first, { changes: [{ title: '任务A', status: 'doing' }] })
  first.emit('turn/end', {})
  await flush()
  first.emit('turn/end', {})
  await flush()
  const dir = dirOf(root)
  const index = readIndex(dir)
  assert.equal(index.headSeq, 2)
  const headFile = archiveVersionPath(dir, 2)
  const parsed = JSON.parse(fs.readFileSync(headFile, 'utf8'))
  parsed.revision = 999
  fs.writeFileSync(headFile, JSON.stringify(parsed))

  const second = await boot({ archiveRoot: root })
  const block = second.contexts.get('progress-union-resume')()
  assert.match(block, /上一版归档/)
  assert.match(block, /seq="1"/)
})

test('/progress-resume：打印最新/指定 seq 的 handoff，纯文本不写板', async () => {
  const root = path.join(TMP, 'command')
  const harness = await boot({ archiveRoot: root })
  await execUpdate(harness, { changes: [{ title: '命令行任务', status: 'doing', current: '跑' }] })
  harness.emit('turn/end', {})
  await flush()
  const cmd = harness.commandMap.get('progress-resume')
  assert.ok(cmd)
  const out = cmd.handler({ agent: harness.agent, rawInput: '' })
  assert.equal(out.kind, 'success')
  assert.match(out.text, /seq="1"/)
  assert.match(out.text, /任务目标：命令行任务/)
  const bySeq = cmd.handler({ agent: harness.agent, rawInput: '1' })
  assert.equal(bySeq.kind, 'success')
  const missing = cmd.handler({ agent: harness.agent, rawInput: '9' })
  assert.equal(missing.kind, 'error')
  const board = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })).json()
  assert.equal(board.revision, 1, '命令不写板')
})

test('归档失败不阻断板：坏目录下板照常前进，archive.error 可见', async () => {
  const blocker = path.join(TMP, 'blocker-file')
  fs.writeFileSync(blocker, 'not a dir')
  const harness = await boot({ archiveRoot: path.join(blocker, 'roots') })
  const added = await execUpdate(harness, { changes: [{ title: '仍要写板' }] })
  assert.equal(added.revision, 1)
  harness.emit('turn/end', {})
  await flush()
  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })).json()
  assert.equal(snap.revision, 1)
  assert.match(String(snap.archive.error), /归档失败/)
  assert.equal(snap.archive.seq, 0)
  const next = await execUpdate(harness, { changes: [{ title: '第二项' }] })
  assert.equal(next.revision, 2, '板 revision 照常前进')
})

test('session/disposed：同步落一版 reason=dispose', async () => {
  const root = path.join(TMP, 'dispose')
  const harness = await boot({ archiveRoot: root })
  await execUpdate(harness, { changes: [{ title: '退出前任务', status: 'doing' }] })
  for (const listener of harness.listeners.filter((l) => l.type === 'session/disposed')) listener.handler({ id: SESSION })
  const index = readIndex(dirOf(root))
  assert.ok(index)
  const entry = readArchiveVersion(dirOf(root), index.headSeq)
  assert.equal(entry.reason, 'dispose')
  assert.equal(entry.revision, 1)
  assert.equal(entry.handoff.generatedBy, 'rules-board-only')
})

test('大板裁剪：40 项板 + 小上限 → 单版 ≤ 上限且 truncated=true', async () => {
  const root = path.join(TMP, 'big')
  const harness = await boot({ archiveRoot: root, archiveMaxBytes: 4096 })
  const changes = Array.from({ length: 40 }, (_, i) => ({ title: '任务 ' + i + ' ' + 'x'.repeat(40), status: i % 3 === 0 ? 'done' : 'todo', current: 'c'.repeat(60) }))
  await execUpdate(harness, { changes })
  for (let i = 0; i < 20; i += 1) harness.emit('tool/call', { name: 'write', arguments: JSON.stringify({ file_path: '/tmp/very-long-directory-name/file-' + i + '-' + 'y'.repeat(80) + '.js' }) })
  harness.emit('turn/end', {})
  await flush()
  const dir = dirOf(root)
  const entry = readArchiveVersion(dir, readIndex(dir).headSeq)
  assert.equal(entry.truncated, true)
  const bytes = Buffer.byteLength(JSON.stringify(entry))
  assert.ok(bytes <= 4096, '裁剪后 ' + bytes + ' ≤ 4096')
  assert.equal(verifyChecksum(entry), true, '裁剪后 checksum 仍与内容一致')
})
test('prune 定时器接线：sweep 一拍后旧版本被清理（head/head-1 不动）', async () => {
  const root = path.join(TMP, 'sweep')
  const dir = dirOf(root)
  const now = Date.now()
  for (let i = 1; i <= 12; i += 1) {
    writeArchiveVersion(dir, {
      version: 1, sessionId: SESSION, seq: 0, revision: i, at: now - 30 * 86400000 + i * 1000, reason: 'turn',
      task: { title: 'sweep', goal: { objective: 'sweep', phase: 'active', roundsStarted: 0 } },
      board: { enabled: true, summary: { total: 1, done: 1, doing: 0, todo: 0, blocked: 0, percent: 100 }, items: [] },
      handoff: { objective: 'sweep', doneSoFar: [], inFlight: [], nextItems: [], filesTouched: [], openUnits: [], lastTurn: { turn: 1, startSeq: 0, endSeq: 0, summary: '' }, generatedBy: 'rules' },
      truncated: false,
    })
  }
  assert.equal(readIndex(dir).versions.length, 12)
  await boot({ archiveRoot: root, archivePruneMs: 0 })
  await sleep(4300) // SWEEP_MS=4000：等一拍定时器
  const left = readIndex(dir).versions.map((v) => v.seq).sort((a, b) => a - b)
  assert.deepEqual(left, [11, 12], '全部超过 7 天：只留 head 与 head-1')
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /^v\d{6}\.json$/.test(n)).sort(), ['v000011.json', 'v000012.json'])
})
test('老数据零迁移：无 archive/unit/closedAt 字段的旧记录补齐默认值并落进归档', async () => {
  const root = path.join(TMP, 'migrate')
  const key = Buffer.from(SESSION, 'utf8').toString('base64url')
  const oldItem = { id: 'p_old', title: '老任务', status: 'done', percent: 100, current: '', next: '', approach: '', note: '', group: '', order: 0, updatedAt: 1, updatedBy: 'user' }
  const harness = createHarness({
    config: { archiveRoot: root },
    seed: {
      [key]: {
        record: {
          version: 1, sessionId: SESSION, revision: 2, userRevision: 0, agentSeenRevision: 0,
          enabled: true, createdAt: 1, updatedAt: 1, items: [oldItem], userChanges: [],
        },
      },
    },
  })
  await harness.run()
  harness.emit('turn/end', {})
  await flush()
  const dir = dirOf(root)
  const entry = readArchiveVersion(dir, readIndex(dir).headSeq)
  const item = entry.board.items[0]
  assert.equal(item.id, 'p_old')
  assert.equal(item.unit, '')
  assert.equal(item.targetTurns, 2)
  assert.equal(item.closedAt, 0)
  assert.equal(item.status, 'done')
  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })).json()
  assert.equal(snap.revision, 2, '板本身不被迁移改写')
})