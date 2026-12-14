/**
 * plan 文档解析与选目录（0.23.0 从 src/index.ts 抽出）。
 *
 * 认的是 codeplan 的 tasks.md / checklist.md / spec.md：勾选表解析、板↔任务漂移、
 * spec 骨架、计划目录候选与 IDF 加权选目录。原来这批是宿主入口里的模块级函数，
 * **闭包依赖为零**（只读 fs/path 与两个常量表），所以整块搬出、原样落型。
 *
 * 外部量：`PLAN_DIR`（计划根目录）与 `PLAN_CHECK_FILES`（勾选表优先级）随模块一起
 * 定义并导出，`index.ts` 反向 import；`planDirCache` 留在这里（cwd → 候选表的短 TTL
 * 记忆，宿主半边 0.26.0 会把它换成 HostContext.planCache 注入的同一份）。
 */

import fs from 'node:fs'
import path from 'node:path'

/** 计划根目录（相对会话 cwd）。 */
export const PLAN_DIR = '.agents/plans'
/** 任务事实源优先级：tasks.md 优先，没有才 fallback 到 checklist.md。 */
export const PLAN_CHECK_FILES = ['tasks.md', 'checklist.md']

/**
 * 一条勾选任务（parseChecklistMarkdown 的叶）。
 * `id` 为空时 `key` 退化成 `L<行号>`（kind='loose'），保证漂移仍可按行号报出。
 */
export interface PlanTask {
  id: string
  key: string
  kind: 'task' | 'loose'
  text: string
  checked: boolean
  mark: string
  evidence: string
  line: number
}

/** tasks.md 的一个小节（`## Phase 1` / `### 分组` / 无标题裸列表的 title=''）。 */
export interface PlanPhase {
  title: string
  tasks: PlanTask[]
}

/** parseChecklistMarkdown 的回执：分节 + 三项计数。 */
export interface Checklist {
  phases: PlanPhase[]
  counts: { total: number; done: number; pending: number }
}

/** spec.md 骨架的一节（H1–H3 + 该节首行非表格/引用文本）。 */
export interface SpecSection {
  level: number
  title: string
  first: string
}

/** `<cwd>/.agents/plans/<slug>` 的一个候选计划目录。 */
export interface PlanCandidate {
  slug: string
  dir: string
  stamp: string
  mtime: number
  source: string
  file: string
}

/** 计划目录里的「任务事实源」文件描述。 */
export interface PlanCheckFile {
  file: string
  source: string
  stamp: string
  mtime: number
}

/** 板 ↔ tasks.md 的漂移（missing/extra/duplicated/doneMismatch + aligned）。 */
export interface PlanDrift {
  missing: string[]
  extra: string[]
  duplicated: string[]
  doneMismatch: string[]
  aligned: boolean
  total: number
  pending: number
}

/** 选计划目录的三态回执：歧义不回退 mtime（宁可不喂也不喂错）。 */
export interface PlanPick {
  kind: 'hit' | 'ambiguous' | 'none'
  hit?: PlanCandidate
  bound?: boolean
  candidates: { slug: string; score: number }[]
}

// v0.5.0：plan 文档解析（codeplan 的 tasks.md / checklist.md / spec.md）
//   纯函数、不读盘——读盘由 apply 闭包内的 scanPlan 负责，便于单测。
//   勾选态词表只有两种：[ ] 未完成、[x]/[X] 完成；其余标记（如 [~]）按未完成算，
//   但记 mark 原文交给上层，避免把模型自造标记当事实。
// ============================================================================

// 0.12.0 R5：真实 tasks.md 里 task id 的四种写法。顺序重要——先整行加粗，再裸 task，
// 再 `P0-1` 这种带连字符的短 id，最后才是 `t01`/`A3`。都要求 id 后面有分隔，
// 避免把 `taskforce` / `phase2` 这类正文词误当 id。
export const TASK_ID_PATTERNS = [
  /^\*\*\s*(task(?:[._-]\d+)+)\s*\*\*\s*[:：]?\s*/i, // **task_0.1** 标题
  /^\*\*\s*(task(?:[._-]\d+)+)\s*(?:\s*[:：]\s*|\s+)/i, // **task_0.1 标题**
  /^(task(?:[._-]\d+)+)\s*(?:\s*[:：]\s*|\s+)/i, // task_0.1 标题 / task_1: 标题
  /^([A-Za-z]\d+-\d+)\s*(?:\s*[:：]\s*|\s+)/, // P0-1 标题
  /^([A-Za-z]{1,3}\d{1,3})\s*(?:\s*[:：]\s*|\s+)/, // t01 / T12 / A3
]

