/**
 * goal 域（0.26.0 Phase 14 从 src/index.ts 抽出）。
 *
 * 自建迷你目标域：`/progress-goal`、`progress_goal_report` 与续轮驱动器。**不走**官方
 * goals 域——避免 /goal 的 pre-step 身份校验被本插件注入污染（见 0.11.0 设计）。
 *
 * 抽法（与 diag / archive-routes / board / plan 同一形态）：原来这些是 `apply()` 闭包，
 * 直接读 `states` / `cfg` / `persist` / 观察者 / 归档 / plan 域。现在**外部量逐个作为参数
 * 传入** `createGoalDomain({ ... })`：
 *   - 纯函数与常量（emptyGoal / summarize / itemView / boardFail / GOAL_* / 重试退避表）
 *     直接 import 或模块内定义；
 *   - 依赖宿主的闭包（ensureState / persist / now / obsOf / captureArchive / scanPlan /
 *     maybeAdoptPlanTitle / planCheckedStats / workSetOf）全部由调用方注入，模块本身不持有
 *     任何宿主状态（`states` 等 Map 只是引用同一个实例）。
 *
 * 0.18.3 W0 的 G-INV 语义是硬线，本文件只搬代码、不重构：出口仍然只有
 * `retryGoalDrive`（可自愈，排定时器 + nextKickAt）与 `blockGoal`（不可自愈，显式 blocked）
 * 两条；事件路径永不写 `paused`。行为契约与迁移前逐字一致——同一份状态机、同一份退避表、
 * 同一份面板文案。
 *
 * 迁移期类型：板状态与 agent/message 形状用 `Loose`（与 src/host/board.ts 同源），
 * 0.26.0 收口时换真类型。
 */

import { emptyGoal, summarize, itemView, boardFail, resolveGoalMaxRounds, type Loose } from './board.js'
import { isObject, text, finiteNumber } from './util.js'
import { taskMatchesItem } from './plan-parse.js'
import { createGoalRoundText, GOAL_SNAPSHOT_REANCHOR_ROUNDS } from './goal-round.js'

// —— /progress-goal 迷你目标域常量（自建，不复用官方 goals 域；0.26.0 从 index.ts 搬入）——
export const GOAL_PHASES = new Set<string>(['idle', 'active', 'paused', 'blocked', 'complete'])
export const GOAL_SOURCE_KIND = 'plugin:progress-goal-goal' // producer-owned source kind（身份栅栏用）
// pauseGoal 的合法归因：控制面（HTTP /goal）与命令（/progress-goal pause）。
export const PAUSE_REASONS = new Set<string>(['control-plane', 'command'])
export const GOAL_BLOCK_STREAK = 3 // blocked 连续 N 轮同一条件才落 phase（对齐 tool-goal 默认）
/** 目标刚建好/会话重新挂载时补一次点火（毫秒）。 */
export const GOAL_KICK_DELAY_MS = 2500

/** 注入的宿主闭包量：全部由 src/index.ts 的 apply() 提供，本模块不自己取。 */
export interface GoalDeps {
  cfg: Loose
  ctx: Loose
  states: Map<string, Loose>
  /** ctx.get('agents')：活着的 agent 表（可能不存在）。 */
  agents: Loose | undefined
  agentOfSession: Map<string, Loose>
  ensureState: (sessionId: string) => Loose
  persist: (sessionId: string) => Promise<unknown> | unknown
  now: () => number
  obsOf: (sid: string) => Loose
  /** 助手轮次草案（观察者域里由辅助 LLM 写入，这里只读）。 */
  roundDraftOf: (sid: string) => string
  captureArchive: (sessionId: string, reason: string, extra?: Loose) => Loose | null
  scanPlan: (sessionId: string) => Loose | null
  maybeAdoptPlanTitle: (sessionId: string, slug: string, why: string) => unknown
  planCheckedStats: (sid: string) => Loose | null
  workSetOf: (items: Loose[]) => string
  sessionOfAgent: (agent: Loose) => string
  defaultGoalWatchdogMs: number
}

/** 对外面：index.ts 用同名解构，原调用点一字不改。 */
export interface GoalDomain {
  goalView: (sessionId: string) => Loose
  enforceGoalComplete: (state: Loose) => boolean
  saveGoal: (sessionId: string) => Promise<Loose>
  createGoal: (sessionId: string, objective: string) => Promise<Loose>
  editGoal: (sessionId: string, objective: string) => Promise<Loose>
  setGoalBudget: (sessionId: string, value: unknown) => Promise<Loose>
  pauseGoal: (sessionId: string, reason: string) => Promise<Loose>
  resumeGoal: (sessionId: string) => Promise<Loose>
  clearGoal: (sessionId: string) => Promise<Loose>
  applyGoalReport: (sessionId: string, report: Loose) => Promise<Loose>
  performWrapUp: (sessionId: string, agent: Loose, segmentSummary: string) => Promise<Loose>
  renderGoalViewText: (view: Loose) => string
  isGoalRoundMessage: (message: Loose | null | undefined) => boolean
  sameGoalSource: (message: Loose | null | undefined, attempt: Loose | null | undefined) => boolean
  retryGoalDrive: (sessionId: string, reason: string, delayMs?: number, opts?: { waitForIdle?: boolean }) => Loose | undefined
  blockGoal: (sessionId: string, reason: string) => Loose | undefined
  requestGoalDrive: (agent: Loose) => Promise<void> | undefined
  kickGoalDrive: (agent: Loose | undefined, delayMs?: number) => unknown
  controlGoal: (sessionId: string, action: string) => Promise<Loose>
  liveAgentOf: (sessionId: string) => Loose | undefined
  driveStateFor: (agent: Loose) => Loose
  driveStatePeekOf: (agent: Loose) => Loose | undefined
  goalPreemptMode: () => string
  goalDrivable: (sessionId: string) => boolean
  scheduleGoalWatchdog: () => void
  disposeGoalTimers: () => void
}

