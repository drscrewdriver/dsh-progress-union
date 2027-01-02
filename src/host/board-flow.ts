/**
 * 板状态生命周期与助手传输（0.26.0 Phase 14 从 src/index.ts 的 A 段抽出）。
 *
 * 这里放「所有读写路径都会经过的那一层」：KV 存储打开与落盘（persist）、唯一建态入口
 * （ensureState，含冷启动归档回灌 hydrateOnce）、官方 todo 镜像的裁决入口
 * （maybeReconcileTodo）、板公开快照（publicSnapshot）、辅助 LLM 的三层传输
 * （callAssistantDetailed / callAssistant / callAssistantChain），以及板域写入口
 * createBoardOps 的装配。
 *
 * 抽法与 diag / goal / board 同一形态：原来这些直接读写 apply() 闭包，现在外部量由
 * 调用方注入 `createBoardFlow({...})`。**unit / storageError / writeChain 三个可变
 * 闭包量搬进本模块私有**（它们只在这段里被赋值），对外只暴露
 * isPersistent() / storageErrorOf() / closeStorage() 三个只读/动作面，避免把
 * 「按值复制的副本」注入出去。
 *
 * 行为契约逐字不变：revision 语义、落盘队列、归档回灌一次性、todo 裁决分支、
 * assistant 超时码与诊断通道都与迁移前同一份代码。
 */

import {
  createBoardOps,
  summarize,
  itemView,
  undoLogOf,
  emptyState,
  emptyGoal,
  newGoalId,
  ensureItemKeys,
  mergeArchiveIntoState,
  resolveGoalMaxRounds,
  type Loose,
} from './board.js'
import { createTodoMirror, todoMirrorOf, mirrorComplete, todoItemsToBoardChanges } from './todo.js'
import { GOAL_PHASES } from './goal.js'
import { isObject } from './util.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 外部量：apply() 闭包里的既有绑定（构造期只读，运行期由箭头延迟解析）。 */
export interface BoardFlowDeps {
  /** 生效配置。 */
  cfg: Loose
  /** 单调取时。 */
  now: () => number
  /** ctx.get('storage')。 */
  storage: Loose | undefined
  /** sessionId → 板状态（槽位真相源）。 */
  states: Map<string, any>
  /** revision → 归档去抖提示（板域用）。 */
  pendingArchiveHint: Map<string, Loose>
  /** sessionId → 归档头视图（回灌后同步缓存）。 */
  archiveHeadCache: Map<string, Loose | null>
  /** 归档 memo（archiveTurn 注入给板域）。 */
  archiveMemoOf: (sessionId: string) => Loose
  /** 归档最近的版本（冷启动回灌读盘）。 */
  loadLatestArchive: (sessionId: string) => Loose
  /** 计划回勾（板项 done → tasks.md）。 */
  maybeEchoBack: (sessionId: string) => number
  /** 结构性变更提醒（输入队列）。 */
  maybeNotifyMajorChange: (sessionId: string, records: Loose[], revision: number) => string
  /** 锚点订阅推送。 */
  notifyAnchor: (sessionId: string, revision: number) => void
  /** 归档 200ms 去抖。 */
  scheduleArchive: (sessionId: string) => void
  /** 目标完成不变量（persist 内调用）。 */
  enforceGoalComplete: (state: Loose) => boolean
  /** 助手配置视图。 */
  liveAssistant: () => Loose
  /** 助手是否可用。 */
  assistantReady: () => boolean
  /** 助手配置错误行。 */
  obsErrorOfLive: () => string
  /** 助手注册态探测。 */
  assistantRegistration: (a: Loose) => Promise<string>
  /** 观察条目表（构造后才就绪，延迟解析）。 */
  observersOf: () => Map<string, any>
  /** 最近动作的一行标签（观察者域）。 */
  toolLabel: (x: Loose | undefined) => string
  /** 观察者写板记账。 */
  noteBoardWrite: (sid: string, origin: string, at: number) => void
  /** 观察者条目读取。 */
  obsOf: (sid: string) => Loose
  /** 观察块清单渲染。 */
  renderChecklist: (state: Loose, maxItems: number, windowed?: boolean) => string[]
  /** 下载子进度视图。 */
  downloadView: (state: Loose, at: number) => Loose
  /** 目标域视图。 */
  goalView: (sessionId: string) => Loose
  /** ops.tidy 叶子解包。 */
  opsTidyNow: () => Loose
  /** 助手 proposal 解析。 */
  parseProposal: (raw: unknown) => Loose | null
  /** 助手槽位变更应用。 */
  applyAssistantSlotChanges: (state: Loose, sid: string, proposal: Loose, a: Loose) => Loose
  /** 诊断写入（C1b）。 */
  writeDiag: (channel: string, payload: Loose) => string
  diagClip: (value: unknown, max: number) => string
  diagError: (error: unknown) => Loose
  diagRoute: (a: Loose) => Loose
  /** direct 端点传输。 */
  directChatRequest: (input: Loose) => Promise<Loose>
  /** 路由超时预算与错误码。 */
  assistantTimeoutPlan: (a: Loose) => number
  assistantTimeoutError: (timeoutMs: number) => Error
  /** 辅助路由链。 */
  buildAssistantChain: (a: Loose) => Loose[]
  /** 宿主 llm 服务。 */
  llm: any
  /** 常量与提示词。 */
  UNIT_NAME: string
  TODO_RECONCILE_SYSTEM: string
  /** 板域读面工具。 */
  normalizeStatus: (...args: any[]) => any
}