export function normalizeTaskId(raw: unknown): string {
  return String(raw || '').replace(/\*\*/g, '').trim().toLowerCase()
}

/**
 * 解析 tasks.md / checklist.md 的勾选结构。
 * 产出 { phases: [{ title, tasks: [{ id, key, kind, text, checked, mark, evidence, line }] }], counts }
 * 兼容：`## Phase 1: xxx` / `### 分组` / 无标题的裸列表（落到 phase=''）。
 *
 * 0.12.0 R5：task id 的识别面从「1–3 个字母 + 数字」扩到真实写法——
 *   `**task_0.1 标题**` / `task_0.1：标题` / `task_1: 标题` / `t01` / `T12` / `A3` / `P0-1`。
 * 没有 id 的行给稳定键 `L<行号>`（kind='loose'），让板↔task 的漂移至少能按行号报出来。
 * `id` 保持为空串，不污染既有摘要渲染；匹配用 `key`。
 */
export function parseChecklistMarkdown(markdown: unknown): Checklist {
  const lines = String(markdown || '').split(/\r?\n/)
  const phases: PlanPhase[] = []
  let current: PlanPhase = { title: '', tasks: [] }
  phases.push(current)
  // `- [ ] t01 描述` 或 `* [x] 描述`；允许 0–3 层缩进
  const TASK_RE = /^(\s{0,6})[-*+]\s+\[([^\]]{0,3})\]\s*(.*)$/
  const HEAD_RE = /^(\s{0,3})(#{2,4})\s+(.+?)\s*$/
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const head = line.match(HEAD_RE)
    if (head) {
      const title = head[3].trim()
      if (title) {
        current = { title, tasks: [] }
        phases.push(current)
      }
      continue
    }
    const m = line.match(TASK_RE)
    if (!m) continue
    const mark = String(m[2] || '').trim()
    let body = String(m[3] || '').trim()
    if (!body) continue
    let id = ''
    // 顺序有讲究：先整行加粗的 `**task_0.1 标题**`，再裸 task，再短 id，最后 `P0-1`。
    // 全部要求 id 后面有分隔（空白/冒号/中文冒号）或行尾，避免把 `taskforce` 当 id。
    for (const re of TASK_ID_PATTERNS) {
      const hit = body.match(re)
      if (!hit) continue
      id = String(hit[1]).replace(/\*\*/g, '').trim()
      body = body.slice(hit[0].length).replace(/^\*\*\s*/, '').replace(/\s*\*\*$/, '').trim()
      break
    }
    id = normalizeTaskId(id)
    // 行尾证据：`✅（验证：…；2026-11-26）` / `✅ 证据…`
    let evidence = ''
    const evMatch = body.match(/\s*(?:✅|✓)\s*(?:（|\()?\s*(?:验证：)?\s*([^）)]*?)(?:）|\))?\s*$/)
    if (evMatch && evMatch[0].trim()) {
      // 只在勾选态成立时把尾巴当证据，避免把正文里的 ✅ 剥掉
      if (mark.toLowerCase() === 'x') {
        evidence = evMatch[1].trim().slice(0, 240)
        body = body.slice(0, evMatch.index).trim()
      }
    }
    current.tasks.push({
      id,
      key: id || `L${index + 1}`,
      kind: id ? 'task' : 'loose',
      text: body.slice(0, 400),
      checked: mark.toLowerCase() === 'x',
      mark,
      evidence,
      line: index + 1,
    })
  }
  const out = phases.filter((p) => p.title || p.tasks.length > 0)
  let total = 0
  let done = 0
  for (const p of out) {
    for (const t of p.tasks) {
      total += 1
      if (t.checked) done += 1
    }
  }
  return { phases: out, counts: { total, done, pending: total - done } }
}

/**
 * 板 ↔ tasks.md 的漂移（0.12.0 R5，纯函数）。
 * 关联优先级与 spec §3.2.3 一致：id 命中 → 标题全等 → 标题包含。
 *
 * 方向约定（避免 read 模式永久误报）：
 *  - `missing`：未勾 task 在板上找不到对应项（板漏了）；
 *  - `extra`：板项对不上任何 task（板多了）；
 *  - `doneMismatch`：文件已勾但板还没 done（文件领先于板；板 done 而文件未勾是
 *    planSync=read 的正常态，不算漂移，只有 sync 回勾才写文件）。
 */
