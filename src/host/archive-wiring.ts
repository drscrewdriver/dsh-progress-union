/**
 * 会话归档写入面 + 诊断日志接线（0.26.0 Phase 14 从 src/index.ts 的 C2 / C1b 段抽出）。
 *
 * 归档：版本链落盘（captureArchive / scheduleArchive 200ms 去抖 / loadLatestArchive
 * head→head-1 降级）、handoff 纯规则抽取、重启一次性注入（resumeContext）、保留策略
 * （pruneAllArchives）。R9 硬线：任何失败只写 state.archiveError 回显，绝不阻断板写入、
 * 绝不抛到宿主——迁移前后同一份代码。
 *
 * 诊断：createDiagLogger 的两个注入量（根目录与开关）仍在闭包里读 config / 环境变量，
 * 其余实现在 src/host/diag.ts；本文件只负责接线与解构。
 *
 * 抽法同前：归档内存容器（archiveTimers / archiveMemoMap / archiveEventsMap /
 * resumeInjected / archiveHeadCache / pendingArchiveHint）由 index.ts 持有并注入同一批
 * Map 实例（A 段与路由段共用），本模块不自建第二份。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ARCHIVE_VERSION,
  ARCHIVE_KEEP_DAYS,
  ARCHIVE_KEEP_VERSIONS,
  ARCHIVE_MAX_BYTES,
  archiveDir,
  archiveRoot,
  writeArchiveVersion,
  readIndex,
  readArchiveVersion,
  verifyChecksum,
  pickRestoreTarget,
  truncateArchive,
  pruneArchives,
} from '../archive.js'
import { GOAL_PHASES } from './goal.js'
import { summarize, type Loose } from './board.js'
import { createDiagLogger } from './diag.js'
import { isObject, text } from './util.js'
import { textOf } from './observer.js'

/** 外部量：apply() 闭包里既有的绑定。 */
export interface ArchiveWiringDeps {
  /** 生效配置。 */
  cfg: Loose
  /** apply 的原始 config（archiveRoot / diagRoot 测试 seam 从这里读）。 */
  config: Loose | undefined
  /** sessionId → 板状态。 */
  states: Map<string, any>
  /** 单调取时。 */
  now: () => number
  /** 板落盘（归档序号属于板状态的一部分）。 */
  persist: (sessionId: string) => Promise<unknown> | unknown
  /** 板是否启用。 */
  isEnabled: (sessionId: string) => boolean
  /** 工具参数一行摘要（观察者域）。 */
  briefArgs: (raw: unknown) => string
  /** 归档内存容器（由 index.ts 持有，跨段共享同一实例）。 */
  archiveTimers: Map<string, any>
  pendingArchiveHint: Map<string, any>
  archiveMemoMap: Map<string, any>
  archiveEventsMap: Map<string, any>
  resumeInjected: Set<string>
  archiveHeadCache: Map<string, any>
  ARCHIVE_EVENT_RING: number
}

/** 对外面：index.ts 解构出同名绑定，原调用点一字不改。 */
export interface ArchiveWiring {
  archiveDirOf: (sessionId: string) => string | null
  archiveMemoOf: (sessionId: string) => Loose
  archiveViewOf: (sessionId: string) => Loose | null
  captureArchive: (sessionId: string, reason: string, extra?: Loose) => Loose | null
  scheduleArchive: (sessionId: string) => void
  loadLatestArchive: (sessionId: string) => Loose
  renderResumeBlock: (loaded: Loose, state: Loose | undefined) => string
  resumeContext: (sessionId: string) => string
  pruneAllArchives: () => void
  recordArchiveEvent: (sessionId: string, type: string, data: unknown) => void
  diagClip: (value: unknown, max: number) => string
  diagError: (error: unknown) => Loose
  diagRoute: (a: Loose) => Loose
  writeDiag: (channel: string, payload: Loose) => string
  readDiagRecent: (...args: any[]) => any
}

