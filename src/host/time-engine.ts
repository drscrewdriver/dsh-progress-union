/**
 * 时间引擎 + 会话事件接线（0.26.0 Phase 14 从 src/index.ts 的 C 段抽出）。
 *
 * widget fork 的派生态（taskMap 条目：步数/耗时/ETA 先验与本机学习）与全部会话事件
 * 订阅（agent/created、inbox 三态、session/disposed、session/event 的全部分支、
 * agent/status、4s sweep 兜底）。板状态仍是唯一真相源，派生态只做时间面投影。
 *
 * 抽出形态与 board-flow / archive-wiring 一致：外部量逐个注入。**live 派生态对象
 * 由 index.ts 持有**（路由 /status 要读同一实例），本模块只改它的属性；taskMap /
 * userTextMap / lastPromptBySession / disposers 同样共享同一实例。
 * 事件分支顺序、microtask 延后、unref 语义逐字保留——迁移前后同一份代码。
 */

import path from 'node:path'
import { summarize, type Loose } from './board.js'
import {
  SWEEP_MS,
  PREEMPT_SOURCE_KINDS,
  readFileTasks,
  recordSamples,
  flushStats,
  learnedFor,
  priorFor,
  guessStages,
  summarizeTitle,
  summarizeSubTitle,
} from './runtime-pure.js'
import { textOf } from './observer.js'
import { sessionCwd } from './plan-parse.js'
import { GOAL_SOURCE_KIND } from './goal.js'
import { todoMirrorOf, hashTodos } from './todo.js'
import {
  connectApiBlockReason,
  extractAttemptFailure,
  isConnectApiAnomaly,
  isConnectProvider,
  normalizeProvider,
} from './connect-api.js'
import type { Supervisor } from '../supervisor.js'

/** sessionId → 时间引擎派生态（与 index.ts 共享同一 Map 实例）。 */
export interface TimeEngineDeps {
  /** 宿主 ctx（事件订阅）。 */
  ctx: Loose
  /** 生效配置。 */
  cfg: Loose
  /** 单调取时。 */
  now: () => number
  /** sessionId → 板状态。 */
  states: Map<string, any>
  /** sessionId → 时间引擎派生态（index.ts 持有）。 */
  taskMap: Map<string, any>
  /** sessionId → 最近用户文本（turn/start 命名用）。 */
  userTextMap: Map<string, string>
  /** sessionId → 最近一条用户原话（plan 打分）。 */
  lastPromptBySession: Map<string, string>
  /** 全局 live 派生态（路由 /status 读同一对象）。 */
  live: Loose
  /** 事件监听 disposer 栈（index.ts 持有）。 */
  disposers: Array<() => void>
  /** 存量 agent 列表。 */
  agents: Loose | undefined
  /** 板状态入口。 */
  ensureState: (sessionId: string) => Loose
  isEnabled: (sessionId: string) => boolean
  /** 观察者域。 */
  obsOf: (sid: string) => Loose
  maybeSuggestGoal: (sid: string, o: Loose) => void
  maybeAskAssistant: (sid: string, at: number) => Promise<void>
  maybeAutoSync: (sid: string, at: number) => void
  recordTool: (sid: string, data: Loose) => void
  recordToolResult: (sid: string, data: Loose) => void
  recordOutput: (sid: string, data: Loose) => void
  /** todo 镜像。 */
  maybeReconcileTodo: (sid: string, todos: Loose[], hash: string) => Promise<void>
  /** 归档面。 */
  recordArchiveEvent: (sessionId: string, type: string, data: unknown) => void
  captureArchive: (sessionId: string, reason: string) => Loose | null
  pruneAllArchives: () => void
  archiveTimers: Map<string, any>
  /** plan 域。 */
  noteCwd: (sid: string, session: Loose) => void
  /** 板域。 */
  reconcileCallsThisTurn: Map<string, number>
  /** goal 域。 */
  blockGoal: (sessionId: string, reason: string) => Loose | undefined
  driveStateFor: (agent: Loose) => Loose
  driveStatePeekOf: (agent: Loose) => Loose | undefined
  goalPreemptMode: () => string
  requestGoalDrive: (agent: Loose) => Promise<void> | undefined
  retryGoalDrive: (sessionId: string, reason: string, delayMs?: number, opts?: Loose) => Loose | undefined
  sameGoalSource: (message: Loose | null | undefined, attempt: Loose | null | undefined) => boolean
  saveGoal: (sessionId: string) => Promise<Loose>
  /** agent 钩子（B4 段）。 */
  installAgentHook: (agent: Loose) => void
  /** 0.26.56: optional read-only hard supervisor (absent = all hooks no-op, old behaviour). */
  supervisor?: Supervisor
}

/** 对外面：index.ts 解构出同名绑定。 */
export interface TimeEngine {
  activeCount: () => number
  buildTask: () => Loose | null
  listActiveTasks: () => Loose[]
  computeEta: (t: Loose, boardItems: Loose[] | null, atMs: number, smoothing: boolean) => Loose
  staleOf: (sessionId: string, atMs: number) => number
  sweepTimer: any
}

