/**
 * 板域核心（0.24.0 从 src/index.ts 抽出）。
 *
 * 这里放「板」本身：状态形状（emptyState / ensureItemKeys / normalizeItems）、
 * 变更记录与收据（describeChange / boardDigest / 失败形态 boardFail）、撤销环
 * （appendTidyBatch / undoLogOf / setUndoLog）、以及唯一的写板入口 applyChanges
 * 与按批次撤销 undoBatch。prune / tidy 的计划与护栏也在本模块接线——调用方只拿
 * 「一批 changes」，不再各自 import planPrune/validatePrune/planTidy/validateTidy。
 *
 * 抽法（与 diag / archive-routes 同一形态）：原来这些是 `apply()` 闭包或模块级函数，
 * 直接读 `states` / `persist` / 诊断钩子等外部量。现在**外部量逐个作为参数传入**：
 *   - 纯函数直接 import util / identity / archive / prune / tidy；
 *   - 依赖宿主闭包的部分由 `createBoardOps({ ... })` 注入（now / ensureState / persist /
 *     publicSnapshot / 归档与镜像调度钩子），模块本身不持有任何宿主状态。
 *
 * 行为契约与迁移前逐字一致：revision 单调、整批全成全败（working 克隆）、
 * REVISION_CONFLICT 带 409 与快照、effectState 区分 applied/noop、撤销不覆盖批后改动。
 */

import { BOARD_STATUSES } from '../anchor.js'
import { isArchive } from '../archive.js'
import { deriveKey, findItemCandidates, suggestSimilar, normalizeTitle as normalizeIdentityTitle } from '../identity.js'
import { MAX_PRUNE_OPS, planPrune, validatePrune } from '../prune.js'
import { MAX_TIDY_OPS, planTidy, validateTidy } from '../tidy.js'
import { isObject, clone, text, finiteNumber } from './util.js'
import { isDownloadItem } from './tool-gloss.js'

/** 迁移期宽松对象：板状态 / 变更记录 / 回执共用（0.26.0 换真类型）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = Record<string, any>

/** 带 code/details 的错误形态：工具失败是返回值，但内部抛错要先结构化。 */
export interface CodedError extends Error {
  code?: string
  details?: unknown
  snapshot?: Loose
  statusCode?: number
}

// —— board 侧限额（fork 原值，不放宽；0.24.0 从 index.ts 搬入，值不变）——
export const MAX_ITEMS = 200
export const MAX_CHANGES = 50
export const MAX_USER_CHANGES = 80
export const MAX_TITLE = 180
export const MAX_TEXT = 600
export const MAX_APPROACH = 2000
export const MAX_NOTE = 1600
export const MAX_GROUP = 80
export const STATUSES = new Set<string>(BOARD_STATUSES)
/** 0.18.0 R3：整理撤销环的批次数上限。再多就记不住「这一批到底改了什么」，撤销容易撤错。 */
export const TIDY_LOG_MAX = 10
/** goal 轮数预算默认值（emptyGoal / 新目标共用）与配置允许的上限。 */
export const GOAL_DEFAULT_MAX_ROUNDS = 25
export const GOAL_MAX_ROUNDS_LIMIT = 100

/** 统一解析总目标轮次预算上限：非整数/小于 1 回落到默认 25，大于 100 截到 100。 */
export function resolveGoalMaxRounds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return GOAL_DEFAULT_MAX_ROUNDS
  return Math.min(value, GOAL_MAX_ROUNDS_LIMIT)
}

export function sessionKey(sessionId: string): string {
  return Buffer.from(sessionId, 'utf8').toString('base64url')
}

/**
 * 撤销环推进：只保留最近 max 批。抽成纯函数是为了让「12 批只剩 10 批」有独立断言，
 * 不必为了凑 12 批去构造 12 次真实写板。
 */
export function appendTidyBatch(log: Loose[] | undefined, batch: Loose, max: number = TIDY_LOG_MAX): Loose[] {
  const out = Array.isArray(log) ? log.slice() : []
  out.push(batch)
  const limit = Math.max(1, Math.trunc(Number(max) || TIDY_LOG_MAX))
  if (out.length > limit) out.splice(0, out.length - limit)
  return out
}

/**
 * 0.18.0 R4：撤销环统一。tidy 与 ops 共用一条环；旧记录写在 tidyLog 键下，
 * 读时兼容、首次规范化即搬进 undoLog（零迁移脚本）。
 */
export function undoLogOf(state: Loose): Loose[] {
  if (Array.isArray(state.undoLog)) return state.undoLog
  if (Array.isArray(state.tidyLog)) return state.tidyLog
  return []
}

export function setUndoLog(state: Loose, log: Loose[]): void {
  state.undoLog = Array.isArray(log) ? log : []
  if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog
}

export function emptyState(sessionId: string): Loose {
  const now = Date.now()
  return {
    version: 1,
    sessionId,
    revision: 0,
    userRevision: 0,
    agentSeenRevision: 0,
    enabled: false,
    createdAt: now,
    updatedAt: now,
    items: [],
    userChanges: [],
    todoMirror: null, // v0.3.0：自家镜像写入的 hash/at/count，回环识别用
    planSlug: '', // v0.5.0：显式绑定的 plan 目录名（空=按 mtime 自动选）
    goal: emptyGoal(),
    // v0.6.0：会话归档（版号 / 最近一次归档失败原因；只回显，不阻断板）
    archiveSeq: 0,
    archiveError: '',
    // 0.18.0 R4：统一撤销环（tidy 与 ops 共用；保留最近 TIDY_LOG_MAX 批，每批只记被动过的项的 before/after 快照）
    undoLog: [],
    // v0.6.2：冷启动从归档回灌的痕迹（null=自建板；读取处一律 isObject 判空，老记录零迁移）
    restoredFrom: null,
  }
}

