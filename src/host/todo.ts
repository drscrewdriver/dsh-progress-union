/**
 * 官方 todo 镜像域（0.24.0 从 src/index.ts 抽出）。
 *
 * 三块内容：
 *  1. 纯映射：板 → 官方 todo（boardToTodos / hashTodos）、预算与自证（mirrorBudget）、
 *     回灌（todoItemsToBoardChanges）、镜像完整性与镜像回声（mirrorComplete / todoMirrorOf）。
 *  2. 写入：`agent.session.append('todo/write', …)` 与 200ms 去抖调度——闭包量由
 *     `createTodoMirror({ ... })` 注入（states / cfg / persist / now / agent 表）。
 *  3. 裁决输入：maybeReconcileTodo 仍留在 index.ts（要调 LLM 链与 applyChanges），
 *     这里只提供它需要的纯函数与写入口。
 *
 * 行为契约与迁移前逐字一致：镜像只写官方 todo、不碰板；busy 时如实回 unsupported；
 * 镜像不完整时一律不 prune（缺席项可能只是被上限让位的 done）。
 */

import { buildMirror, parseMirrorContent, selectMirrorItems } from '../mirror.js'
import { normalizeTitle as normalizeIdentityTitle } from '../identity.js'
import { MAX_CHANGES, MAX_TITLE, type Loose } from './board.js'
import { isObject, text, finiteNumber } from './util.js'

// 0.13.0-rc.4：镜像上限与单次改动上限同源；>50 显式标截断，不静默丢弃。
export const MIRROR_MAX_ITEMS = MAX_CHANGES

/** 被上限隐藏的项按状态分布（自证用，四项都非负）。 */
export interface HiddenByStatus {
  doing: number
  blocked: number
  todo: number
  done: number
}

export interface TodoEntry {
  content: string
  status: string
}


// —— v0.3.0：板 → 官方 todo 的纯映射 ——
// 0.18.0 R2：委托 mirror.buildMirror——状态优先选片（doing 不再被条数预算挤出窗口）、
// 富 content（百分比/当前动作/阻塞）、仅首条 doing → in_progress、content 去重。
export function boardToTodos(state: Loose, maxItems: number, opts?: { rich?: boolean }): TodoEntry[] {
  return buildMirror(state, maxItems, { rich: Boolean(opts && opts.rich) }).todos as TodoEntry[]
}