export function createTimeEngine(deps: TimeEngineDeps): TimeEngine {
  const {
    ctx, cfg, now, states, taskMap, userTextMap, lastPromptBySession, live, disposers,
    agents, ensureState, isEnabled, obsOf, maybeSuggestGoal, maybeAskAssistant,
    maybeAutoSync, recordTool, recordToolResult, recordOutput, maybeReconcileTodo,
    recordArchiveEvent, captureArchive, pruneAllArchives, archiveTimers,
    noteCwd, reconcileCallsThisTurn, blockGoal, driveStateFor, driveStatePeekOf,
    goalPreemptMode, requestGoalDrive, retryGoalDrive, sameGoalSource, saveGoal,
    installAgentHook,
    supervisor,
  } = deps

  const sup = (fn: (target: Supervisor) => void): void => {
    if (supervisor === undefined) return
    try { fn(supervisor) } catch (_err) { /* supervisor failure never breaks event handling */ }
  }

  // 本模块私有的完成列表（原 index.ts 的 let doneList）。
  let doneList: any[] = []

// connect（trae / workbuddy）API 异常：会话当前 provider 与回合级失败记录（本模块私有）。
// 口径见 src/host/connect-api.ts；两表都在 turn/end 与销毁事件里清理。
const providerBySession = new Map<string, string>()
const connectFailureBySession = new Map<string, { turn?: number; provider: string; code: string }>()

// ==========================================================================
// C. 时间引擎（widget fork；派生态与 board states 按 sessionId 并联）
// ==========================================================================

// 子智能体识别：delegationDepth>0 即子会话；parentSession 存在才采用，拿不到不硬猜。
// 注意：这些字段在现行宿主上位于 session **顶层**（实测见 findings.md §4 t01），
// header 只是兼容兜底——旧代码只读 header，导致 isSub/parentId 一直没生效。
function markLineage(task: any, session: any) {
  try {
    if (!session || !task) return
    const hd = session.header && typeof session.header === 'object' ? session.header : {}
    const depth = typeof session.delegationDepth === 'number' ? session.delegationDepth : hd.delegationDepth
    if (typeof depth === 'number' && depth > 0) task.isSub = true
    const parent = session.parentSession || hd.parentSession
    if (task.isSub && parent) task.parentId = String(parent)
  } catch (_err) {}
}

function subTitleOf(task: any, text: any) {
  if (task && task.subLabel) return task.subLabel
  return summarizeSubTitle(text)
}

function taskOf(sid: any) {
  let t = taskMap.get(sid)
  if (!t) {
    t = {
      active: false, open: false, title: '', project: '', startedAt: 0, steps: 0,
      lastActivityAt: 0, sid, isSub: false, parentId: '', subLabel: '', subTitled: false,
      _stepTimes: [], todoDone: 0, todoTotal: 0, etaSmooth: 0,
    }
    taskMap.set(sid, t)
    enforceCapacity(sid)
  }
  return t
}

function endTask(sid: any) {
  const t = taskMap.get(sid)
  if (!t || !t.active) return
  t.active = false
  try { delete t.supervisor } catch (_err) {}
  const ended = now()
  // 学一条真实样本：某 step 发生时刻离任务结束还有多久（本机自校正 ETA 的原料）。
  try {
    if (Array.isArray(t._stepTimes) && t._stepTimes.length) {
      const rows: any[] = []
      t._stepTimes.forEach((at: any, i: any) => {
        const remainSec = (ended - at) / 1000
        if (remainSec > 0 && remainSec < 7200) rows.push({ s: i + 1, r: Math.round(remainSec) })
      })
      recordSamples(rows)
      flushStats()
    }
  } catch (_err) {}
  t._stepTimes = []
  doneList.push({ title: t.title, project: t.project, startedAt: t.startedAt, endedAt: ended, at: ended })
  doneList = doneList.filter((d) => ended - d.at < cfg.doneKeepMs)
  enforceCapacity(sid)
}

// 淘汰"最久没有活动"的会话（不能删最早插入的，长会话会被误删）。
function enforceCapacity(skipSid: any) {
  if (taskMap.size <= cfg.maxTasks) return
  let victim = null
  let oldestAt = Infinity
  for (const [otherSid, other] of taskMap) {
    if (otherSid === skipSid) continue
    const at = Number(other.lastActivityAt) || 0
    if (at < oldestAt) {
      oldestAt = at
      victim = otherSid
    }
  }
  if (victim) taskMap.delete(victim)
}

/** connect provider 跟踪：`request/header` / `model/selection` 每次请求更新（支持中途切模型）。 */
function noteConnectProvider(sid: any, provider: any) {
  const p = normalizeProvider(provider)
  if (p) providerBySession.set(String(sid), p)
}

/** `assistant/attempt` 的 finish error → 回合级 connect 异常记录（覆盖写）。 */
function noteConnectAttempt(sid: any, data: any) {
  const key = String(sid)
  const provider = providerBySession.get(key) || ''
  if (!isConnectProvider(provider)) return
  const failure = extractAttemptFailure(data && data.stream)
  if (!failure || !isConnectApiAnomaly(provider, failure)) return
  const rec: { turn?: number; provider: string; code: string } = { provider, code: failure.code || 'UNKNOWN' }
  const turn = Number(data && data.turn)
  if (Number.isSafeInteger(turn) && turn >= 0) rec.turn = turn
  connectFailureBySession.set(key, rec)
}

/**
 * `turn/end`：只有回合**最终**因 connect 异常失败才落 blocked + 原因。
 * 失败尝试可能被上下文压缩/宿主重试恢复（回合以 completed 收尾）——那种收尾只清记录。
 */
function handleConnectTurnEnd(sid: any, data: any) {
  const key = String(sid)
  const rec = connectFailureBySession.get(key)
  const reason = data && data.reason
  const kind = reason && reason.kind
  if (kind !== 'error') {
    if (rec) connectFailureBySession.delete(key)
    return
  }
  if (!rec) return
  const turn = Number(data && data.turn)
  // turn 缺失（旧宿主）时按「最近一条」处理；有 turn 时必须同回合。
  const matches = !Number.isSafeInteger(turn) || rec.turn === undefined || rec.turn === turn
  connectFailureBySession.delete(key)
  if (!matches) return
  try {
    blockGoal(key, connectApiBlockReason(rec.provider, { code: rec.code }))
  } catch (_err) {}
  try {
    ctx.logger?.info?.(`[progress-union] connect API anomaly ${rec.provider}:${rec.code} — goal blocked on ${key}`)
  } catch (_err) {}
}

/**
 * ETA 计算（board 档优先）。纯函数按 (task, items, now) 求值；
 * `smoothing=true` 只走展示通道（会原地推进 etaSmooth），锚点读接口用
 * `smoothing=false`——保证同 (revision, steps, now) 同字节。
 */
function computeEta(t: any, boardItems: any, atMs: any, smoothing: any) {
  const startedAt = t && Number(t.startedAt) ? Number(t.startedAt) : 0
  const elapsedSec = startedAt > 0 ? Math.max(0, (atMs - startedAt) / 1000) : 0
  let prior: any
  let etaSrc: string

  const boardActive = Array.isArray(boardItems) && boardItems.length >= 2
  let boardDone = 0
  let boardLeft = 0
  if (boardActive) {
    for (const item of boardItems) {
      if (item.status === 'done') boardDone += 1
      else if (item.status !== 'blocked') boardLeft += 1 // blocked 不计剩余：它在等人，不是等时间
    }
  }
  const todoTotal = t ? Number(t.todoTotal) || 0 : 0
  const todoDone = t ? Number(t.todoDone) || 0 : 0

  if (boardActive && boardDone >= 1 && elapsedSec > 0) {
    const perItemSec = elapsedSec / boardDone
    prior = { p50: Math.max(10, perItemSec * boardLeft), p75: Math.max(30, perItemSec * boardLeft * 2.2) }
    etaSrc = 'board'
  } else if (todoTotal >= 2 && todoDone >= 1 && elapsedSec > 0) {
    const perItemSec = elapsedSec / todoDone
    prior = { p50: Math.max(10, perItemSec * (todoTotal - todoDone)), p75: Math.max(30, perItemSec * (todoTotal - todoDone) * 2.2) }
    etaSrc = 'todo'
  } else {
    const steps = t ? Number(t.steps) || 0 : 0
    const learned = learnedFor(steps)
    prior = learned || priorFor(steps)
    etaSrc = learned ? 'local' : 'prior'
  }

  const overLimit = Math.min(prior.p75, Math.max(prior.p50 * 1.8, prior.p50 + 60))
  const overSec = elapsedSec - overLimit
  let remainMin
  if (overSec > 30) {
    // 超过这类任务 P75 → 报负数"已超预估"，不假装还剩几秒。
    remainMin = -Math.max(1, Math.round(overSec / 60))
  } else {
    remainMin = Math.max(5, prior.p50 - elapsedSec * 0.6) / 60
  }
  if (smoothing && t) {
    const prev = Number(t.etaSmooth)
    t.etaSmooth = isFinite(prev) && prev !== 0 ? prev + (remainMin - prev) * 0.35 : remainMin
    if (Math.abs(t.etaSmooth - remainMin) < 0.03) t.etaSmooth = remainMin
    remainMin = t.etaSmooth
  }
  return {
    elapsedSec: Math.round(elapsedSec),
    etaMin: Math.max(0, Math.round(remainMin)),
    etaBasis: etaSrc,
    etaP75Min: Math.round(prior.p75 / 60),
    overMin: overSec > 30 ? Math.max(1, Math.round(overSec / 60)) : 0,
  }
}

function staleOf(sessionId: any, atMs: any) {
  // stale 判定：板在场以 board.updatedAt 为主，否则以自动层 lastActivityAt 为备。
  const state = states.get(sessionId)
  const t = taskMap.get(sessionId)
  let ref = 0
  if (state && state.enabled && state.items.length > 0) ref = Number(state.updatedAt) || 0
  // 关板后仍有条目：回合在跑时以自动层活动为准，回合停下（暂停/中断）后
  // 必须回落到板自身的 updatedAt。否则 staleMin 恒为 0，消费方会把暂停的
  // 会话永远当成运行中，而不是让它进入搁置区的停滞条。
  if (!ref && t && t.active) ref = Number(t.lastActivityAt) || 0
  if (!ref && state && Array.isArray(state.items) && state.items.length > 0) ref = Number(state.updatedAt) || 0
  if (!ref) return 0
  const gap = atMs - ref
  return gap > Number(cfg.fileStaleMs) ? Math.max(1, Math.round(gap / 60000)) : 0
}

// 自动层单任务展示载荷：board 开且有 items 时阶段/百分比取板事实，关板退回鲸程旧行为。
function autoTaskPayload(t: any, atMs: any) {
  const state = states.get(t.sid)
  const boardItems = state && state.enabled && state.items.length > 0
    ? state.items.slice().sort((a: any, b: any) => a.order - b.order)
    : null
  const eta = computeEta(t, boardItems, atMs, true)
  let stages
  let current
  let pct
  let action = ''
  let autoStage = true
  if (boardItems) {
    stages = boardItems.map((item: any) => item.title)
    const doingIndex = boardItems.findIndex((item: any) => item.status === 'doing')
    const firstOpen = boardItems.findIndex((item: any) => item.status !== 'done')
    current = doingIndex >= 0 ? doingIndex : firstOpen >= 0 ? firstOpen : Math.max(0, stages.length - 1)
    pct = summarize(boardItems).percent
    const doingItem = doingIndex >= 0 ? boardItems[doingIndex] : null
    action = doingItem ? doingItem.current || '' : ''
    autoStage = false
  } else {
    stages = guessStages(t.title)
    const total = Math.max(1, stages.length)
    current = Math.min(total - 1, Math.floor(t.steps / 3))
    pct = Math.min(100, Math.round(((t.steps % 3) / 3) * 100))
  }
  return {
    id: t.sid || '',
    isSub: !!t.isSub,
    parentId: t.parentId || '',
    task: t.title,
    project: t.project,
    stages,
    current,
    pct,
    action,
    etaMin: eta.etaMin,
    status: 'running',
    steps: t.steps,
    auto: true,
    autoStage,
    boardDriven: !autoStage,
    startedAt: t.startedAt,
    updatedAt: t.lastActivityAt,
    etaBasis: eta.etaBasis,
    etaP75Min: eta.etaP75Min,
    overMin: eta.overMin,
    todoDone: t.todoDone || 0,
    todoTotal: t.todoTotal || 0,
    staleMin: staleOf(t.sid, atMs),
    elapsedSec: eta.elapsedSec,
  }
}

function activeCount() {
  let n = 0
  for (const [, t] of taskMap) if (t.active) n += 1
  return n
}

function listActiveTasks() {
  const atMs = now()
  const out = []
  for (const [, t] of taskMap) {
    if (!t.active) continue
    const p: any = autoTaskPayload(t, atMs)
    p.id = p.id || String(t.sid)
    p.activeCount = activeCount()
    out.push(p)
  }
  // 鲸程兼容层：board 关闭的会话若有文件上报任务，合并/独立成条（blocked 也要显示）。
  const reportsByKey = new Map()
  for (const rep of readFileTasks(new Set([...states.keys(), ...taskMap.keys()]))) {
    const key = String(rep.reportId || 'legacy')
    const prev = reportsByKey.get(key)
    if (!prev || (Number(rep.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) reportsByKey.set(key, rep)
  }
  for (const fileTask of reportsByKey.values()) {
    const fileStatus = String(fileTask.status || '')
    if (fileStatus !== 'running' && fileStatus !== 'blocked') continue
    const owner: any = out.find((x) => x.id === String(fileTask.session || ''))
    if (owner && !isEnabled(owner.id)) {
      out[out.indexOf(owner)] = {
        ...owner,
        task: fileTask.task || owner.task,
        stages: Array.isArray(fileTask.stages) && fileTask.stages.length ? fileTask.stages : owner.stages,
        current: Number(fileTask.current) || 0,
        pct: Number(fileTask.pct) || 0,
        action: fileTask.action || '',
        etaMin: Math.max(0, Number(fileTask.etaMin) || 0),
        status: fileStatus,
        issue: fileStatus === 'blocked' ? String(fileTask.issue || '') : '',
        auto: false,
        autoStage: false,
        updatedAt: Math.max(Number(owner.updatedAt) || 0, Number(fileTask.updatedAt) || 0),
      }
    } else if (!owner) {
      out.push({
        ...fileTask,
        id: 'file:' + String(fileTask.reportId || 'legacy'),
        fileSource: fileTask.source || 'legacy',
        auto: false,
        steps: 0,
        activeCount: activeCount(),
        status: fileStatus,
        issue: fileStatus === 'blocked' ? String(fileTask.issue || '') : '',
        startedAt: Number(fileTask.startedAt) || atMs,
      })
    }
  }
  out.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  return out
}

function buildTask() {
  const list = listActiveTasks()
  const reported = list.find((t) => t.auto === false && t.isSub !== true) || list.find((t) => t.auto === false)
  if (reported) return { ...reported, activeCount: activeCount() }
  const mainTask = list.find((t) => t.isSub !== true)
  if (mainTask) return { ...mainTask, activeCount: activeCount() }
  if (list.length) return { ...list[0], activeCount: activeCount() }
  if (doneList.length) {
    const d: any = doneList[doneList.length - 1]
    if (now() - d.at < cfg.doneKeepMs) {
      return {
        task: d.title, project: d.project, stages: [], current: 0, pct: 100,
        action: '', etaMin: 0, status: 'done', steps: 0, auto: true,
        startedAt: d.startedAt, endedAt: d.endedAt, updatedAt: d.endedAt, activeCount: 0,
      }
    }
  }
  return null
}

try {
  disposers.push(ctx.on('agent/created', ({ agent }: any) => installAgentHook(agent)))
} catch (_err) {}
for (const agent of agents?.list?.() ?? []) installAgentHook(agent)

// /progress-goal：任何非本域的新消息进入 inbox 视为用户抢占 → 标记 attempt stale 并暂停目标。
try {
  disposers.push(ctx.on('agent/inbox/inserted', ({ agent, message }: any) => {
    if (!agent) return
    const ds = driveStateFor(agent)
    const attempt = ds.attempt
    if (!attempt) return
    if (sameGoalSource(message, attempt)) return // 自己派发的轮次不算竞争
    const src = message && message.source
    if (src && src.kind === GOAL_SOURCE_KIND) return
    // F4：插件自身副作用消息（progress_update/observe 回声）不算用户抢占，否则每轮末
    // 「sync 一次进度板」会稳定把正在跑的目标打成 paused。真实用户消息仍走下面的抢占。
    if (src && src.producer === 'dsh-progress-union') return
    // 0.18.1 R2：抢占白名单。只有用户消息可以暂停目标；后台任务完成（tool-jobs）、
    // 指令注入（agent-instructions）、无 source 的未知消息一律只记诊断，不动 attempt / phase
    // ——宁可少暂停，也不误伤正在长跑的目标。
    const preemptKind = String((src && src.kind) || 'unknown')
    try {
      const sid0 = String(agent.session?.id ?? agent.id)
      if (!PREEMPT_SOURCE_KINDS.has(preemptKind)) {
        const g0 = ensureState(sid0).goal
        g0.preemptIgnored = (Number.isSafeInteger(g0.preemptIgnored) ? g0.preemptIgnored : 0) + 1
        g0.lastIgnoredKind = preemptKind
        g0.lastIgnoredAt = now()
        void saveGoal(sid0)
        return
      }
    } catch (_err) {
      return // 状态读不到时宁可不动：暂停是有副作用的，诊断失败不该升级成抢占
    }
    // 0.18.3 R16/R17：用户插话 = 让路（yield，默认）或显式停下（block），绝不隐式 paused。
    attempt.stale = true
    ds.attempt = undefined
    try {
      const sid = String(agent.session?.id ?? agent.id)
      const g = ensureState(sid).goal
      if (g.phase === 'active') {
        if (goalPreemptMode() === 'block') {
          blockGoal(sid, 'preempt:user')
        } else {
          // 只让出当前轮，不动 phase；排「等 idle 边沿」的定时器 —— 让路不是半死，
          // G-INV 第 2 条必须有定时器兜着，等用户这条消息的回合收尾再续轮。
          g.currentRound = 0
          retryGoalDrive(sid, 'preempt:user', 0, { waitForIdle: true })
        }
      }
    } catch (_err) {}
  }))
  disposers.push(ctx.on('agent/inbox/claimed', ({ agent, message }: any) => {
    if (!agent) return
    const attempt = driveStateFor(agent).attempt
    if (attempt && sameGoalSource(message, attempt)) attempt.phase = 'claimed'
  }))
  disposers.push(ctx.on('agent/inbox/discarded', ({ agent, message }: any) => {
    if (!agent) return
    const attempt = driveStateFor(agent).attempt
    if (attempt && sameGoalSource(message, attempt)) {
      attempt.stale = true
      driveStateFor(agent).attempt = undefined
    }
  }))
  disposers.push(ctx.on('agent/disposed', ({ agent }: any) => {
    const ds = driveStatePeekOf(agent)
    if (ds) ds.stopping = true
    // connect 识别状态随代理销毁清理，防跨会话串味/内存增长。
    try {
      const asid = String((agent && agent.session && agent.session.id) || (agent && agent.id) || '')
      if (asid) {
        providerBySession.delete(asid)
        connectFailureBySession.delete(asid)
      }
    } catch (_err) {}
  }))
} catch (_err) {}

try {
  disposers.push(ctx.on('session/disposed', (session: any) => {
    // v0.6.0：会话销毁兜底——同步写一版 reason:'dispose'（覆盖 DSH 正常退出）。
    const sid = String((session && session.id) || (session && session.session && session.session.id) || '')
    if (!sid) return
    providerBySession.delete(sid)
    connectFailureBySession.delete(sid)
    try { supervisor?.remove(sid) } catch (_err) {}
    const timer = archiveTimers.get(sid)
    if (timer) {
      clearTimeout(timer)
      archiveTimers.delete(sid)
    }
    try { captureArchive(sid, 'dispose') } catch (_err) {}
  }))
} catch (_err) {}

disposers.push(ctx.on('session/event', (session: any, event: any) => {
  try {
    if (!event) return
    const sid = session && session.id ? String(session.id) : 'default'
    const type = event.type
    // v0.6.0：归档原料（事件环 + turn 计数 + 工具路径）+ 回合收尾落一版。
    // 延后一个 microtask：宿主 commit() 在 try/finally 里 appending=true，
    // 观察者内做写操作有被拒风险（CCI 0.17 manifest-failed 教训）。
    recordArchiveEvent(sid, type, event.data)
    if (type === 'turn/end') {
      queueMicrotask(() => {
        try { captureArchive(sid, 'turn') } catch (_err) {}
      })
    }
    // plan 扫描的 cwd 来源：会话事件流里的 session 对象（顶层带 cwd）。只记一次。
    noteCwd(sid, session)
    // 观察者原料：最近输出（assistant/message）与最近动作（tool/call）都是会话事实
    if (type === 'tool/call') {
      recordTool(sid, event.data)
      { const dd = event.data || {}; sup(s => s.toolCalled(sid, String(dd.name || dd.tool || ''), now())) }
      return
    }
    // PTC（run_code 内 tools.*）的内层调用落在 ptc-dispatch：外层 tool/call 只有
    // run_code。不接这里，观察者的「最近动作」在 PTC 会话里恒为 run_code，
    // 助手拿不到原料——这是「todolist 步骤弱化」的机械原因（实测 153 条）。
    if (type === 'tool/ptc-dispatch') {
      const dd = event.data || {}
      sup(s => s.toolCalled(sid, String(dd.name || ''), now()))
      if (Object.prototype.hasOwnProperty.call(dd, 'isError')) sup(s => s.toolFinished(sid, Boolean(dd.isError), now()))
      // 只记完成的 dispatch（有 isError 字段才代表终态）；dispatch-start 是起始事件，
      // 同一条会在终态再记一次，重复记会把窗口挤满。
      if (Object.prototype.hasOwnProperty.call(dd, 'isError')) {
        recordTool(sid, dd)
        if (dd.isError) {
          const o = obsOf(sid)
          o.lastToolError = { name: String(dd.name || ''), at: now() }
          o.lastToolError.message = String(
            (Array.isArray(dd.content) ? (dd.content.find((b: any) => b && b.type === 'text') || {}).text : '') || '',
          ).slice(0, 160)
        }
      }
      return
    }
    if (type === 'assistant/message') {
      recordOutput(sid, event.data)
      sup(s => s.output(sid, now()))
      return
    }
    // connect（trae / workbuddy）API 异常：只从会话事件识别（不依赖 agent/request-error，
    // 那个 waterfall 会被 dsh-session-guard 短接）。provider 取每次请求的实际值。
    if (type === 'request/header') {
      const d = event.data || {}
      const hd = d.header && typeof d.header === 'object' ? d.header : undefined
      const cfgd = (hd && hd.config) || d.config
      noteConnectProvider(sid, cfgd && cfgd.provider)
      return
    }
    if (type === 'model/selection') {
      const d = event.data || {}
      noteConnectProvider(sid, d.provider)
      return
    }
    if (type === 'assistant/attempt') {
      noteConnectAttempt(sid, event.data)
      try {
        const dd = event.data || {}
        const failure = extractAttemptFailure(dd.stream)
        const status = Number(failure && failure.status !== undefined ? failure.status : dd.status)
        const code = String((failure && failure.code) || dd.code || (dd.reason && dd.reason.kind) || '')
        if (failure !== null || /budget|rate.?limit|throttl|overload|retry/i.test(code) || [429, 401, 403].includes(status)) {
          const provider = String(dd.provider || providerBySession.get(String(sid)) || '')
          sup(s => s.retrySignal(sid, { provider, code, ...(Number.isFinite(status) && status > 0 ? { status } : {}) }, now()))
        }
      } catch (_err) {}
      return
    }
    if (type === 'assistant/retry' || type === 'model/retry') {
      try {
        const dd = event.data || {}
        const status = Number(dd.status || dd.statusCode || 0)
        sup(s => s.retrySignal(sid, { provider: String(dd.provider || providerBySession.get(String(sid)) || ''), code: String(dd.code || dd.reason || 'retry'), ...(Number.isFinite(status) && status > 0 ? { status } : {}) }, now()))
      } catch (_err) {}
      return
    }
    // v0.7.0 R2：工具结果是下载真值的唯一来源（宿主在 tool/result 里带完整输出，
    // 形状见 session/src/types.ts:390）。不进归档事件环，只喂观察者。
    if (type === 'tool/result') {
      recordToolResult(sid, event.data)
      return
    }
    if (type === 'subagent/descriptor') {
      const dd = event.data || {}
      sup(s => s.childSignal(sid, now()))
      const label = dd && typeof dd.label === 'string' ? dd.label.trim() : ''
      if (label) {
        const sub = taskOf(sid)
        sub.subLabel = label
        sub.isSub = true
        markLineage(sub, session)
        if (sub.active) {
          sub.title = label
          sub.lastActivityAt = now()
        }
      }
      return
    }
    if (type === 'todo/write' || type === 'todo/update') {
      const td = event.data || {}
      const todos = Array.isArray(td.todos) ? td.todos : []
      if (todos.length) {
        const tk = taskOf(sid)
        let done = 0
        for (const it of todos) {
          const st = it && it.status ? String(it.status) : ''
          if (st === 'completed') done += 1
        }
        tk.todoDone = done
        tk.todoTotal = todos.length
        tk.todoItems = todos
          .filter((it: any) => it && String(it.status || '') !== 'completed')
          .map((it: any) => String(it.content || ''))
          .filter(Boolean)
          .slice(0, 8)
        tk.lastActivityAt = now()
        // 0.12.0：镜像在途判定的时间戳（观察块的 [todo 漂移] 15s 窗口用）
        tk.todoAt = now()
        // 回环识别：自家镜像写入（hash 命中）只更新 ETA 原料，不触发裁决。
        const mirror = todoMirrorOf(states.get(sid))
        const incomingHash = hashTodos(todos)
        if (!mirror || mirror.unsupported || incomingHash !== mirror.hash) {
          void maybeReconcileTodo(sid, todos, incomingHash)
        }
      }
      return
    }
    if (type === 'user/message') {
      const d = event.data
      const src = d && d.source
      if (src && src.kind === 'user') {
        const t = textOf(d)
        if (t) {
          userTextMap.set(sid, t)
          lastPromptBySession.set(sid, t.slice(0, 600))
          const task = taskMap.get(sid)
          if (task && task.active) {
            markLineage(task, session)
            if (task.isSub) {
              // 子任务只在第一条任务描述时命名，后续追问不改名。
              if (!task.subTitled) {
                task.title = subTitleOf(task, t)
                task.subTitled = true
              }
            } else {
              task.title = summarizeTitle(t)
            }
            task.lastActivityAt = now()
          }
        }
      }
      return
    }
    if (type === 'turn/start') {
      sup(s => s.turnStarted(sid, now()))
      reconcileCallsThisTurn.set(sid, 0)
      // 新回合不继承上一回合的 connect 失败记录（防误判/内存增长）。
      connectFailureBySession.delete(sid)
      // 0.12.0 R3：新回合从 0 计工具调用（上一回合的值留在 lastTurnCalls）。
      obsOf(sid).turnCalls = 0
      obsOf(sid).turnSteps = 0
      //  goal 轮检查点从本轮 turn 真正打开才开始计步——派发与 turn/start
      // 之间的间隙里 turnCalls 还停在上个回合，算进来会让新轮一开局就「满步」。
      {
        const gs = obsOf(sid).goalRoundStart
        const gc = (states.get(sid) || {}).goal
        if (gs && gs.started !== true && gc && Number(gc.currentRound) === Number(gs.round)) gs.started = true
      }
      const task = taskOf(sid)
      markLineage(task, session)
      const pendingText = userTextMap.get(sid) || ''
      task.open = true
      // 辅助 LLM 的每回合配额：开新回合重置（轮次草案不跨回合复用）
      obsOf(sid).assistantCalls = 0
      obsOf(sid).roundDraft = ''
      // R4：新回合 = 新的提醒窗口（上一回合提醒过不挡住本回合的结构性变更）
      obsOf(sid).turnSeq += 1
      if (!task.active) {
        task.active = true
        task.startedAt = now()
        task.steps = 0
        task._stepTimes = []
        task.todoDone = 0
        task.todoTotal = 0
        task.etaSmooth = 0
        task.lastActivityAt = now()
        task.title = pendingText ? (task.isSub ? subTitleOf(task, pendingText) : summarizeTitle(pendingText)) : '处理中'
        if (task.isSub && pendingText) task.subTitled = true
        task.project = ''
        try {
          // 实测：cwd 在 session 事件**顶层**（见 findings.md §4 t01）；旧代码只读
          // session.header.cwd，在现行宿主上恒空 → 项目名一直是空串。
          const cwd = sessionCwd(session)
          if (cwd) task.project = path.basename(cwd)
        } catch (_err) {}
      } else {
        task.lastActivityAt = now()
      }
      if (pendingText) userTextMap.delete(sid)
      if (live.status === 'idle') live.status = 'running'
      if (!live.startAt) live.startAt = now()
      live.lastActivityAt = now()
      return
    }
    if (type === 'step/start') {
      sup(s => s.stepStarted(sid, now()))
      // 观察者：距上次写板的步数与周期自动补（无板/全完成时内部直接返回）
      const o = obsOf(sid)
      o.stepsSinceBoard += 1
      o.stepsSinceModel += 1
      // goal 轮检查点的真实单位是 step（模型步），不是工具调用数：PTC 一步可能派发
      // 几十条工具，按调用数计会把「30 步」压成「10 步」（实测 ops/step≈3.1）。
      o.turnSteps = (Number(o.turnSteps) || 0) + 1
      maybeSuggestGoal(sid, o)
      maybeAutoSync(sid, now())
      void maybeAskAssistant(sid, now())
      const task = taskMap.get(sid)
      if (task && task.active) {
        task.steps += 1
        if (!Array.isArray(task._stepTimes)) task._stepTimes = []
        task._stepTimes.push(now())
        task.lastActivityAt = now()
      }
      live.steps += 1
      live.lastActivityAt = now()
      if (!live.startAt) live.startAt = now()
      if (live.status === 'idle') live.status = 'running'
      return
    }
    if (type === 'turn/end') {
      const supAt = now()
      let supEnd = { settled: true, bgOpen: false, reason: 'disabled' }
      if (supervisor !== undefined) {
        try { supEnd = supervisor.turnEnded(sid, supAt) } catch (_err) {}
      }
      handleConnectTurnEnd(sid, event.data)
      // 0.26.52：续轮异常检测——goal 派出的回合在进入模型步前就被宿主拒绝（reject → turn/end blocked，
      // 全程没有 step/start）：这不是「模型推进失败」，是续轮链路故障。立即把目标标 blocked 并写明异常，
      // 停止自动续轮；否则同一故障会每轮复制一次，直到把 maxRounds 预算（默认 25 轮）全部烧光。
      try {
        const reasonKind = String((event.data && event.data.reason && event.data.reason.kind) || '')
        const ob = obsOf(sid)
        const st = states.get(sid)
        const g = st && st.goal
        const round = g && Number.isSafeInteger(Number(g.currentRound)) ? Number(g.currentRound) : 0
        if (reasonKind === 'blocked' && !(Number(ob.turnSteps) > 0) && round > 0 &&
            g.phase === 'active' && g.activation === 'armed') {
          blockGoal(sid, `续轮异常：第 ${round} 轮在进入模型步前被宿主拒绝（turn blocked，无 step），已停止自动续轮；排查后可用 /progress-goal resume 重试`)
          try { ctx.logger?.warn?.(`progress-union: goal round ${round} was blocked before any model step on session ${sid} — goal marked blocked (abnormal round)`) } catch (_err) {}
        }
      } catch (_err) {}
      // 0.12.0 R2/R3：收尾事实（未完成项 / doing 标题 / 本回合调用数）留给下一次
      // 模型请求做一次可见核对——宿主有 turn 阻断缝，本插件故意不用；注入是唯一不越权的面。
      try {
        const st = states.get(sid)
        if (st) {
          const ob = obsOf(sid)
          const pendingItems = st.items.filter((item: any) => item.status !== 'done')
          ob.lastTurnCalls = Number(ob.turnCalls) || 0
          ob.lastTurnEnd = {
            turn: Number(ob.turnSeq) || 0,
            calls: ob.lastTurnCalls,
            done: st.items.length - pendingItems.length,
            pending: pendingItems.length,
            doingTitles: pendingItems.filter((item: any) => item.status === 'doing').map((item: any) => String(item.title || '')).slice(0, 3),
            nudgedTurn: ob.lastTurnEnd ? Number(ob.lastTurnEnd.nudgedTurn) : -1,
          }
        }
      } catch (_err) {}
      const task = taskOf(sid)
      if (task.active) {
        task.open = false
        task.lastActivityAt = now()
        const hold = supervisor !== undefined && cfg.supervisor?.enabled !== false && cfg.supervisor?.holdOnBackground === true
        if (supEnd.settled || !hold) {
          try { supervisor?.noteEndReason(sid, supEnd.reason) } catch (_err) {}
          endTask(sid)
        } else {
          task.supervisor = { phase: 'watching', since: supAt }
          try { supervisor?.noteEndReason(sid, supEnd.reason) } catch (_err) {}
        }
      }
      return
    }
  } catch (_err) {}
}))

try {
  disposers.push(ctx.on('agent/status', ({ agent, status }: any) => {
    const st = String(status || 'idle')
    live.status = st
    live.lastActivityAt = now()
    if (st === 'running' && !live.startAt) live.startAt = now()
    if (agent && agent.id && st === 'running') {
      const task = taskMap.get(String(agent.id))
      if (task && task.active) task.lastActivityAt = now()
    }
    if (agent && agent.id) sup(s => s.agentStatus(String(agent.id), st, now()))
    // /progress-goal 续轮：agent 空载时自动派发下一轮（用户主动消息会抢占 attempt 而停）。
    if (agent && st === 'idle') {
      requestGoalDrive(agent)
    }
    // idle 不直接结束任务：maintenance 阶段也报 idle，会误杀进行中任务；结束统一走 sweep。
  }))
} catch (_err) {}

// 周期兜底：turn 打开但 10 分钟无活动 → 视为卡死结束。
// v0.6.0：同一 tick 兼做归档保留策略（默认 24h 一次）。
let archivePrunedAt = 0
const sweepTimer = setInterval(() => {
  try {
    const atMs = now()
    if (supervisor !== undefined) {
      try {
        const settledBySup = supervisor.tick(atMs)
        for (const endSid of settledBySup.endSessions) {
          const t = taskMap.get(endSid)
          if (t && t.active) endTask(endSid)
        }
        for (const [sid, t] of taskMap) {
          if (t && t.active && t.open !== true) t.supervisor = supervisor.summary(sid, atMs)
        }
      } catch (_err) {}
    }
    for (const [sid, t] of taskMap) {
      if (t.active && t.open === true && atMs - t.lastActivityAt > Number(cfg.idleEndMs)) endTask(sid)
    }
    // v0.6.0：归档保留策略，默认每 24h 扫一遍（archivePruneMs 可调，测试用 0）。
    const rawInterval = Number(cfg.archivePruneMs)
    const interval = Number.isFinite(rawInterval) && rawInterval >= 0 ? rawInterval : 24 * 60 * 60 * 1000
    if (interval === 0 || !archivePrunedAt || atMs - archivePrunedAt >= interval) {
      archivePrunedAt = atMs
      pruneAllArchives()
    }
  } catch (_err) {}
}, SWEEP_MS)

  return {
    activeCount,
    buildTask,
    listActiveTasks,
    computeEta,
    staleOf,
    sweepTimer,
  }
}