export function newGoalId(): string {
  return `goal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function emptyGoal(): Loose {
  return {
    id: newGoalId(),
    objective: '',
    phase: 'idle',
    maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
    roundsStarted: 0,
    blockedStreak: 0,
    blockedReason: null,
    activation: 'disarmed',
    currentRound: 0, // 正在派发的轮次（attempt），0 表示无
    // F5：暂停原因。没有它，「paused」无法区分真实用户抢占 / 插件回声误判 / 用户命令 /
    // 宿主取消，排查只能靠猜。空串=从未暂停或已恢复。
    pausedReason: '',
    pausedAt: 0,
    // 0.18.1 R2：抢占诊断（只记数，不进模型上下文）。非用户来源被挡下的次数与最后一次是什么。
    preemptIgnored: 0,
    lastIgnoredKind: '',
    lastIgnoredAt: 0,
    // 0.18.3 W0：G-INV 出口诊断。stallReason = 最近一次「不派发」的原因码；
    // nextKickAt = 已排定的点火定时器到期时刻（0=无定时器）；retryCount = 已用退避档位。
    stallReason: '',
    nextKickAt: 0,
    retryCount: 0,
  }
}

export function newItemId(): string {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * v0.6.2：从归档 head 回灌板（纯函数，不碰 I/O）。
 * 触发条件：板为空，或归档 revision 比 KV 新——归档是 200ms 去抖写的，无条件覆盖会把板往回拽。
 * revision 取 max(state, archive)：版本号是用户可见的连续性指标，必须单调，绝不回到 0。
 */
export function mergeArchiveIntoState(state: Loose, archive: Loose, atMs: number = Date.now()): { adopted: boolean; reason: string; seq?: number; revision?: number } {
  if (!isObject(state) || !isArchive(archive)) return { adopted: false, reason: 'invalid' }
  const items: Loose[] = Array.isArray(archive.board && archive.board.items) ? archive.board.items as Loose[] : []
  if (items.length === 0) return { adopted: false, reason: 'empty-archive' }
  const archiveRev = Math.trunc(Number(archive.revision) || 0)
  const stateRev = Math.trunc(Number(state.revision) || 0)
  const emptyBoard = !Array.isArray(state.items) || state.items.length === 0
  if (!emptyBoard && archiveRev <= stateRev) return { adopted: false, reason: 'kv-newer' }
  const seqBase = Math.max(0, ...state.items.map((i: Loose) => Math.trunc(Number(i.order) || 0))) + 1
  state.items = items.map((item, index) => ({
    id: String(item.id || '') || newItemId(),
    title: String(item.title || '').slice(0, MAX_TITLE),
    status: STATUSES.has(item.status) ? item.status : 'todo',
    percent: Math.max(0, Math.min(100, Math.trunc(Number(item.percent) || 0))),
    current: String(item.current || '').slice(0, MAX_TEXT),
    next: String(item.next || '').slice(0, MAX_TEXT),
    approach: '',
    note: '',
    order: Number.isSafeInteger(item.order) ? item.order : seqBase + index,
    unit: typeof item.unit === 'string' ? item.unit : '',
    targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
    closedAt: Math.max(0, Math.trunc(Number(item.closedAt) || 0)),
    startedTurn: 0,
    updatedAt: Math.trunc(Number(archive.at) || atMs),
  }))
  // 归档只可能由「板已开」的会话写出（captureArchive 有 enabled 前置），所以接续时一并接续开关；
  // 否则冷启动后板有任务却静默（kickoff 被 isEnabled 挡住），用户仍要手动开板。
  if (archive.board && archive.board.enabled === true) state.enabled = true
  state.revision = Math.max(stateRev, archiveRev)
  state.userRevision = Math.max(Math.trunc(Number(state.userRevision) || 0), state.revision)
  state.agentSeenRevision = state.revision
  state.updatedAt = Math.trunc(Number(archive.at) || atMs)
  state.restoredFrom = {
    seq: Math.trunc(Number(archive.seq) || 0),
    revision: archiveRev,
    at: Math.trunc(Number(archive.at) || atMs),
    reason: String(archive.reason || ''),
    degraded: false,
    items: state.items.length,
  }
  return { adopted: true, reason: emptyBoard ? 'empty-board' : 'archive-newer', seq: state.restoredFrom.seq, revision: state.revision }
}

export function summarize(items: Loose[]): { total: number; done: number; doing: number; todo: number; blocked: number; percent: number } {
  const total = items.length
  const counts: Record<string, number> = { done: 0, doing: 0, todo: 0, blocked: 0 }
  let sum = 0
  for (const item of items) {
    counts[item.status] += 1
    sum += item.percent
  }
  return {
    total,
    done: counts.done,
    doing: counts.doing,
    todo: counts.todo,
    blocked: counts.blocked,
    percent: total === 0 ? 0 : Math.round(sum / total),
  }
}

// 0.18.0 R2：写板收据用的板指纹（只看身份/标题/状态/百分比，含 order 排序）。
// 同一块板反复写同样内容 → 同值，方便调用方判断「这次写到底改变了什么」。
export function boardDigest(items: Loose[]): string {
  const stable = JSON.stringify((Array.isArray(items) ? items : [])
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .map((item) => [String(item.id || ''), String(item.key || ''), String(item.title || ''), String(item.status || ''), Math.trunc(Number(item.percent) || 0)]))
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < stable.length; i += 1) {
    const c = stable.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0
    h2 = Math.imul(h2 + c + i, 2246822519) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

// 0.18.0 R1：key 是身份，title 只是显示字段。旧板一次性补算并保证唯一（冲突加 -2/-3 后缀），
// 按 (order,id) 的稳定顺序分配——同一份板反复读取得到同一组 key，改名不重算。
export function ensureItemKeys(items: Loose[]): void {
  const ordered = [...items].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id || '').localeCompare(String(b.id || '')))
  const used = new Set()
  for (const item of ordered) {
    let key = typeof item.key === 'string' ? item.key.trim() : ''
    if (!key) {
      key = deriveKey({ planTaskId: item.planTaskId, title: item.title })
      item.key = key
    }
    if (!used.has(key)) {
      used.add(key)
      continue
    }
    let suffix = 2
    while (used.has(`${key}-${suffix}`)) suffix += 1
    item.key = `${key}-${suffix}`
    used.add(item.key)
  }
}

export function normalizeItems(items: Loose[]): void {
  items.sort((a, b) => a.order - b.order || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))
  items.forEach((item, index) => {
    item.order = index
  })
  ensureItemKeys(items)
  // 0.18.0 R4（Phase 6）：legacy 项没有 percentChangedAt 时以 updatedAt 为准。
  // 只补缺省值、不回写来源时间：读旧储存不会把「多久没推进」判成「刚刚推进」。
  for (const item of items) {
    if (!(Number(item.percentChangedAt) > 0)) item.percentChangedAt = Number(item.updatedAt) || 0
  }
}

export function codedError(code: string, message: string, details?: unknown): CodedError {
  const error = new Error(message) as CodedError
  error.code = code
  if (isObject(details)) error.details = details
  return error
}

// 0.18.0 R2：写板失败的结构化形态。约定「工具失败是返回值」——execute 捕获后回
// {ok:false, effectState:'failed', error:{code,message,details}}：模型读到 code 与候选
// 才能一次改对；裸 throw 只会被宿主压成一句 tool call failed。
// 附带 snapshot 摘要（revision/summary）——失败时也看得到板当前状态。
export function boardFail(code: string, message: string, details?: unknown, state?: Loose): CodedError {
  const error = codedError(code, message, details)
  if (state && Array.isArray(state.items)) {
    error.snapshot = { revision: state.revision, summary: summarize(state.items.map(itemView)) }
  }
  return error
}

// 0.18.0 R2：把任意写板失败折成工具返回值（unknown 错误也兜住，套上 BAD_ARGUMENTS）。
export function boardFailureOf(error: unknown): Loose {
  const err = (error ?? {}) as CodedError
  const code = typeof err.code === 'string' && err.code ? err.code : 'BAD_ARGUMENTS'
  const message = error instanceof Error ? error.message : String(error)
  const result: Loose = { ok: false, effectState: 'failed', warnings: [], error: { code, message } }
  if (isObject(err.details)) result.error.details = err.details
  if (isObject(err.snapshot)) {
    result.revision = err.snapshot.revision
    result.summary = err.snapshot.summary
  }
  return result
}

export function normalizedKey(value: unknown): string {
  return String(value ?? '').trim().slice(0, 120)
}

// 新增时确定 key：调用方显式给的优先（同一件事在别处已有身份时沿用），否则派生一次后不再重算。
export function adoptRequestedKey(change: Loose, title: string): string {
  const wanted = normalizedKey(change.key)
  return wanted || deriveKey({ planTaskId: change.planTaskId, title })
}

// ID_NOT_FOUND 的可执行形态：带上 2–3 个近似候选（id + title），让调用方下一次就能改对。
export function idNotFound(state: Loose, change: Loose, { remove = false }: { remove?: boolean } = {}): CodedError {
  const wantedId = typeof change.id === 'string' ? change.id.trim() : ''
  const wantedKey = normalizedKey(change.key)
  const wantedTitle = typeof change.title === 'string' ? change.title.trim() : ''
  const near = wantedTitle ? suggestSimilar(state.items, wantedTitle, 3) : []
  const wanted = wantedId || wantedKey || wantedTitle || '(未提供 id/title)'
  // 删除路径保留旧文案前缀「找不到要删除的任务」，外部诊断与既有断言依赖它。
  const base = remove
    ? `找不到要删除的任务：${wanted}`
    : wantedId
      ? `找不到 id 为「${wantedId}」的任务；若要新增请同时提供 title（新增时 id 可省略，或与 title 一起传以固定 id）`
      : wantedKey
        ? `找不到 key 为「${wantedKey}」的任务；请用 id 或 title 指定，或带 title 新增`
        : '新增任务必须提供 title；更新任务必须提供 id、key 或精确 title'
  const message = near.length ? `${base}。近似候选：${near.map((c) => `${c.id}「${c.title}」`).join('；')}` : base
  return codedError('ID_NOT_FOUND', message, { id: wantedId, key: wantedKey, title: wantedTitle, candidates: near })
}

export function itemView(item: Loose): Loose {
  return {
    id: item.id,
    // 0.18.0 R1：身份随快照外露，模型下一轮可直接用 key 更新。
    key: typeof item.key === 'string' ? item.key : '',
    title: item.title,
    status: item.status,
    percent: item.percent,
    current: item.current,
    next: item.next,
    approach: item.approach || '',
    note: item.note,
    group: item.group,
    order: item.order,
    updatedAt: item.updatedAt,
    updatedBy: item.updatedBy,
    // 0.18.0 R4（Phase 6）：进度最后推进时间（legacy 项回退 updatedAt），面板/模型据此判落伍。
    percentChangedAt: Math.trunc(Number(item.percentChangedAt) || Number(item.updatedAt) || 0),
    // 0.13.0-rc.4 R5：goal 轮最后触碰轮次（旧存储缺省 0）。
    touchedRound: Math.trunc(Number(item.touchedRound) || 0),
    // v0.7.0 R2：只追加字段（锚点版本仍为 1），前端据此决定该条是否可挂子进度条。
    isDownload: isDownloadItem(item),
  }
}

export function compactValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'string' && value.length > 240) return `${value.slice(0, 240)}…`
  return value
}

export function fieldLabel(field: string): string {
  const labels: Record<string, string> = {
    title: '标题',
    status: '状态',
    percent: '百分比',
    current: '当前动作',
    next: '下一步',
    approach: '思路与实现',
    note: '备注',
    group: '分组',
    order: '顺序',
  }
  return labels[field] || field
}

export function describeChange(change: Loose): string {
  if (change.kind === 'add') {
    const details = (change.fields || [])
      .filter((field: Loose) => field.field !== 'order')
      .map((field: Loose) => `${fieldLabel(field.field)}=${JSON.stringify(compactValue(field.to))}`)
      .join('，')
    return `- [${change.itemId}] 新增任务「${change.title}」${details ? `（${details}）` : ''}`
  }
  if (change.kind === 'remove') {
    return `- [${change.itemId}] 删除任务「${change.title}」`
  }
  const fields = (change.fields || [])
    .filter((field: Loose) => field.field !== 'order')
    .map(
      (field: Loose) =>
        `${fieldLabel(field.field)}：${JSON.stringify(compactValue(field.from))} → ${JSON.stringify(compactValue(field.to))}`,
    )
    .join('；')
  return `- [${change.itemId}] 「${change.title}」${fields ? `：${fields}` : ''}`
}

/**
 * prune / tidy 接线（0.24.0）。
 *
 * 计划与护栏本来就是 `src/prune.ts` / `src/tidy.ts` 的纯函数；搬进板域后，调用方
 * （HTTP ops 路由、自动整理）只拿「一个计划 + 一份护栏结论」或「一批 changes」，
 * 不再各自 import planPrune/validatePrune/planTidy/validateTidy——两处入口（ops 的 tidy
 * 与时间引擎的 maybeAutoTidy）也就不会再出现「漏跑护栏」的漂移。
 */

/** 计划 + 护栏结论：调用方只看 check.ok / planned.ops。 */
export interface BoardPlan {
  planned: Loose
  check: Loose
}

export interface BoardPruneOptions {
  keep?: number
  olderThanDays?: number
}

/** 已完成项清理计划（确定性、零 token；单批上限 MAX_PRUNE_OPS）。 */
export function planBoardPrune(items: Loose[], options: BoardPruneOptions, planTasks: Loose[]): BoardPlan {
  const planned = planPrune(items, {
    keep: options.keep ?? 0,
    olderThanDays: options.olderThanDays ?? 0,
    planTasks,
  })
  const check = validatePrune(planned.ops, items, { maxOps: MAX_PRUNE_OPS })
  return { planned, check }
}

/** prune 计划 → applyChanges 的 changes（集合语义，limit 由调用方放宽到 MAX_PRUNE_OPS）。 */
export function pruneChangesOf(planned: Loose): Loose[] {
  return planned.ops.map((entry: Loose) => ({ id: entry.id, remove: true }))
}

/** 整理计划（planTidy 规则 + validateTidy 护栏；单批上限 MAX_TIDY_OPS）。 */
export function planBoardTidy(items: Loose[], planTasks: Loose[], maxOps: number = MAX_TIDY_OPS): BoardPlan {
  const planned = planTidy(items, { planTasks, maxOps })
  const check = validateTidy(planned.ops, items, { maxOps })
  return { planned, check }
}

/** tidy 计划 → applyChanges 的 changes（add / remove / done 三支）。 */
export function tidyChangesOf(planned: Loose): Loose[] {
  return planned.ops.map((entry: Loose) => {
    if (entry.kind === 'add') return { title: String(entry.title || ''), key: String(entry.key || ''), status: 'todo' }
    if (entry.kind === 'remove') return { id: String(entry.id || ''), remove: true }
    return { id: String(entry.id || ''), status: 'done', percent: 100 }
  })
}

/** applyChanges 的入参（原闭包解构签名，逐字段同名）。 */
export interface ApplyChangesInput {
  sessionId: string
  changes: Loose[]
  origin: string
  expectedRevision?: number
  ackUserRevision?: number
  limit?: number
}

/**
 * 写板入口要用到的宿主闭包量。全部由 `apply()` 构造时注入，模块不持有宿主状态；
 * 回调写成箭头函数，所以定义顺序无关（真正被调用时闭包里的绑定都已初始化）。
 */
export interface BoardOpsOptions {
  /** sessionId → 板状态（唯一真源）。 */
  states: Map<string, Loose>
  /** 当前毫秒时间（宿主注入，便于测试夹时间）。 */
  now: () => number
  /** 按需建/取会话状态（index.ts 的 ensureState）。 */
  ensureState: (sessionId: string) => Loose
  /** 落盘（失败走 storageError，不抛）。 */
  persist: (sessionId: string) => unknown
  /** 公开快照（面板/锚点/HTTP 共用同一份口径）。 */
  publicSnapshot: (state: Loose) => Loose
  /** 状态词表归一（todo|doing|done|blocked 的别名入口，仍在 index.ts）。 */
  normalizeStatus: (raw: unknown) => string | undefined
  /** 板项所属会话当前 turn（归档元数据用）。 */
  archiveTurn: (sessionId: string) => number
  /** 归档提示去抖表（origin=tidy/prune 出具批次号）。 */
  setPendingArchiveHint: (sessionId: string, hint: Loose) => void
  /** 锚点订阅推送（持久化后按 revision 去重）。 */
  notifyAnchor: (sessionId: string, revision: number) => void
  /** todo 镜像调度（200ms 去抖）。 */
  scheduleTodoMirror: (sessionId: string) => void
  /** 会话归档调度（同 revision 归并一版）。 */
  scheduleArchive: (sessionId: string) => void
  /** planSync='sync' 时的 tasks.md 回勾。 */
  maybeEchoBack: (sessionId: string) => unknown
  /** 结构性变更 → 输入队列提醒；返回 'sent' | 'merged' | 'none'。 */
  maybeNotifyMajorChange: (sessionId: string, records: Loose[], revision: number) => string
  /** 记一次「模型已看板」（重置催办计时）。 */
  noteBoardWrite: (sessionId: string, origin: string, at: number) => void
}

/** createBoardOps 的返回面：index.ts 只解构这几个名字，调用点无需改写。 */
export interface BoardOps {
  findItem: (state: Loose, change: Loose) => Loose
  adoptRequestedId: (change: Loose) => string
  applyOneChange: (state: Loose, change: Loose, origin: string, at: number, records: Loose[], warnings: string[]) => void
  applyChanges: (input: ApplyChangesInput) => Promise<Loose>
  undoBatch: (sessionId: string, batchId: string) => Promise<Loose>
}

/** 组装板域写入口（applyChanges / undoBatch / applyOneChange）。 */
export function createBoardOps(options: BoardOpsOptions): BoardOps {
  const {
    states, now, ensureState, persist, publicSnapshot, normalizeStatus, archiveTurn,
    setPendingArchiveHint, notifyAnchor, scheduleTodoMirror, scheduleArchive, maybeEchoBack,
    maybeNotifyMajorChange, noteBoardWrite,
  } = options


  function findItem(state: Loose, change: Loose): Loose {
    // 0.18.0 R1：id → key → 归一标题。id 给了但板上没有时继续用 key/title 兜底——
    // 模型常在新增时自编语义 id，下一步又拿它更新（原兜底动机保留）。
    // 多义返回 { item: null, candidates }：绝不静默取第一个（旧实现按原始 title 精确比对，
    // 空白/截断差异会漏命中，同一条被反复新增）。
    return findItemCandidates(state.items, {
      id: typeof change.id === 'string' ? change.id.trim() : '',
      key: normalizedKey(change.key),
      title: typeof change.title === 'string' ? change.title : '',
    })
  }

  /**
   * 新增时把调用方自带的 id 收下（清洗后使用），这样"下一步用同一个 id 更新"能命中。
   * 不做占用检查：findItem 按 id 命中就走编辑分支，重复 id 根本到不了这里。
   */
  function adoptRequestedId(change: Loose): string {
    if (typeof change.id !== 'string' || !change.id.trim()) return newItemId()
    return change.id.trim().slice(0, 120) || newItemId()
  }

  function applyOneChange(state: Loose, change: unknown, origin: string, at: number, records: Loose[], warnings: string[]): void {
    if (!isObject(change)) throw codedError('BAD_CHANGE', 'changes 的每一项必须是对象', { kind: typeof change })
    // 0.18.0 R2：删除有两种方言。schema 早就写着「kind:remove 与 remove:true 等价」，
    // 实现却只认 remove:true——传 kind:'remove' 会掉进编辑分支，字段全空 → 静默 noop。
    const remove = change.remove === true || (typeof change.kind === 'string' && change.kind.trim() === 'remove')
    const found = findItem(state, change)
    if (found.item === null) {
      const wanted = normalizeIdentityTitle(change.title || change.key || change.id)
      throw codedError('AMBIGUOUS_TITLE', `标题「${wanted}」对应多个任务，请用 id 或 key 指定`, {
        candidates: found.candidates.slice(0, 5),
      })
    }
    const existing = found.item

    if (remove) {
      if (!existing) throw idNotFound(state, change, { remove: true })
      state.items = state.items.filter((item: Loose) => item.id !== existing.id)
      records.push({ kind: 'remove', itemId: existing.id, title: existing.title, fields: [] })
      return
    }

    const hasTitle = typeof change.title === 'string' && change.title.trim()
    if (!existing && !hasTitle) {
      throw idNotFound(state, change)
    }

    if (!existing) {
      if (state.items.length >= MAX_ITEMS) throw new Error(`任务数量已达到上限 ${MAX_ITEMS}`)
      const title = text(change.title, MAX_TITLE)
      if (!title) throw new Error('任务标题不能为空')
      // 新增分支同样吃别名（PTC 词表 pending/in_progress/completed）；无法识别时
      // 落默认 todo 并回 warning——与编辑分支的宽容策略保持一致。
      const statusRaw = normalizeStatus(change.status)
      if (typeof change.status === 'string' && statusRaw === undefined) {
        warnings.push(`status "${change.status}" 无法识别（已按 todo 处理，合法值 todo|doing|done|blocked）`)
      }
      const status = statusRaw ?? 'todo'
      const percent = status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(finiteNumber(change.percent) ?? 0)))
      const item = {
        id: adoptRequestedId(change),
        // 0.18.0 R1：身份写在新增时，之后编辑一律不重算（改名不改身份）。
        key: adoptRequestedKey(change, title),
        title,
        status,
        percent,
        current: text(change.current, MAX_TEXT) || '',
        next: text(change.next, MAX_TEXT) || '',
        approach: text(change.approach, MAX_APPROACH) || '',
        note: text(change.note, MAX_NOTE) || '',
        group: text(change.group, MAX_GROUP) || '',
        order: state.items.length,
        updatedAt: at,
        updatedBy: origin,
        // 0.18.0 R4：新增项此刻就是「进度刚推进」。
        percentChangedAt: at,
        // v0.6.0：归档侧元数据（closedAt 用于 done 倒序；startedTurn 用 turn 数判未闭合单元）
        closedAt: 0,
        unit: '',
        targetTurns: 2,
        startedTurn: archiveTurn(state.sessionId),
        // 0.13.0-rc.4 R5：goal 轮内记录最后触碰轮次；旧存储缺省 0（不算陈旧）。
        touchedRound: state.goal && state.goal.phase === 'active' ? Math.trunc(Number(state.goal.currentRound) || 0) : 0,
      }
      state.items.push(item)
      records.push({
        kind: 'add',
        itemId: item.id,
        title: item.title,
        fields: [
          { field: 'status', from: null, to: item.status },
          { field: 'percent', from: null, to: item.percent },
        ],
      })
      return
    }

    const fields: Loose[] = []
    function record(field: string, from: unknown, to: unknown): void {
      if (Object.is(from, to)) return
      fields.push({ field, from, to })
    }

    if (typeof change.title === 'string') {
      const nextTitle = text(change.title, MAX_TITLE)
      if (!nextTitle) throw new Error('任务标题不能为空')
      record('title', existing.title, nextTitle)
      existing.title = nextTitle
    }

    if (typeof change.status === 'string') {
      // PTC 通道（run_code 内 tools.progress_update）绕过工具 JSON Schema，模型会按
      // 官方 todo 词表传 pending/in_progress/completed。词表归一；归一失败只跳过该
      // 字段并记 warning——不为了一个词表错就让整批 changes 全灭（会话 1969 实测）。
      // 注意：这里**只对 status 宽容**。remove 找不到目标、新增缺 title、percent 非
      // 数字仍抛错——那些是真 bug，静默会掩盖。
      const normalized = normalizeStatus(change.status)
      if (normalized === undefined) {
        warnings.push(`status "${change.status}" 无法识别（已忽略，合法值 todo|doing|done|blocked）`)
      } else {
        record('status', existing.status, normalized)
        existing.status = normalized
        if (normalized === 'done') {
          record('percent', existing.percent, 100)
          existing.percent = 100
          if (!existing.closedAt) existing.closedAt = at
        } else {
          existing.closedAt = 0
          if (normalized === 'doing') existing.startedTurn = archiveTurn(state.sessionId)
        }
        if (state.goal && state.goal.phase === 'active') existing.touchedRound = Math.trunc(Number(state.goal.currentRound) || 0)
      }
    }

    if (change.percent !== undefined) {
      const value = finiteNumber(change.percent)
      if (value === undefined) throw new Error('percent 必须是 0–100 的数字')
      const nextPercent = Math.max(0, Math.min(100, Math.round(value)))
      record('percent', existing.percent, nextPercent)
      existing.percent = nextPercent
    }

    if (existing.status === 'done' && existing.percent !== 100) {
      record('percent', existing.percent, 100)
      existing.percent = 100
    }

    const limited: Array<[string, number]> = [
      ['current', MAX_TEXT],
      ['next', MAX_TEXT],
      ['approach', MAX_APPROACH],
      ['note', MAX_NOTE],
      ['group', MAX_GROUP],
    ]
    for (const [field, max] of limited) {
      if (typeof change[field] === 'string') {
        const nextValue = text(change[field], max) || ''
        record(field, existing[field], nextValue)
        existing[field] = nextValue
      }
    }

    if (change.order !== undefined) {
      const nextOrder = finiteNumber(change.order)
      if (nextOrder === undefined) throw new Error('order 必须是数字')
      record('order', existing.order, nextOrder)
      existing.order = nextOrder
    }

    if (fields.length > 0) {
      existing.updatedAt = at
      existing.updatedBy = origin
      // 0.18.0 R4（Phase 6）：只有 percent/status 实质变化才推进 percentChangedAt；
      // 只改 current/note 不算「有进展」，否则停摆项永远判不出来。
      if (fields.some((entry) => entry.field === 'percent' || entry.field === 'status')) {
        existing.percentChangedAt = at
      }
      records.push({ kind: 'edit', itemId: existing.id, title: existing.title, fields })
    }
  }

  async function applyChanges({ sessionId, changes, origin, expectedRevision, ackUserRevision, limit }: ApplyChangesInput): Promise<Loose> {
    const applyStartedAt = now()
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
      throw boardFail('INVALID_SESSION', '无效的 sessionId', { sessionId: String(sessionId ?? '').slice(0, 60) })
    }
    if (!Array.isArray(changes)) throw boardFail('INVALID_CHANGES', 'changes 必须是数组', { kind: typeof changes })
    // 0.18.2：limit 只给本地确定性动作（prune）用——集合语义不该被模型面的 50 条上限挡住；
    // 模型工具面 / ops 提案仍走 MAX_CHANGES。
    const numericLimit = finiteNumber(limit)
    const changeLimit = Math.max(1, Math.trunc(numericLimit === undefined ? MAX_CHANGES : Math.min(MAX_PRUNE_OPS, numericLimit)))
    if (changes.length > changeLimit) throw boardFail('TOO_MANY_CHANGES', `一次最多提交 ${changeLimit} 项改动`, { max: changeLimit, got: changes.length })
    if (expectedRevision !== undefined && finiteNumber(expectedRevision) === undefined) {
      throw boardFail('INVALID_EXPECTED_REVISION', 'expectedRevision 必须是数字', { expectedRevision: String(expectedRevision).slice(0, 40) })
    }

    const state = ensureState(sessionId)
    if (expectedRevision !== undefined && expectedRevision !== state.revision) {
      // 0.18.0 R2：冲突回「你看到的版本 / 板上版本 / 板指纹」——刷新后能确认没漏写。
      const error = boardFail('REVISION_CONFLICT', '进度板已被更新，请先刷新再提交', {
        expectedRevision: Math.round(finiteNumber(expectedRevision) as number),
        revision: state.revision,
        boardDigest: boardDigest(state.items),
      }, state)
      error.statusCode = 409
      error.snapshot = publicSnapshot(state)
      throw error
    }

    // 0.18.0 R3（Phase 5）：整理是可撤销的——动手之前先留全字段快照（只留被这一批动过的项）。
    const beforeById = (origin === 'tidy' || origin === 'ops' || origin === 'prune') ? new Map(state.items.map((item: Loose) => [item.id, JSON.parse(JSON.stringify(item))])) : null
    // 批量改动在一次性克隆上验证并应用：半途失败会经由 HTTP 重试与 409 重放
    // 变成重复或半应用任务（board 原教训，原样保留）。
    const working = clone(state)
    const records: Loose[] = []
    const warnings: string[] = []
    const at = now()
    for (const change of changes) {
      try {
        applyOneChange(working, change, origin, at, records, warnings)
      } catch (error) {
        // 0.18.0 R2：整批回退（working 是克隆，state 未动）。失败也带上板现状摘要，
        // 调用方不用为了「现在几版」再查一次快照。
        const err = error as CodedError
        if (!err.snapshot) err.snapshot = { revision: state.revision, summary: summarize(state.items.map(itemView)) }
        throw err
      }
    }

    // 0.18.0 R2：零改动不能静默成功。典型事故：把删除写成 remove:false / kind 拼错 /
    // 只传 id 不传字段——模型以为写进去了，板一个字没动，下一步继续按旧状态推理。
    // changes=[] 是「确认已看板」，不算零改动，不给这条 warning。
    const effectState = records.length > 0 ? 'applied' : 'noop'
    if (changes.length > 0 && records.length === 0) {
      warnings.push('没有字段变化；删除请传 remove:true（或 kind:"remove"）')
    }
    const verified = { added: 0, edited: 0, removed: 0 }
    for (const record of records) {
      if (record.kind === 'add') verified.added += 1
      else if (record.kind === 'edit') verified.edited += 1
      else if (record.kind === 'remove') verified.removed += 1
    }

    // 0.18.0 R3（Phase 5）：origin='tidy' 的整批改动写进撤销环。after 快照用于 undoTidy 判断
    // 「批后是否又被改过」——改过的条目不覆盖，回 undo-partial 明细（绝不静默吞掉）。
    let undoBatchId = ''
    const wantsUndoBatch = (origin === 'tidy' && records.length > 0) ||
      (origin === 'prune' && records.length > 0) ||
      (origin === 'ops' && records.some((record) => record.kind === 'remove'))
    if (wantsUndoBatch) {
      const afterById = new Map(working.items.map((item: Loose) => [item.id, item]))
      const beforeMap = beforeById as Map<string, Loose>
      const log = undoLogOf(working)
      const batch = {
        batchId: newItemId(),
        at,
        revision: working.revision + 1,
        origin: origin === 'ops' ? 'ops' : (origin === 'prune' ? 'prune' : 'tidy'),
        records: records.map((record) => ({
          kind: record.kind,
          itemId: record.itemId,
          title: record.title,
          before: record.kind === 'add' ? null : (beforeMap.get(record.itemId) || null),
          after: record.kind === 'remove' ? null : (afterById.get(record.itemId) ? JSON.parse(JSON.stringify(afterById.get(record.itemId))) : null),
        })),
      }
      setUndoLog(working, appendTidyBatch(log, batch, TIDY_LOG_MAX))
      if (origin === 'tidy') setPendingArchiveHint(sessionId, { reason: 'tidy', batchId: batch.batchId })
      if (origin === 'prune') setPendingArchiveHint(sessionId, { reason: 'prune', batchId: batch.batchId })
      undoBatchId = batch.batchId
    }

    let revisionChanged = false
    let notice = 'none'
    if (records.length > 0) {
      working.revision += 1
      working.updatedAt = at
      normalizeItems(working.items)
      for (const record of records) {
        if (record.kind !== 'edit') continue
        const orderField = record.fields.find((field: Loose) => field.field === 'order')
        if (orderField) {
          const after = working.items.find((item: Loose) => item.id === record.itemId)
          if (after) orderField.to = after.order
        }
      }
      if (origin === 'user') {
        working.userRevision = working.revision
        for (const record of records) working.userChanges.push({ revision: working.revision, at, ...record })
        if (working.userChanges.length > MAX_USER_CHANGES) {
          working.userChanges.splice(0, working.userChanges.length - MAX_USER_CHANGES)
        }
      }
      revisionChanged = true
    }

    if (origin === 'agent' && ackUserRevision !== undefined) {
      const ack = finiteNumber(ackUserRevision)
      if (ack !== undefined) {
        working.agentSeenRevision = Math.max(working.agentSeenRevision, Math.min(working.userRevision, Math.round(ack)))
      }
    }

    const wasGoalComplete = Boolean(working.goal && working.goal.phase === 'complete')
    let goalReopened = false
    if (revisionChanged || (origin === 'agent' && ackUserRevision !== undefined)) {
      // 0.18.0 R2：排障埋点——只在存储记录里，不进 publicSnapshot（不占模型上下文）。
      working.timing = {
        lastApplyMs: Math.max(0, Math.round(now() - applyStartedAt)),
        lastAt: now(),
        lastRecords: records.length,
      }
      states.set(sessionId, working)
      await persist(sessionId)
      // 0.12.0 R2：persist 里的 enforceGoalComplete 可能把 complete 回退成 active。
      goalReopened = wasGoalComplete && Boolean(working.goal && working.goal.phase === 'active' && working.goal.reopenReason)
      // 锚点订阅：持久化后按 revision 去重推送（同一 revision 不重复）。
      if (revisionChanged) notifyAnchor(sessionId, working.revision)
      // 唯一写板入口：持久化之后调度 todo 镜像（200ms 去抖，off 时直接返回）。
      if (revisionChanged) scheduleTodoMirror(sessionId)
      // v0.6.0：同 revision 归并成一版归档（200ms 去抖，同 revision 已归档则跳过）。
      if (revisionChanged) scheduleArchive(sessionId)
      // v0.5.0：sync 模式下把已完成的项回勾到 tasks.md（默认 read 时内部直接返回 0）。
      if (revisionChanged) {
        try { maybeEchoBack(sessionId) } catch (_err) {}
      }
      // v0.7.0 R4：用户或侧边栏 LLM 操作把板改出了结构性变化 → 落输入队列提醒。
      // 主模型自己写板（origin='agent'）不提醒——它知道刚写了什么；观察者自动同步也不提醒。
      if ((origin === 'user' || origin === 'ops') && records.length > 0) {
        try { notice = maybeNotifyMajorChange(sessionId, records, working.revision) } catch (_err) {}
      }
    }
    // 任何 agent 调用（含 changes=[] 确认）都算一次"模型已看板"：重置催办计时；
    // 观察者自己的 autoSync（origin='observer'）只刷新板新鲜度，不抵消模型催办。
    if (origin === 'agent' || revisionChanged) noteBoardWrite(sessionId, origin, at)

    const changed = records.map((record) => {
      if (record.kind === 'remove') return { id: record.itemId, title: record.title, removed: true }
      return {
        id: record.itemId,
        title: record.title,
        change: record.kind,
        fields: record.fields.map((field: Loose) => field.field),
      }
    })
    return {
      snapshot: publicSnapshot(working),
      changed: changed.filter(Boolean),
      warnings,
      notified: notice === 'sent',
      noticeMerged: notice === 'merged',
      goalReopened,
      // 0.18.0 R2：写板收据。effectState 区分「真的写了」与「什么都没变」，
      // verified 是计数 + 板指纹，调用方不必自己 diff 快照就能自证结果。
      effectState,
      verified: { ...verified, boardDigest: boardDigest(working.items) },
      // 0.18.0 R4：撤销批次号（tidy/ops 共用环）。tidyBatchId 保留给旧调用方，新调用方读 undoBatchId。
      tidyBatchId: origin === 'tidy' ? undoBatchId : '',
      undoBatchId,
    }
  }

  /**
   * 0.18.0 R3（Phase 5）：按 batchId 逐字还原一批整理。批后被改过的条目记 undo-partial
   * 并列出——撤销不许覆盖人或模型在整理之后做的正确改动。
   */
  async function undoBatch(sessionId: string, batchId: string): Promise<Loose> {
    if (typeof sessionId !== 'string' || !sessionId) throw boardFail('INVALID_SESSION', '无效的 sessionId', {})
    const state = ensureState(sessionId)
    const id = String(batchId || '').trim()
    if (!id) throw boardFail('INVALID_BATCH', '缺少 batchId', {})
    const log = undoLogOf(state)
    const batch = log.find((entry) => isObject(entry) && String(entry.batchId || '') === id)
    if (!batch) {
      throw boardFail('BATCH_NOT_FOUND', '找不到该整理批次（可能已被后续批次挤出撤销环）', { batchId: id, batches: log.map((entry) => String(entry.batchId || '')).slice(-TIDY_LOG_MAX) }, state)
    }
    const working = clone(state)
    const restored = []
    const partial = []
    const records: Loose[] = Array.isArray(batch.records) ? batch.records.slice().reverse() : []
    for (const record of records) {
      const itemId = String(record.itemId || '')
      const current = working.items.find((item: Loose) => item.id === itemId)
      const afterKey = record.after ? JSON.stringify(record.after) : ''
      if (record.kind === 'add') {
        if (!current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'missing' }); continue }
        if (afterKey !== JSON.stringify(current)) { partial.push({ id: itemId, title: current.title, reason: 'changed-after-tidy' }); continue }
        working.items = working.items.filter((item: Loose) => item.id !== itemId)
        restored.push(itemId)
        continue
      }
      if (record.kind === 'remove') {
        if (current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'already-present' }); continue }
        if (!isObject(record.before)) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'no-snapshot' }); continue }
        working.items.push(clone(record.before))
        restored.push(itemId)
        continue
      }
      if (!current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'missing' }); continue }
      if (afterKey !== JSON.stringify(current)) { partial.push({ id: itemId, title: current.title, reason: 'changed-after-tidy' }); continue }
      if (!isObject(record.before)) { partial.push({ id: itemId, title: current.title, reason: 'no-snapshot' }); continue }
      Object.assign(current, clone(record.before))
      restored.push(itemId)
    }
    if (restored.length === 0) {
      return { ok: true, undone: 0, partial, batchId: id, revision: state.revision, snapshot: publicSnapshot(state) }
    }
    working.revision += 1
    working.updatedAt = now()
    setUndoLog(working, log.filter((entry) => String(entry.batchId || '') !== id))
    normalizeItems(working.items)
    states.set(sessionId, working)
    await persist(sessionId)
    notifyAnchor(sessionId, working.revision)
    scheduleTodoMirror(sessionId)
    scheduleArchive(sessionId)
    return { ok: true, undone: restored.length, partial, batchId: id, revision: working.revision, snapshot: publicSnapshot(working) }
  }

  return { findItem, adoptRequestedId, applyOneChange, applyChanges, undoBatch }
}
