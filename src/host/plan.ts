/**
 * plan 域（0.25.0 从 src/index.ts 抽出）。
 *
 * 这里放「计划文档 ↔ 板」的那一段：plan 目录扫描与缓存（scanPlan）、三态命中回执
 * （planHintOf）、板漂移投影（planDriftOf）、助手/观察块/ops 三种投影（planBrief /
 * planLine / opsPlanBrief），以及绑定计划后的会话命名（maybeAdoptPlanTitle）。解析
 * 与纯打分仍在 plan-parse.ts——本模块只负责把它们接到宿主闭包上。
 *
 * 抽法（与 diag / archive-routes / board 同一形态）：原来这些是 `apply()` 闭包，
 * 直接读 `cfg` / `states` / `persist` / `agentOfSession` / `ctx` / 诊断钩子。现在外部量
 * 逐个作为 `createPlanDomain({ ... })` 的参数注入，模块自身只持有两张内存幂等键
 * （adoptedPlanTitles / planTitledSessions，本来就是模块级 Set，不随请求变化）。
 *
 * 行为契约与迁移前逐字一致：planSync='off' 直接回 null 且不落盘；cwd 拿不到不猜
 * process.cwd()；歧义不回退 mtime；缓存命中条件仍是 stamp+slug+rescanMs 三者同时成立。
 */

import path from 'node:path'
import {
  PLAN_DIR,
  parseChecklistMarkdown,
  buildPlanDrift,
  parseSpecOutline,
  sessionCwd,
  planCheckFileOf,
  pickPlanDir,
} from './plan-parse.js'
import type { PlanCandidate, PlanPick, Checklist } from './plan-parse.js'

/** 迁移期宽松对象：会话状态 / 事件负载共用（0.26.0 换真类型）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = Record<string, any>

/**
 * 0.25.0：ops 专用计划原料的行/字预算（原为 index.ts 模块级常量，随域搬入）。
 * 上限存在的理由见 opsPlanBrief 注释②：计划面是加强不是前置条件，超限只截断并如实报 meta。
 */
export const OPS_PLAN_MAX_LINES = 40
export const OPS_PLAN_MAX_CHARS = 6000

// 0.19.0 R5：计划会话命名的内存幂等键（`sessionId\0slug`）。
// 只放内存：重启后丢了不影响正确性（R4 的 source.kind==='user' 判断仍在），Set 只是省一次比较。
const adoptedPlanTitles = new Set<string>()
// 0.19.0 R4 的必要补充：`rename` 会把 source.kind 写成 'user'（F3），于是「我们自己写的标题」
// 与「用户手写的标题」在宿主看来一模一样。这个 Set 记住「这些会话的标题是本插件写的」，
// 只有这样换 slug 时才能继续命名；用户真手写的标题依旧一次也不动。
const planTitledSessions = new Set<string>()

/** createPlanDomain 的外部量。全部是宿主闭包里的既有绑定，模块不新建任何状态。 */
export interface PlanDomainOptions {
  /** 生效配置（Config 展开后的普通对象；子键按 index.ts 的默认值树）。 */
  cfg: Loose
  /** sessionId → 板状态（槽位真相源的唯一持有者仍在 index.ts）。 */
  states: Map<string, Loose>
  /** 单调取时（测试可注入假时钟）——planHintOf / 缓存 TTL 都吃它。 */
  now: () => number
  /** 落盘（自动绑 planSlug 后必须立刻持久化）。 */
  persist: (sessionId: string) => unknown
  /** sessionId → agent（cwd 兜底链的第二跳）。 */
  agentOfSession: Map<string, Loose>
  /** sessionId → 最近一条用户原话（选计划目录的强信号）。 */
  lastPromptBySession: Map<string, string>
  /** 宿主上下文（会话标题读写走 ctx.get('sessionTitle') / 'sessionController'）。 */
  ctx: Loose
  /** sessionId → 当前 agent（优先于 agentOfSession 表，旧的仍保留作兜底）。 */
  liveAgentOf: (sessionId: string) => Loose | undefined
  /** 诊断日志写入（通道 + 负载；diag 模块自持轮转）。 */
  writeDiag: (channel: string, payload: Loose) => void
  /** 有上限的读文件（index.ts 的 readCapped：超大文件只读前 maxBytes）。 */
  readCapped: (file: string, maxBytes: number) => string
  /** 计划标题解析（plan-title.js 的 planTitleOf；仓根产物没有 .d.ts，由 index.ts 注入）。 */
  planTitleOf: (dir: string, slug: string) => { title: string; fromSpec: unknown; truncated: unknown }
}