/** 对外面：index.ts 解构出同名绑定，原调用点一字不改。 */
export interface BoardFlow {
  /** sessionId → agent 表（installAgentHook / goal 域共用）。 */
  agentOfSession: Map<string, Loose>
  /** sessionId → 上次 todo 裁决时刻。 */
  lastReconcileAt: Map<string, number>
  /** sessionId → 本回合裁决次数。 */
  reconcileCallsThisTurn: Map<string, number>
  /** 本进程已就恢复态催办过的会话。 */
  restoredNudged: Set<string>
  isEnabled: (sessionId: string) => boolean
  setEnabled: (sessionId: string, enabled: boolean) => void
  ensureState: (sessionId: string) => Loose
  persist: (sessionId: string) => Promise<unknown>
  publicSnapshot: (state: Loose) => Loose
  maybeReconcileTodo: (sid: string, todos: Loose[], hash: string) => Promise<void>
  callAssistantDetailed: (input: Loose) => Promise<Loose>
  callAssistantChain: (input: any) => Promise<any>
  findItem: (...args: any[]) => any
  adoptRequestedId: (...args: any[]) => any
  applyOneChange: (...args: any[]) => any
  applyChanges: (input: any) => Promise<Loose>
  undoBatch: (...args: any[]) => any
  /** 存储是否可用（publicSnapshot / 锚点面的 persistent 口径）。 */
  isPersistent: () => boolean
  /** 存储错误行（publicSnapshot / 锚点面回声）。 */
  storageErrorOf: () => string
  /** 卸载兜底：关闭 KV unit。 */
  closeStorage: () => void
}