export function createArchiveWiring(deps: ArchiveWiringDeps): ArchiveWiring {
  const {
    cfg, config, states, now, persist, isEnabled, archiveTimers, pendingArchiveHint,
    archiveMemoMap, archiveEventsMap, resumeInjected, archiveHeadCache, ARCHIVE_EVENT_RING, briefArgs,
  } = deps

// ==========================================================================
// C2. v0.6.0：会话归档（版本链 + handoff 规则抽取 + 重启注入一次）
//     写入面：turn/end（microtask 延后，避开宿主 commit 的 appending 窗口）/
//             applyChanges 成功后 200ms 去抖 revision / 退出兜底同步 dispose。
//     R9：任何失败只写 state.archiveError 回显，绝不阻断板写入、绝不抛到宿主。
// ==========================================================================


// 测试进程默认不落盘（避免污染真实 $DSH_HOME）；落盘用例显式传 config.archiveRoot。
function archiveRootOverride() {
  const raw = config && typeof config === 'object' ? config.archiveRoot : undefined
  return typeof raw === 'string' && raw.trim() ? raw.trim() : ''
}
function archiveHomeDir() {
  const override = archiveRootOverride()
  if (override) return override
  if (process.env.NODE_TEST_CONTEXT) return null
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}
function archiveDirOf(sessionId: any) {
  const home = archiveHomeDir()
  return home ? archiveDir(home, String(sessionId || '')) : null
}

// ==========================================================================
// C1b. 0.12.1：辅助/ops LLM 失败诊断日志（JSONL，按天分文件 + 4MB 轮转）
//   0.23.0：实现搬进 src/host/diag.ts，这里只注入两个闭包量——根目录与开关；
//   模块本身不读 config / process.env，测试可以脱离宿主独立驱动。
//   测试进程默认不落盘（不污染真实 $DSH_HOME）；用例显式传 config.diagRoot。
// ==========================================================================
const diag = createDiagLogger({
  getRoot() {
    const raw = config && typeof config === 'object' ? config.diagRoot : undefined
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
    if (process.env.NODE_TEST_CONTEXT) return null
    return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  },
  isEnabled: () => cfg.diagLog !== 'off',
})
const { diagClip, diagError, diagRoute, writeDiag, readDiagRecent } = diag

function archiveMemoOf(sessionId: any) {
  const sid = String(sessionId || '')
  let m = archiveMemoMap.get(sid)
  if (!m) {
    m = { turn: 0, lastSeq: 0, filesTouched: [], turnSummaries: [] }
    archiveMemoMap.set(sid, m)
  }
  return m
}

function eventsOf(sessionId: any) {
  const list = archiveEventsMap.get(String(sessionId || ''))
  return Array.isArray(list) ? list : []
}

function pushArchiveFile(sessionId: any, value: any) {
  const p = String(value || '').trim()
  if (!p || p.length > 300 || !/[\\/.]/.test(p)) return
  const m = archiveMemoOf(sessionId)
  if (m.filesTouched.includes(p)) return
  m.filesTouched.push(p)
  if (m.filesTouched.length > 40) m.filesTouched.splice(0, m.filesTouched.length - 40)
}

function collectArchiveFiles(sessionId: any, payload: any) {
  let args = payload && payload.arguments
  if (typeof args === 'string') {
    const raw = args
    try { args = JSON.parse(raw) } catch (_err) { args = null }
    if (!args) {
      // shell 命令行：只抽以盘符/斜杠开头的绝对路径，避免误伤 URL 与普通词。
      const re = /(?:^|[\s"'=])((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/)[^\s"'|;&>)]+)/g
      let match
      while ((match = re.exec(raw)) !== null) pushArchiveFile(sessionId, match[1])
      return
    }
  }
  if (!isObject(args)) return
  for (const key of ['file_path', 'path', 'filePath', 'notebook_path', 'target', 'output_path']) {
    if (typeof args[key] === 'string') pushArchiveFile(sessionId, args[key])
  }
  for (const key of ['paths', 'files']) {
    if (Array.isArray(args[key])) for (const item of args[key]) if (typeof item === 'string') pushArchiveFile(sessionId, item)
  }
}

// 事件环只收 handoff 用得上的类型（tool 调用 / assistant 输出 / turn 边界 / 用户消息），
// 其余事件不落环——避免把大 payload（工具结果）常驻内存。
function recordArchiveEvent(sessionId: any, type: any, data: any) {
  const sid = String(sessionId || '')
  if (!sid) return
  const t = String(type || '')
  const m = archiveMemoOf(sid)
  if (t === 'turn/end') m.turn += 1
  const interesting = t === 'tool/call' || t === 'tool/ptc-dispatch' || t === 'assistant/message' || t === 'turn/end' || t === 'turn/start' || t === 'user/message'
  if (!interesting) return
  let list = archiveEventsMap.get(sid)
  if (!list) {
    list = []
    archiveEventsMap.set(sid, list)
  }
  let payload = null
  if (t === 'assistant/message') {
    const msg = data && data.message ? data.message : data
    payload = { text: String(textOf(msg) || '').replace(/\s+/g, ' ').slice(0, 400) }
  } else if (t === 'tool/call' || t === 'tool/ptc-dispatch') {
    const d = data || {}
    let argsText = ''
    if (typeof d.arguments === 'string') argsText = d.arguments.slice(0, 800)
    else if (d.arguments && typeof d.arguments === 'object') {
      try { argsText = JSON.stringify(d.arguments).slice(0, 800) } catch (_err) {}
    }
    payload = { name: String(d.name || ''), arguments: argsText, isError: d.isError === true }
  } else if (t === 'user/message') {
    payload = { text: String(textOf(data) || '').replace(/\s+/g, ' ').slice(0, 400) }
  }
  list.push({ type: t, at: now(), data: payload })
  if (list.length > ARCHIVE_EVENT_RING) list.splice(0, list.length - ARCHIVE_EVENT_RING)
  if (t === 'tool/call' || t === 'tool/ptc-dispatch') collectArchiveFiles(sid, payload)
  if (t === 'assistant/message' && payload && payload.text) {
    m.turnSummaries.push(payload.text)
    if (m.turnSummaries.length > 6) m.turnSummaries.shift()
  }
}

// —— handoff：纯规则抽取（不调模型；零延迟、零失败点）——
function recentTurnEvents(sessionId: any) {
  const events = eventsOf(sessionId)
  const turns = Math.max(0, Math.trunc(Number(cfg.archiveHandoffTurns) || 0))
  if (turns <= 0 || events.length === 0) return []
  let seen = 0
  let start = 0
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type !== 'turn/end') continue
    seen += 1
    if (seen >= turns) {
      start = i
      break
    }
  }
  return events.slice(start)
}

function buildHandoff(state: any, sessionId: any) {
  const items = Array.isArray(state.items) ? state.items : []
  const m = archiveMemoOf(sessionId)
  const events = recentTurnEvents(sessionId)
  const titleOf = (item: any) => String(item.title || '').trim() || '(未命名)'
  const goalText = text(state.goal && state.goal.objective, 600)
  const objective = goalText || String(state.taskTitle || '').trim() || (items[0] ? titleOf(items[0]) : '') || '未命名任务'
  const done = items
    .filter((item: any) => item.status === 'done')
    .sort((a: any, b: any) => (Number(b.closedAt) || Number(b.updatedAt) || 0) - (Number(a.closedAt) || Number(a.updatedAt) || 0))
  const doneSoFar = done.slice(0, 5).map(titleOf)
  const writeLines = []
  for (const ev of events) {
    if (ev.type !== 'tool/call' && ev.type !== 'tool/ptc-dispatch') continue
    const d = ev.data || {}
    if (!/^(shell|bash|write|edit|apply_patch|run_code|str_replace_editor|create_file)$/i.test(String(d.name || ''))) continue
    const brief = briefArgs(d.arguments)
    if (brief) writeLines.push(String(d.name) + ': ' + brief)
  }
  for (const line of writeLines.slice(-3)) if (!doneSoFar.includes(line)) doneSoFar.push(line)
  const inFlight = items
    .filter((item: any) => item.status === 'doing' || item.status === 'blocked')
    .slice(0, 6)
    .map((item: any) => ({ title: titleOf(item), current: String(item.current || ''), next: String(item.next || '') }))
  const nextItems = items.filter((item: any) => item.status === 'todo').slice(0, 3).map(titleOf)
  const filesTouched = m.filesTouched.slice(-12)
  const openUnits = items
    .filter((item: any) => item.status !== 'done')
    .map((item: any) => ({
      id: String(item.id || ''),
      title: titleOf(item),
      unit: String(item.unit || ''),
      overTurns: Math.max(0, (Number(m.turn) || 0) - (Math.trunc(Number(item.startedTurn) || 0))),
      targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
    }))
    .filter((unit: any) => unit.overTurns > unit.targetTurns)
    .map((unit: any) => ({ id: unit.id, title: unit.title, unit: unit.unit, overTurns: unit.overTurns }))
    .slice(0, 5)
  let lastText = ''
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type !== 'assistant/message') continue
    const t = events[i].data && events[i].data.text
    if (t) { lastText = String(t); break }
  }
  const lastTurn = {
    turn: Number(m.turn) || 0,
    startSeq: 0,
    endSeq: 0,
    summary: lastText ? lastText.slice(0, 200) : (m.turnSummaries.length ? String(m.turnSummaries[m.turnSummaries.length - 1]).slice(0, 200) : ''),
  }
  const boardOnly = events.length === 0
  return {
    objective,
    doneSoFar,
    inFlight,
    nextItems,
    filesTouched,
    openUnits,
    lastTurn,
    generatedBy: boardOnly ? 'rules-board-only' : 'rules',
  }
}