/** 计划缓存项：stamp+slug+at 三者同时成立才算命中（文件改了/换绑了都必须重扫）。 */
interface PlanCacheEntry {
  stamp: string
  slug: string
  at: number
  data: Loose
}

/** scanPlan 的返回值：一份计划目录的勾选表 + spec 大纲投影。 */
interface PlanData {
  slug: string
  dir: string
  file: string
  source: string
  truncated: boolean
  phases: Checklist['phases']
  counts: Checklist['counts']
  spec: ReturnType<typeof parseSpecOutline>
}

export interface PlanDomain {
  /** 三态命中回执（hit/ambiguous/none）；未扫过返回 null。 */
  planHintOf: (sid: string) => Loose | null
  /** 扫描并缓存当前会话的 plan 文档；planSync='off' 或 cwd 未知返回 null。 */
  scanPlan: (sid: string, preferredOverride?: string) => PlanData | null
  /** 板 ↔ tasks.md 漂移（planSync≠off 且计划已命中时才算；否则 null）。 */
  planDriftOf: (sid: string) => Loose | null
  /** 助手输入里的 <plan> 段。 */
  planBrief: (sid: string) => string
  /** 观察块的一行摘要（给主模型看，不占助手配额）。 */
  planLine: (sid: string) => string
  /** ops 专用的计划原料（未完项原文 + 编号 + 预算 meta）。 */
  opsPlanBrief: (sid: string, instruction: unknown) => { block: string; meta: Loose | null }
  /** 绑定计划后把会话标题改成计划名（三道闸在写之前判完；失败只记诊断）。 */
  maybeAdoptPlanTitle: (sessionId: string, slug: string, trigger?: string) => boolean
  /** 缓存作废（回勾写完 tasks.md / 命令行换绑后调；下次 scanPlan 重扫）。 */
  invalidatePlan: (sid: string) => void
  /** 记一次会话 cwd（事件流 session 对象顶层 cwd；只记第一次）。 */
  noteCwd: (sid: string, cwd: unknown) => void
}

