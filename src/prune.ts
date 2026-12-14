/**
 * 0.18.2 R1：「清理已完成」集合动作。纯函数、零依赖、零 LLM。
 *
 * 事故背景（0.18.1 现场）：板 27 项全完成、镜像 50 槽被 done 占满，用户说「清理旧完成」，
 * 两条路一起把人挡在门外——① intent.js 的 guardRemovals 要求逐项点名 id/标题，
 * 集合语义永远拿不到 targets；② ops 的 LLM 单次最多 8 条改动，27 项清不完只能拒答。
 *
 * 这里把「清理已完成」变成确定性的集合动作：目标由板自己算（status=done），
 * 一次原子提交，可撤销，逐条回报。集合语义不应该要求用户背 id，也不该占用模型。
 *
 * 0.21.0：本文件是 `prune.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `prune.js` 由 `npm run build` 产出，不要手改。
 */
export const MAX_PRUNE_OPS = 500

const DAY_MS = 86400000

/** 清理读到的板项字段。 */
interface PruneItem {
  id?: unknown
  key?: unknown
  title?: unknown
  status?: unknown
  order?: unknown
  closedAt?: unknown
  updatedAt?: unknown
}

/** 计划里的一条 task（key/id + text/title + done/checked）。 */
interface PrunePlanTask {
  key?: unknown
  id?: unknown
  text?: unknown
  title?: unknown
  done?: unknown
  checked?: unknown
}

interface PruneRow {
  id: string
  title: string
  key: string
}

export interface PruneOp {
  kind: 'remove'
  id: string
  title: string
  reason: string
}

export interface PruneSkipped {
  id: string
  title: string
  key: string
  reason: string
}

export interface PruneStats {
  done: number
  removed: number
  kept: number
  planOpen: number
  recent: number
  unknownAge: number
}

export interface PrunePlan {
  ops: PruneOp[]
  skipped: PruneSkipped[]
  stats: PruneStats
}

export interface PruneOptions {
  keep?: number
  olderThanDays?: number
  planTasks?: unknown
  now?: number
}

export interface PruneValidation {
  ok: boolean
  errors: string[]
  count: number
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function rowOf(item: PruneItem): PruneRow {
  const id = String(item.id || '')
  const title = text(item.title).slice(0, 120)
  const key = text(item.key)
  return { id, title, key }
}

/**
 * 选片：只取 status==='done'，按 order 升序（与镜像让位的选片同口径，可复现、不抖振）。
 * 跳过两类——`keep` 保留的最近 N 条、以及仍被计划里**未完成** task 绑定的项
 * （那是「计划没勾」，不是垃圾；静默删会把不一致抹平）。
 */
export function planPrune(items: unknown, { keep = 0, olderThanDays = 0, planTasks = [], now = Date.now() }: PruneOptions = {}): PrunePlan {
  const list = (Array.isArray(items) ? items.filter(isObject) : [] as PruneItem[])
    .slice()
    .sort((a, b) => num(a.order) - num(b.order)) as PruneItem[]
  const keepCount = Math.max(0, Math.trunc(num(keep)))
  const days = Math.max(0, num(olderThanDays))
  const cutoff = days > 0 ? num(now) - days * DAY_MS : 0

  // 计划里未完成的 task：key（task 行号 / 稳定键）与标题两种口径都认。
  const openKeys = new Set<string>()
  const openTitles = new Set<string>()
  for (const task of (Array.isArray(planTasks) ? planTasks : []) as unknown[]) {
    if (!isObject(task)) continue
    if (task.done === true || task.checked === true) continue
    const key = text(task.key || task.id).trim().toLowerCase()
    const title = text(task.text || task.title).trim().toLowerCase()
    if (key) openKeys.add(key)
    if (title) openTitles.add(title)
  }

  const done = list.filter((item) => text(item.status) === 'done')
  const keepIds = new Set<string>()
  if (keepCount > 0) {
    for (const item of done.slice(-keepCount)) keepIds.add(String(item.id || ''))
  }

  const ops: PruneOp[] = []
  const skipped: PruneSkipped[] = []
  const stats: PruneStats = { done: done.length, removed: 0, kept: 0, planOpen: 0, recent: 0, unknownAge: 0 }
  for (const item of done) {
    const row = rowOf(item)
    if (!row.id) continue
    if (keepIds.has(row.id)) {
      stats.kept += 1
      continue
    }
    // 完成时间优先取 closedAt（真的完成时刻），没有就退回 updatedAt。
    const at = num(item.closedAt) || num(item.updatedAt)
    if (cutoff > 0) {
      // 没有时间戳就无法证明「到期」——宁可少清，不误清。
      if (at <= 0) {
        stats.unknownAge += 1
        skipped.push({ ...row, reason: 'unknown-age' })
        continue
      }
      if (at >= cutoff) {
        stats.recent += 1
        skipped.push({ ...row, reason: 'recent' })
        continue
      }
    }
    const key = row.key.trim().toLowerCase()
    const title = row.title.trim().toLowerCase()
    if ((key && openKeys.has(key)) || (title && openTitles.has(title))) {
      stats.planOpen += 1
      skipped.push({ ...row, reason: 'plan-open' })
      continue
    }
    ops.push({ kind: 'remove', id: row.id, title: row.title, reason: 'done' })
    stats.removed += 1
  }
  return { ops, skipped, stats }
}

/**
 * 护栏：只许删、只许删 done、不许重复、条数受内部上限约束（默认 500）。
 * 这一层不信任任何上游输入——即使有人手工构造 ops，也过不去非 done 的项。
 */
export function validatePrune(ops: unknown, items: unknown, { maxOps = MAX_PRUNE_OPS }: { maxOps?: number } = {}): PruneValidation {
  const list = Array.isArray(ops) ? ops : []
  const known = new Map(
    (Array.isArray(items) ? items.filter(isObject) : [] as PruneItem[]).map((item) => [String((item as PruneItem).id || ''), item as PruneItem]),
  )
  const limit = Math.max(1, Math.trunc(num(maxOps) || MAX_PRUNE_OPS))
  const errors: string[] = []
  if (list.length > limit) errors.push(`一次最多清理 ${limit} 项（本批 ${list.length} 项）`)
  const seen = new Set<string>()
  list.forEach((op, index) => {
    const at = `第 ${index + 1} 条`
    if (!isObject(op)) {
      errors.push(`${at} 不是对象`)
      return
    }
    const kind = String(op.kind || (op.remove === true ? 'remove' : '')).toLowerCase()
    if (kind !== 'remove') {
      errors.push(`${at} kind 必须是 remove（清理只做删除）`)
      return
    }
    const id = String(op.id || '')
    if (!id) {
      errors.push(`${at} 缺少 id`)
      return
    }
    if (seen.has(id)) {
      errors.push(`${at} 重复：${id}`)
      return
    }
    seen.add(id)
    const item = known.get(id)
    if (!item) {
      errors.push(`${at} id 不在板上：${id}`)
      return
    }
    if (String(item.status) !== 'done') errors.push(`${at} 只清已完成项：${id} 当前是 ${String(item.status || '(空)')}`)
  })
  return { ok: errors.length === 0, errors, count: list.length }
}
