/**
 * 0.18.0 R3（Phase 5）：有限自动整理。只做确定性、可举证、可撤销的整理——
 * done 孪生 close / 同 key 合并 / 归一标题 100% 相同合并 / plan 缺项 add。
 * 不猜语义（同 key 不同措辞、近似标题都不动，记 skipped 交人工/LLM 裁决）、
 * 不动用户手改项、每条 op 都带 evidence。纯函数、零依赖：index.js 与测试共用。
 *
 * 0.21.0：本文件是 `tidy.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `tidy.js` 由 `npm run build` 产出，不要手改。
 */
import { normalizeTitle, deriveKey } from './identity.js'

/** 单批上限：整理是「小步快跑 + 可撤销」，一次动太多就无法逐条回看。 */
export const MAX_TIDY_OPS = 12

/** 整理读到的板项字段。 */
interface TidyItem {
  id?: unknown
  key?: unknown
  title?: unknown
  status?: unknown
  order?: unknown
  updatedBy?: unknown
}

/** tasks.md 解析出的任务（{ id?, text|title, checked, line }）。 */
interface PlanTask {
  id?: unknown
  text?: unknown
  title?: unknown
  checked?: unknown
  line?: unknown
}

/** 一条整理动作（add / edit / remove）。校验面接受任意形状，故字段都可选。 */
interface TidyOp {
  kind?: string
  id?: string
  keep?: string
  title?: string
  key?: string
  status?: string
  percent?: number
  reason?: string
  evidence?: string
}

export interface TidyStats {
  keyMerges: number
  titleMerges: number
  twins: number
  planAdds: number
}

export interface SkippedItem {
  id: string
  reason: string
  evidence: string
}

export interface TidyPlan {
  ops: TidyOp[]
  stats: TidyStats
  skipped: SkippedItem[]
}

export interface TidyPlanOptions {
  planTasks?: unknown
  maxOps?: number
}