export function planNorm(value: unknown): string {
  return String(value || '').toLowerCase().replace(/\s+/g, '')
}

/** 单条 task ↔ 单条板项的关联判定（id → 标题全等 → 足够长的标题包含）。 */
/** task id 的整 token 边界命中：`task_5` 不得命中 `task_50` / `task_5x`。 */
export function idTokenHit(title: string, id: string): boolean {
  const needle = planNorm(id)
  if (!needle || !title) return false
  let from = 0
  for (;;) {
    const at = title.indexOf(needle, from)
    if (at < 0) return false
    const after = title.charAt(at + needle.length)
    // id 由 [a-z0-9_.] 组成，下一字符仍属该集合即视为同号延伸（task_5 → task_50）。
    if (!after || !/[a-z0-9_.]/.test(after)) return true
    from = at + 1
  }
}

export function taskMatchesItem(task: PlanTask | null | undefined, item: any): boolean {
  if (!task || !item) return false
  const title = planNorm(item.title)
  if (!title) return false
  if (task.id && idTokenHit(title, task.id)) return true
  const body = planNorm(task.text)
  if (body && body === title) return true
  if (body.length < 4 || title.length < 4) return false
  return body.includes(title) || title.includes(body)
}

export function buildPlanDrift(state: any, plan: { phases?: { tasks?: PlanTask[] }[] } | null | undefined): PlanDrift {
  const items: any[] = Array.isArray(state && state.items) ? state.items : []
  const tasks: PlanTask[] = []
  for (const phase of (plan && plan.phases) || []) {
    for (const task of phase.tasks || []) tasks.push(task)
  }
  const used = new Set<string>()
  const matched = new Map<string, PlanTask>() // item.id → task
  const duplicated: string[] = [] // 同一 task 的第二条及以后板项（title）
  for (const item of items) {
    const title = planNorm(item.title)
    // ① id 命中优先：板项标题里带 task id（task_0.1 / t01 …）
    let hit: PlanTask | undefined = tasks.find((task) => !used.has(task.key) && task.id && idTokenHit(title, task.id))
    // ②/③ 标题全等 → 标题包含
    if (!hit) hit = tasks.find((task) => !used.has(task.key) && taskMatchesItem(task, item))
    // ④ 同号双份：宿主观察器按 tasks.md 补建的项与手建项措辞不同，会各配一条。
    //    第二条起指向同一个 task，记进 `duplicated` 而不是 `extra`——重复项是
    //    「板该合并」，不是「板多了个任务」；这样 `aligned` 不再被重复项打红。
    if (!hit) {
      const dup = tasks.find((task) => used.has(task.key) && taskMatchesItem(task, item))
      if (dup) {
        duplicated.push(String(item.title || ''))
        matched.set(item.id, dup)
        continue
      }
    }
    if (!hit) continue
    matched.set(item.id, hit)
    used.add(hit.key)
  }
  const missing: string[] = []
  for (const task of tasks) {
    if (task.checked || used.has(task.key)) continue
    missing.push(task.key)
  }
  const extra = items.filter((item) => !matched.has(item.id)).map((item) => String(item.title || ''))
  const doneMismatch: string[] = []
  for (const item of items) {
    const task = matched.get(item.id)
    if (!task) continue
    if (task.checked && item.status !== 'done') doneMismatch.push(task.key)
  }
  return {
    missing,
    extra,
    duplicated,
    doneMismatch,
    aligned: missing.length === 0 && extra.length === 0 && doneMismatch.length === 0,
    total: tasks.length,
    pending: tasks.filter((task) => !task.checked).length,
  }
}