function buildArchiveEntry(sessionId: any, state: any, reason: any, extra: any) {
  const items = state.items.slice().sort((a: any, b: any) => a.order - b.order)
  const handoff: any = buildHandoff(state, sessionId)
  // 0.12.0 R4：收段归档把段摘要与段序写进 handoff（CCI forward view 直接可读）。
  const add = isObject(extra) ? extra : {}
  if (typeof add.segmentSummary === 'string' && add.segmentSummary.trim()) {
    handoff.segmentSummary = add.segmentSummary.trim().slice(0, 800)
  }
  handoff.segment = {
    index: Math.trunc(Number((state.goal && state.goal.roundsStarted) || 0)),
    ops: Math.trunc(Number(add.ops) || 0),
    objective: String((state.goal && state.goal.objective) || '').slice(0, 300),
    at: now(),
  }
  const goal = isObject(state.goal) ? state.goal : {}
  const entry = {
    version: ARCHIVE_VERSION,
    sessionId: String(sessionId),
    seq: 0, // 由 writeArchiveVersion 分配（索引 head + 1，撞号顺延）
    revision: Math.trunc(Number(state.revision) || 0),
    at: now(),
    reason: String(reason || 'turn'),
    task: {
      title: String(handoff.objective || '未命名任务').slice(0, 120),
      goal: {
        objective: String(goal.objective || ''),
        phase: GOAL_PHASES.has(goal.phase) ? goal.phase : 'idle',
        roundsStarted: Math.trunc(Number(goal.roundsStarted) || 0),
      },
    },
    board: {
      enabled: state.enabled === true,
      summary: summarize(items),
      items: items.map((item: any) => ({
        id: String(item.id || ''),
        title: String(item.title || ''),
        status: String(item.status || 'todo'),
        percent: Math.trunc(Number(item.percent) || 0),
        current: String(item.current || ''),
        next: String(item.next || ''),
        order: Math.trunc(Number(item.order) || 0),
        unit: String(item.unit || ''),
        targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
        closedAt: Math.trunc(Number(item.closedAt) || 0),
      })),
    },
    handoff,
    truncated: false,
  }
  const maxBytes = Math.trunc(Number(cfg.archiveMaxBytes) || 0) || ARCHIVE_MAX_BYTES
  return truncateArchive(entry, maxBytes)
}

