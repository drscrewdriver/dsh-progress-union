/**
 * 真源：src/host/archive-wiring.ts —— 会话归档版本链、handoff 读面与失败诊断日志。
 * 落盘用例全部走 config.archiveRoot / config.diagRoot 的测试 seam，不碰真实 $DSH_HOME。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const { createArchiveWiring } = await import('../host/archive-wiring.js')
const board = await import('../host/board.js')
const archive = await import('../archive.js')

function wire({ cfg = {}, config = {}, state } = {}) {
  const states = new Map()
  if (state) states.set('s1', state)
  const persisted = []
  const wiring = createArchiveWiring({
    cfg: { archiveEnabled: true, diagLog: 'on', ...cfg },
    config,
    states,
    now: () => 1700000000000,
    persist: (sid) => { persisted.push(sid) },
    isEnabled: () => true,
    briefArgs: () => '',
    archiveTimers: new Map(),
    pendingArchiveHint: new Map(),
    archiveMemoMap: new Map(),
    archiveEventsMap: new Map(),
    resumeInjected: new Set(),
    archiveHeadCache: new Map(),
    ARCHIVE_EVENT_RING: 8,
  })
  return { wiring, states, persisted }
}

function enabledState(revision = 3) {
  const state = board.emptyState('s1')
  state.enabled = true
  state.revision = revision
  return state
}

test('archiveDirOf：archiveRoot 覆盖优先，目录按会话分桶', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-root-'))
  const { wiring } = wire({ config: { archiveRoot: root } })
  const dir = wiring.archiveDirOf('s1')
  assert.ok(dir.startsWith(root), '必须落在覆盖根下：' + dir)
  assert.ok(dir.includes(archive.ARCHIVE_ROOT_DIR))
  assert.notEqual(wiring.archiveDirOf('s2'), dir, '不同会话不同目录')
})

test('captureArchive：写入版本链 + 序号回写板 + 归档头缓存 + 落盘', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-cap-'))
  const state = enabledState(3)
  const { wiring, persisted } = wire({ config: { archiveRoot: root }, state })
  const first = wiring.captureArchive('s1', 'turn/end')
  assert.equal(first.seq, 1)
  assert.equal(state.archiveSeq, 1, '归档序号属于板状态')
  assert.equal(state.archiveError, '')
  assert.deepEqual(persisted, ['s1'])
  assert.equal(wiring.archiveViewOf('s1').seq, 1)
  assert.equal(wiring.archiveViewOf('s1').handoff !== undefined, true)
  const second = wiring.captureArchive('s1', 'turn/end')
  assert.equal(second.seq, 2, '同一会话序号递增')
  const latest = wiring.loadLatestArchive('s1')
  assert.equal(latest.archive.seq, 2)
  assert.equal(latest.degraded, false)
  assert.equal(archive.verifyChecksum(latest.archive), true, '写出的归档校验和自洽')
})

test('captureArchive：archiveEnabled=false 或板未启用时返回 null，不创建目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-off-'))
  const { wiring } = wire({ cfg: { archiveEnabled: false }, config: { archiveRoot: root }, state: enabledState() })
  assert.equal(wiring.captureArchive('s1', 'turn/end'), null)
  const idle = enabledState()
  idle.enabled = false
  const second = wire({ config: { archiveRoot: root }, state: idle })
  assert.equal(second.wiring.captureArchive('s1', 'turn/end'), null, '板没启用不归档')
})

test('renderResumeBlock：把 handoff 渲染成 <progress_resume> 块，序号/revision/reason 都在', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-archive-resume-'))
  const state = enabledState(3)
  const { wiring } = wire({ config: { archiveRoot: root }, state })
  wiring.captureArchive('s1', 'turn/end')
  const latest = wiring.loadLatestArchive('s1')
  const block = wiring.renderResumeBlock(latest, state)
  assert.ok(block.includes('<progress_resume'), '恢复块必须带标签')
  assert.ok(block.includes('seq="1"'))
  assert.ok(block.includes('revision="3"'))
  assert.ok(block.includes('reason="turn/end"'))
})

test('诊断日志：writeDiag → readDiagRecent 往返，条目带路由与错误；diagClip 截断', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-'))
  const { wiring } = wire({ config: { diagRoot: root } })
  wiring.writeDiag('ops', { phase: 'ops-chain', elapsedMs: 12, route: { provider: 'p', model: 'm' }, error: { name: 'E', message: 'boom' } })
  const recent = wiring.readDiagRecent(5)
  assert.ok(recent.dir, '开启后必须报告目录')
  assert.equal(recent.entries.length, 1)
  assert.equal(recent.entries[0].route.model, 'm')
  assert.equal(recent.entries[0].error.message, 'boom')
  const clipped = wiring.diagClip('a'.repeat(50), 10)
  assert.ok(clipped.length < 50, '超长要裁：' + clipped)
  assert.ok(clipped.includes('(+40)'), '裁掉的长度要标出来：' + clipped)
  assert.equal(wiring.diagClip('short', 10), 'short', '未超长原样返回')
  assert.equal(wiring.diagError(new Error('炸了')).message, '炸了', 'diagError 保留 message')
})
