/**
 * 0.18.0 R5（Phase 7）：ops 指令意图分类与删除护栏。纯函数、零依赖、零 LLM。
 *
 * 事故背景：「已完成 / 没跟上 / 落后」被模型读成「删掉这条」→ 一次纠错把整条任务
 * 从板上抹掉，且用户看不见发生了什么。这里用确定性规则兜底：
 *  - 只有指令里出现显式删除动词，remove 才可能被放行；
 *  - 有删除动词但没点名对象，同样不放行（要求点名 id / 标题）；
 *  - 纠错类动词（完成/没跟上/落后/同步/更新/标记/改成…）只许 edit，删的一律丢弃并要求重问。
 * 护栏只做「丢弃 + 说明」，不擅自把 remove 改写成 edit——改什么由模型决定。
 *
 * 0.21.0：本文件是 `intent.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `intent.js` 由 `npm run build` 产出，不要手改。
 */

const REMOVE_VERB_RE = /删除|删掉|删了|删|移除|去掉|干掉|清理掉|清理|剔除|清除|清空|归档|\bdelete\b|\bremove\b|\bdrop\b|\bpurge\b|\bclear\b|\bclean\b/i
const PROGRESS_VERB_RE = /完成|做完|已完成|没跟上|没进展|落后|进度不对|进度有误|同步|更新|刷新|标记|改成|改为|补上|\bdone\b|\bfinished\b|catch[\s-]?up|\bbehind\b|\bmark\b|\bupdate\b/i
// 0.18.2：集合语义——「清理已完成 / 清空 done / 归档旧完成」不是点名删除，
// 它清的是**一类**对象（status=done）。这两条正则认两种语序，中间最多隔 12 字。
const BULK_DONE_RES = [
  /(?:清理|清空|归档|删除|移除|剔除|清除|purge|clear|clean)[^\n]{0,12}(?:已完成|完成项|完成的|旧完成|\bdone\b|\bfinished\b)/i,
  /(?:已完成|旧完成|完成的|\bdone\b|\bfinished\b)[^\n]{0,12}(?:清理|清空|归档|删除|移除|剔除|清除|purge|clear|clean)/i,
]

/** 指令里被点名的对象：id（p_xxx / task_12）、引号包起来的标题、或「删除 X 这一条」里的 X。 */
const ID_TOKEN_RE = /\b(?:p_[A-Za-z0-9_]{3,}|task_\d+)\b/g
const QUOTED_RE = /[「『"']([^」』"']{1,80})[」』"']/g
const AFTER_REMOVE_RE = /(?:删除|删掉|移除|去掉|剔除|清除|delete|remove|drop)\s*[:：]?\s*([^\s，。,；;]{2,60})/gi

/** 板项（护栏只读 id / key / title / status）。 */
interface GuardItem {
  id?: unknown
  key?: unknown
  title?: unknown
  status?: unknown
}

/** 一条板变更（remove 走 remove:true 或 kind:'remove'）。 */
interface GuardChange {
  id?: unknown
  key?: unknown
  title?: unknown
  remove?: unknown
  kind?: unknown
}

export interface OpsIntent {
  removeVerb: boolean
  progressVerb: boolean
  targets: string[]
  bulkDone: boolean
}

export interface DroppedChange {
  id: string
  title: string
  reason: string
}

export interface GuardResult {
  changes: GuardChange[]
  dropped: DroppedChange[]
  reask: string
}