/** 归档一版。失败只写 state.archiveError 回显（R9：绝不阻断板、绝不抛到宿主）。 */
function captureArchive(sessionId: any, reason: any, extra?: any) {
  if (cfg.archiveEnabled === false) return null
  const sid = String(sessionId || '')
  if (!sid) return null
  try {
    const state = states.get(sid)
    if (!state || state.enabled !== true) return null
    const dir = archiveDirOf(sid)
    if (!dir) return null
    const entry: any = buildArchiveEntry(sid, state, reason, extra)
    // 0.18.0 R4：批次在归档里留可回放的撤销摘要——事后能对上「这一版是哪次整理/误删写出来的」。
    // 只追加字段（batchId/origin/前 20 条变更的 kind+itemId+title），版本握手 ARCHIVE_VERSION 不变。
    if (isObject(extra) && extra.batchId) {
      const log = Array.isArray(state.undoLog) ? state.undoLog : []
      const batch = log.find((entry: any) => isObject(entry) && String(entry.batchId || '') === String(extra.batchId))
      entry.undo = {
        batchId: String(extra.batchId).slice(0, 60),
        origin: String((batch && batch.origin) || 'tidy').slice(0, 12),
        changes: (batch && Array.isArray(batch.records) ? batch.records : []).slice(0, 20).map((record: any) => ({
          kind: String(record.kind || ''),
          itemId: String(record.itemId || ''),
          title: String(record.title || '').slice(0, 80),
        })),
      }
      if (entry.undo.origin === 'tidy') entry.tidy = { batchId: entry.undo.batchId, origin: 'tidy' }
    }
    const result = writeArchiveVersion(dir, entry)
    state.archiveSeq = result.seq
    state.archiveError = ''
    // v0.6.2：归档序号属于板状态的一部分；不落盘重启后就会和 index.headSeq 对不上。
    void persist(sid)
    archiveMemoOf(sid).lastSeq = result.seq
    archiveHeadCache.set(sid, { seq: result.seq, revision: entry.revision, at: entry.at, reason: entry.reason, handoff: entry.handoff, degraded: false })
    return result
  } catch (error) {
    try {
      const state = states.get(sid)
      if (state) state.archiveError = '归档失败：' + (error instanceof Error ? error.message : String(error))
    } catch (_err) {}
    return null
  }
}