/** spec.md 只取标题骨架（H1/H2 + 每节首行），避免整篇塞进助手输入。 */
export function parseSpecOutline(markdown: unknown): SpecSection[] {
  const lines = String(markdown || '').split(/\r?\n/)
  const sections: SpecSection[] = []
  let current: SpecSection | null = null
  for (const line of lines) {
    const head = line.match(/^(#{1,3})\s+(.+?)\s*$/)
    if (head) {
      current = { level: head[1].length, title: head[2].trim(), first: '' }
      sections.push(current)
      continue
    }
    if (current && !current.first) {
      const t = line.trim()
      if (t && !t.startsWith('|') && !t.startsWith('>') && !t.startsWith('```')) current.first = t.slice(0, 200)
    }
  }
  return sections.slice(0, 16)
}

/** 一份 plan 文档的稳定指纹：mtime + size（不含路径——Windows 盘符冒号会污染切分）。 */
export function planFileStamp(file: string): { stamp: string; mtime: number } | null {
  try {
    const st = fs.statSync(file)
    return { stamp: `${Math.round(st.mtimeMs)}:${st.size}`, mtime: Math.round(st.mtimeMs) }
  } catch (_err) {
    return null
  }
}

// —— cwd 三路兜底（实测：cwd 在 session 事件**顶层**，不是 header 里）——
// 原 markLineage / task.project 只读 session.header.cwd，实测恒空，等于一直没生效。
export function sessionCwd(session: any): string {
  try {
    if (!session) return ''
    const hd = session.header && typeof session.header === 'object' ? session.header : null
    const candidates = [hd && hd.cwd, session.cwd, hd && hd.workspace, session.workspace]
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch (_err) {}
  return ''
}

/** `<cwd>/.agents/plans` 下的候选计划目录（必须有勾选类文件才算）。 */
export const PLAN_DIR_CACHE_TTL = 15000
const planDirCache = new Map<string, { at: number; list: PlanCandidate[] }>() // cwd -> { at, list }
export function planDirCandidates(cwd: string): PlanCandidate[] {
  if (!cwd) return []
  // 大仓（>20 份计划）每请求 readdir+stat 一次太贵：短 TTL 记忆候选表。
  // 小目录（单测/单计划）不缓存，避免测试里刚建/删文件看不到。
  const cached = planDirCache.get(cwd)
  if (cached && cached.list.length > 20 && Date.now() - cached.at < PLAN_DIR_CACHE_TTL) return cached.list
  const root = path.join(cwd, PLAN_DIR)
  let names: string[] = []
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch (_err) {
    return []
  }
  const out: PlanCandidate[] = []
  for (const name of names) {
    const dir = path.join(root, name)
    // 只有 spec.md 的计划（还没拆任务）不能当候选：没有勾选表可喂，也没法回勾。
    const info = planCheckFileOf(dir)
    if (!info) continue
    out.push({ slug: name, dir, stamp: info.stamp, mtime: info.mtime, source: info.source, file: info.file })
  }
  const sorted = out.sort((a, b) => b.mtime - a.mtime)
  planDirCache.set(cwd, { at: Date.now(), list: sorted })
  return sorted
}
/** 计划目录的「任务事实源」：tasks.md 优先；没有 tasks.md 才 fallback 到 checklist.md。
 *  0.12.0 R5：这是单源化的唯一判定点——选计划、读任务、回勾都用它，不再各自 find。 */
export function planCheckFileOf(dir: string): PlanCheckFile | null {
  for (const f of PLAN_CHECK_FILES) {
    const info = planFileStamp(path.join(dir, f))
    if (!info) continue
    return { file: f, source: f === 'tasks.md' ? 'tasks' : 'checklist', stamp: info.stamp, mtime: info.mtime }
  }
  return null
}

/** 计划正文（任务事实源文件；不含 spec.md——spec 是背景，不参与打分与计数）。 */
export function planBodyOf(dir: string): string {
  const check = planCheckFileOf(dir)
  if (!check) return ''
  try {
    return fs.readFileSync(path.join(dir, check.file), 'utf8')
  } catch (_err) {
    return ''
  }
}

/**
 * 选计划目录：显式 slug 优先（必须存在），否则按「板内任务标题 + 本轮用户原话」与
 * 计划任务表正文的**IDF 加权**词重叠挑最贴的一份。
 *
 * 0.12.0 R1：旧版逐字切中文 + 除以 token 总数，实测任何中文计划都拿 0.74–0.94，
 * 阈值形同虚设，最后退化成「mtime 最新」。新版：
 *  - token 用 2-gram/3-gram，不做单字（单字在任何中文计划里都命中）；
 *  - 每个 token 按 df 加权（log(1+N/df)），只在少数计划里出现的词才有分辨力；
 *  - 三态返回 hit / ambiguous / none，**歧义不回退 mtime**——宁可不喂也不喂错。
 */
export function boardTokens(items: unknown, extraText?: unknown): Set<string> {
  const words = new Set<string>()
  const add = (raw: unknown): void => {
    const title = String(raw || '')
    if (!title) return
    const lower = title.toLowerCase()
    // ASCII 词：2+ 字母数字（slug 里的 - / _ 当分隔，不拼成一个大 token）
    for (const w of lower.match(/[a-z0-9]{2,}/g) || []) words.add(w)
    // 编号 token（task_0.1 / task-1.2 / t01 / p0）：板项与 task 表之间的强信号
    for (const w of lower.match(/(?:task|t|p|phase)[-_ ]?\d+(?:[._-]\d+)*/g) || []) words.add(w)
    // 版本/编号串（0.25.0-rc.1 / 1.15.5）：整体保留，拆散后没有分辨力
    for (const w of lower.match(/\d+(?:[._-][a-z0-9]+)+/g) || []) words.add(w)
    // CJK 连续段：2-gram + 3-gram。段短于 2 时整段保留（单字成段很罕见，如「图」）
    for (const seg of lower.match(/[\u4e00-\u9fff]+/g) || []) {
      if (seg.length < 2) {
        words.add(seg)
        continue
      }
      for (const n of [2, 3]) {
        for (let i = 0; i + n <= seg.length; i += 1) words.add(seg.slice(i, i + n))
      }
    }
  }
  for (const item of Array.isArray(items) ? items : []) add(item && item.title)
  add(extraText)
  return words
}

/** 单目录的等权命中率（导出给旧用例与排障用；pickPlanDir 内部走 IDF 版）。 */
export function planDirScore(dir: string, tokens: Set<string> | null | undefined): number {
  if (!tokens || !tokens.size) return 0
  const lower = planBodyOf(dir).toLowerCase()
  if (!lower) return 0
  let hit = 0
  for (const w of tokens) if (lower.includes(w)) hit += 1
  return hit / tokens.size
}

/** IDF 加权打分：score = Σ(w·hit)/Σw（只统计至少在一份计划里出现过的 token）。 */
export function scorePlanCandidates(list: PlanCandidate[], tokens: Set<string> | null | undefined): { cand: PlanCandidate; score: number; hits: number }[] {
  const bodies = list.map((cand) => planBodyOf(cand.dir).toLowerCase())
  const n = list.length
  const df = new Map<string, number>()
  for (const t of tokens || []) {
    let count = 0
    for (const body of bodies) if (body.includes(t)) count += 1
    if (count > 0) df.set(t, count)
  }
  let wsum = 0
  const weights: [string, number][] = []
  for (const [t, d] of df) {
    const w = Math.log(1 + n / d)
    weights.push([t, w])
    wsum += w
  }
  return list.map((cand, i) => {
    if (wsum <= 0) return { cand, score: 0, hits: 0 }
    let score = 0
    let hits = 0
    for (const [t, w] of weights) {
      if (!bodies[i].includes(t)) continue
      score += w
      hits += 1
    }
    return { cand, score: score / wsum, hits }
  })
}

// R1 阈值：绝对分 + 领先次名的差值。改完先跑 fixture 看真实值再定（见 test/plan-pick-regression.test.mjs）。
export const PLAN_PICK_MIN_SCORE = 0.45
export const PLAN_PICK_MIN_LEAD = 0.15

export function pickPlanDir(cwd: string, preferredSlug: unknown, boardItems: unknown, extraText?: unknown): PlanPick {
  const list = planDirCandidates(cwd)
  if (!list.length) return { kind: 'none', candidates: [] }
  const want = String(preferredSlug || '').trim()
  if (want) {
    const hit = list.find((x) => x.slug === want)
    // 显式绑了但目录没了：宁可不喂，也不悄悄换成别的计划
    return hit ? { kind: 'hit', hit, bound: true, candidates: [] } : { kind: 'none', bound: true, candidates: [] }
  }
  // 只有一个候选时不存在选错的可能：命中它，不为了打分把唯一计划也丢掉。
  if (list.length === 1) return { kind: 'hit', hit: list[0], candidates: [] }
  const tokens = boardTokens(boardItems, extraText)
  const scored = scorePlanCandidates(list, tokens).sort((a, b) => b.score - a.score)
  const top = scored[0]
  const runner = scored[1]
  const topScore = top ? top.score : 0
  const lead = topScore - (runner ? runner.score : 0)
  const candidates = scored
    .filter((x) => x.score > 0)
    .slice(0, 5)
    .map((x) => ({ slug: x.cand.slug, score: Math.round(x.score * 1000) / 1000 }))
  if (top && topScore >= PLAN_PICK_MIN_SCORE && lead >= PLAN_PICK_MIN_LEAD) {
    return { kind: 'hit', hit: top.cand, candidates }
  }
  return {
    kind: 'ambiguous',
    candidates: candidates.length ? candidates : list.slice(0, 5).map((x) => ({ slug: x.slug, score: 0 })),
  }
}
