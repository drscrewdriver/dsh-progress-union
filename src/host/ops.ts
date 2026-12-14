/**
 * 侧边栏 ops 域（0.26.0 Phase 14 从 src/index.ts 的 B2c 段抽出）。
 *
 * /progress-union/ops 的整条服务面：路由链白名单（opsChainOf / opsProviders）、
 * 设置面模型目录（opsCatalog / catalogProviders / catalogModels）、板面按字符预算渲染
 * （renderOpsBoard）、模型输出映射（opsChanges）、确定性本地动作（tidy / prune /
 * 集合语义 mutate）与 LLM 两层重试链（runOps）。
 *
 * 零行为改动：白名单裁决口径、403/400/502 文案、tidy/prune 的护栏与回执、
 * OPS_MAX_ATTEMPTS 内层格式打回 + 外层路由降级的顺序都是原样搬运。
 */

import { MAX_NOTE, MAX_TEXT, MAX_TITLE, planBoardPrune, pruneChangesOf, planBoardTidy, tidyChangesOf, type Loose } from './board.js'
import { MAX_PRUNE_OPS } from '../prune.js'
import {
  OPS_ASK_SYSTEM,
  OPS_BOARD_MAX_CHARS,
  OPS_BOARD_RELEVANT,
  OPS_KINDS,
  OPS_MAX_ATTEMPTS,
  OPS_MAX_CHAIN,
  OPS_MAX_CHANGES,
  OPS_MUTATE_SYSTEM,
  OPS_REFINE_SYSTEM,
  buildOpsChain,
  validateBoard,
  validateProposal,
  withOpsFeedback,
} from './ops-llm.js'
import { classifyOpsInstruction, guardRemovals } from '../intent.js'
import { boardTokens } from './plan-parse.js'
import { staleItems } from '../stale.js'
import { isObject, text } from './util.js'

/** 外部量：apply() 闭包里既有的绑定。 */
export interface OpsDeps {
  /** 生效配置（ops / observer / assistant 子键）。 */
  cfg: Loose
  /** 单调取时。 */
  now: () => number
  /** 宿主 llm 服务。 */
  llm: Loose | undefined
  /** 助手配置视图。 */
  liveAssistant: () => Loose
  /** 建态入口。 */
  ensureState: (sessionId: string) => Loose
  /** 板写入口。 */
  applyChanges: (input: any) => Promise<Loose>
  /** 辅助调用（带推理/超时/诊断的单次调用）。 */
  callAssistantDetailed: (input: Loose) => Promise<Loose>
  /** 助手 proposal 解析。 */
  parseProposal: (raw: unknown) => Loose | null
  /** plan 域：扫描与 ops brief。 */
  scanPlan: (sessionId: string) => Loose | null
  opsPlanBrief: (sessionId: string, question: string) => Loose
  /** 诊断写入。 */
  writeDiag: (channel: string, payload: Loose) => string
  diagClip: (value: unknown, max: number) => string
  /** 状态词表归一。 */
  normalizeStatus: (raw: unknown) => string | undefined
}

/** 对外面：index.ts 拆出同名绑定（routes / observer 各用一部分）。 */
export interface Ops {
  opsProviders: () => Promise<Loose>
  opsCatalog: () => Promise<Loose>
  catalogProviders: () => Promise<Loose[]>
  catalogModels: (providerId: string) => Promise<Loose>
  runOps: (body: Loose) => Promise<Loose>
}