export interface GuardInput {
  op?: unknown
  instruction?: unknown
  changes?: unknown
  items?: unknown
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isObject(value: unknown): value is GuardItem {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function classifyOpsInstruction(instruction: unknown): OpsIntent {
  const text = textOf(instruction)
  if (!text.trim()) return { removeVerb: false, progressVerb: false, targets: [], bulkDone: false }
  const targets: string[] = []
  const push = (value: unknown) => {
    const token = String(value || '').trim()
    if (!token) return
    if (targets.some((existing) => existing.toLowerCase() === token.toLowerCase())) return
    targets.push(token)
  }
  for (const m of text.matchAll(ID_TOKEN_RE)) push(m[0])
  for (const m of text.matchAll(QUOTED_RE)) push(m[1])
  // 「删除 X」里没加引号的对象也算点名；只取紧跟在删除动词后的第一个词。
  for (const m of text.matchAll(AFTER_REMOVE_RE)) push(m[1])
  return {
    removeVerb: REMOVE_VERB_RE.test(text),
    progressVerb: PROGRESS_VERB_RE.test(text),
    targets,
    bulkDone: BULK_DONE_RES.some((re) => re.test(text)),
  }
}

function isRemoveChange(change: unknown): change is GuardChange {
  if (!change || typeof change !== 'object') return false
  const c = change as GuardChange
  return c.remove === true || String(c.kind || '').trim() === 'remove'
}

function guardItemsOf(items: unknown): GuardItem[] {
  return Array.isArray(items) ? items.filter(isObject) : []
}

/** 这条 remove 指向的对象是否在点名列表里（按 id / key / 归一标题/标题包含判断）。 */
function targetsChange(change: GuardChange, targets: string[], items: unknown): boolean {
  if (targets.length === 0) return false
  const id = textOf(change.id).trim()
  const key = textOf(change.key).trim()
  const title = textOf(change.title).trim()
  const known = new Map(guardItemsOf(items).map((item) => [String(item.id || ''), item]))
  const knownItem = id ? known.get(id) : null
  const haystack = [
    id,
    key,
    title,
    knownItem ? textOf(knownItem.title) : '',
    knownItem ? textOf(knownItem.key) : '',
  ].filter(Boolean).map((value) => value.toLowerCase())
  for (const target of targets) {
    const needle = target.toLowerCase()
    if (!needle) continue
    for (const value of haystack) {
      if (value === needle || value.includes(needle)) return true
    }
  }
  return false
}

/** 指令正文里直接写了这一项的标题/键，也算「点名」（「把补测试删掉」）。 */
function mentionsInInstruction(change: GuardChange, instruction: unknown, items: unknown): boolean {
  const body = textOf(instruction).toLowerCase()
  if (!body) return false
  const id = textOf(change.id).trim()
  const known = guardItemsOf(items).find((item) => String(item.id || '') === id)
  const candidates = [
    textOf(change.title),
    textOf(change.key),
    known ? textOf(known.title) : '',
    known ? textOf(known.key) : '',
  ]
  for (const candidate of candidates) {
    const needle = candidate.trim().toLowerCase()
    if (needle.length >= 2 && body.includes(needle)) return true
  }
  return false
}

export function guardRemovals({ op, instruction, changes, items }: GuardInput = {}): GuardResult {
  const list: GuardChange[] = Array.isArray(changes) ? (changes as GuardChange[]) : []
  const kind = String(op || '').trim()
  const removals = list.filter(isRemoveChange)
  // 只有带工具的指令面需要护栏；ask / validate / tidy 不在此列。
  if ((kind !== 'mutate' && kind !== 'refine') || removals.length === 0) {
    return { changes: list, dropped: [], reask: '' }
  }
  const intent = classifyOpsInstruction(instruction)
  if (!intent.removeVerb) {
    return {
      changes: list.filter((change) => !isRemoveChange(change)),
      dropped: removals.map((change) => ({ id: textOf(change.id), title: textOf(change.title), reason: 'no-remove-verb' })),
      reask: '这是纠错进度（完成/没跟上/落后），不是删除：请改用 edit 更新 status/percent；确要删除请在指令里写明「删除 <id 或标题>」。',
    }
  }
  // 0.18.2 R1：集合语义放行——「清理已完成 / 清空 done」清的是**一类**对象，
  // 不再要求逐项点名，但只放行 status==='done'；进行中/未开始一律丢弃。
  if (intent.bulkDone) {
    const all = guardItemsOf(items)
    const byId = new Map(all.map((item) => [String(item.id || ''), item]))
    const allowed: GuardChange[] = []
    const dropped: DroppedChange[] = []
    for (const change of removals) {
      const id = textOf(change.id).trim()
      const title = textOf(change.title).trim().toLowerCase()
      const item = byId.get(id) || (title ? all.find((it) => textOf(it.title).trim().toLowerCase() === title) : null)
      if (item && String(item.status) === 'done') allowed.push(change)
      else dropped.push({ id, title: textOf(change.title), reason: item ? 'target-not-done' : 'target-unknown' })
    }
    return {
      changes: list.filter((change) => !isRemoveChange(change) || allowed.includes(change)),
      dropped,
      reask: dropped.length > 0 ? '批量清理只清已完成项：进行中/未开始的项不会被删除（要删单条请点名 id）。' : '',
    }
  }
  const allowed: GuardChange[] = []
  const dropped: DroppedChange[] = []
  for (const change of removals) {
    if (targetsChange(change, intent.targets, items) || mentionsInInstruction(change, instruction, items)) allowed.push(change)
    else dropped.push({ id: textOf(change.id), title: textOf(change.title), reason: 'target-not-named' })
  }
  return {
    changes: list.filter((change) => !isRemoveChange(change) || allowed.includes(change)),
    dropped,
    reask: dropped.length > 0
      ? '删除必须点名对象：请在指令里带上要删除任务的 id 或标题（例如「删除 p_xxx」）。'
      : '',
  }
}