export interface TidyValidation {
  ok: boolean
  errors: string[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 归一化会给重名项补唯一后缀（tag:c2-1 / tag:c2-1-2），所以「同 key」的判定要去掉后缀：
 * 后缀差异只表示「这条和哪条重名过」，不表示两条身份不同。两侧都为空时按「无 key」处理。
 */
function keyBase(key: unknown): string {
  // 唯一后缀可能不止一层（tag:c2-1 本身以 -1 结尾，重名后又成了 tag:c2-1-2），
  // 所以把所有尾随 -N 段都剥掉再比。
  return String(key || '').replace(/(?:-\d+)+$/, '')
}

function sameKeyBase(a: unknown, b: unknown): boolean {
  if (!a && !b) return true
  return Boolean(a) && Boolean(b) && keyBase(a) === keyBase(b)
}

function keyOf(item: unknown): string {
  return isObject(item) && typeof item.key === 'string' ? item.key.trim() : ''
}

function titleOf(item: unknown): string {
  return normalizeTitle(isObject(item) ? item.title : '')
}

function userTouched(item: unknown): boolean {
  return String((item as TidyItem | null)?.updatedBy || '') === 'user'
}

function planText(task: unknown): string {
  if (!isObject(task)) return ''
  return normalizeTitle(task.text ?? task.title ?? '')
}

function itemList(items: unknown): TidyItem[] {
  return Array.isArray(items) ? (items.filter(isObject) as TidyItem[]) : []
}

/**
 * 规划一整批整理动作。items 是板面（任意顺序，按 order 排序处理），
 * planTasks 是 tasks.md 解析出的任务（{ id?, text, checked, line }）。
 * 返回 { ops, stats, skipped }：ops 顺序即建议落地顺序（先 close 孪生，再删重复，最后补缺项）。
 */
export function planTidy(items: unknown, { planTasks = [], maxOps = MAX_TIDY_OPS }: TidyPlanOptions = {}): TidyPlan {
  const list = itemList(items)
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  const limit = Math.max(1, Math.trunc(Number(maxOps) || MAX_TIDY_OPS))
  const ops: TidyOp[] = []
  const skipped: SkippedItem[] = []
  const gone = new Set<string>()
  const stats: TidyStats = { keyMerges: 0, titleMerges: 0, twins: 0, planAdds: 0 }
  const reported = new Set<string>()
  // 同一项可能同时命中多条规则：跳过理由只报一次，避免面板上重复计数。
  const noteSkip = (item: TidyItem, reason: string, evidence: string) => {
    const id = String(item.id || '')
    if (reported.has(id)) return
    reported.add(id)
    skipped.push({ id, reason, evidence })
  }
  const full = () => ops.length >= limit

  const pushRemove = (dup: TidyItem, keep: TidyItem, reason: string, evidence: string): boolean => {
    if (full()) return false
    ops.push({ kind: 'remove', id: String(dup.id || ''), keep: String(keep.id || ''), reason, evidence })
    gone.add(String(dup.id || ''))
    return true
  }

  // 规则一：done 孪生——done 项已存在时把同 key / 同标题的 todo 项 close 掉（不是删）。
  const doneKeys = new Set<string>()
  const doneTitles = new Set<string>()
  for (const item of list) {
    if (String(item.status) !== 'done') continue
    const key = keyOf(item)
    if (key) doneKeys.add(key)
    const title = titleOf(item)
    if (title) doneTitles.add(title)
  }
  for (const item of list) {
    if (full()) break
    const status = String(item.status)
    if (status === 'done' || status === 'blocked') continue
    const key = keyOf(item)
    const title = titleOf(item)
    const twinKey = Boolean(key) && doneKeys.has(key)
    const twinTitle = Boolean(title) && doneTitles.has(title)
    if (!twinKey && !twinTitle) continue
    if (userTouched(item)) {
      noteSkip(item, 'user-edited', '已有 done 孪生，但该项被用户手改过')
      continue
    }
    const evidence = twinKey
      ? '同 key 的 done 项已在板上（key=' + key + '）'
      : '同标题的 done 项已在板上（「' + title.slice(0, 40) + '」）'
    ops.push({ kind: 'edit', id: String(item.id || ''), status: 'done', percent: 100, reason: 'done-twin', evidence })
    gone.add(String(item.id || ''))
    stats.twins += 1
  }

  // 规则二：同 key 合并——remove 只允许「key 与归一标题都相同」的真重复；
  // 同 key 不同措辞属于有歧义的合并，交给人/LLM 裁决（记 key-conflict，不擅自删）。
  const byKey = new Map<string, TidyItem[]>()
  for (const item of list) {
    if (gone.has(String(item.id || ''))) continue
    const key = keyOf(item)
    if (!key) continue
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key)!.push(item)
  }
  for (const [key, group] of byKey) {
    if (group.length < 2 || full()) continue
    const keep = group[0]
    for (const dup of group.slice(1)) {
      if (gone.has(String(dup.id || ''))) continue
      if (userTouched(dup)) {
        noteSkip(dup, 'user-edited', 'key=' + key + ' 与 ' + keep.id + ' 相同，但该项被用户手改过')
        continue
      }
      if (titleOf(dup) !== titleOf(keep)) {
        noteSkip(dup, 'key-conflict', 'key=' + key + ' 与 ' + keep.id + ' 相同但措辞不同，需人工裁决')
        continue
      }
      if (!pushRemove(dup, keep, 'same-key', 'key=' + key + ' 与 ' + keep.id + '「' + titleOf(keep) + '」相同')) break
      stats.keyMerges += 1
    }
  }

  // 规则三：归一标题 100% 相同（空白折叠后仍一字不差）才合并。
  const byTitle = new Map<string, TidyItem[]>()
  for (const item of list) {
    if (gone.has(String(item.id || ''))) continue
    const title = titleOf(item)
    if (!title) continue
    if (!byTitle.has(title)) byTitle.set(title, [])
    byTitle.get(title)!.push(item)
  }
  for (const [title, group] of byTitle) {
    if (group.length < 2 || full()) continue
    const keep = group[0]
    for (const dup of group.slice(1)) {
      if (userTouched(dup)) {
        noteSkip(dup, 'user-edited', '标题与 ' + keep.id + ' 完全相同，但该项被用户手改过')
        continue
      }
      if (!pushRemove(dup, keep, 'same-title', '归一标题「' + title.slice(0, 40) + '」与 ' + keep.id + ' 一字不差')) break
      stats.titleMerges += 1
    }
  }

  // 规则四：plan 缺项——tasks.md 里未完成、板上却没有对应项时才补（有 key 或同标题即算在板上）。
  if (!full() && Array.isArray(planTasks) && planTasks.length) {
    const seenKeys = new Set<string>()
    const seenTitles = new Set<string>()
    for (const item of list) {
      const key = keyOf(item)
      if (key) seenKeys.add(key)
      const title = titleOf(item)
      if (title) seenTitles.add(title)
    }
    for (const task of planTasks as unknown[]) {
      if (full()) break
      if (isObject(task) && task.checked === true) continue
      const text = planText(task)
      if (!text) continue
      const key = deriveKey({ planTaskId: isObject(task) ? task.id : '', title: text })
      if (seenKeys.has(key) || seenTitles.has(text)) continue
      const where = isObject(task) && Number.isFinite(Number(task.line)) ? 'tasks.md:' + task.line : 'tasks.md'
      ops.push({ kind: 'add', title: text, key, reason: 'plan-missing', evidence: where + ' 的未完成项未出现在板上' })
      seenKeys.add(key)
      seenTitles.add(text)
      stats.planAdds += 1
    }
  }

  return { ops, stats, skipped }
}

/**
 * 护栏：任何一条不满足都会让整批不可落盘（整理宁可不做，也不能动错）。
 * - ≤12 op；
 * - remove 仅限「key 与归一标题都相同」的重复项，且必须带 keep + evidence；
 * - close（done-twin）与 remove 必须带证据；
 * - 不动用户手改项（updatedBy === 'user'）。
 */
export function validateTidy(ops: unknown, items: unknown, { maxOps = MAX_TIDY_OPS }: { maxOps?: number } = {}): TidyValidation {
  const errors: string[] = []
  const list = itemList(items)
  const limit = Math.max(1, Math.trunc(Number(maxOps) || MAX_TIDY_OPS))
  if (!Array.isArray(ops)) return { ok: false, errors: ['整理提案不是数组'] }
  if (ops.length > limit) errors.push('整理动作 ' + ops.length + ' 条超过单批上限 ' + limit)
  const byId = new Map(list.map((item) => [String(item.id || ''), item]))
  for (const [index, raw] of (ops as unknown[]).entries()) {
    const at = '第 ' + (index + 1) + ' 条'
    if (!isObject(raw)) {
      errors.push(at + '不是对象')
      continue
    }
    const op = raw as TidyOp
    const kind = String(op.kind || '')
    if (!['add', 'edit', 'remove'].includes(kind)) {
      errors.push(at + ' kind 非法：' + (kind || '(空)'))
      continue
    }
    const evidence = String(op.evidence || '').trim()
    if (kind !== 'add' && !evidence) errors.push(at + '缺少证据（evidence）')
    if (kind === 'add') {
      if (!String(op.title || '').trim()) errors.push(at + '缺少 title')
      continue
    }
    const target = byId.get(String(op.id || ''))
    if (!target) {
      errors.push(at + '目标不在板上：' + op.id)
      continue
    }
    if (userTouched(target)) errors.push(at + '目标是用户手改项，整理不得覆盖：' + target.id)
    if (kind === 'remove') {
      const keep = byId.get(String(op.keep || ''))
      if (!keep) {
        errors.push(at + 'remove 必须带 keep（保留项 id）')
        continue
      }
      if (!sameKeyBase(keyOf(target), keyOf(keep))) errors.push(at + 'remove 只允许 key 相同的重复项')
      if (!titleOf(target) || titleOf(target) !== titleOf(keep)) errors.push(at + 'remove 只允许归一标题相同的重复项')
    }
    if (kind === 'edit' && op.status !== 'done') errors.push(at + '整理只允许把项 close 成 done')
  }
  return { ok: errors.length === 0, errors }
}
