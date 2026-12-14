/**
 * 0.18.0 R2：板 → 官方 todo 的镜像保真。官方槽位只认 content + status，语义只能进 content：
 *   title · {percent}% · 当前：{current} · 阻塞
 * 选片改状态优先（doing > blocked > todo > done），避免条数预算把全部 doing 挤出窗口。
 * 纯函数、零依赖（与 identity.js 同规格）。
 *
 * 0.21.0：本文件是 `mirror.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `mirror.js` 由 `npm run build` 产出，不要手改。
 */

export const MIRROR_MAX_CONTENT = 120
/** 0.18.1 R3：让位清单最多逐条报几条（其余只给总数，避免面板/观察块刷屏）。 */
export const MIRROR_EVICTED_MAX = 8

/** 镜像读到的板项字段。 */
interface MirrorItem {
  id?: unknown
  key?: unknown
  title?: unknown
  status?: unknown
  percent?: unknown
  current?: unknown
  order?: unknown
  group?: unknown
}

interface MirrorState {
  items?: MirrorItem[]
}

type BoardStatus = 'doing' | 'blocked' | 'todo' | 'done'
type StatusCounts = Record<BoardStatus, number>

export interface ParsedMirrorContent {
  title: string
  percent?: number
  current?: string
  blocked?: boolean
}

export interface MirrorTodo {
  content: string
  status: 'pending' | 'completed' | 'in_progress'
  group?: string
  percent?: number
  blocked?: true
}

export interface EvictedItem {
  id: string
  key: string
  title: string
}

export interface MirrorSelection {
  selected: MirrorItem[]
  hidden: number
  hiddenByStatus: StatusCounts
  evicted: EvictedItem[]
  evictedTotal: number
  total: number
  limit: number
}

export interface MirrorResult {
  todos: MirrorTodo[]
  listed: number
  total: number
  hidden: number
  hiddenByStatus: StatusCounts
  evicted: EvictedItem[]
  evictedTotal: number
  limit: number
}

const STATUS_RANK: Record<BoardStatus, number> = { doing: 0, blocked: 1, todo: 2, done: 3 }
const STATUSES: StatusCounts = { doing: 0, blocked: 0, todo: 0, done: 0 }

/** 状态是否属于板状态表（与 JS 版逐字相同的 `in` 判定，不改语义）。 */
function isBoardStatus(status: unknown): status is BoardStatus {
  return typeof status === 'string' && status in STATUSES
}

function itemsOf(state: MirrorState | null | undefined): MirrorItem[] {
  return Array.isArray(state && state.items) ? (state as { items: MirrorItem[] }).items : []
}

function pctOf(item: MirrorItem | null | undefined): number | undefined {
  const n = Math.trunc(Number(item && item.percent))
  if (!Number.isFinite(n)) return undefined
  return Math.max(0, Math.min(100, n))
}

/** 富镜像串：doing 带百分比与当前动作，blocked 带「阻塞」；超长先截标题，保留标记 */
export function mirrorContent(item: MirrorItem | null | undefined, { max = MIRROR_MAX_CONTENT }: { max?: number } = {}): string {
  const title = String((item && item.title) || '').trim()
  if (!title) return ''
  const percent = pctOf(item)
  const current = String((item && item.current) || '').trim().slice(0, 60)
  const suffix = [
    item!.status === 'doing' && percent !== undefined ? ` · ${percent}%` : '',
    current ? ` · 当前：${current}` : '',
    item!.status === 'blocked' ? ' · 阻塞' : '',
  ].join('')
  const room = Math.max(0, max - suffix.length)
  return `${title.slice(0, room)}${suffix}`.slice(0, Math.max(max, suffix.length))
}

/** 反向解析：{ title, percent?, current?, blocked? }——回环时靠它把富内容认回同一项 */
export function parseMirrorContent(content: unknown): ParsedMirrorContent {
  let rest = String(content ?? '').trim()
  const out: ParsedMirrorContent = { title: '' }
  if (rest.endsWith(' · 阻塞')) {
    out.blocked = true
    rest = rest.slice(0, -' · 阻塞'.length)
  }
  const currentAt = rest.lastIndexOf(' · 当前：')
  if (currentAt >= 0) {
    out.current = rest.slice(currentAt + ' · 当前：'.length).trim()
    rest = rest.slice(0, currentAt)
  }
  const percentMatch = rest.match(/ · (\d{1,3})%$/)
  if (percentMatch) {
    out.percent = Math.max(0, Math.min(100, Number(percentMatch[1])))
    rest = rest.slice(0, percentMatch.index)
  }
  out.title = rest.trim()
  return out
}