export async function createBoardFlow(deps: BoardFlowDeps): Promise<BoardFlow> {
  const {
    cfg, now, states, pendingArchiveHint,
    archiveHeadCache, archiveMemoOf, loadLatestArchive, maybeEchoBack,
    maybeNotifyMajorChange, notifyAnchor, scheduleArchive, enforceGoalComplete,
    liveAssistant, assistantReady, obsErrorOfLive, assistantRegistration, obsOf,
    observersOf, toolLabel, noteBoardWrite, renderChecklist, downloadView, goalView, opsTidyNow, parseProposal,
    applyAssistantSlotChanges, writeDiag, diagClip, diagError, diagRoute,
    directChatRequest, assistantTimeoutPlan, assistantTimeoutError, buildAssistantChain,
    llm, UNIT_NAME, TODO_RECONCILE_SYSTEM, normalizeStatus,
  } = deps

  // —— 本模块私有的可变闭包量 ——
  let storageError = ''
  let writeChain: Promise<unknown> = Promise.resolve()
  let fileStoreReady = false

// ==========================================================================
// A. board 核心（fork 语义原样：revision / 409 / 全成全败 / ack / userChanges）
// ==========================================================================

function isEnabled(sessionId: any) {
  return states.get(sessionId)?.enabled === true
}

function setEnabled(sessionId: any, enabled: any) {
  const state = ensureState(sessionId)
  if (state.enabled === enabled) return
  state.enabled = enabled
  void persist(sessionId)
}

// 板状态落 $DSH_HOME/dsh-progress/board.json（插件自有文件），首次启动时从旧宿主 KV
// 目录（$DSH_HOME/storages/<UNIT_NAME>/sessions/*.json）一次性迁入并留迁移标记。
const boardDataDir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-progress')
const boardFile = path.join(boardDataDir, 'board.json')
const legacyKvDir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', UNIT_NAME)

function writeBoardFileSync(): void {
  fs.mkdirSync(boardDataDir, { recursive: true })
  const payload = { version: 1, updatedAt: now(), states: Object.fromEntries(states) }
  const tmp = `${boardFile}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8')
  fs.renameSync(tmp, boardFile)
}

function adoptRecord(record: any): boolean {
  if (!isObject(record) || typeof record.sessionId !== 'string' || !Array.isArray(record.items)) return false
  states.set(record.sessionId, record)
  return true
}

try {
  if (fs.existsSync(boardFile)) {
    const parsed = JSON.parse(fs.readFileSync(boardFile, 'utf8'))
    const map = isObject(parsed) && isObject(parsed.states) ? parsed.states : {}
    for (const record of Object.values(map) as any[]) adoptRecord(record)
  } else if (fs.existsSync(legacyKvDir)) {
    let migrated = 0
    const sessionsDir = path.join(legacyKvDir, 'sessions')
    try {
      for (const name of fs.readdirSync(sessionsDir)) {
        if (!name.endsWith('.json')) continue
        try {
          const stored = JSON.parse(fs.readFileSync(path.join(sessionsDir, name), 'utf8'))
          const record = isObject(stored) && isObject(stored.record) ? stored.record : stored
          if (adoptRecord(record)) migrated += 1
        } catch (_err) { /* skip one unreadable record, migrate the rest */ }
      }
    } catch (_err) {}
    if (migrated > 0) {
      writeBoardFileSync()
      try { fs.writeFileSync(path.join(boardDataDir, '.migrated-from-kv'), legacyKvDir + '\n', 'utf8') } catch (_err) {}
    }
  }
  fileStoreReady = true
} catch (error) {
  storageError = `进度存储初始化失败，进度只保存在内存中：${error instanceof Error ? error.message : String(error)}`
}

function ensureState(sessionId: any) {
  let state = states.get(sessionId)
  if (!state) {
    state = emptyState(sessionId)
    states.set(sessionId, state)
  }
  for (const item of state.items) {
    if (typeof item.approach !== 'string') item.approach = ''
    // v0.6.0：归档侧元数据（不影响板公开快照；老数据零迁移）。
    if (typeof item.unit !== 'string') item.unit = ''
    if (!Number.isSafeInteger(item.targetTurns) || item.targetTurns < 1) item.targetTurns = 2
    if (!Number.isFinite(item.closedAt) || item.closedAt < 0) item.closedAt = 0
    if (!Number.isSafeInteger(item.startedTurn) || item.startedTurn < 0) item.startedTurn = 0
  }
  if (!Number.isSafeInteger(state.archiveSeq) || state.archiveSeq < 0) state.archiveSeq = 0
  if (typeof state.archiveError !== 'string') state.archiveError = ''
  if (typeof state.enabled !== 'boolean') state.enabled = false
  if (!isObject(state.restoredFrom)) state.restoredFrom = null
  if (state.todoMirror !== null && !isObject(state.todoMirror)) state.todoMirror = null
  // 0.18.0 R4：撤销环统一为 undoLog；旧板写在 tidyLog 下，读到即搬（兼容一版，不写迁移脚本）。
  if (!Array.isArray(state.undoLog)) state.undoLog = Array.isArray(state.tidyLog) ? state.tidyLog : []
  if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog
  if (!isObject(state.goal)) state.goal = emptyGoal()
  else {
    const g = state.goal
    if (!GOAL_PHASES.has(g.phase)) g.phase = 'idle'
    const cap = resolveGoalMaxRounds(cfg.goalMaxRounds)
    if (!Number.isSafeInteger(g.maxRounds) || g.maxRounds < 1) g.maxRounds = cap
    else if (g.maxRounds > cap) g.maxRounds = cap
    if (!Number.isSafeInteger(g.roundsStarted) || g.roundsStarted < 0) g.roundsStarted = 0
    if (!Number.isSafeInteger(g.blockedStreak) || g.blockedStreak < 0) g.blockedStreak = 0
    if (g.activation !== 'armed' && g.activation !== 'disarmed') g.activation = 'disarmed'
    if (!Number.isSafeInteger(g.currentRound) || g.currentRound < 0) g.currentRound = 0
    if (typeof g.objective !== 'string') g.objective = ''
    if (typeof g.id !== 'string' || !g.id) g.id = newGoalId()
    if (typeof g.pausedReason !== 'string') g.pausedReason = ''
    if (!Number.isFinite(g.pausedAt) || g.pausedAt < 0) g.pausedAt = 0
    // 0.18.1 R2：老 state 没有这三个诊断字段，读到即补默认（ANCHOR_VERSION 保持 1，只追加）。
    if (!Number.isSafeInteger(g.preemptIgnored) || g.preemptIgnored < 0) g.preemptIgnored = 0
    if (typeof g.lastIgnoredKind !== 'string') g.lastIgnoredKind = ''
    if (!Number.isFinite(g.lastIgnoredAt) || g.lastIgnoredAt < 0) g.lastIgnoredAt = 0
    // 0.18.3 W0：G-INV 三字段，老 state 读到即补默认（ANCHOR_VERSION 不变，只追加）。
    if (typeof g.stallReason !== 'string') g.stallReason = ''
    if (!Number.isFinite(g.nextKickAt) || g.nextKickAt < 0) g.nextKickAt = 0
    if (!Number.isSafeInteger(g.retryCount) || g.retryCount < 0) g.retryCount = 0
  }
  // 0.18.0 R1：旧板首次读取即补 key（无独立迁移脚本）；改标题不改变身份。
  ensureItemKeys(state.items)
  hydrateOnce(sessionId)
  return state
}

function persist(sessionId: any) {
  const current = states.get(sessionId)
  // 0.12.0 R2：所有写板路径都从这里落地，目标完成不变量挂在这一处才不会漏面。
  if (current) {
    try { enforceGoalComplete(current) } catch (_err) {}
  }
  if (!fileStoreReady) return writeChain
  writeChain = writeChain
    .then(async () => {
      writeBoardFileSync()
      if (storageError.startsWith('进度保存失败')) storageError = ''
    })
    .catch((error) => {
      storageError = `进度保存失败，改动可能只在内存中：${error instanceof Error ? error.message : String(error)}`
    })
  return writeChain
}

// —— v0.6.2：冷启动从会话归档回灌板 ——
// ensureState() 是全部读/写路径的唯一建态入口，在这里接线一次就覆盖快照/锚点/HTTP 路由。
// hydrated 保证每会话每进程只读一次盘（快照轮询很密，回灌不能当热点）。
const hydrated = new Set<string>() // sessionId -> 已尝试过归档回灌（含「没有归档」）
const restoredNudged = new Set<string>() // sessionId -> 本进程已就恢复态催办过（同进程只催一次）

function hydrateOnce(sessionId: any) {
  if (hydrated.has(sessionId)) return
  hydrated.add(sessionId)
  if (cfg.archiveEnabled === false) return
  const state = states.get(sessionId)
  if (!state) return
  try {
    const loaded = loadLatestArchive(sessionId) // head → head-1，已有 degraded 语义
    if (!loaded || !loaded.archive) return
    const res = mergeArchiveIntoState(state, loaded.archive, now())
    if (!res.adopted) return
    if (loaded.degraded === true) state.restoredFrom.degraded = true
    state.archiveSeq = Math.max(Math.trunc(Number(state.archiveSeq) || 0), state.restoredFrom.seq)
    void persist(sessionId) // 回灌必须立刻落盘，否则下次重启又走一遍
    // 归档视图缓存同步，避免面板/锚点读到空
    archiveHeadCache.set(sessionId, {
      seq: state.restoredFrom.seq,
      revision: state.restoredFrom.revision,
      at: state.restoredFrom.at,
      reason: state.restoredFrom.reason,
      handoff: loaded.archive.handoff,
      degraded: loaded.degraded === true,
    })
  } catch (_err) {}
}

// —— v0.3.0：官方 todo 镜像 + 冲突裁决（全在 apply 闭包内，共享 states/cfg）——
const agentOfSession = new Map() // sessionId → agent（installAgentHook 时写入，disposed 清理；todo 镜像的去抖定时器归 host/todo.ts）
const lastReconcileAt = new Map()
const reconcileCallsThisTurn = new Map()

// 0.24.0：todo 镜像写入面搬进 src/host/todo.ts（纯映射 + 200ms 去抖调度）；
// 去抖定时器由模块自持，这里只注入会话状态 / 配置 / 落盘 / 时间 / agent 表。
const { writeTodoMirror, scheduleTodoMirror } = createTodoMirror({
  states,
  cfg,
  now,
  persist,
  agentOfSession,
})
function parseReconcile(raw: any) {
  const value = parseProposal(raw)
  if (!value) return null
  const resolution = String(value.resolution || '')
  if (!['adopt-todo', 'keep-board', 'merge'].includes(resolution)) return null
  const board = isObject(value.board) ? value.board : {}
  const changes = Array.isArray(board.changes) ? board.changes : []
  const todo = isObject(value.todo) ? value.todo : {}
  return {
    resolution,
    board: { changes },
    todo: Array.isArray(todo.todos) ? { todos: todo.todos } : undefined,
    note: String(value.note || '').slice(0, 200),
  }
}


async function maybeReconcileTodo(sid: any, incomingTodos: any, incomingHash: any) {
  if (String(cfg.todoSync || '') !== 'reconcile') return
  if (!assistantReady() || !isEnabled(sid)) return
  const mirror = todoMirrorOf(states.get(sid))
  if (mirror && !mirror.unsupported && incomingHash === mirror.hash) return
  const at = now()
  if (at - (lastReconcileAt.get(sid) || 0) < Math.max(0, Number(cfg.todo.maxReconcileIntervalMs) || 0)) return
  if ((reconcileCallsThisTurn.get(sid) || 0) >= 1) return
  reconcileCallsThisTurn.set(sid, (reconcileCallsThisTurn.get(sid) || 0) + 1)
  lastReconcileAt.set(sid, at)
  const a = liveAssistant()
  const state = states.get(sid)
  const o = obsOf(sid)
  let truncatedNote = false
  const todoLines = incomingTodos.slice(0, cfg.observer.maxItems)
    .map((t: any, i: any) => `${i + 1}. [${String(t && t.status || '')}] ${String(t && t.content || '')}`)
  const lastOutput = o.outputs[o.outputs.length - 1]
  const lines = [
    '进度板（真相源）：',
    ...renderChecklist(state, cfg.observer.maxItems),
    '官方 todo（外部改动）：',
    ...todoLines,
    lastOutput ? `最近输出：${lastOutput.text}` : '最近输出：—',
    o.tools.length ? `最近动作：${o.tools.slice(-cfg.observer.maxTools).map(toolLabel).join(' → ')}` : '最近动作：—',
  ]
  try {
    const { raw } = await callAssistantChain({ system: TODO_RECONCILE_SYSTEM, user: lines.join('\n'), a, sessionId: sid, phase: 'todo-reconcile' })
    const decision = parseReconcile(raw)
    if (!decision) throw new Error('reconcile-unparsable')
    if (decision.resolution === 'adopt-todo') {
      const prune = mirrorComplete(state, incomingTodos)
      await applyChanges({ sessionId: sid, changes: todoItemsToBoardChanges(state, incomingTodos, { prune }), origin: 'assistant' })
      if (!prune) truncatedNote = true
    } else if (decision.resolution === 'merge') {
      const g = applyAssistantSlotChanges(state, sid, decision, a)
      if (g.count > 0) await applyChanges({ sessionId: sid, changes: g.changes, origin: 'assistant', ackUserRevision: g.ackUserRevision })
      if (g.droppedRemoves && g.droppedRemoves.length > 0) {
        o.assistantNote = (o.assistantNote ? o.assistantNote + ' · ' : '') + 'dropped-removes:' + g.droppedRemoves.length
      }
    }
    // keep-board 不改板；三支都重写镜像（落地后 todo 与板一致）。
    await writeTodoMirror(sid, now())
    o.assistantNote = `todo 裁决：${decision.resolution}${decision.note ? ' · ' + decision.note : ''}${truncatedNote ? ' · adopt-truncated' : ''}`
    o.assistantError = ''
  } catch (err) {
    // 失败/超时/坏 JSON：两侧均不改，只记错误；观察块给漂移行。
    o.assistantError = err instanceof Error && (err as any).code === 'all-unregistered'
      ? 'provider-not-registered'
      : (err instanceof Error ? err.message : String(err))
  }
}

// 通用助手传输：registered 走 llm.stream，direct 走 fetch；两条链路共用。
// 0.12.1：任何失败（超时/abort/空响应/finish 非 stop/HTTP 错/解析抛错）都落一条
// 诊断日志——没有这层，调用方只能看到「调用失败（assistant-empty）」。
/**
 * 0.18.0 R5（Phase 7）：详细版模型调用。
 * registered：透传 reasoningEffort / maxTokens，并累 reasoning-delta.text；
 * direct：追加 reasoning_effort（thinking 时 max_tokens 抬到 2000），读 message.reasoning_content；
 *   服务端不认推理字段时去掉字段重试一次（只一次，见 directChatRequest）。
 * 返回 { raw, reasoning, effort, maxTokens }；callAssistant 仍是薄包装，老调用不用改签名。
 */
async function callAssistantDetailed({ system, user, a, sessionId, phase, reasoningEffort, maxTokens }: any) {
  const effort = String(reasoningEffort || '').trim()
  const cap = Number(maxTokens) > 0 ? Math.trunc(Number(maxTokens)) : (effort ? 2000 : 600)
  const startedAt = now()
  // 0.13.0：超时按 provider 分档。本地 35B 一次 review 远超 20s，写死 20000 等于
  // 「注定超时」；显式配置（>0）永远优先，未配时才按 isLocalRouteName 分档。
  // 本地路由默认 90s、远端 30s——**必须**配套链层的 timeout-skipped 降级，
  // 否则只是把 20s 空耗换成 90s 空耗。
  const timeoutMs = assistantTimeoutPlan(a)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let raw = ''
  let reasoning = ''
  let finishReason = ''
  let httpStatus = 0
  let httpBody = ''
  try {
    if (a.mode === 'registered') {
      // system 必须走 options.system；content 必须是 ContentBlock[]（0.1.7 契约回归）。
      const stream = llm.stream({
        provider: String(a.provider),
        model: String(a.model),
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        signal: controller.signal,
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(cap > 0 && Number(maxTokens) > 0 ? { maxTokens: cap } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
      for await (const chunk of stream) {
        if (controller.signal.aborted) break
        if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
        else if (chunk && chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') reasoning += chunk.text
        else if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind) {
          finishReason = String(chunk.reason.kind)
          if (finishReason !== 'stop' && finishReason !== 'max-tokens') {
            throw new Error(`assistant finish: ${finishReason}`)
          }
        }
      }
      // 超时先到：abort 会把 stream 打断，别把「没收到内容」误报成空响应。
      if (controller.signal.aborted) throw assistantTimeoutError(timeoutMs)
      if (raw.trim() === '') throw new Error('assistant-empty')
      return { raw, reasoning, effort, maxTokens: cap }
    }
    const base = String(a.baseUrl || '').replace(/\/+$/, '')
    const post = await directChatRequest({
      baseUrl: base,
      apiKey: String(a.apiKey || ''),
      model: a.model,
      system,
      user,
      maxTokens: cap,
      effort,
      signal: controller.signal,
    })
    httpStatus = post.httpStatus
    httpBody = post.httpBody
    raw = String(post.body?.choices?.[0]?.message?.content ?? '')
    reasoning = String(post.body?.choices?.[0]?.message?.reasoning_content ?? post.body?.choices?.[0]?.message?.reasoning ?? '')
    if (raw.trim() === '') throw new Error('assistant-empty')
    return { raw, reasoning, effort, maxTokens: cap }
  } catch (err) {
    // 超时统一打码：AbortController 触发的 fetch abort 是 AbortError，必须一并识别，
    // 否则 direct 链会把「注定超时」当普通传输失败逐条重试。
    const timedOut = controller.signal.aborted || (err instanceof Error && (err as any).code === 'assistant-timeout')
    if (timedOut && err instanceof Error && (err as any).code !== 'assistant-timeout') {
      (err as any).code = 'assistant-timeout'
      err.message = `assistant-timeout: ${timeoutMs}ms 内未完成`
    }
    writeDiag('assistant', {
      phase: String(phase || 'assistant'),
      sessionId: String(sessionId || ''),
      route: diagRoute(a),
      elapsedMs: Math.max(0, now() - startedAt),
      aborted: controller.signal.aborted,
      error: diagError(err),
      httpStatus,
      finishReason,
      request: {
        systemChars: String(system || '').length,
        userChars: String(user || '').length,
        userHead: diagClip(user, 800),
      },
      response: {
        chars: raw.length,
        head: diagClip(raw, 1200),
        httpBody: diagClip(httpBody, 1200),
      },
    })
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** 既有调用面：只要 raw 文本（签名不变，老调用不用动）。 */
async function callAssistant({ system, user, a, sessionId, phase }: any) {
  const detail = await callAssistantDetailed({ system, user, a, sessionId, phase })
  return detail.raw
}

/**
 * 0.12.0：按链逐条尝试（每条各享全额 assistant.timeoutMs —— 超时计时器在
 * callAssistant 内部，链层不再套第二个 deadline）。
 * 目录可读时跳过未注册路由（省掉一次注定失败的等待）；全链都解析不到 →
 * code='all-unregistered'，调用侧沿用既有的 'provider-not-registered' 文案。
 * 全链传输失败 → code='chain-exhausted'，并落一条 assistant-chain 诊断。
 * **格式解析失败不在这里切路由**：解析在调用侧，坏 JSON 照旧记 assistantError。
 */
async function callAssistantChain({ system, user, a, sessionId, phase }: any) {
  const chain = buildAssistantChain(a)
  if (chain.length === 0) {
    const error: any = new Error('assistant-unconfigured')
    error.code = 'chain-empty'
    throw error
  }
  const failures = []
  const attempts = []
  let skipped = 0
  for (let i = 0; i < chain.length; i += 1) {
    const route = chain[i]
    const registration = route.direct === true
      ? 'known'
      : await assistantRegistration({ ...a, mode: 'registered', provider: route.provider, model: route.model })
    if (registration === 'unknown') {
      skipped += 1
      failures.push(`${route.provider}/${route.model}：未在 Settings → 模型 注册（已跳过）`)
      attempts.push({ index: i, provider: route.provider, model: route.model, skipped: true })
      continue
    }
    const args = route.direct === true
      ? { ...a, mode: 'direct', provider: '', model: route.model, baseUrl: route.baseUrl, apiKey: route.apiKey }
      : { ...a, mode: 'registered', provider: route.provider, model: route.model }
    try {
      const raw = await callAssistant({ system, user, a: args, sessionId, phase })
      return { raw, route, index: i, attempts }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      failures.push(`${route.provider || '(direct)'}/${route.model}：${message}`)
      attempts.push({ index: i, provider: route.provider, model: route.model, transport: message })
      // 0.13.0：超时是本轮「跳过」而不是「传输失败」——对注定超时的路由逐条重试
      // 只会把 minIntervalMs 的等待期整段耗光。立即停止本轮剩余路由，交回调用侧
      // 记一次指标，等下一个 minIntervalMs 窗口再试。
      if (err instanceof Error && (err as any).code === 'assistant-timeout') {
        writeDiag('assistant-chain', {
          phase: String(phase || 'assistant'),
          sessionId: String(sessionId || ''),
          skipped: 'timeout-skipped',
          timedOutAt: i,
          chain: chain.map((r) => ({ provider: r.provider, model: r.model })),
          attempts: attempts.slice(0, 12),
          request: { systemChars: String(system || '').length, userChars: String(user || '').length },
        })
        const error: any = new Error(`assistant 本轮跳过（超时）：${failures.join(' ｜ ')}`)
        error.code = 'timeout-skipped'
        error.failures = failures
        throw error
      }
    }
  }
  if (skipped === chain.length) {
    const error: any = new Error(`assistant 路由链上没有一条已注册：${failures.join(' ｜ ')}`)
    error.code = 'all-unregistered'
    error.failures = failures
    throw error
  }
  const diagFile = writeDiag('assistant-chain', {
    phase: String(phase || 'assistant'),
    sessionId: String(sessionId || ''),
    chain: chain.map((r) => ({ provider: r.provider, model: r.model })),
    attempts: attempts.slice(0, 12),
    failures: failures.slice(0, 12),
    request: {
      systemChars: String(system || '').length,
      userChars: String(user || '').length,
    },
  })
  const where = diagFile ? `（诊断已写入 ${diagFile}）` : ''
  const error: any = new Error(`assistant 路由链上没有一条给出响应：${failures.join(' ｜ ')}${where}`)
  error.code = 'chain-exhausted'
  error.failures = failures
  throw error
}

function publicSnapshot(state: any) {
  const items = state.items.slice().sort((a: any, b: any) => a.order - b.order).map(itemView)
  return {
    ok: true,
    sessionId: state.sessionId,
    revision: state.revision,
    userRevision: state.userRevision,
    agentSeenRevision: state.agentSeenRevision,
    enabled: state.enabled === true,
    pendingUserChanges: state.userChanges.filter((change: any) => change.revision > state.agentSeenRevision).length,
    updatedAt: state.updatedAt,
    persistent: fileStoreReady && !storageError.includes('失败'),
    storageError: storageError || null,
    // v0.6.2：恢复来源（null=自建板）；面板据此区分「接续板」与「新板」
    restoredFrom: isObject(state.restoredFrom) ? { ...state.restoredFrom } : null,
    items,
    summary: summarize(items),
    // v0.3.0：官方 todo 同步状态回声
    todo: (() => {
      const m = todoMirrorOf(state)
      return {
        sync: String(cfg.todoSync || 'off'),
        mirroredAt: m ? m.at : 0,
        count: m ? m.count : 0,
        total: m ? m.total : 0,
        truncated: m ? m.truncated : false,
        unsupported: m ? m.unsupported : false,
        error: m ? m.error : '',
        // 0.18.0 R2：镜像自证（listed/hidden/hiddenByStatus），面板与 /snapshot 共用一份口径。
        mirrorReport: {
          listed: m ? m.listed : 0,
          hidden: m ? Math.max(0, m.total - m.listed) : 0,
          hiddenByStatus: m ? m.hiddenByStatus : { doing: 0, blocked: 0, todo: 0, done: 0 },
          // 0.18.1 R3：被让位的 done 明细（≤8 条）与总数；面板/观察块据此说「板内保留」。
          evicted: m && Array.isArray(m.evicted) ? m.evicted : [],
          evictedTotal: m ? Math.max(0, Math.trunc(Number(m.evictedTotal) || 0)) : 0,
        },
      }
    })(),
    // 0.18.0 R3：整理建议回声（pending 时面板给「整理 N 项」按钮；applied 后由 tidyLog 支撑撤销）
    tidy: (() => {
      const pending = isObject(state.pendingTidy) ? state.pendingTidy : null
      const log = undoLogOf(state)
      const last = log.length ? log[log.length - 1] : null
      return {
        auto: opsTidyNow().auto === true,
        pending: Boolean(pending),
        pendingCount: pending && Array.isArray(pending.ops) ? pending.ops.length : 0,
        pendingAt: pending ? Math.trunc(Number(pending.at) || 0) : 0,
        lastBatchId: last ? String(last.batchId || '') : '',
        undoable: log.length,
      }
    })(),
    // /progress-goal 迷你目标域回声
    goal: state.goal ? goalView(state.sessionId) : null,
    // 辅助 LLM 的配置回声：只回非机密字段，apiKey 只回布尔
    assistant: (() => {
      const a = liveAssistant()
      return {
        enabled: assistantReady(),
        mode: a.mode || '',
        provider: String(a.provider || ''),
        baseUrl: String(a.baseUrl || ''),
        model: String(a.model || ''),
        hasApiKey: String(a.apiKey || '') !== '',
        // 0.12.0 R6：目录可读时解析不到 provider/model → 'provider-not-registered'。
        error: obsErrorOfLive() || null,
        authority: a.authority || 'both',
        minIntervalMs: Number(a.minIntervalMs) || 0,
        autoApply: a.autoApply !== false,
        // 0.12.0：回退链条数（只追加；旧客户端忽略）。0 表示只有主路由。
        fallbacks: (Array.isArray(a.fallbacks) ? a.fallbacks : []).length,
        // 0.13.0：超时跳过 / 漂移升级次数（只追加只读字段，旧客户端忽略）。
        timeoutMs: assistantTimeoutPlan(a),
        skips: (() => { const o = observersOf().get(state.sessionId); return o ? Math.trunc(Number(o.assistantSkips) || 0) : 0 })(),
        escalations: (() => { const o = observersOf().get(state.sessionId); return o ? Math.trunc(Number(o.assistantEscalations) || 0) : 0 })(),
      }
    })(),
    serverTime: now(),
    // v0.6.0：归档回声（seq 用于对账；失败只回显原因，不阻断板）
    archive: { seq: Math.trunc(Number(state.archiveSeq) || 0), error: String(state.archiveError || '') || null },
    // v0.7.0 R2：下载子进度真值（锚点版本仍 1，只追加字段；关开关即不产出）
    download: downloadView(state, now()),
    // 0.10.0：观察者显著性门回声（lastScore 供取证/反推调参；只追加只读字段，不动锚点契约/不新建 observer 条目）
    observer: (() => {
      const o = observersOf().get(state.sessionId)
      return {
        enabled: cfg.observer.enabled === true,
        detail: cfg.observer.detail === 'full' ? 'full' : 'lean',
        refreshMs: Number(cfg.observer.refreshMs) || 0,
        emitSalience: Number(cfg.observer.emitSalience) || 0,
        // 0.14.0：心跳双边界回声（只追加只读字段，锚点契约不变）
        heartbeatMaxMs: Number(cfg.observer.heartbeatMaxMs) || 0,
        heartbeatSteps: Math.max(1, Number(cfg.observer.heartbeatSteps) || 1),
        autoSyncThrottleMs: Number(cfg.observer.autoSyncThrottleMs) || 0,
        lastScore: o ? Number(o.lastScore) || 0 : 0,
      }
    })(),
  }
}

// 0.24.0：板域写入口（applyChanges / undoBatch / applyOneChange / findItem）搬进
// src/host/board.ts；宿主闭包量逐个注入（字段见 board.ts 的 BoardOpsOptions）。
// 解构出同名绑定，原有调用点一字不改。
const { findItem, adoptRequestedId, applyOneChange, applyChanges, undoBatch } = createBoardOps({
  states,
  now,
  ensureState,
  persist,
  publicSnapshot,
  normalizeStatus,
  archiveTurn: (sessionId) => archiveMemoOf(sessionId).turn,
  setPendingArchiveHint: (sessionId, hint) => { pendingArchiveHint.set(sessionId, hint) },
  notifyAnchor: (sessionId, revision) => notifyAnchor(sessionId, revision),
  scheduleTodoMirror: (sessionId) => scheduleTodoMirror(sessionId),
  scheduleArchive: (sessionId) => scheduleArchive(sessionId),
  maybeEchoBack: (sessionId) => maybeEchoBack(sessionId),
  maybeNotifyMajorChange: (sessionId, records, revision) => maybeNotifyMajorChange(sessionId, records, revision),
  noteBoardWrite: (sessionId, origin, at) => noteBoardWrite(sessionId, origin, at),
})


  function isPersistent(): boolean {
    return fileStoreReady && !storageError.includes('失败')
  }
  function storageErrorOf(): string {
    return storageError
  }
  function closeStorage(): void {
    // 文件存储无常驻句柄；写链在各自的 persist() 调用内完成刷新。
  }

  return {
    agentOfSession,
    lastReconcileAt,
    reconcileCallsThisTurn,
    restoredNudged,
    isEnabled,
    setEnabled,
    ensureState,
    persist,
    publicSnapshot,
    maybeReconcileTodo,
    callAssistantDetailed,
    callAssistantChain,
    findItem,
    adoptRequestedId,
    applyOneChange,
    applyChanges,
    undoBatch,
    isPersistent,
    storageErrorOf,
    closeStorage,
  }
}