/** revision 去抖（200ms，照 scheduleTodoMirror 形状）：同 revision 已归档则跳过。 */
function scheduleArchive(sessionId: any) {
  if (cfg.archiveEnabled === false) return
  const sid = String(sessionId || '')
  const state = states.get(sid)
  if (!state || state.enabled !== true) return
  const prev = archiveTimers.get(sid)
  if (prev) clearTimeout(prev)
  const timer = setTimeout(() => {
    archiveTimers.delete(sid)
    try {
      const cur = states.get(sid)
      if (!cur || cur.enabled !== true) return
      const head = archiveHeadCache.get(sid)
      if (head && Number(head.revision) === Number(cur.revision)) return
      const hint = pendingArchiveHint.get(sid) || null
      pendingArchiveHint.delete(sid)
      captureArchive(sid, hint && hint.reason ? hint.reason : 'revision', hint && hint.batchId ? { batchId: hint.batchId, origin: 'tidy' } : undefined)
    } catch (_err) {}
  }, 200)
  if (typeof timer?.unref === 'function') timer.unref()
  archiveTimers.set(sid, timer)
}

/** 恢复链：head → head-1 → null；checksum 坏版自动降级，绝不把「读不到」当「从零」。 */
function loadLatestArchive(sessionId: any) {
  const sid = String(sessionId || '')
  if (!sid) return { archive: null, degraded: false, reason: 'no-session' }
  const dir = archiveDirOf(sid)
  if (!dir) return { archive: null, degraded: false, reason: 'disabled' }
  const index = readIndex(dir)
  if (!index) return { archive: null, degraded: false, reason: 'missing' }
  const present = (seq: any) => {
    const entry = readArchiveVersion(dir, seq)
    return Boolean(entry && verifyChecksum(entry))
  }
  const target = pickRestoreTarget(index, present)
  if (!target) return { archive: null, degraded: true, reason: 'unreadable' }
  const archive = readArchiveVersion(dir, target)
  if (!archive) return { archive: null, degraded: true, reason: 'unreadable' }
  const headSeq = Math.trunc(Number(index.headSeq) || 0)
  return { archive, degraded: target !== headSeq, reason: target === headSeq ? 'head' : 'fallback', seq: target }
}

function archiveViewOf(sessionId: any) {
  const sid = String(sessionId || '')
  if (!sid) return null
  if (archiveHeadCache.has(sid)) return archiveHeadCache.get(sid)
  const loaded = loadLatestArchive(sid)
  if (!loaded.archive) {
    archiveHeadCache.set(sid, null)
    return null
  }
  const view = {
    seq: loaded.archive.seq,
    revision: loaded.archive.revision,
    at: loaded.archive.at,
    reason: loaded.archive.reason,
    handoff: loaded.archive.handoff,
    degraded: loaded.degraded === true,
  }
  archiveHeadCache.set(sid, view)
  return view
}