export function createOps(deps: OpsDeps): Ops {
  const {
    cfg, now, llm, liveAssistant, ensureState, applyChanges, callAssistantDetailed,
    parseProposal, scanPlan, opsPlanBrief, writeDiag, diagClip, normalizeStatus,
  } = deps

// ==========================================================================
// B2c. v0.7.0 R3：侧边栏 LLM 任务操作（拆分 / 问询 / 增删改排序 / 校验）
//      只复用既有辅助通道 callAssistant；不新开顶级标签、零新增依赖。
// ==========================================================================

// 介入范围（v0.8.0）：候选**只来自配置白名单** —— ops.routeProvider/routeModel 为
// 主路由，ops.fallbacks 为有序降级链。不再打宿主 llm.listProviders() 全量枚举：
// 「任何注册模型都能动板」既烧钱又不可审计（prime-memory 同口径：部署上限与
// 运行时选择分开，这里上限就是白名单本身）。providers 字段按 provider 聚合链上
// 条目，形状与旧客户端兼容；链为空即 unconfigured。
function opsChainOf() {
  return buildOpsChain(
    { provider: cfg.ops.routeProvider, model: cfg.ops.routeModel },
    cfg.ops.fallbacks,
    cfg.ops.preferLocal,
  )
}

async function opsProviders() {
  const a0 = liveAssistant()
  // ops.enabled=false：整块开关关掉，直接报 disabled，客户端据此把操作块整体收起。
  if (cfg.ops.enabled !== true) {
    return {
      ok: true,
      disabled: true,
      unconfigured: false,
      routes: [],
      providers: [],
      default: { provider: '', model: '' },
      host: { provider: String(a0.provider || ''), model: String(a0.model || '') },
      configured: { mode: String(a0.mode || ''), provider: String(a0.provider || ''), model: String(a0.model || '') },
    }
  }
  const chain = opsChainOf()
  const byProvider = new Map()
  for (const route of chain) {
    if (!byProvider.has(route.provider)) {
      byProvider.set(route.provider, { id: route.provider, label: route.provider, models: [], local: true })
    }
    const bucket = byProvider.get(route.provider)
    bucket.models.push({ id: route.model, label: route.model, local: route.local })
    // 同一 provider 下混了云端条目时不能整家标本地（命名只到 provider 粒度不够准）。
    if (route.local !== true) bucket.local = false
  }
  const head = chain.length > 0 ? chain[0] : null
  return {
    ok: true,
    disabled: false,
    // 链空 = 未钉定：客户端据此禁用按钮并给引导文案，而不是给一堆禁用下拉。
    unconfigured: chain.length === 0,
    routes: chain,
    providers: Array.from(byProvider.values()),
    default: head ? { provider: head.provider, model: head.model } : { provider: '', model: '' },
    // host 只作展示：面板要能说清「宿主主模型是 X，但 ops 不拿它动板」。
    host: { provider: String(a0.provider || ''), model: String(a0.model || '') },
    configured: {
      mode: chain.length > 0 ? 'registered' : String(a0.mode || ''),
      provider: head ? head.provider : '',
      model: head ? head.model : '',
    },
  }
}

// v0.8.1：设置面路由链编辑器的数据源。与 opsProviders() 分工不同——那个回的是
// 「链上真值」（裁决与面板候选用），这个回的是「可选目录」（宿主全量注册渠道 +
// 逐 provider 模型清单）。模型清单走 llm.listModels(provider)（prime-memory 同径：
// 内置适配器读本地快照不触网，但仍加限时兜底）；宿主无该方法、报错或超时即回
// 空表，客户端据此把该行降级为手输模型 id（不能只给下拉，否则第三方适配器
// 不供列表时整个编辑器就填不了）。
const CATALOG_TTL_MS = 60000
const CATALOG_QUERY_MS = 4000
const catalogCache = new Map() // providerId -> { at, models, available }

async function catalogModels(providerId: any) {
  const hit = catalogCache.get(providerId)
  if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit
  if (!llm || typeof llm.listModels !== 'function') return { at: 0, models: [], available: false }
  let timer = null
  try {
    const listed = await Promise.race([
      Promise.resolve(llm.listModels(providerId)),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('model-list-timeout')), CATALOG_QUERY_MS)
      }),
    ])
    const models = (Array.isArray(listed) ? listed : []).slice(0, 64)
      .map((m) => ({
        id: text(String(m && m.id ? m.id : ''), 160),
        label: text(String((m && (m.name || m.id)) || ''), 160),
      }))
      .filter((m) => m.id !== '')
    const entry = { at: Date.now(), models, available: true }
    catalogCache.set(providerId, entry)
    return entry
  } catch (_error) {
    // 失败不进缓存：下次开卡重试，不把一次超时长挂一分钟
    catalogCache.delete(providerId)
    return { at: 0, models: [], available: false }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function catalogProviders() {
  if (!llm || typeof llm.listProviders !== 'function') return []
  try {
    // 宿主侧 listProviders() 是同步的（prime-memory 不 await），但单测桩与某些
    // 第三方适配器可能回 Promise——两态都吃，不然这里静默退成空目录。
    const listed = await Promise.resolve(llm.listProviders())
    return (Array.isArray(listed) ? listed : []).slice(0, 64)
      .map((p) => ({
        id: text(String(p && p.id ? p.id : ''), 160),
        label: text(String((p && (p.name || p.id)) || ''), 160),
      }))
      .filter((p) => p.id !== '')
  } catch (_error) {
    return []
  }
}

async function opsCatalog() {
  const a0 = liveAssistant()
  const providers = await catalogProviders()
  const listed = await Promise.all(providers.map(async (p) => {
    const entry = await catalogModels(p.id)
    return { id: p.id, label: p.label || p.id, models: entry.models, modelsAvailable: entry.available }
  }))
  // 回显已存配置原串（不是 buildOpsChain 之后的链）：编辑器要能看见并修好那些
  // 被链构建剔除的半成品行，否则用户只会看到「写了但行里没多一条」。
  const saved = (Array.isArray(cfg.ops.fallbacks) ? cfg.ops.fallbacks : []).map((e: any) => ({
    provider: text(String(e && e.provider ? e.provider : ''), 160),
    model: text(String(e && e.model ? e.model : ''), 160),
  }))
  return {
    ok: true,
    enabled: cfg.ops.enabled === true,
    maxChain: OPS_MAX_CHAIN,
    providers: listed,
    chain: {
      routeProvider: text(String(cfg.ops.routeProvider || ''), 160),
      routeModel: text(String(cfg.ops.routeModel || ''), 160),
      fallbacks: saved,
      preferLocal: cfg.ops.preferLocal !== false,
    },
    // 生效链（带 local 标注）：只读预览行拿它说话，与动板时的裁决同一口径。
    routes: opsChainOf(),
    host: { provider: text(String(a0.provider || ''), 160), model: text(String(a0.model || ''), 160) },
  }
}

// 0.18.0 R5：思考强度软校验。只认 off/low/medium/high，其它值回落「不带推理字段」并给提示。
function opsEffortOf() {
  const raw = String(cfg.ops.thinkingEffort || '').trim().toLowerCase()
  if (raw === '' || raw === 'off') return { effort: '', warning: '' }
  if (raw === 'low' || raw === 'medium' || raw === 'high') return { effort: raw, warning: '' }
  return { effort: '', warning: `ops.thinkingEffort=${raw} 不合法（只认 off/low/medium/high），已回落为不带推理字段` }
}

// 选定这次动作用哪条路由（v0.8.0）：面板给了 provider/model 就必须命中链上条目
// （链外一律 403）；没给就取链首。恒走宿主 registered —— ops 不再沿用 assistant
// 的 mode，也不再用 direct 端点：白名单里的 provider 必须是宿主已注册渠道。
function opsRouteChoice(body: any) {
  const chain = opsChainOf()
  if (chain.length === 0) return { chain, index: -1, route: null, args: null, error: 'unconfigured' }
  const reqProvider = String(body && body.provider ? body.provider : '').trim()
  const reqModel = String(body && body.model ? body.model : '').trim()
  let index = 0
  if (reqProvider !== '' || reqModel !== '') {
    index = chain.findIndex((route) => (reqProvider === '' || route.provider === reqProvider)
      && (reqModel === '' || route.model === reqModel))
    if (index < 0) return { chain, index: -1, route: null, args: null, error: 'off-chain' }
  }
  if (!llm || typeof llm.stream !== 'function') {
    return { chain, index, route: chain[index], args: null, error: 'no-llm' }
  }
  const route = chain[index]
  const effortPlan = opsEffortOf()
  return {
    chain,
    index,
    route,
    effort: effortPlan.effort,
    effortWarning: effortPlan.warning,
    args: { ...liveAssistant(), mode: 'registered', provider: route.provider, model: route.model, maxSlotChanges: OPS_MAX_CHANGES, ...(effortPlan.effort ? { reasoningEffort: effortPlan.effort } : {}) },
  }
}

// 0.18.0 R3：喂给模型的板必须带 id，否则它无法指认“edit/remove 哪一项”。
// 三层渲染：① 与问题相关的前 20 项先占位（问 B9 必见 B9）；② 剩余字符额度按 order
// 继续填；③ 未入选项折成一行列出 id，模型仍能指认，不必等整板照抄。
function opsBoardItemLine(item: any, staleIds: any) {
  // 0.18.0 R4（Phase 6）：落伍项在板面上直接标 ⏳，模型不用自己对照另一段算时间。
  const mark = staleIds && staleIds.has(item.id) ? '⏳ ' : ''
  const bits = [`${mark}${item.id} | ${item.status} ${item.percent}% | ${item.title}`]
  if (item.current) bits.push(`当前：${item.current}`)
  if (item.next) bits.push(`下一步：${item.next}`)
  if (item.note) bits.push(`备注：${item.note.slice(0, 160)}`)
  return bits.join(' · ')
}

function opsRelevantItems(items: any, tokens: any, limit: any) {
  if (!tokens || !tokens.size) return []
  const scored = []
  for (const item of items) {
    const lower = String(item.title || '').toLowerCase()
    let hit = 0
    for (const w of tokens) if (w && lower.includes(w)) hit += 1
    if (hit > 0) scored.push({ item, hit })
  }
  scored.sort((a, b) => b.hit - a.hit || a.item.order - b.item.order)
  return scored.slice(0, Math.max(1, limit)).map((row) => row.item)
}

function renderOpsBoard(state: any, opts: any) {
  const options = isObject(opts) ? opts : { maxChars: opts }
  // 0.18.0 R4：字符预算可由 ops.boardCharBudget 覆盖（默认 8000，下限 1200）。
  const budget = Math.max(1200, Number(options.maxChars) || Number(cfg.ops.boardCharBudget) || OPS_BOARD_MAX_CHARS)
  const items = state.items.slice().sort((a: any, b: any) => a.order - b.order)
  const staleIds = new Set(staleItems(state, now()).map((entry) => entry.id))
  const lengths: Map<any, number> = new Map(items.map((item: any) => [item.id, opsBoardItemLine(item, staleIds).length + 1]))
  const picked = new Set()
  // 第一层：相关命中先占额度（可能撑满预算，但最多 20 项，不致于挤掉整板）。
  let used = 0
  for (const item of opsRelevantItems(items, options.tokens, OPS_BOARD_RELEVANT)) {
    const len = lengths.get(item.id) || 0
    if (used + len > budget) continue
    picked.add(item.id)
    used += len
  }
  // 第二层：剩余额度按 order 从前往后填（不跳过，填到放不下为止）。
  for (const item of items) {
    if (picked.has(item.id)) continue
    const len = lengths.get(item.id) || 0
    if (used + len > budget) break
    picked.add(item.id)
    used += len
  }
  const lines = items.filter((item: any) => picked.has(item.id)).map((item: any) => opsBoardItemLine(item, staleIds))
  const omitted = items.filter((item: any) => !picked.has(item.id))
  // 第三层：省略项必须能被指认——列 id（有 key 时附 key），否则模型会臆造 id。
  if (omitted.length) {
    const refs = omitted.map((item: any) => (item.key && item.key !== item.id ? `${item.id}(${item.key})` : item.id))
    lines.push(`…省略 ${omitted.length} 项：${refs.join(', ')}`)
  }
  return { lines, total: items.length, listed: picked.size, omitted: omitted.length }
}

// 模型返的 changes → applyChanges 能吃的形状（≤ 8 条、只认板上已有 id、
// 数值全部钉到合法区间）。非法条目直接丢，不为了让某条过就臆造 id。
function opsChanges(state: any, proposal: any) {
  const raw = Array.isArray(proposal.changes)
    ? proposal.changes
    : (isObject(proposal.board) && Array.isArray(proposal.board.changes) ? proposal.board.changes : [])
  const byId = new Map(state.items.map((item: any) => [item.id, item]))
  const out = []
  for (const c of raw.slice(0, OPS_MAX_CHANGES)) {
    if (!isObject(c)) continue
    const kind = String(c.kind || (c.id ? 'edit' : 'add')).toLowerCase()
    if (kind === 'add') {
      const title = text(c.title, MAX_TITLE)
      if (!title) continue
      const patch: any = { title }
      const st = normalizeStatus(c.status)
      if (st) patch.status = st
      if (Number.isFinite(Number(c.percent))) patch.percent = Math.max(0, Math.min(100, Math.round(Number(c.percent))))
      for (const field of ['current', 'next']) {
        if (typeof c[field] === 'string' && c[field].trim()) patch[field] = text(c[field], MAX_TEXT)
      }
      if (typeof c.note === 'string' && c.note.trim()) patch.note = text(c.note, MAX_NOTE)
      if (Number.isFinite(Number(c.order))) patch.order = Math.max(0, Math.trunc(Number(c.order)))
      out.push(patch)
    } else if (kind === 'remove') {
      const target = byId.get(String(c.id || ''))
        || (typeof c.title === 'string' ? state.items.find((item: any) => item.title === String(c.title).trim()) : undefined)
      if (target) out.push({ id: target.id, remove: true })
    } else {
      const target: any = byId.get(String(c.id || ''))
      if (!target) continue
      const patch: any = { id: target.id }
      const st = normalizeStatus(c.status)
      if (st) patch.status = st
      if (Number.isFinite(Number(c.percent))) patch.percent = Math.max(0, Math.min(100, Math.round(Number(c.percent))))
      if (typeof c.title === 'string' && c.title.trim()) patch.title = text(c.title, MAX_TITLE)
      for (const field of ['current', 'next']) {
        if (typeof c[field] === 'string' && c[field].trim()) patch[field] = text(c[field], MAX_TEXT)
      }
      if (typeof c.note === 'string' && c.note.trim()) patch.note = text(c.note, MAX_NOTE)
      if (Number.isFinite(Number(c.order))) patch.order = Math.max(0, Math.trunc(Number(c.order)))
      if (Object.keys(patch).length > 1) out.push(patch)
    }
  }
  return out
}

function badRequest(message: any) {
  const error: any = new Error(message)
  error.statusCode = 400
  throw error
}

function forbidden(message: any) {
  const error: any = new Error(message)
  error.statusCode = 403
  throw error
}

/** tidy / prune 共用：计划文档里的 task 行（未完成的才是「计划还没勾」）。 */
function planTaskRows(sid: any) {
  const plan = scanPlan(sid)
  const rows = []
  if (plan) for (const phase of plan.phases) for (const task of (phase.tasks || [])) rows.push(task)
  return rows
}

async function runOps(body: any) {
  const sessionId = String(body && body.sessionId ? body.sessionId : '')
  if (!sessionId || sessionId.length > 240) badRequest('缺少有效的 sessionId')
  const op = String(body && body.op ? body.op : '').toLowerCase()
  if (!OPS_KINDS.has(op)) badRequest(`未知操作：${op || '(空)'}（可用 refine|mutate|ask|validate|tidy）`)
  // ops.enabled=false 只封花 token 的 LLM 动作；validate 是纯本地零 token 的板面体检，tidy 是
  // 确定性、带护栏、可撤销的本地整理——两者都不进 LLM，照常可用。
  // 0.18.2：集合语义的 mutate（清理已完成）由本地 prune 承接，同样不花 token——
  // ops.enabled=false 也放行；其余 LLM 动作照旧 403。
  const bulkDoneLocal = op === 'mutate' && classifyOpsInstruction(text(body && body.question, 1200) || '').bulkDone
  if (op !== 'validate' && op !== 'tidy' && op !== 'prune' && !bulkDoneLocal && cfg.ops.enabled !== true) forbidden('LLM 任务操作已在设置页关闭（ops.enabled=false）')
  const state = ensureState(sessionId)
  const question = text(body && body.question, 1200) || ''
  const targetId = String(body && body.targetId ? body.targetId : '')

  // 校验是纯本地活：不进 LLM、不花 token。面板从 v0.7.9 起不再把它做成按钮
  // （体检随每次回答自动跑），但路由保留：外部消费者与单测仍能直接要一份体检结论。
  if (op === 'validate') {
    const v = validateBoard(state.items)
    return {
      ok: true,
      op,
      applied: false,
      changes: [],
      warnings: v.errors.concat(v.warnings),
      answer: v.ok
        ? `格式校验通过（${v.count} 项${v.warnings.length ? `，${v.warnings.length} 条提醒` : ''}）`
        : `格式校验发现 ${v.errors.length} 处硬错`,
      validation: v,
    }
  }
  if (op === 'mutate' && !question) badRequest('增删改操作需要一句指令')
  if (op === 'ask' && !question) badRequest('问询需要一个问题')

  // 0.18.2 R1：「清理已完成」= 确定性集合动作。用户不需要背 id，也不受模型面单次 8 条限制：
  // 目标由板自己算（status=done，按 order 升序），单批原子提交，可撤销，逐条回报。
  async function runPrune({ keep = 0, olderThanDays = 0, dryRun = false } = {}) {
    // 0.24.0：prune 的计划与护栏在板域（src/host/board.ts）接线，调用方只看 planned/check。
    const { planned, check } = planBoardPrune(state.items, { keep, olderThanDays }, planTaskRows(sessionId))
    const base = { stats: planned.stats, skipped: planned.skipped.slice(0, 40) }
    if (!check.ok) return { ok: false, ...base, applied: false, changes: [], warnings: check.errors }
    if (planned.ops.length === 0) {
      const why = planned.stats.done === 0
        ? '板上没有已完成项，无需清理'
        : `没有可清理的已完成项（保留 ${planned.stats.kept} · 计划未勾 ${planned.stats.planOpen} · 未到期 ${planned.stats.recent}）`
      return { ok: true, ...base, applied: false, changes: [], warnings: [], answer: why }
    }
    if (dryRun) {
      return {
        ok: true,
        ...base,
        applied: false,
        changes: planned.ops.map((entry: any) => ({ id: entry.id, title: entry.title, removed: true })),
        undoBatchId: '',
        answer: `将清理 ${planned.ops.length} 项已完成（dryRun，未落盘）`,
      }
    }
    const result = await applyChanges({
      sessionId,
      changes: pruneChangesOf(planned),
      origin: 'prune',
      limit: MAX_PRUNE_OPS,
    })
    return {
      ok: true,
      ...base,
      applied: true,
      changes: result.changed,
      warnings: result.warnings || [],
      undoBatchId: result.undoBatchId || '',
      board: { total: result.snapshot.items.length, listed: 0, omitted: 0 },
      snapshot: result.snapshot,
      answer: `已清理 ${result.changed.length} 项已完成` + (result.undoBatchId ? `；撤销请用 batchId=${result.undoBatchId}` : ''),
    }
  }

  // 0.18.0 R3（Phase 5）：整理是确定性本地动作（planTidy 规则 + validateTidy 护栏），
  // 不进 LLM、不花 token；一批 ≤12 条且整批可撤销（batchId 见回执）。
  if (op === 'tidy') {
    const plan = scanPlan(sessionId)
    const planTasks = []
    if (plan) for (const phase of plan.phases) for (const task of (phase.tasks || [])) planTasks.push(task)
    const { planned, check } = planBoardTidy(state.items, planTasks)
    const base = {
      op,
      ops: planned.ops.length,
      stats: planned.stats,
      skipped: planned.skipped.slice(0, 20),
    }
    if (!check.ok) {
      // 护栏不放行 = 整批不落盘（宁可不动，也不动错）。
      return { ok: false, ...base, applied: false, changes: [], warnings: check.errors }
    }
    if (planned.ops.length === 0) {
      return { ok: true, ...base, applied: false, changes: [], warnings: [], board: { total: state.items.length, listed: 0, omitted: 0 }, answer: '没有可整理项' }
    }
    const changes = tidyChangesOf(planned)
    const result = await applyChanges({ sessionId, changes, origin: 'tidy' })
    return {
      ok: true,
      ...base,
      applied: true,
      changes: result.changed,
      warnings: result.warnings || [],
      undoBatchId: result.tidyBatchId || '',
      board: { total: result.snapshot.items.length, listed: 0, omitted: 0 },
      snapshot: result.snapshot,
      answer: `已整理 ${result.changed.length} 项` + (result.tidyBatchId ? `；撤销请用 batchId=${result.tidyBatchId}` : ''),
    }
  }

  // 0.18.2 R1：显式 prune 动作（面板「清理已完成 (N)」按钮）。零 LLM、零 token。
  if (op === 'prune') {
    const keep = Math.max(0, Math.trunc(Number(body && body.keep) || 0))
    const olderThanDays = Math.max(0, Number(body && body.olderThanDays) || 0)
    const out: any = await runPrune({ keep, olderThanDays, dryRun: body && body.dryRun === true })
    return { op, ...out }
  }

  // 0.18.2 R1：mutation 指令是集合语义（清理已完成 / 清空 done / 归档旧完成）时，
  // 本地直接 prune——不再进 LLM，也就不会因为「没点名 id / 超过 8 条」拒答。
  if (op === 'mutate' && classifyOpsInstruction(question).bulkDone) {
    const out: any = await runPrune({ keep: Math.max(0, Math.trunc(Number(body && body.keep) || 0)), olderThanDays: Math.max(0, Number(body && body.olderThanDays) || 0), dryRun: body && body.dryRun === true })
    return {
      op,
      via: 'prune',
      ...out,
      answer: out.answer && out.answer.startsWith('已清理')
        ? `按集合语义（清理已完成）本地执行，未调用模型：${out.answer}`
        : out.answer,
    }
  }

  const choice = opsRouteChoice(body)
  if (choice.error === 'unconfigured') {
    forbidden('ops 未钉定模型路由：请在「设置 → 进度板 → LLM 操作与队列提醒」的模型路由链里添加主路由与回退行（或在 cordis.patch.yml 配 ops.routeProvider / ops.routeModel 与 ops.fallbacks）')
  }
  if (choice.error === 'off-chain') {
    forbidden(`所选模型不在 ops 允许范围内：${String(body && body.provider ? body.provider : '')}/${String(body && body.model ? body.model : '')}（链上只有 ${choice.chain.map((r) => `${r.provider}/${r.model}`).join('、')}）`)
  }
  if (choice.error === 'no-llm') badRequest('宿主未暴露 llm.stream，ops 无法调用模型')

  // 0.18.0 R3：按字符预算渲染，不再按条数硬截断（24 项下限会把长板切掉）。
  const boardRender = renderOpsBoard(state, { tokens: boardTokens([], `${question} ${targetId}`) })
  const boardReport = { total: boardRender.total, listed: boardRender.listed, omitted: boardRender.omitted }
  const lines = [
    `操作：${op}`,
    `板 rev=${state.revision} · 共 ${state.items.length} 项 · 列出 ${boardRender.listed} 项${boardRender.omitted ? `，省略 ${boardRender.omitted} 项（id 见省略行）` : ''}`,
    '',
    '<progress-board ids="true">',
    ...boardRender.lines,
    '</progress-board>',
    '',
  ]
  // v0.9.0：把计划文档当原料喂进来。用户说「以 .agents/plans/<slug>/tasks.md 为纲再细化」
  // 时，旧版只把板子给模型，模型只能答“这是咨询、不执行”——它真的没拿到文件。
  const plan = opsPlanBrief(sessionId, question)
  if (plan.block) {
    lines.push('')
    lines.push(plan.block)
    lines.push('')
  }
  if (op === 'refine') {
    const target = targetId ? state.items.find((item: any) => item.id === targetId) : null
    lines.push(target
      ? `聚焦项：${target.id} — ${target.title}（只拆分这一项，其余不动）`
      : '聚焦项：未指定，整板粗粒度项都可以细化。')
    if (question) lines.push(`用户补充：${question}`)
  } else {
    lines.push(`指令：${question}`)
  }
  const system = op === 'refine' ? OPS_REFINE_SYSTEM : (op === 'mutate' ? OPS_MUTATE_SYSTEM : OPS_ASK_SYSTEM)
  // 两层重试（v0.8.0）：内层是 0.7.9 的格式打回（同一条路由最多 OPS_MAX_ATTEMPTS 次，
  // 不合规就把逐条原因喂回去重新要）；外层是路由降级 —— 一条路由传输失败即判死，
  // 切链上下一条（每条各享全额 timeoutMs，prime-memory ADR-0004 同语义）；格式打回
  // 耗尽也切下一条。全链失败才 502，并把每条路由的失败原因汇总回去——
  // 「哪条路由为什么不行」是用户唯一能据此改配置的信号。
  const basePrompt = lines.join('\n')
  const opsStartedAt = now()
  // 0.18.0 R5：删除护栏丢弃项与思考强度回落的提示都从这里汇入回执，绝不静默。
  const opWarnings = []
  const droppedRemoves: any[] = []
  let guardOnly = null
  let reasoning = ''
  if (choice.effortWarning) opWarnings.push(choice.effortWarning)
  let proposal = null
  let served: any = null
  const failures = []
  const attemptsLog = []
  for (let i = choice.index; i < choice.chain.length; i += 1) {
    const route = choice.chain[i]
    const a = { ...choice.args, provider: route.provider, model: route.model }
    let reject = null
    let attempts = 0
    let transport = ''
    while (attempts < OPS_MAX_ATTEMPTS) {
      attempts += 1
      let raw
      try {
        const detail = await callAssistantDetailed({ system, user: withOpsFeedback(basePrompt, reject), a, sessionId, phase: `ops-${op}`, reasoningEffort: choice.effort, maxTokens: choice.effort ? 2000 : 0 })
        raw = detail.raw
        reasoning = detail.reasoning || ''
      } catch (err) {
        transport = err instanceof Error ? err.message : String(err)
        break
      }
      const parsed = parseProposal(raw)
      const check = validateProposal(state, parsed, op, { instruction: question })
      if (check.ok) {
        proposal = parsed
        reject = null
        served = { route, index: i, attempts }
        break
      }
      reject = check.errors
      // 只剩「remove 未获授权」：留着这份提案，打回耗尽时交 guardRemovals 丢弃删除。
      if (check.errors.length > 0 && check.errors.every((line) => line.includes('kind=remove 未获授权'))) {
        guardOnly = { proposal: parsed, route, index: i, attempts }
      }
    }
    if (proposal) break
    failures.push(`${route.provider}/${route.model}：${transport ? `调用失败（${transport}）` : (reject || []).join('；')}`)
    attemptsLog.push({
      index: i,
      provider: route.provider,
      model: route.model,
      attempts,
      transport: transport || '',
      reject: Array.isArray(reject) ? reject.slice(0, 6) : [],
    })
  }
  // 0.18.0 R5：整轮打回只因「remove 未获授权」时不把用户堵在 502 上——收下这份
  // 提案，让 guardRemovals 把删除丢掉、其余改动照常落盘，并在回执里说清。
  if (!proposal && guardOnly) {
    proposal = guardOnly.proposal
    served = { route: guardOnly.route, index: guardOnly.index, attempts: guardOnly.attempts }
  }
  if (!proposal) {
    // 0.12.1：整条链全挂时把「哪条路由、第几次、什么错、原始请求」一次写清，
    // 单条 callAssistant 的 assistant-*.jsonl 只有传输层现场，这里是链级现场。
    const diagFile = writeDiag('ops-chain', {
      sessionId,
      op,
      elapsedMs: Math.max(0, now() - opsStartedAt),
      chain: choice.chain.map((r) => ({ provider: r.provider, model: r.model })),
      fromIndex: choice.index,
      attempts: attemptsLog,
      failures: failures.slice(0, 12),
      request: {
        systemChars: String(system || '').length,
        userChars: String(basePrompt || '').length,
        userHead: diagClip(basePrompt, 1200),
      },
    })
    // 错误文案直接带上日志路径：用户下次贴「调用失败」时就能把现场一起带回来。
    const where = diagFile ? `（诊断已写入 ${diagFile}）` : ''
    const error: any = new Error(`ops 路由链上没有一条给出可用输出：${failures.join(' ｜ ')}${where}`)
    error.statusCode = 502
    throw error
  }
  const thinking = text(String(proposal.thinking || proposal.reason || ''), 600)
  const answer = text(String(proposal.answer || proposal.note || ''), 1200)
  if (op === 'ask') {
    // 问询只回文本：即使模型硬塞了 changes 也不落盘。
    // 0.18.0 R3：问询必须自报只读，否则用户以为「说了就会落板」。
    const readOnly = '本次为只读问询，未改板；要落板请用「按指令改板」。'
    const wantsWrite = /(改|设为|标记|删|移除|去掉|清理|完成掉)/.test(question) ? '\n（这句话要落板：请改用 mutate /「按指令改板」。）' : ''
    return { ok: true, op, applied: false, changes: [], warnings: opWarnings.slice(), thinking, reasoning: text(reasoning, 4000), effort: choice.effort || '', droppedRemoves, attempts: served.attempts, route: served.route, routeIndex: served.index, plan: plan.meta, board: boardReport, answer: `${readOnly}\n${answer || '（模型未给出回答）'}${wantsWrite}` }
  }
  const mappedAll = opsChanges(state, proposal)
  // 0.18.0 R5：第二道锁——校验放行了也再拦一次（自动/模型自造删除一律丢弃并说明）。
  const guarded = guardRemovals({ op, instruction: question, changes: mappedAll, items: state.items })
  const mapped = guarded.changes
  for (const drop of guarded.dropped) droppedRemoves.push({ id: drop.id, title: drop.title, reason: drop.reason })
  if (droppedRemoves.length > 0) opWarnings.push(`已丢弃 ${droppedRemoves.length} 条删除：${guarded.reask || '删除未获授权'}`)
  if (mapped.length === 0) {
    return { ok: true, op, applied: false, changes: [], warnings: [...(answer ? [] : ['模型未提出可用改动']), ...opWarnings], thinking, reasoning: text(reasoning, 4000), effort: choice.effort || '', droppedRemoves, attempts: served.attempts, route: served.route, routeIndex: served.index, plan: plan.meta, board: boardReport, answer: answer || '无需改动' }
  }
  const result = await applyChanges({ sessionId, changes: mapped, origin: 'ops' })
  const post = validateBoard(result.snapshot.items)
  return {
    ok: true,
    op,
    applied: true,
    board: boardReport,
    changes: result.changed,
    // 0.18.0 R4：ops 批次号（只有含 remove 时才有）——面板拿它撤销一次误删。
    undoBatchId: result.undoBatchId || '',
    warnings: [...(result.warnings || []), ...opWarnings],
    thinking,
    reasoning: text(reasoning, 4000),
    effort: choice.effort || '',
    droppedRemoves,
    attempts: served.attempts,
    route: served.route,
    routeIndex: served.index,
    plan: plan.meta,
    // 落盘后的板面体检结论：不再占一个按钮，随每次回答自动跑。
    // 客户端只在「不 ok 或有提醒」时才把它显示出来，顺利通过时不占输出区。
    validation: { ok: post.ok, count: post.count, errors: post.errors, warnings: post.warnings },
    answer: answer || `已应用 ${result.changed.length} 条改动`,
    notified: result.notified === true,
    noticeMerged: result.noticeMerged === true,
    snapshot: result.snapshot,
  }
}

  return { opsProviders, opsCatalog, catalogProviders, catalogModels, runOps }
}