export function createPlanDomain(opts: PlanDomainOptions): PlanDomain {
  const { cfg, states, now, persist, agentOfSession, lastPromptBySession, ctx, liveAgentOf, writeDiag, readCapped, planTitleOf } = opts

  const planCache = new Map<string, PlanCacheEntry>() // sessionId → { stamp, slug, at, data }
  // 0.12.0 R1：计划选择的三态结果（hit/ambiguous/none）。歧义时 kickoff / 观察块
  // 要能说出「候选是哪几份」，所以命中与未命中都记一笔（单值，不随事件增长）。
  const planHintBySession = new Map<string, Loose>() // sessionId → { at, kind, slug, candidates }
  // session/event 里拿到的 cwd 缓存：事件流的 session 对象一定带顶层 cwd，比
  // agent.session 可靠（后者在测试基座/旧宿主上可能没有 cwd，甚至拿不到 agent）。
  const cwdBySession = new Map<string, string>()

  /** 缓存作废：文件已变或换绑后调用，下次 scanPlan 重扫（原 planCache.delete）。 */
  function invalidatePlan(sid: string): void {
    planCache.delete(sid)
  }

  /**
   * 记一次会话 cwd。事件流的 session 对象一定带顶层 cwd，比 agent.session 可靠；
   * 只记第一次（后续事件同会话的 cwd 不会变，重写只会白增内存）。
   */
  function noteCwd(sid: string, cwd: unknown): void {
    if (cwdBySession.has(sid)) return
    const c = sessionCwd(cwd)
    if (c) cwdBySession.set(sid, c)
  }

  function planHintOf(sid: string): Loose | null {
    return planHintBySession.get(sid) || null
  }

  /** 扫描并缓存当前会话的 plan 文档。cwd 拿不到时返回 null（不猜 process.cwd()）。 */
  function scanPlan(sid: string, preferredOverride?: string): PlanData | null {
    if (String(cfg.planSync || 'off') === 'off') return null
    let cwd = cwdBySession.get(sid) || ''
    if (!cwd) {
      const agent = agentOfSession.get(sid)
      cwd = sessionCwd(agent && agent.session)
      if (cwd) cwdBySession.set(sid, cwd)
    }
    if (!cwd) return null
    const state = states.get(sid)
    const preferred = String(preferredOverride || '') || (state ? String(state.planSlug || '') : '')
    // 用户原话也是「这板属于哪份计划」的强信号（findings §2.3：会话简直是计划名的原文）。
    const picked: PlanPick = pickPlanDir(cwd, preferred, state ? state.items : null, lastPromptBySession.get(sid) || '')
    if (picked.kind !== 'hit') {
      planCache.delete(sid)
      planHintBySession.set(sid, { at: now(), kind: picked.kind, slug: '', candidates: picked.candidates || [] })
      return null
    }
    const hit = picked.hit as PlanCandidate
    planHintBySession.set(sid, { at: now(), kind: 'hit', slug: hit.slug, candidates: picked.candidates || [] })
    // 自动绑定：命中且板为空、且此前没有显式绑定 → 写一次 planSlug，后续回合走 preferred。
    if (!preferred && state && cfg.plan.autoBind !== false && !state.planSlug && state.items.length === 0) {
      state.planSlug = hit.slug
      void persist(sid)
      // 0.19.0 R3：自动绑定也是一个命名触发点。scanPlan 是同步函数，
      // 所以 fire-and-forget + 幂等键（不能为了改名把签名改成 async）。
      void maybeAdoptPlanTitle(sid, hit.slug, 'auto-bind')
    }
    const at = now()
    const cached = planCache.get(sid)
    const rescanMs = Math.max(1000, Number(cfg.plan.rescanMs) || 5000)
    if (cached && cached.stamp === hit.stamp && cached.slug === hit.slug && at - cached.at < rescanMs) return cached.data as PlanData

    const maxBytes = Math.max(4096, Number(cfg.plan.maxBytes) || 48 * 1024)
    // 单源：tasks.md 存在就只读它；checklist.md 只在没有 tasks.md 时兜底。
    const check = planCheckFileOf(hit.dir)
    const markdown = check ? readCapped(path.join(hit.dir, check.file), maxBytes) : ''
    const parsed = parseChecklistMarkdown(markdown)
    const specRaw = readCapped(path.join(hit.dir, 'spec.md'), maxBytes)
    const data: PlanData = {
      slug: hit.slug,
      dir: hit.dir,
      file: check ? check.file : '',
      source: check ? check.source : '',
      truncated: Boolean(check) && markdown.length >= maxBytes,
      phases: parsed.phases.filter((p) => p.title || p.tasks.length),
      counts: parsed.counts,
      spec: parseSpecOutline(specRaw),
    }
    planCache.set(sid, { stamp: hit.stamp, slug: hit.slug, at, data })
    return data
  }

  /** 板 ↔ tasks.md 漂移（planSync≠off 且计划已命中时才算；否则 null）。 */
  function planDriftOf(sid: string): Loose | null {
    const state = states.get(sid)
    const plan = scanPlan(sid)
    if (!state || !plan || plan.counts.total === 0) return null
    return buildPlanDrift(state, plan)
  }

  /** 助手输入里的 <plan> 段：勾选计数 + 各 Phase 进度 + 未完项 + spec 大纲。 */
  function planBrief(sid: string): string {
    const p = scanPlan(sid)
    if (!p || p.counts.total === 0) {
      // 0.12.0：歧义时如实说「没喂」和候选，助手不会误以为「没有计划」。
      const hint = planHintOf(sid)
      const candidates = hint && Array.isArray(hint.candidates) ? hint.candidates as { slug: string }[] : []
      if (hint && hint.kind === 'ambiguous' && candidates.length) {
        return `<plan source="ambiguous">未喂计划：有 ${candidates.length} 份候选但任务表述分辨不出（${candidates.map((x) => x.slug).join(' / ')}）。用 /progress plan <slug> 显式绑定。</plan>`
      }
      return ''
    }
    const state = states.get(sid)
    const drift = buildPlanDrift(state, p)
    const lines = [`<plan slug="${p.slug}" file="${p.file}" source="${p.source || 'plan'}">`]
    lines.push(`勾选：${p.counts.done}/${p.counts.total}（${p.counts.pending} 未完成）${p.truncated ? '（文件已截断，仅前 48KB）' : ''}`)
    if (!drift.aligned) lines.push(`板漂移：缺 ${drift.missing.length} / 多 ${drift.extra.length} / 完成态不符 ${drift.doneMismatch.length}`)
    if (drift.duplicated && drift.duplicated.length) lines.push(`同号重复 ${drift.duplicated.length} 项（合并即可，不要新加）：${drift.duplicated.slice(0, 3).join('、')}`)
    for (const phase of p.phases.slice(0, 8)) {
      if (!phase.title) continue
      const total = phase.tasks.length
      if (!total) continue
      const done = phase.tasks.filter((t) => t.checked).length
      lines.push(`${phase.title} ${done}/${total}`)
    }
    const pending: string[] = []
    for (const phase of p.phases) {
      for (const t of phase.tasks) {
        if (t.checked) continue
        pending.push(`${t.id ? t.id + ' ' : ''}${t.text.slice(0, 80)}`)
        if (pending.length >= 8) break
      }
      if (pending.length >= 8) break
    }
    if (pending.length) lines.push(`未完：${pending.join(' · ')}`)
    if (p.spec.length) lines.push(`spec 大纲：${p.spec.slice(0, 8).map((s) => s.title).join(' / ')}`)
    lines.push('</plan>')
    return lines.join('\n')
  }

  /** 观察块的一行摘要（给主模型看，不占助手配额）。 */
  function planLine(sid: string): string {
    const p = scanPlan(sid)
    if (!p || p.counts.total === 0) {
      // 歧义不是静默：把候选压成一行，避免模型以为「这仓没有计划」。
      const hint = planHintOf(sid)
      const candidates = hint && Array.isArray(hint.candidates) ? hint.candidates as { slug: string }[] : []
      if (hint && hint.kind === 'ambiguous' && candidates.length) {
        return `[plan] 未绑定：${candidates.slice(0, 3).map((x) => x.slug).join(' / ')}（候选过多，未猜）`
      }
      return ''
    }
    const doing = p.phases.find((ph) => ph.tasks.some((t) => !t.checked))
    const phase = doing && doing.title ? `，当前 ${doing.title}` : ''
    const state = states.get(sid)
    const drift = buildPlanDrift(state, p)
    const driftText = drift.aligned ? '' : ` · 缺${drift.missing.length}/多${drift.extra.length}`
    return `[plan] ${p.slug}：勾选 ${p.counts.done}/${p.counts.total}${phase}${driftText}${p.truncated ? '（已截断）' : ''}`
  }

  /**
   * ops 专用的计划原料（v0.9.0）。与 planBrief 的差别：这里要的是**未完成任务的
   * 原文与编号**（细化要拿它当纲），不是八行摘要。三条约束：
   * ① 指令点名 `.agents/plans/<slug>/` 时优先用它；点名落空则回退到绑定/自动选，
   *    并在 meta 里如实报告 asked —— 不静默换成别的计划；
   * ② 只读，上限 OPS_PLAN_MAX_LINES 行 / OPS_PLAN_MAX_CHARS 字，截断情况写进 meta；
   * ③ 拿不到就回空 block，动作照常跑（计划面是加强，不是前置条件）。
   */
  function opsPlanBrief(sid: string, instruction: unknown): { block: string; meta: Loose | null } {
    const asked = planSlugFromText(instruction)
    let data = asked ? scanPlan(sid, asked) : scanPlan(sid)
    if (!data && asked) data = scanPlan(sid)
    if (!data || !data.counts || data.counts.total === 0) {
      // 原因分开报：计划面被关掉与点名落空是两件不同的事，文案不能混为一谈。
      const gated = String(cfg.planSync || 'off') === 'off'
      const hint = planHintOf(sid)
      const ambiguous = Boolean(hint && hint.kind === 'ambiguous')
      const candidates = hint && Array.isArray(hint.candidates) ? (hint.candidates as { slug: string }[]).slice(0, 5) : []
      return {
        block: '',
        // 没有点名、也没有歧义时保持旧行为（meta=null），别给客户端加无意义的对象。
        meta: asked || ambiguous
          ? {
            asked,
            ok: false,
            reason: gated ? 'disabled' : (ambiguous ? 'ambiguous' : 'not-found'),
            ambiguous,
            candidates,
          }
          : null,
      }
    }
    const lines = [`<plan slug="${data.slug}" file="${data.file}">`]
    lines.push(`勾选：${data.counts.done}/${data.counts.total}（${data.counts.pending} 项未完成）${data.truncated ? '（原文超限已截断）' : ''}`)
    let emitted = 0
    let chars = 0
    let budgetOut = false
    for (const phase of data.phases) {
      const pending = phase.tasks.filter((t) => !t.checked)
      if (!pending.length) continue
      lines.push(`【${phase.title || '未分组'}】`)
      for (const t of pending) {
        if (emitted >= OPS_PLAN_MAX_LINES || chars >= OPS_PLAN_MAX_CHARS) { budgetOut = true; break }
        const line = `${t.id ? t.id + ' ' : ''}${t.text.slice(0, 160)}`
        lines.push(line)
        emitted += 1
        chars += line.length
      }
      if (budgetOut) break
    }
    if (budgetOut || emitted < data.counts.pending) lines.push(`（只列前 ${emitted} 项，共 ${data.counts.pending} 项未完）`)
    if (data.spec && data.spec.length) lines.push(`spec 大纲：${data.spec.slice(0, 12).map((s) => s.title).join(' / ')}`)
    lines.push('</plan>')
    return {
      block: lines.join('\n'),
      meta: {
        asked,
        ok: true,
        slug: data.slug,
        file: data.file,
        source: data.source || '',
        done: data.counts.done,
        total: data.counts.total,
        pending: data.counts.pending,
        listed: emitted,
        truncated: Boolean(data.truncated) || budgetOut,
      },
    }
  }

  // ==========================================================================
  // 0.19.0 W1：计划会话命名（R1–R8）。
  //   绑定 plan 时把会话标题改成计划名，不再留宿主的「未命名」兜底。
  //   三道闸必须在**写之前**判完：标题写入是 durable 事件且会被 pin 成 user 源，
  //   写错了没法区分「用户手写」与「插件写的」，也就没法安全回退。
  //   全函数 try/catch：改名失败绝不影响绑定/开局主流程（R6）。
  // ==========================================================================
  function maybeAdoptPlanTitle(sessionId: string, slug: string, trigger = ''): boolean {
    try {
      if (!sessionId || !slug) return false
      // R7：开关（默认 true）。关掉即逐字退回旧行为。
      if (cfg.plan.titleAdopt === false) return false
      const key = `${sessionId}\u0000${slug}`
      // R5：同会话同 slug 只写一次（scanPlan 每回合多次调用）。
      if (adoptedPlanTitles.has(key)) return false
      const agent = liveAgentOf(sessionId)
      const session = agent && agent.session
      if (!session) return false
      // 子会话不参与：命名是「人看的会话」的属性。
      const depth = Number(session.delegationDepth)
      if (Number.isFinite(depth) && depth > 0) return false
      // cwd 链：顶层的 cwd 优先（见 sessionCwd 注释），拿不到就跳过，不猜 process.cwd()。
      const cwd = sessionCwd(session)
      if (!cwd) return false
      const resolved = planTitleOf(path.join(cwd, PLAN_DIR, String(slug)), String(slug))
      const target = String(resolved.title || '').trim()
      if (!target) return false
      // R4/R5：现有标题已 pin 成用户源 → 不动；已等于目标 → 记幂等键后零调用。
      const titles = ctx.get('sessionTitle')
      let current: Loose | undefined
      try {
        current = titles && typeof titles.get === 'function' ? titles.get(session) : undefined
      } catch (_err) {
        current = undefined
      }
      const currentTitle = current && typeof current.title === 'string' ? current.title : ''
      const currentKind = current && current.source && typeof current.source.kind === 'string' ? current.source.kind : ''
      if (currentKind === 'user' && !planTitledSessions.has(sessionId)) {
        adoptedPlanTitles.add(key)
        writeDiag('title', { event: 'title-pinned', sessionId, slug, trigger, current: currentTitle })
        return false
      }
      if (currentTitle === target) {
        adoptedPlanTitles.add(key)
        return false
      }
      let renamed = false
      let via = ''
      if (titles && typeof titles.rename === 'function') {
        titles.rename(session, target)
        renamed = true
        via = 'sessionTitle'
      } else {
        // 降级：sessionController 只要 sessionId，覆盖 sessionTitle 缺席的部署。
        const controller = ctx.get('sessionController')
        const rename = controller && controller.session && controller.session.rename
        if (typeof rename === 'function') {
          const out = rename({ sessionId, title: target })
          if (out && typeof out.then === 'function') void out.catch(() => {})
          renamed = true
          via = 'sessionController'
        }
      }
      if (!renamed) {
        writeDiag('title', { event: 'title-unavailable', sessionId, slug, trigger, target })
        return false
      }
      adoptedPlanTitles.add(key)
      planTitledSessions.add(sessionId)
      writeDiag('title', {
        event: 'title-adopted',
        sessionId,
        slug,
        trigger,
        target,
        fromSpec: resolved.fromSpec,
        truncated: resolved.truncated,
        via,
      })
      return true
    } catch (err) {
      // R6：只记诊断，绝不 rethrow（绑定主流程优先）。
      try {
        writeDiag('title', { event: 'title-error', sessionId, slug, trigger, error: String(err && (err as Error).message || err) })
      } catch (_err) {}
      return false
    }
  }

  return { planHintOf, scanPlan, planDriftOf, planBrief, planLine, opsPlanBrief, maybeAdoptPlanTitle, invalidatePlan, noteCwd }
}

/**
 * 从指令文本里认计划目录名：只认 `.agents/plans/<slug>/` 形态，不把普通英文词当 slug。
 * 0.25.0 从 src/index.ts 模块级搬入（index.ts 仍 re-export 同名绑定，对外导出面不变）。
 */
export function planSlugFromText(text: unknown): string {
  const m = /\.agents[\\/]+plans[\\/]+([A-Za-z0-9._-]{2,80})(?![A-Za-z0-9._-])/.exec(String(text || ''))
  return m ? m[1] : ''
}