/** <progress_resume> 注入块（模型侧一次性；/progress-resume 命令复用同一渲染）。 */
function renderResumeBlock(loaded: any, state: any) {
  const archive = loaded && loaded.archive
  if (!archive) return ''
  const h = isObject(archive.handoff) ? archive.handoff : {}
  const s = isObject(archive.board && archive.board.summary) ? archive.board.summary : {}
  const lines = []
  lines.push('<progress_resume seq="' + String(archive.seq) + '" revision="' + String(archive.revision) + '" reason="' + String(archive.reason || '') + '" at="' + new Date(Number(archive.at) || Date.now()).toISOString() + '">')
  if (loaded.degraded === true) lines.push('注意：以下来自上一版归档（head 版损坏或缺失），可能落后于最新板；先按当前板对账再动手。')
  lines.push('任务目标：' + String(h.objective || '(未记录)'))
  lines.push('板：' + (Number(s.percent) || 0) + '% ' + (Number(s.done) || 0) + '/' + (Number(s.total) || 0) + '（doing ' + (Number(s.doing) || 0) + '，todo ' + (Number(s.todo) || 0) + '，blocked ' + (Number(s.blocked) || 0) + '）')
  const flight = Array.isArray(h.inFlight) ? h.inFlight : []
  if (flight.length) {
    lines.push('正在做：' + flight.slice(0, 3).map((f: any) => String(f.title || '') + (f.current ? ' — current: ' + String(f.current) : '') + (f.next ? ' / next: ' + String(f.next) : '')).join('；'))
  }
  if (Array.isArray(h.nextItems) && h.nextItems.length) lines.push('接下来：' + h.nextItems.slice(0, 3).join('；'))
  if (Array.isArray(h.doneSoFar) && h.doneSoFar.length) lines.push('已确认/已完成：' + h.doneSoFar.slice(0, 5).join('；'))
  if (Array.isArray(h.filesTouched) && h.filesTouched.length) lines.push('涉及文件：' + h.filesTouched.slice(0, 8).join('、'))
  if (Array.isArray(h.openUnits) && h.openUnits.length) lines.push('未闭合单元：' + h.openUnits.slice(0, 5).map((u: any) => String(u.title || '') + '（' + (Number(u.overTurns) || 0) + ' turn 未闭合）').join('；'))
  const restored = isObject(state && state.restoredFrom) ? state.restoredFrom : null
  if (restored) lines.push('板已按本归档回灌（rev ' + String(restored.revision) + ' · ' + String(restored.items || 0) + ' 项），直接沿用，勿从 0 重建。')
  lines.push('恢复说明：以上来自会话归档（非从零重建）；需要完整原文时用 /progress-resume <seq>。')
  lines.push('</progress_resume>')
  return lines.join('\n')
}

/** 一次性注入：本进程每会话只注入一次（首个模型请求；无归档则静默）。 */
function resumeContext(sessionId: any) {
  if (cfg.archiveInjectOnResume === false) return ''
  const sid = String(sessionId || '')
  if (!sid || resumeInjected.has(sid)) return ''
  // 0.9.2：没管理不注入——板当前未启用的会话即便留有历史归档，也不往会话里塞恢复块
  //（不先标记 resumeInjected：用户一旦重新开板，本进程首个请求仍可注入）。归档回灌本身照旧。
  if (!isEnabled(sid)) return ''
  resumeInjected.add(sid)
  try {
    return renderResumeBlock(loadLatestArchive(sid), states.get(sid))
  } catch (_err) {
    return ''
  }
}

/** 保留策略：扫归档根下每个会话目录（含已闲置会话），head/head-1 永不删。 */
function pruneAllArchives() {
  const home = archiveHomeDir()
  if (!home) return
  let names: any[]
  try {
    names = fs.readdirSync(archiveRoot(home), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch (_err) {
    return
  }
  const keep = Math.trunc(Number(cfg.archiveKeepVersions) || 0) || ARCHIVE_KEEP_VERSIONS
  const daysValue = Number(cfg.archiveKeepDays)
  const days = Number.isFinite(daysValue) ? daysValue : ARCHIVE_KEEP_DAYS
  for (const name of names) {
    try { pruneArchives(path.join(archiveRoot(home), name), keep, days, now()) } catch (_err) {}
  }
}

  return {
    archiveDirOf,
    archiveMemoOf,
    archiveViewOf,
    captureArchive,
    scheduleArchive,
    loadLatestArchive,
    renderResumeBlock,
    resumeContext,
    pruneAllArchives,
    recordArchiveEvent,
    diagClip,
    diagError,
    diagRoute,
    writeDiag,
    readDiagRecent,
  }
}
