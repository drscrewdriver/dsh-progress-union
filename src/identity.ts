/**
 * 0.18.0 R1：任务身份。标题是显示字段（可改写、可截断、可与 tasks.md 原文不同），
 * 身份由 key 承担——同一件事在 板 / tasks.md / 官方 todo 三面措辞不同时仍要能认作同一任务。
 * 纯函数、零依赖：index.js 与测试共用，不 import 宿主/包内其它模块。
 *
 * 0.21.0：本文件是 `identity.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `identity.js` 由 `npm run build` 产出，不要手改。
 */

/** 落库标题上限（与 index.js 的 MAX_TITLE 同值；identity 侧保留独立默认，测试不依赖 index.js） */
export const IDENTITY_MAX_TITLE = 180

/** 身份判定读到的板项字段（其余字段与身份无关）。 */
export interface IdentityItem {
  id?: unknown
  key?: unknown
  keyAliases?: unknown
  title?: unknown
  order?: unknown
}

export interface CandidateView {
  id: string
  key: string
  title: string
  sim: number
}

export interface CandidateHit {
  item: IdentityItem | undefined | null
  candidates: CandidateView[]
}

export interface DeriveKeyInput {
  planTaskId?: unknown
  title?: unknown
}

export interface FindInput {
  id?: unknown
  key?: unknown
  title?: unknown
}

function isObject(value: unknown): value is IdentityItem {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 归一标题：折叠空白 + trim（+ 可选截断），归一后相同的标题视为同一件事 */
export function normalizeTitle(raw: unknown, max = IDENTITY_MAX_TITLE): string {
  const flat = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!Number.isFinite(max) || max <= 0) return flat
  return flat.slice(0, Math.trunc(max))
}

/**
 * 任务号：标题前缀里的 B9 / C2-1 / J6/V-4 一类编号。
 * 只认「形如任务号的第一个词 + 其后是分隔（空白/标点）」的开头，避免把正文误当任务号：
 * "T1是连着的" 不算任务号（中文紧贴），"J6/V-4 dsh-media-lens" 算。
 */
const TAG_SHAPE_RE = /^[A-Za-z]{1,3}\d+(?:[-/][A-Za-z0-9]+)*$/
const TAG_HEAD_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]*/
const TAG_BOUNDARY_RE = /[\s:：·,.，、/—-]/

export function titleTag(raw: unknown): string {
  const head = normalizeTitle(raw, 64)
  const m = head.match(TAG_HEAD_RE)
  if (!m || !TAG_SHAPE_RE.test(m[0])) return ''
  const after = head.charAt(m[0].length)
  if (after && !TAG_BOUNDARY_RE.test(after)) return ''
  return m[0].toLowerCase()
}