// 稳定内容哈希（顺序敏感）：同一批 todos 同值，顺序变化不同值。
export function hashTodos(todos: TodoEntry[] | undefined): string {
  const stable = JSON.stringify((Array.isArray(todos) ? todos : []).map((t) => [String(t && t.content || ''), String(t && t.status || '')]))
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < stable.length; i += 1) {
    const c = stable.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0
    h2 = Math.imul(h2 + c + i, 2246822519) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

/**
 * 0.13.0-rc.4 R1：镜像预算纯函数。
 * limit = 调用方配置上限（0 = MIRROR_MAX_ITEMS），再与板项数取 min；
 * truncated=true 表示板项数超过 limit（多余项不进官方 todo，必须显式上报）。
 */
export function mirrorBudget(state: Loose, cfgRef: Loose): { limit: number; total: number; truncated: boolean; hiddenByStatus: HiddenByStatus } {
  const total = Array.isArray(state && state.items) ? state.items.length : 0
  const configured = Math.trunc(Number(cfgRef && cfgRef.todo && cfgRef.todo.maxMirrorItems) || 0)
  const ceiling = configured > 0 ? Math.min(configured, MIRROR_MAX_ITEMS) : MIRROR_MAX_ITEMS
  const limit = Math.min(total, ceiling)
  // 0.18.0 R2：预算必须自报被隐藏项的状态分布（调用方/面板据此区分「没有」与「被截断」）。
  const { hiddenByStatus } = selectMirrorItems(state, limit)
  return { limit, total, truncated: total > limit, hiddenByStatus }
}

// 0.18.0 R2：镜像回灌纯函数（模块级导出以便断言回环；调用方在 apply() 内）。
export function todoItemsToBoardChanges(state: Loose, todos: Loose[], opts?: { prune?: boolean }): Loose[] {
  const byTitle = new Map()
  for (const item of state.items) {
    const title = normalizeIdentityTitle(item.title, MAX_TITLE)
    if (title && !byTitle.has(title)) byTitle.set(title, item)
  }
  const titleKeys = [...byTitle.keys()]
  // 镜像 content 上限 120 字，长标题会被截断；回灌时用「解析出的标题是板上标题的前缀」兜底命中，
  // 太短的标题不做前缀匹配（避免「B9」这类前缀吞掉多条）。
  const matchItem = (title: string): Loose | undefined => {
    const exact = byTitle.get(title)
    if (exact) return exact
    if (title.length < 8) return undefined
    let hit
    for (const key of titleKeys) {
      if (!key.startsWith(title)) continue
      if (hit) return undefined
      hit = byTitle.get(key)
    }
    return hit
  }
  const changes: Loose[] = []
  const seen = new Set<string>()
  for (const t of Array.isArray(todos) ? todos : []) {
    if (changes.length >= MAX_CHANGES) break
    if (!isObject(t)) continue
    // 0.18.0 R2：先解析富镜像串（title · % · 当前：… · 阻塞），再归一标题命中；
    // 解析失败（无标题）不猜，交既有 reconcile/漂移裁决。
    const parsed = parseMirrorContent(text(String(t.content ?? ''), MAX_TITLE + 48))
    const title = normalizeIdentityTitle(parsed.title, MAX_TITLE)
    if (!title || seen.has(title)) continue
    seen.add(title)
    const st = String(t.status || '')
    // 官方槽位只有 completed/in_progress/pending：doing 镜像带百分比、blocked 镜像带「阻塞」，
    // 回环时据此还原状态，避免把其余 doing 降级成 todo。
    const status = st === 'completed' ? 'done'
      : st === 'in_progress' ? 'doing'
        : parsed.blocked ? 'blocked'
          : parsed.percent !== undefined ? 'doing'
            : 'todo'
    const existing = matchItem(title)
    if (existing) {
      const change: Loose = { id: existing.id, status }
      if (status === 'doing' && parsed.percent !== undefined && parsed.percent !== existing.percent) change.percent = parsed.percent
      changes.push(change)
    } else {
      const change: Loose = { title, status }
      if (status === 'doing' && parsed.percent !== undefined) change.percent = parsed.percent
      changes.push(change)
    }
  }
  // R2：删除只在显式 prune 时发生，且跳过用户手改项。
  // 0.18.1 R3：镜像不完整（incoming 条数少于板项数）时一律不 prune——缺席项可能是被上限
  // 让位的 done，删掉就是「静默丢板」。这条判定挂在纯函数里，调用方漏判也不会误删。
  const mirrorCompleteInput = Array.isArray(todos) && todos.length >= state.items.length
  if (opts && opts.prune === true && mirrorCompleteInput) {
    for (const item of state.items) {
      if (changes.length >= MAX_CHANGES) break
      const itemTitle = normalizeIdentityTitle(item.title, MAX_TITLE)
      if (seen.has(itemTitle) || [...seen].some((t) => t.length >= 8 && itemTitle.startsWith(t))) continue
      if (item.updatedBy === 'user') continue
      changes.push({ id: item.id, remove: true })
    }
  }
  return changes.slice(0, MAX_CHANGES)
}

// 0.13.0-rc.4 R2：只有镜像完整覆盖板时，缺席项才等于被删。
export function mirrorComplete(state: Loose, incoming: Loose[]): boolean {
  const m = todoMirrorOf(state)
  if (!m || m.unsupported || m.truncated) return false
  return Array.isArray(incoming) && incoming.length >= (Array.isArray(state && state.items) ? state.items.length : 0)
}

export function todoMirrorOf(state: Loose): Loose | null {
  const m = state && state.todoMirror
  if (!isObject(m)) return null
  return {
    hash: typeof m.hash === 'string' ? m.hash : '',
    at: finiteNumber(m.at) ?? 0,
    count: finiteNumber(m.count) ?? 0,
    total: finiteNumber(m.total) ?? finiteNumber(m.count) ?? 0,
    truncated: m.truncated === true,
    unsupported: m.unsupported === true,
    error: typeof m.error === 'string' ? m.error : '',
    // 0.18.0 R2：镜像自证字段（旧存储缺省 0 / 全零，不影响旧客户端）。
    listed: finiteNumber(m.listed) ?? finiteNumber(m.count) ?? 0,
    hiddenByStatus: normalizeHiddenByStatus(m.hiddenByStatus),
    // 0.18.1 R3：让位（被上限挡掉的 done）——让模型读到「被隐藏」而不是「被删除」。
    evicted: Array.isArray(m.evicted)
      ? m.evicted.slice(0, 8).map((entry) => ({
        id: String((entry && entry.id) || ''),
        key: String((entry && entry.key) || ''),
        title: String((entry && entry.title) || ''),
      }))
      : [],
    evictedTotal: finiteNumber(m.evictedTotal) ?? (Array.isArray(m.evicted) ? m.evicted.length : 0),
  }
}

export function normalizeHiddenByStatus(raw: unknown): HiddenByStatus {
  const out: HiddenByStatus = { doing: 0, blocked: 0, todo: 0, done: 0 }
  if (!isObject(raw)) return out
  for (const status of Object.keys(out) as Array<keyof HiddenByStatus>) out[status] = Math.max(0, Math.trunc(Number(raw[status]) || 0))
  return out
}


/** writeTodoMirror / scheduleTodoMirror 需要的宿主闭包量（全部由 apply() 注入）。 */
export interface TodoMirrorOptions {
  /** sessionId → 板状态（唯一真源）。 */
  states: Map<string, Loose>
  /** 运行时配置（todoSync / todo.maxMirrorItems / todo.mirrorThrottleMs）。 */
  cfg: Loose
  /** 当前毫秒时间。 */
  now: () => number
  /** 落盘（镜像回声要立刻可见，失败不抛）。 */
  persist: (sessionId: string) => unknown
  /** sessionId → 活体 agent（installAgentHook 写入，disposed 清理）。 */
  agentOfSession: Map<string, Loose>
}

/** 镜像写入面：index.ts 只解构这两个名字，调用点无需改写。 */
export interface TodoMirrorHandle {
  writeTodoMirror: (sessionId: string, at: number) => Promise<boolean>
  scheduleTodoMirror: (sessionId: string) => void
}

/** 组装 todo 镜像写入口（去抖定时器由本模块自持，不进宿主状态）。 */
export function createTodoMirror(options: TodoMirrorOptions): TodoMirrorHandle {
  const { states, cfg, now, persist, agentOfSession } = options
  const todoMirrorTimers = new Map<string, ReturnType<typeof setTimeout>>()


  async function writeTodoMirror(sessionId: string, at: number): Promise<boolean> {
    const state = states.get(sessionId)
    if (!state || !state.enabled) return false
    const budget = mirrorBudget(state, cfg)
    const mirrorData = buildMirror(state, budget.limit)
    const todos = mirrorData.todos
    const hash = hashTodos(todos)
    const mirror = (unsupported: boolean, error: string): boolean => {
      state.todoMirror = {
        hash: unsupported ? '' : hash, at, count: todos.length,
        total: budget.total, truncated: budget.truncated, unsupported, error,
        // 0.18.0 R2：可自证清单——listed/hiddenByStatus 之和恒等于 total - listed。
        listed: mirrorData.listed, hiddenByStatus: mirrorData.hiddenByStatus,
        // 0.18.1 R3：被 cap 挡掉的 done 逐条留痕（让位 = 隐藏，不是删板）。
        evicted: mirrorData.evicted, evictedTotal: mirrorData.evictedTotal,
      }
      void persist(sessionId)
      return !unsupported
    }
    const agent = agentOfSession.get(sessionId)
    if (!agent || !agent.session || typeof agent.session.append !== 'function') return mirror(true, 'no-append')
    try {
      const result = agent.session.append('todo/write', { todos })
      if (result && typeof result.then === 'function') await result
    } catch (err) {
      // 0.13.0-rc.4 R3：同步抛错与 rejected promise 都必须如实记原因。
      return mirror(true, err instanceof Error ? err.message : String(err))
    }
    return mirror(false, '')
  }

  function scheduleTodoMirror(sessionId: string): void {
    if (String(cfg.todoSync || 'off') === 'off') return
    const state = states.get(sessionId)
    if (!state || !state.enabled) return
    const delay = Math.max(0, Number(cfg.todo.mirrorThrottleMs) || 0)
    const prev = todoMirrorTimers.get(sessionId)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      todoMirrorTimers.delete(sessionId)
      void writeTodoMirror(sessionId, now()).catch(() => {})
    }, delay)
    todoMirrorTimers.set(sessionId, timer)
  }

  return { writeTodoMirror, scheduleTodoMirror }
}