export function createGoalDomain(deps: GoalDeps): GoalDomain {
  const {
    cfg, ctx, states, agents, agentOfSession,
    ensureState, persist, now, obsOf, captureArchive, scanPlan,
    maybeAdoptPlanTitle, planCheckedStats, workSetOf, sessionOfAgent, roundDraftOf, defaultGoalWatchdogMs,
  } = deps

  function goalView(sessionId: string): Loose {
    const state = ensureState(sessionId)
    const g = state.goal
    const summary = summarize(state.items.slice().sort((a: Loose, b: Loose) => a.order - b.order).map(itemView))
    return {
      objective: g.objective,
      phase: g.phase,
      maxRounds: g.maxRounds,
      roundsStarted: g.roundsStarted,
      blockedStreak: g.blockedStreak,
      blockedReason: g.blockedReason,
      activation: g.activation,
      currentRound: g.currentRound,
      pausedReason: g.pausedReason || '',
      pausedAt: g.pausedAt || 0,
      // 0.18.1 R2：抢占诊断（被挡下的非用户消息），供 snapshot/面板排查「谁想暂停我」。
      preemptIgnored: Number.isSafeInteger(g.preemptIgnored) ? g.preemptIgnored : 0,
      lastIgnoredKind: typeof g.lastIgnoredKind === 'string' ? g.lastIgnoredKind : '',
      lastIgnoredAt: Number.isFinite(g.lastIgnoredAt) ? g.lastIgnoredAt : 0,
      // 0.18.3 W0：G-INV 出口诊断（面板诊断行 + 排障用；不进模型上下文）。
      stallReason: typeof g.stallReason === 'string' ? g.stallReason : '',
      nextKickAt: Number.isFinite(g.nextKickAt) ? g.nextKickAt : 0,
      retryCount: Number.isSafeInteger(g.retryCount) ? g.retryCount : 0,
      board: summary,
    }
  }

  function goalPhaseLabel(phase: string): string {
    return GOAL_PHASES.has(phase) ? phase : 'idle'
  }

  // 板是否全部完成（>0 项且全 done）——"检查"的真相源，避免猜消息身份。
  // 0.12.0 R5：plan.taskGate（默认 on）——仅当本会话已绑定计划时，还要求 tasks.md
  // 的未勾项为 0；不允许用「板全 done」掩盖 tasks 里的余项。未勾项若在板上是
  // blocked 且 note 非空（明确放弃）也放行。spec.md 不参与判定。
  // 0.18.0 R2：完成门的结构化判定（单一真相源，goalBoardComplete 只是它的布尔投影）。
  // 拒绝时 details 直接给可照抄的 blockers / unchecked（含 file:line）与 suggestions，
  // 调用方不必再自己扫一遍板与 tasks.md，也不会把「板没做完」和「tasks 有余项」混为一谈。
  function evaluateBoardGate(state: Loose): Loose {
    const gateOn = cfg.plan.taskGate !== false && Boolean(state.planSlug)
    // 板级终态：done；开了 task 门且有计划时，blocked + note 视为「明确放弃」也算终态
    // （否则「余项全部 blocked 且有理由 → 放行」这条路永远走不通：blocked 会让板不全 done）。
    const terminal = (item: Loose) => item.status === 'done' ||
      (gateOn && item.status === 'blocked' && String(item.note || '').trim() !== '')
    const blockers = state.items.filter((item: Loose) => !terminal(item)).map((item: Loose) => ({
      id: item.id,
      key: item.key || '',
      title: item.title,
      status: item.status,
      percent: Math.trunc(Number(item.percent) || 0),
      current: String(item.current || '').slice(0, 120),
      // 卡在哪、下一步怎么走——blocked 缺理由是最常见的假终态。
      hint: item.status === 'blocked'
        ? 'blocked 但 note 为空：补一句放弃理由，或改回 todo/doing 继续做'
        : '做完就标 done；明确放弃则标 blocked 并写 note',
    }))
    if (state.items.length === 0) {
      return {
        ok: false,
        code: 'GATE_BOARD',
        message: 'complete 被拒：进度板还是空的（先建可交付项再报完成）',
        details: { blockers: [], empty: true, suggestions: [] },
      }
    }
    if (blockers.length > 0) {
      const suggestions = blockers.slice(0, 5).map((blocker: Loose) => (blocker.status === 'blocked'
        ? { id: blocker.id, note: '（补一句为什么放弃；或把 status 改回 doing 继续做）' }
        : { id: blocker.id, status: 'done', percent: 100, note: '（填一句验证证据再提交）' }))
      return {
        ok: false,
        code: 'GATE_BOARD',
        message: `complete 被拒：进度板还有 ${blockers.length} 项未完成（明细见 details.blockers）`,
        details: { blockers, suggestions },
      }
    }
    if (!gateOn) return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    const plan = scanPlan(String(state.sessionId || ''))
    if (!plan || !plan.counts || plan.counts.total === 0) {
      return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    }
    const unchecked = []
    for (const phase of plan.phases) {
      for (const task of phase.tasks) {
        if (task.checked) continue
        // 板上 blocked + note 且与本条 task 对得上 → 明确放弃，不算未勾余项。
        const waived = state.items.some((item: Loose) => item.status === 'blocked' && String(item.note || '').trim() !== '' && taskMatchesItem(task, item))
        if (waived) continue
        unchecked.push({ key: task.key, text: task.text, file: plan.file || '', line: task.line })
      }
    }
    if (unchecked.length === 0) return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    const suggestions = unchecked.slice(0, 5).map((task) => ({
      title: task.text,
      status: 'blocked',
      note: `移到下一段：${task.file || 'tasks.md'}:${task.line}（明确放弃后本门放行）`,
    }))
    return {
      ok: false,
      code: 'GATE_PLAN',
      message: `complete 被拒：tasks.md 还有 ${unchecked.length} 项未勾（明细见 details.unchecked）`,
      details: { blockers: [], unchecked, suggestions },
    }
  }

  function goalBoardComplete(state: Loose): boolean {
    return evaluateBoardGate(state).ok
  }

  /**
   * 0.12.0 R2：目标完成不变量。goal=complete 之后板又被改出未完成项时，把目标回退
   * 到 active/disarmed（不再自动续轮，但要能让用户看到「目标被板重新打开」）。
   * 在唯一板持久化入口 persist() 里调用，覆盖 progress_update / HTTP / 侧边栏三面。
   */
  function enforceGoalComplete(state: Loose): boolean {
    if (!state || !isObject(state.goal)) return false
    const g = state.goal
    if (g.phase !== 'complete') return false
    if (goalBoardComplete(state)) return false
    g.phase = 'active'
    g.activation = 'disarmed'
    g.currentRound = 0
    g.reopenReason = `board-reopened-at-${Math.trunc(Number(state.revision) || 0)}`
    g.reopenedAt = now()
    return true
  }

  async function saveGoal(sessionId: string): Promise<Loose> {
    const state = ensureState(sessionId)
    state.updatedAt = now()
    await persist(sessionId)
    return state.goal
  }

  async function createGoal(sessionId: string, objective: string): Promise<Loose> {
    const state = ensureState(sessionId)
    const phase = state.goal.phase
    if (phase === 'active' || phase === 'paused' || phase === 'blocked') {
      // active 不是死路：重启/崩溃后目标还活着但驱动器没跑，正是最常见的「回不去」现场。
      // 同目标一律按「重新武装 + 点火」处理，而不是逼用户 clear 掉重来。
      const clean = text(objective, 600)
      if (clean && clean !== state.goal.objective) {
        const err: Loose = new Error(`目标当前为 ${goalPhaseLabel(phase)}；要换目标用 /progress-goal edit <新目标>，要继续用 /progress-goal resume。`)
        err.reason = 'goal-exists'
        throw err
      }
      return resumeGoal(sessionId)
    }
    const clean = text(objective, 600)
    if (!clean) throw new Error('目标内容不能为空')
    state.goal = {
      ...emptyGoal(),
      objective: clean,
      maxRounds: resolveGoalMaxRounds(cfg.goalMaxRounds),
      phase: 'active',
      activation: 'armed',
    }
    await saveGoal(sessionId)
    await kickGoalDrive(liveAgentOf(sessionId))
    // 0.19.0 R3：/progress-goal 开局也是命名触发点（幂等，重复开目标不会重复改名）。
    if (state.planSlug) void maybeAdoptPlanTitle(sessionId, state.planSlug, 'create-goal')
    return goalView(sessionId)
  }

  async function editGoal(sessionId: string, objective: string): Promise<Loose> {
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有可编辑的目标')
    const clean = text(objective, 600)
    if (!clean) throw new Error('目标内容不能为空')
    if (clean !== state.goal.objective) {
      // 换目标 = 目标切换：同一会话同一时间只有一个目标。新目标按当前总预算上限重算预算
      // （轮数从 0 起、新 goal id），不继承旧目标已用掉的轮数、阻塞或完成状态。
      state.goal = {
        ...emptyGoal(),
        objective: clean,
        maxRounds: resolveGoalMaxRounds(cfg.goalMaxRounds),
        phase: 'active',
        activation: 'armed',
      }
    } else if (state.goal.phase === 'complete') {
      state.goal.objective = clean
      state.goal.phase = 'active'
      state.goal.activation = 'armed'
      state.goal.roundsStarted = 0
      state.goal.blockedStreak = 0
      state.goal.blockedReason = null
    }
    await saveGoal(sessionId)
    await kickGoalDrive(liveAgentOf(sessionId))
    return goalView(sessionId)
  }

  async function setGoalBudget(sessionId: string, value: unknown): Promise<Loose> {
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有目标可设置预算')
    const n = finiteNumber(value)
    if (n === undefined || !Number.isSafeInteger(n) || n < 1) throw new Error('预算必须是 ≥1 的整数')
    state.goal.maxRounds = Math.min(n, resolveGoalMaxRounds(cfg.goalMaxRounds))
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  async function pauseGoal(sessionId: string, reason: string): Promise<Loose> {
    // 0.18.1 R2：暂停原因收口——只有控制面与命令两条真实入口；抢占走独立分支，不经过这里。
    if (!PAUSE_REASONS.has(reason)) {
      throw new Error(`pauseGoal: 非法暂停来源 ${JSON.stringify(reason)}（只允许 control-plane | command）`)
    }
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有可暂停的目标')
    if (state.goal.phase !== 'active') throw new Error(`只有 active 目标可暂停（当前 ${goalPhaseLabel(state.goal.phase)}）`)
    state.goal.phase = 'paused'
    state.goal.activation = 'disarmed'
    state.goal.currentRound = 0
    // F5：暂停必须留痕，否则事后无法区分是谁按的暂停。
    state.goal.pausedReason = text(reason, 200) || 'unspecified'
    state.goal.pausedAt = now()
    await saveGoal(sessionId)
    // 暂停时撤掉内存 attempt：否则恢复后同一轮会被栅栏判 stale 而平白丢一轮。
    try {
      const agent = liveAgentOf(sessionId)
      const ds = agent ? driveStateFor(agent) : undefined
      if (ds && agent) {
        const attempt = ds.attempt
        ds.attempt = undefined
        if (attempt && agent.inbox && typeof agent.inbox.remove === 'function') agent.inbox.remove(attempt.messageId)
      }
    } catch (_err) {}
    return goalView(sessionId)
  }

  async function resumeGoal(sessionId: string): Promise<Loose> {
    const state = ensureState(sessionId)
    const phase = state.goal.phase
    if (phase !== 'paused' && phase !== 'blocked' && phase !== 'active') {
      throw new Error(`只有 active/paused/blocked 目标可恢复（当前 ${goalPhaseLabel(phase)}）`)
    }
    if (state.goal.roundsStarted >= state.goal.maxRounds) {
      state.goal.roundsStarted = 0 // 预算已耗尽时恢复 = 新的一轮预算
    }
    state.goal.phase = 'active'
    state.goal.activation = 'armed'
    state.goal.blockedStreak = 0
    state.goal.blockedReason = null
    // 恢复即清痕：pausedReason 只描述「当前这次暂停」。
    state.goal.pausedReason = ''
    state.goal.pausedAt = 0
    await saveGoal(sessionId)
    // 恢复不只是改状态：顺手点火，否则「恢复成功」但没回合边沿仍然不动。
    // 等点火落地再返回 —— 浮窗点「继续」后刷新到的必须已经是「下一轮已排队」的状态。
    await kickGoalDrive(liveAgentOf(sessionId))
    return goalView(sessionId)
  }

  async function clearGoal(sessionId: string): Promise<Loose> {
    const state = ensureState(sessionId)
    state.goal = emptyGoal()
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  // 模型每轮末调用 progress_goal_report 报状态；助手草案只作建议、不自动调这里。
  async function applyGoalReport(sessionId: string, report: Loose): Promise<Loose> {
    const state = ensureState(sessionId)
    const g = state.goal
    if (g.phase !== 'active') {
      // F4 兜底：被插件副作用误判为抢占而 paused 时，本目标的轮末上报仍应被接受，
      // 否则「先 sync 板再 report」的稳定顺序会让收尾每次都失败。仅对 continue/wrapUp
      // 且未开始新一轮（currentRound===0）的收尾放行；complete/blocked 是状态决策，仍须 active。
      const stopping = report && (report.status === 'continue' || report.wrapUp === true)
      // 0.18.3 R16/R17：被显式 block（含 preempt:user）打断的那一轮，收尾上报同样放行——
      // 否则「先 sync 板再 report」的稳定顺序会让插话打断的那一轮每次都抛错。
      if (!((g.phase === 'paused' || g.phase === 'blocked') && stopping && Number(g.currentRound) === 0)) {
        // F5：把暂停/阻塞原因一并报出——否则模型只会看到 phase，无从判断是否被误伤。
        const why = g.phase === 'paused' && g.pausedReason
          ? `（暂停原因：${g.pausedReason}）`
          : (g.phase === 'blocked' && g.blockedReason ? `（阻塞原因：${g.blockedReason}）` : '')
        throw new Error(`目标当前为 ${goalPhaseLabel(g.phase)}${why}，只有 active 目标可上报`)
      }
    }
    if (!isObject(report)) throw new Error('上报必须是对象')
    const status = String(report.status || '')
    if (!['continue', 'complete', 'blocked'].includes(status)) throw new Error('status 必须是 continue/complete/blocked')

    if (status === 'complete') {
      const evidence = Array.isArray(report.evidence) ? report.evidence.filter((e) => typeof e === 'string' && e.trim()) : []
      if (evidence.length === 0) throw new Error('complete 必须提供至少一条证据 evidence')
      const gate = evaluateBoardGate(state)
      if (!gate.ok) {
        // 0.18.0 R2：拒绝理由结构化——GATE_BOARD.details.blockers / GATE_PLAN.details.unchecked
        // （含 file:line）+ 可照抄的 suggestions，模型下一步知道该改哪一项。
        throw boardFail(gate.code || 'GATE_BOARD', gate.message, gate.details, state)
      }
      g.phase = 'complete'
      g.activation = 'disarmed'
      g.currentRound = 0
      g.blockedStreak = 0
      g.blockedReason = null
      await saveGoal(sessionId)
      return goalView(sessionId)
    }

    if (status === 'blocked') {
      const reason = text(report.blocker, 400) || '未提供阻塞原因'
      if (g.blockedReason === reason) g.blockedStreak += 1
      else { g.blockedReason = reason; g.blockedStreak = 1 }
      if (g.blockedStreak >= GOAL_BLOCK_STREAK) {
        g.phase = 'blocked'
        g.activation = 'disarmed'
        g.currentRound = 0
      }
      await saveGoal(sessionId)
      return goalView(sessionId)
    }

    // continue：确认有实质进展，清 blocked 累积，轮次计数不在这里（由驱动器派发时计）
    g.blockedStreak = 0
    g.blockedReason = null
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  /**
   * 0.12.0 R4：收段动作。顺序固定：
   *   ① 落一版 reason='segment' 的归档（handoff 带 segmentSummary + segment 段序）；
   *   ② wrapUpCompact=on/auto 时调宿主 compaction.compactNow —— CCI 挂载时由它装配 digest，
   *      未挂载/未暴露只记 'unavailable'，绝不阻塞（收段成功与否不取决于记忆整理）。
   */
  async function performWrapUp(sessionId: string, agent: Loose, segmentSummary: string): Promise<Loose> {
    const o = obsOf(sessionId)
    //  收段即本轮的检查点已兑现——同一轮不再重复催总结。
    const goal = (states.get(sessionId) || {}).goal
    if (goal) {
      o.checkpointRound = Math.trunc(Number(goal.currentRound) || 0)
      o.checkpointLevel = 0
      o.budgetLatch = 0
    }
    const summary = text(segmentSummary, 800) || ''
    let archive = null
    try {
      archive = captureArchive(sessionId, 'segment', { segmentSummary: summary, ops: Number(o.turnCalls) || 0 })
    } catch (_err) {}
    let compaction = 'off'
    const compactMode = String(cfg.wrapUpCompact || 'off')
    const wantCompact = compactMode === 'on' || (compactMode === 'auto' && goal && goal.phase === 'active' && goal.activation === 'armed')
    if (wantCompact) {
      compaction = 'unavailable'
      try {
        const svc = ctx.get('compaction')
        if (svc && typeof svc.compactNow === 'function') {
          const signal = typeof AbortController === 'function' ? new AbortController().signal : undefined
          await svc.compactNow(agent, signal)
          compaction = 'ok'
        }
      } catch (err) {
        compaction = `error: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    return { archiveSeq: archive ? Math.trunc(Number(archive.seq) || 0) : 0, compaction, segmentSummary: summary }
  }

  function renderGoalViewText(view: Loose): string {
    const parts = [
      `Objective: ${JSON.stringify(view.objective)}`,
      `Status: ${goalPhaseLabel(view.phase)}`,
      `Rounds: ${view.roundsStarted}/${view.maxRounds}`,
      `Activation: ${view.activation}`,
      `Board: ${view.board.done}/${view.board.total} done · ${view.board.percent}%`,
    ]
    if (view.blockedReason) parts.push(`Blocker: ${view.blockedReason} (streak ${view.blockedStreak}/${GOAL_BLOCK_STREAK})`)
    // F5：paused 必须能回答「谁暂停的」，否则只剩猜。
    if (view.phase === 'paused' && view.pausedReason) parts.push(`Paused by: ${view.pausedReason}`)
    return parts.join('\n')
  }

  // —— 续轮驱动器（重试）：idle → followup 带自有 source 的 <progress_goal_round> ——
  // 每 agent 一个 attempt 状态：queued/claimed/cancelled + 串行 FIFO；官方 driver 的轻量版。
  const goalDrives = new WeakMap() // agent -> {attempt, requested, run, stopping}

  /** 只读窥视：**不创建** drive state（agent/disposed 收尾标 stopping 用）。 */
  function driveStatePeekOf(agent: Loose): Loose | undefined {
    return goalDrives.get(agent)
  }

  function driveStateFor(agent: Loose): Loose {
    let s = goalDrives.get(agent)
    if (!s) {
      // agent 必须存在 live state 上：driveGoal(state) 从这里取 agent（对齐官方 DriverState）。
      s = { agent, attempt: undefined, requested: false, run: undefined, stopping: false }
      goalDrives.set(agent, s)
    }
    return s
  }

  function sameGoalSource(message: Loose | null | undefined, attempt: Loose | null | undefined): boolean {
    if (!attempt || !message || !message.source) return false
    const src = message.source
    return src.kind === GOAL_SOURCE_KIND && src.goalId === attempt.goalId && src.revision === attempt.revision && src.round === attempt.round
  }

  function isGoalRoundMessage(message: Loose | null | undefined): boolean {
    return Boolean(message && message.source && message.source.kind === GOAL_SOURCE_KIND && message.source.round > 0)
  }

  // 0.26.0：轮内容渲染（板焦点快照 + followup content）搬进 src/host/goal-round.ts。
  //   外部量只有 states / cfg / obsOf 与助手轮次草案，逐个注入；
  //   解构出同名绑定，本文件原有调用点一字不改。
  const { renderGoalRoundContent, renderGoalFocusSnapshot } = createGoalRoundText({
    states,
    cfg,
    obsOf,
    roundDraftOf,
  })

  async function driveGoal(state: Loose): Promise<void> {
    const { agent } = state
    const sessionId = String(agent.session?.id ?? agent.id)
    const current = ensureState(sessionId)
    const g = current.goal
    // 让路：官方目标 active 时不排队。0.18.3 R20：不再裸 return——有界退避，耗尽转显式 blocked。
    try {
      const official = ctx.get('goals')?.get?.(agent)
      if (official && official.phase === 'active' && official.activation === 'armed') {
        retryGoalDrive(sessionId, 'official-goal')
        return
      }
    } catch (_err) {}
    // 非本域驱动（idle/paused/blocked/未武装）：不是「不派发」的出口，无需退避也不该改状态。
    if (g.phase !== 'active' || g.activation !== 'armed') return
    if (g.roundsStarted >= g.maxRounds) {
      g.phase = 'blocked'
      g.activation = 'disarmed'
      g.blockedReason = `达到预算上限 ${g.maxRounds} 轮（roundsStarted=${g.roundsStarted}）`
      g.blockedStreak = 1
      g.currentRound = 0
      g.nextKickAt = 0
      g.retryCount = 0
      g.stallReason = ''
      await saveGoal(sessionId)
      return
    }
    // 已有一轮还在 inbox 里排队：要么是本进程刚排的（等它跑，别连排两轮），
    // 要么是上一次进程留下的孤儿（宿主 resume 时不会唤醒 durable inbox，
    // 它既不会被执行、又会挡住新轮 → 清掉它，按当前进度重排一轮）。
    try {
      const inbox = agent.inbox
      const lists = inbox ? [inbox.nextTurn, inbox.nextStep] : []
      const pending = []
      for (const list of lists) {
        if (!Array.isArray(list)) continue
        for (const m of list) if (isGoalRoundMessage(m)) pending.push(m)
      }
      if (pending.length > 0) {
        const attempt = state.attempt
        const ours = Boolean(attempt && pending.some((m) => m.id === attempt.messageId))
        const age = ours ? now() - Number(attempt && attempt.at) : Number.POSITIVE_INFINITY
        // 0.18.3 R20：自己的轮 <5min 视为正常在跑 → 退避重查（等它自己的 idle 边沿），不连排。
        if (ours && Number.isFinite(age) && age >= 0 && age < GOAL_ATTEMPT_STALE_MS) {
          retryGoalDrive(sessionId, 'pending-ours')
          return
        }
        // 孤儿轮次：它不会被唤醒，留着就是死锁 → 清掉后**继续往下派发**（绕路）。
        if (typeof inbox.remove !== 'function') {
          blockGoal(sessionId, 'no-remove')
          return
        }
        let cleared = true
        for (const m of pending) {
          if (!inbox.remove(m.id)) { cleared = false; break }
        }
        if (!cleared) {
          blockGoal(sessionId, 'no-remove')
          return
        }
      }
    } catch (_err) {}
    // 正常派发路径：清掉退避/停滞痕（watchdog 与面板靠它们判断「有没有可达路径」）。
    clearGoalRetry(sessionId)
    g.stallReason = ''
    g.nextKickAt = 0
    g.retryCount = 0
    const round = g.roundsStarted + 1
    const revision = current.revision
    //  记下本轮起点（板完成数 / 计划勾选快照），检查点只认「本轮新增完成」。
    const checkpointObs = obsOf(sessionId)
    checkpointObs.goalRoundStart = {
      round,
      started: false,
      done: current.items.filter((item: Loose) => item.status === 'done').length,
      plan: planCheckedStats(sessionId),
      // 工作集指纹：检查点的历史有用度门靠它判「这 30 步是不是还在啃同一批料」。
      workSet: workSetOf(current.items),
    }
    checkpointObs.checkpointRound = 0
    checkpointObs.checkpointLevel = 0
    checkpointObs.budgetLatch = 0
    checkpointObs.checkpointText = ''
    const snapText = renderGoalFocusSnapshot(current, round).join('\n')
    const track = checkpointObs.goalRoundSnap as { goalId: string; text: string; fullRound: number } | undefined
    const reuse = Boolean(track && track.goalId === g.id && track.text === snapText
      && round - track.fullRound < GOAL_SNAPSHOT_REANCHOR_ROUNDS)
    const content = renderGoalRoundContent(sessionId, round, goalView(sessionId),
      reuse && track ? { fullRound: track.fullRound } : undefined)
    if (!reuse) checkpointObs.goalRoundSnap = { goalId: g.id, text: snapText, fullRound: round }
    const message = {
      id: `pg-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'user',
      content,
      source: { kind: GOAL_SOURCE_KIND, goalId: g.id, revision, round },
    }
    // 声称本轮：写 currentRound + roundsStarted，避免重复派发
    g.currentRound = round
    g.roundsStarted = round
    await saveGoal(sessionId)
    state.attempt = { goalId: g.id, revision, round, messageId: message.id, phase: 'queued', stale: false, at: now() }
    try {
      if (typeof agent.followup !== 'function') throw new Error('agent.followup unavailable')
      agent.followup(message)
    } catch (err) {
      state.attempt = undefined
      g.phase = 'blocked'
      g.activation = 'disarmed'
      g.blockedReason = `续轮派发失败：${err instanceof Error ? err.message : String(err)}`
      g.currentRound = 0
      g.nextKickAt = 0
      g.retryCount = 0
      g.stallReason = ''
      await saveGoal(sessionId)
    }
  }

  function requestGoalDrive(agent: Loose): Promise<void> | undefined {
    const state = driveStateFor(agent)
    if (state.stopping) return state.run
    state.requested = true
    if (state.run !== undefined) return state.run
    let run
    try {
      run = (async () => {
        while (state.requested && !state.stopping) {
          state.requested = false
          try {
            await driveGoal(state)
          } catch (err) {
            // 单轮失败不阻断后续，但必须留痕：静默吞掉会让「设了目标却不续轮」无从排查。
            try {
              ctx.logger?.warn?.(`progress-union: goal round drive failed: ${err instanceof Error ? err.stack || err.message : String(err)}`)
            } catch (_logErr) {}
          }
        }
      })()
    } catch (_err) {
      state.run = undefined
      return undefined
    }
    state.run = run
    const retire = () => {
      state.run = undefined
      if (state.requested && !state.stopping) requestGoalDrive(agent)
    }
    run.then(retire, retire)
    return run
  }

  // —— 点火（重启自愈）：驱动器只挂在 running→idle 边沿上，而宿主重启后 agent
  //    由构造器以 idle 起家、不再产生该边沿；崩溃时已排队的一轮又只在内存 attempt
  //    里有效。于是「目标 active+armed」和「驱动器在跑」之间没有任何桥。
  //    这里给会话重新挂载/目标刚建好的场景补一次派发，桥接起来。
  // 0.18.3 R18/R22：退避表、「在途轮次」判据（>5min 视为内存残影）、让路态重查间隔。
  const GOAL_KICK_RETRY_MS = [5000, 15000, 60000]
  const GOAL_ATTEMPT_STALE_MS = 5 * 60 * 1000
  const GOAL_EDGE_WAIT_MS = 15000
  const goalKickTimers = new Map() // agent -> timer（同 agent 只留一个，避免连排两轮）
  const goalRetryTimers = new Map() // sessionId -> 已排定的点火定时器（G-INV 第 2 条的唯一凭据）

  function goalDrivable(sessionId: string): boolean {
    const goal = states.get(sessionId)?.goal
    return Boolean(goal && goal.phase === 'active' && goal.activation === 'armed')
  }

  function clearGoalRetry(sessionId: string): void {
    const timer = goalRetryTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      goalRetryTimers.delete(sessionId)
    }
  }

  function resetGoalStall(g: Loose): void {
    if (!g) return
    g.stallReason = ''
    g.nextKickAt = 0
    g.retryCount = 0
  }

  /**
   * 0.18.3 R22 出口一：可自愈的「先不派发」。
   * 排定时器 + 写 nextKickAt（G-INV 第 2 条），按退避表推进；耗尽升级 blockGoal。
   * opts.waitForIdle = 让路态：固定间隔重查，不因「回合还在跑」而升级 block。
   */
  function retryGoalDrive(sessionId: string, reason: string, delayMs?: number, opts: { waitForIdle?: boolean } = {}): Loose | undefined {
    const sid = String(sessionId || '')
    if (!sid) return undefined
    const g = ensureState(sid).goal
    if (!g || g.phase !== 'active' || g.activation !== 'armed') return undefined
    const waitForIdle = opts.waitForIdle === true
    const used = Number.isSafeInteger(g.retryCount) && g.retryCount > 0 ? g.retryCount : 0
    let delay: number | undefined
    if (typeof delayMs === 'number' && Number.isFinite(delayMs) && delayMs > 0) delay = Math.trunc(delayMs)
    else if (waitForIdle) delay = GOAL_EDGE_WAIT_MS
    else delay = GOAL_KICK_RETRY_MS[used]
    if (delay === undefined) {
      // 退避耗尽：不再无限让路。在途轮次仍满足 G-INV 第 1 条，只记原因不 block。
      if (Number(g.currentRound) > 0) {
        g.stallReason = text(reason, 200) || 'unspecified'
        return undefined
      }
      return blockGoal(sid, reason)
    }
    clearGoalRetry(sid)
    g.stallReason = text(reason, 200) || 'unspecified'
    g.retryCount = used + 1
    g.nextKickAt = now() + delay
    void saveGoal(sid)
    const fire = () => {
      goalRetryTimers.delete(sid)
      const live = states.get(sid)?.goal
      if (!live || live.phase !== 'active' || live.activation !== 'armed') return
      live.nextKickAt = 0
      const agent = liveAgentOf(sid)
      // 在途 attempt（<5min）已满足 G-INV 第 1 条：等它自己的 idle 边沿，不再排。
      const ds = agent ? driveStateFor(agent) : undefined
      const attempt = ds && ds.attempt
      const fresh = Boolean(attempt) && now() - Number(attempt.at || 0) < GOAL_ATTEMPT_STALE_MS
      if (fresh) return
      if (!agent || (agent.status && agent.status !== 'idle')) {
        // 回合非空载、idle 边沿还没来：让路态继续等；退避态按表推进（耗尽即 block）。
        retryGoalDrive(sid, reason, 0, waitForIdle ? { waitForIdle: true } : {})
        return
      }
      // 轮次残影（有 currentRound 无 attempt）先清掉，否则下一轮会被栅栏判 stale 白烧预算。
      if (Number(live.currentRound) > 0) {
        live.currentRound = 0
        void saveGoal(sid)
      }
      void requestGoalDrive(agent)
    }
    const timer = setTimeout(fire, delay)
    if (typeof timer?.unref === 'function') timer.unref()
    goalRetryTimers.set(sid, timer)
    return undefined
  }

  /**
   * 0.18.3 R22 出口二：不可自愈的「不派发」。
   * 显式 blocked + 原因（面板可见、一键继续），绝不留「状态说在跑、驱动器没在跑」的半死。
   */
  function blockGoal(sessionId: string, reason: string): Loose | undefined {
    const sid = String(sessionId || '')
    if (!sid) return undefined
    const state = ensureState(sid)
    const g = state.goal
    if (!g || g.phase !== 'active' || g.activation !== 'armed') return g
    clearGoalRetry(sid)
    g.phase = 'blocked'
    g.activation = 'disarmed'
    g.blockedReason = text(reason, 200) || 'unspecified'
    g.blockedStreak = (Number.isSafeInteger(g.blockedStreak) ? g.blockedStreak : 0) + 1
    g.currentRound = 0
    resetGoalStall(g)
    void saveGoal(sid)
    return g
  }

  // 0.18.3 R17：用户插话语义。旧值 'pause' 运行期按 'block' 处理并只记一次诊断
  // （不改用户配置文件、不报错）；非法值一律回落 yield。
  let preemptMigratedNoticed = false
  function goalPreemptMode(): string {
    const raw = String(cfg.goalPreempt || 'yield')
    if (raw === 'pause') {
      if (!preemptMigratedNoticed) {
        preemptMigratedNoticed = true
        try { ctx.logger?.warn?.('progress-union: goalPreempt 旧值 "pause" 已按 "block" 处理（请改成 yield 或 block）') } catch (_err) {}
      }
      return 'block'
    }
    return raw === 'block' ? 'block' : 'yield'
  }

  function kickGoalDrive(agent: Loose | undefined, delayMs = 0): unknown {
    if (!agent || !agent.id) return undefined
    const pending = goalKickTimers.get(agent)
    if (pending) clearTimeout(pending)
    const fire = () => {
      goalKickTimers.delete(agent)
      try {
        if (!cfg.goalResumeOnLoad) return undefined
        const sid = String(agent.session?.id ?? agent.id)
        if (!goalDrivable(sid)) return undefined
        // 0.18.3 R18：回合正在跑不再「一次性放弃」。边沿可能被错过，必须退避重排；
        // 连续 4 次仍等不到空闲回合 → blockGoal('no-edge')（可见且可继续）。
        if (agent.status && agent.status !== 'idle') {
          return retryGoalDrive(sid, 'no-edge')
        }
        const liveAgent = ctx.get('agents')?.get?.(agent.id)
        if (liveAgent && liveAgent !== agent) return requestGoalDrive(liveAgent)
        return requestGoalDrive(agent)
      } catch (_err) {
        return undefined
      }
    }
    if (delayMs > 0) {
      // 多个会话同时挂载时错开点火，别在启动瞬间同时开十几个回合。
      const queueDelay = delayMs + Math.min(goalKickTimers.size, 20) * 400
      const timer = setTimeout(fire, queueDelay)
      if (typeof timer?.unref === 'function') timer.unref()
      goalKickTimers.set(agent, timer)
      return undefined
    }
    return fire()
  }

  // 会话 → 活着的 agent。agentOfSession 只在 hook 时装一次；插件热装/重启后可能缺项，
  // 所以兜底扫一遍 agents.list()，找不到就返回 undefined（不硬猜）。
  function liveAgentOf(sessionId: string): Loose | undefined {
    if (!sessionId) return undefined
    try {
      const known = agentOfSession.get(sessionId)
      if (known && (!known.session || String(known.session.id ?? known.id) === sessionId)) {
        const live = agents?.list?.() ?? []
        if (live.length === 0 || live.includes(known)) return known
      }
      for (const agent of agents?.list?.() ?? []) {
        if (sessionOfAgent(agent) === sessionId) {
          agentOfSession.set(sessionId, agent)
          return agent
        }
      }
    } catch (_err) {}
    return undefined
  }

  // —— 浮窗/面板的暂停·继续（HTTP 控制面）——
  // pause：落 paused 并撤回本轮（排队中的续轮一起撤掉，不让它暂停后偷偷再跑一轮）；
  //        回合正在跑时中断它——「暂停」就该立刻停手，而不是等这一轮自己跑完。
  // resume：重新武装 + 立刻点火（不等用户再发一条消息来制造 idle 边沿）。
  async function controlGoal(sessionId: string, action: string): Promise<Loose> {
    if (action === 'status') return goalView(sessionId)
    if (action === 'pause') {
      const view = await pauseGoal(sessionId, 'control-plane')
      const agent = liveAgentOf(sessionId)
      if (agent) {
        try {
          const ds = driveStateFor(agent)
          const attempt = ds.attempt
          ds.attempt = undefined
          if (attempt && agent.inbox && typeof agent.inbox.remove === 'function') {
            agent.inbox.remove(attempt.messageId)
          }
        } catch (_err) {}
        try {
          if (agent.status === 'running' && typeof agent.cancel === 'function') {
            agent.cancel({ kind: 'user' }, { keepInbox: true })
          }
        } catch (_err) {}
      }
      return view
    }
    if (action === 'resume') return resumeGoal(sessionId)
    throw new Error(`未知的目标控制动作：${action}`)
  }

  // ==========================================================================
  // 0.18.3 R19：goalWatchdog —— G-INV 兜底。
  //   每周期两件事：① 补点火（running→idle 边沿可能早丢了）；② 巡检不变式：
  //   连续两周期既无在途轮次、又无排定定时器、又补不上火 → 显式 blocked('stall:watchdog')。
  //   这样即使将来再写出裸 return，最坏也是两个周期后变成**可见的 blocked**。
  // ==========================================================================
  const goalStallStreak = new Map<string, number>() // sessionId -> 连续不满足 G-INV 的周期数
  let goalWatchdogTimer: ReturnType<typeof setTimeout> | undefined
  function goalWatchdogInterval(): number {
    const raw = Number(cfg.goalWatchdogMs)
    if (!Number.isFinite(raw)) return defaultGoalWatchdogMs
    return Math.max(0, Math.trunc(raw))
  }
  function goalWatchdogTick(): void {
    const at = now()
    for (const [sid, state] of states) {
      const g = state && state.goal
      if (!g || g.phase !== 'active' || g.activation !== 'armed') {
        goalStallStreak.delete(sid)
        continue
      }
      // G-INV 第 1 条：有在途轮次（attempt）。
      if (Number(g.currentRound) > 0) {
        goalStallStreak.delete(sid)
        continue
      }
      // G-INV 第 2 条：已排定点火定时器（retryGoalDrive 写的 nextKickAt）。
      if (Number(g.nextKickAt) > at) {
        goalStallStreak.delete(sid)
        continue
      }
      const agent = liveAgentOf(sid)
      if (agent && (!agent.status || agent.status === 'idle')) {
        // ① 补点火：驱动器只挂在 idle 边沿上，边沿丢了就在这里再挂一次。
        goalStallStreak.delete(sid)
        g.stallReason = 'watchdog-kick'
        void requestGoalDrive(agent)
        continue
      }
      // ② G-INV 巡检：连续两个周期都补不上火 → 不再假装在跑，显式停下等人。
      const streak = (goalStallStreak.get(sid) || 0) + 1
      if (streak >= 2) {
        goalStallStreak.delete(sid)
        blockGoal(sid, 'stall:watchdog')
      } else {
        goalStallStreak.set(sid, streak)
      }
    }
  }
  function scheduleGoalWatchdog(): void {
    const interval = goalWatchdogInterval()
    if (interval <= 0) {
      goalWatchdogTimer = undefined
      return
    }
    goalWatchdogTimer = setTimeout(() => {
      try { goalWatchdogTick() } catch (_err) {}
      scheduleGoalWatchdog()
    }, interval)
    if (typeof goalWatchdogTimer?.unref === 'function') goalWatchdogTimer.unref()
  }
  scheduleGoalWatchdog()

  // —— 卸载兜底：清掉本域全部定时器（原 index.ts dispose effect 里的五行）——
  function disposeGoalTimers(): void {
    if (goalWatchdogTimer) clearTimeout(goalWatchdogTimer)
    goalWatchdogTimer = undefined
    goalStallStreak.clear()
    for (const timer of goalRetryTimers.values()) clearTimeout(timer)
    goalRetryTimers.clear()
    for (const timer of goalKickTimers.values()) clearTimeout(timer)
    goalKickTimers.clear()
  }

  return {
    goalView,
    enforceGoalComplete,
    saveGoal,
    createGoal,
    editGoal,
    setGoalBudget,
    pauseGoal,
    resumeGoal,
    clearGoal,
    applyGoalReport,
    performWrapUp,
    renderGoalViewText,
    isGoalRoundMessage,
    sameGoalSource,
    retryGoalDrive,
    blockGoal,
    requestGoalDrive,
    kickGoalDrive,
    controlGoal,
    liveAgentOf,
    driveStateFor,
    driveStatePeekOf,
    goalPreemptMode,
    goalDrivable,
    scheduleGoalWatchdog,
    disposeGoalTimers,
  }
}