/** FNV-1a 32 位（十六进制 8 位）：无依赖、跨进程稳定的标题指纹 */
export function fnv1a(str: unknown): string {
  let hash = 0x811c9dc5
  const s = String(str ?? '')
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * 派生 key（只在首次落库时调用一次，此后永不重算——改名不改身份）：
 *   plan:<taskId>  有 plan 任务号时（plan 池是身份的最强来源）
 *   tag:<tag>      标题以任务号开头时（B9 / C2-1 / J6/V-4）
 *   t:<fnv>        其余按归一标题指纹
 */
export function deriveKey({ planTaskId, title }: DeriveKeyInput = {}): string {
  const pid = normalizeTitle(planTaskId, 64).toLowerCase().replace(/^plan:/, '')
  if (pid) return `plan:${pid}`
  const tag = titleTag(title)
  if (tag) return `tag:${tag}`
  return `t:${fnv1a(normalizeTitle(title))}`
}

function itemKey(item: IdentityItem): string {
  return isObject(item) && typeof item.key === 'string' ? item.key.trim() : ''
}

function keyAliasesOf(item: unknown): string[] {
  if (!isObject(item) || !Array.isArray(item.keyAliases)) return []
  return item.keyAliases.filter((k): k is string => typeof k === 'string' && k.trim() !== '').map((k) => k.trim())
}

/** 标题词元：小写化后取 latin/数字词，中文侧取二元组（单字段取单字）——供 Dice 相似度使用 */
export function titleTokens(raw: unknown): string[] {
  const norm = normalizeTitle(raw).toLowerCase()
  const tokens: string[] = []
  const rest = norm.replace(/[a-z0-9]+(?:[-_./][a-z0-9]+)*/g, (m) => {
    tokens.push(m)
    return ' '
  })
  for (const seg of rest.replace(/[^\u4e00-\u9fff]+/g, ' ').split(/\s+/)) {
    if (!seg) continue
    if (seg.length === 1) {
      tokens.push(seg)
      continue
    }
    for (let i = 0; i + 1 < seg.length; i += 1) tokens.push(seg.slice(i, i + 2))
  }
  return tokens
}

function diceOf(aSet: Set<string>, bSet: Set<string>): number {
  if (aSet.size === 0 || bSet.size === 0) return 0
  let common = 0
  for (const token of aSet) if (bSet.has(token)) common += 1
  return (2 * common) / (aSet.size + bSet.size)
}

/**
 * 近似度：Dice(词元) + 同任务号加成 0.35（同号是强身份信号，如两条都叫 B5）。
 * 上界 1。优先级：同号且措辞接近 > 措辞接近 > 只是同号。
 */
export function titleSimilarity(a: unknown, b: unknown): number {
  const dice = diceOf(new Set(titleTokens(a)), new Set(titleTokens(b)))
  const tagA = titleTag(a)
  const bonus = tagA && tagA === titleTag(b) ? 0.35 : 0
  return Math.min(1, Math.round((dice + bonus) * 1000) / 1000)
}

function candidateView(item: IdentityItem, sim: number): CandidateView {
  return { id: String(item.id || ''), key: itemKey(item), title: normalizeTitle(item.title), sim }
}

/**
 * 候选查找：id → key（含 keyAliases）→ 归一标题。
 * item === undefined 表示没找到；item === null 表示多义（candidates 列出全部候选，不静默取第一个）。
 * 只在多义时给 candidates，避免调用方把「没找到」当成「候选为空」。
 */
export function findItemCandidates(items: unknown, { id, key, title }: FindInput = {}): CandidateHit {
  const list: IdentityItem[] = Array.isArray(items) ? items.filter(isObject) : []
  const wantedId = typeof id === 'string' ? id.trim() : ''
  if (wantedId) {
    const hit = list.find((item) => String(item.id || '') === wantedId)
    if (hit) return { item: hit, candidates: [] }
  }
  const wantedKey = typeof key === 'string' ? key.trim() : ''
  if (wantedKey) {
    const hits = list.filter((item) => itemKey(item) === wantedKey || keyAliasesOf(item).includes(wantedKey))
    if (hits.length === 1) return { item: hits[0], candidates: [] }
    if (hits.length > 1) return { item: null, candidates: hits.map((item) => candidateView(item, 1)) }
  }
  const wantedTitle = normalizeTitle(title)
  if (wantedTitle) {
    const hits = list.filter((item) => normalizeTitle(item.title) === wantedTitle)
    if (hits.length === 1) return { item: hits[0], candidates: [] }
    if (hits.length > 1) return { item: null, candidates: hits.map((item) => candidateView(item, 1)) }
  }
  return { item: undefined, candidates: [] }
}

/**
 * 近似建议：按相似度降序、同分按板上 order 升序，取前 k 条。
 * threshold 默认 0.2：低于此值的「只是碰巧有几个字相同」不进候选。
 */
export function suggestSimilar(
  items: unknown,
  title: unknown,
  k = 3,
  { threshold = 0.2 }: { threshold?: number } = {},
): CandidateView[] {
  const list: IdentityItem[] = Array.isArray(items) ? items.filter(isObject) : []
  const scored: Array<{ item: IdentityItem; sim: number }> = []
  for (const item of list) {
    const sim = titleSimilarity(title, item.title)
    if (sim <= threshold) continue
    scored.push({ item, sim })
  }
  scored.sort((a, b) => b.sim - a.sim || (Number(a.item.order) || 0) - (Number(b.item.order) || 0) || String(a.item.id || '').localeCompare(String(b.item.id || '')))
  return scored.slice(0, Math.max(0, Math.trunc(k))).map(({ item, sim }) => candidateView(item, sim))
}