/**
 * 选片：doing 全留 > blocked > todo > done（done 按 order 升序占剩余额度）。
 * hiddenByStatus 只在选片口径统计；content 去重造成的隐藏由 buildMirror 再补。
 * 0.18.1 R3：done 的排序键由 updatedAt 降序改为 order 升序——updatedAt 随任意写板变化，
 * 让位对象会随无关写操作漂移（抖振）；order 才是板上的稳定序号。
 * 返回值追加 evicted（被 cap 挡掉的 done，逐条可指认，≤ MIRROR_EVICTED_MAX 条）与 evictedTotal。
 */
export function selectMirrorItems(state: MirrorState | null | undefined, limit: unknown): MirrorSelection {
  const items = itemsOf(state)
  const total = items.length
  const cap = Math.max(0, Math.min(total, Math.trunc(Number(limit) || 0) || total))
  const sorted = items.slice().sort((a, b) => {
    const rank = (STATUS_RANK[a.status as BoardStatus] ?? STATUS_RANK.todo) - (STATUS_RANK[b.status as BoardStatus] ?? STATUS_RANK.todo)
    if (rank !== 0) return rank
    return (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id || '').localeCompare(String(b.id || ''))
  })
  const selected = sorted.slice(0, cap)
  const hiddenItems = sorted.slice(cap)
  const hiddenByStatus: StatusCounts = { ...STATUSES }
  for (const item of hiddenItems) {
    const status: BoardStatus = isBoardStatus(item.status) ? item.status : 'todo'
    hiddenByStatus[status] += 1
  }
  const evictedAll = hiddenItems.filter((item) => item.status === 'done')
  const evicted = evictedAll.slice(0, MIRROR_EVICTED_MAX).map((item) => ({
    id: String(item.id || ''),
    key: String(item.key || ''),
    title: String(item.title || ''),
  }))
  return {
    selected,
    hidden: total - selected.length,
    hiddenByStatus,
    evicted,
    evictedTotal: evictedAll.length,
    total,
    limit: cap,
  }
}

/**
 * 完整镜像：选片 + 富 content + 去重 + 状态映射（仅首条 doing → in_progress）。
 * 返回 todos 与可自证报告：listed + hidden（= total - listed）+ hiddenByStatus（和恒等于 hidden）。
 */
export function buildMirror(state: MirrorState | null | undefined, limit: unknown, { rich = false }: { rich?: boolean } = {}): MirrorResult {
  const selection = selectMirrorItems(state, limit)
  const todos: MirrorTodo[] = []
  const seen = new Set<string>()
  const mirrored: StatusCounts = { ...STATUSES }
  let doingSeen = false
  for (const item of selection.selected) {
    const status: BoardStatus = isBoardStatus(item.status) ? item.status : 'todo'
    const content = mirrorContent(item)
    if (!content || seen.has(content)) continue
    seen.add(content)
    mirrored[status] += 1
    let todoStatus: MirrorTodo['status'] = 'pending'
    if (status === 'done') todoStatus = 'completed'
    else if (status === 'doing' && !doingSeen) {
      todoStatus = 'in_progress'
      doingSeen = true
    }
    const todo: MirrorTodo = { content, status: todoStatus }
    if (rich) {
      if (item.group) todo.group = String(item.group)
      const percent = pctOf(item)
      if (percent !== undefined) todo.percent = percent
      if (status === 'blocked') todo.blocked = true
    }
    todos.push(todo)
  }
  const total = selection.total
  const hiddenByStatus: StatusCounts = { ...STATUSES }
  for (const status of Object.keys(STATUSES) as BoardStatus[]) {
    const boardCount = itemsOf(state).filter((item) => item.status === status).length
    hiddenByStatus[status] = Math.max(0, boardCount - mirrored[status])
  }
  const listed = todos.length
  return {
    todos,
    listed,
    total,
    hidden: total - listed,
    hiddenByStatus,
    // 0.18.1 R3：被让位的 done 逐条可指认（板内仍保留，只是不进镜像）。
    evicted: selection.evicted,
    evictedTotal: selection.evictedTotal,
    limit: selection.limit,
  }
}
