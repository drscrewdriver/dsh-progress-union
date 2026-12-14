/**
 * 注入面：板三块 + 结构性变更提醒（0.26.0 Phase 14 从 src/index.ts 的 B / B2b 段抽出）。
 *
 * pendingContext（用户改动 diff）、kickoffContext（空板/接续板/漂移/收尾核对的
 * 每请求重建文案）、projectPlanBoard（plan.boardProject='auto' 的确定性投影）、
 * maybeNotifyMajorChange（add/remove/order → 输入队列，三态返回 sent|merged|none）
 * 与它们的渲染器。文案、触发条件、去抖窗口、幂等键全部原样搬运。
 */

import { MAX_CHANGES, MAX_TITLE, describeChange, type Loose } from './board.js'
import { KICKOFF_COOLDOWN_MS } from './runtime-pure.js'
import { MAJOR_CHANGE_TAG } from './ops-llm.js'
import { isObject, finiteNumber } from './util.js'

/** 外部量：apply() 闭包里既有的绑定。 */
export interface KickoffDeps {
  /** 生效配置。 */
  cfg: Loose
  /** sessionId → 板状态。 */
  states: Map<string, any>
  /** 单调取时。 */
  now: () => number
  /** 建态入口（冷启动回灌必须在这里也发生）。 */
  ensureState: (sessionId: string) => Loose
  isEnabled: (sessionId: string) => boolean
  /** 观察者条目。 */
  obsOf: (sid: string) => Loose
  /** 观察块清单渲染。 */
  renderChecklist: (state: Loose, maxItems: number, windowed?: boolean) => string[]
  /** plan 域投影。 */
  scanPlan: (sessionId: string) => Loose | null
  planHintOf: (sessionId: string) => Loose | null
  planDriftOf: (sessionId: string) => Loose | null
  /** 板写入口（plan 预建）。 */
  applyChanges: (input: any) => Promise<Loose>
  /** 活 agent（结构性提醒投递）。 */
  liveAgentOf: (sessionId: string) => Loose | undefined
  /** 宿主 ctx（logger）。 */
  ctx: Loose
  /** 会话级去抖时刻表（index.ts 持有）。 */
  lastKickoffAt: Map<string, number>
  /** 已催办过接续板的会话。 */
  restoredNudged: Set<string>
}

/** 对外面：index.ts 解构出同名绑定。 */
export interface Kickoff {
  pendingContext: (sessionId: string) => string
  kickoffContext: (sessionId: string) => string
  maybeNotifyMajorChange: (sid: string, records: Loose[], rev: number) => string
}

export function createKickoff(deps: KickoffDeps): Kickoff {
  const {
    cfg, states, now, ensureState, isEnabled, obsOf, renderChecklist, scanPlan,
    planHintOf, planDriftOf, applyChanges, liveAgentOf, ctx, lastKickoffAt,
    restoredNudged,
  } = deps

// ==========================================================================
// B. 注入面（board 三块照板 + 鲸程文件上报协议收敛）
// ==========================================================================

function pendingContext(sessionId: any) {
  if (!isEnabled(sessionId)) return ''
  const state = states.get(sessionId)
  if (!state || state.userRevision <= state.agentSeenRevision) return ''
  const changes = state.userChanges.filter((change: any) => change.revision > state.agentSeenRevision).slice(-20)
  if (changes.length === 0) return ''
  const lines = changes.map(describeChange)
  return `<progress-board-user-edits revision="${state.userRevision}">
用户在进度板上做了以下改动。只依据这些改动调整方向，不要重读整份计划；用户改动优先于你原来的计划。
${lines.join('\n')}
处理完后调用 progress_update，传 ackUserRevision=${state.userRevision}。如果这些改动不要求修改任务，也可以传 changes=[] 仅确认收到。
</progress-board-user-edits>`
}

/**
 * 0.12.0 R5：plan.boardProject='auto' 时按未勾 task 直接建板（确定性投影）。
 * 只在「命中计划 + 板为空」时动手；建完仍由 progress_update 增量维护。
 * 返回 { created, total, truncated } 或 null。
 */
function projectPlanBoard(sessionId: any, plan: any) {
  const state = states.get(sessionId)
  if (!state || state.items.length > 0 || !plan) return null
  const pending = []
  for (const phase of plan.phases || []) {
    for (const task of phase.tasks || []) if (!task.checked) pending.push(task)
  }
  if (!pending.length) return null
  const picked = pending.slice(0, MAX_CHANGES)
  const changes = picked.map((task, index) => ({
    title: `${task.id || task.key} ${task.text}`.trim().slice(0, MAX_TITLE),
    status: index === 0 ? 'doing' : 'todo',
    current: index === 0 ? '按 tasks.md 逐条展开，正在做第一项' : '',
  }))
  // applyChanges 在第一个 await 之前就把 states 写好了，所以这里不 await 也能保证
  // 本次请求的 kickoff 文案与下一次看板一致；失败静默（下回合还有机会）。
  void applyChanges({ sessionId, changes, origin: 'plan' }).catch(() => {})
  return { created: changes.length, total: pending.length, truncated: pending.length > changes.length }
}

function kickoffContext(sessionId: any) {
  // 走 ensureState 而不是 states.get：模型请求可能早于面板轮询，冷启动回灌必须在这里也能发生，
  // 否则重启后第一轮模型看到的是「板为空」——正是 0.6.2 要修的那个假象。
  const state = ensureState(sessionId)
  if (state.enabled !== true) return ''
  const o = obsOf(sessionId)
  // 0.12.0 R3：超长回合的一次性 goal 建议（计数触发，注入后清掉，不重复）。
  if (o.goalSuggest) {
    const suggest = o.goalSuggest
    o.goalSuggest = null
    return `<progress-board-kickoff>
⚠ 本回合已 ${suggest.steps} 步（≥${cfg.goalAutoSteps} 步阈值，一步 = 一次模型步），板上有 ${suggest.items} 项在推。建议用 /progress-goal <objective> 改成目标驱动续轮：先把当前段收口（已推进项标 done + 证据，无关项标 blocked），再开下一轮。若任务本来就快结束，忽略本条即可。
</progress-board-kickoff>`
  }
  // v0.6.2：接续板优先于「当前为空」——冷启动回灌过的板必须先对账，绝不从 0 重建。
  const restored = state && isObject(state.restoredFrom) ? state.restoredFrom : null
  if (restored && state.items.length > 0 && !restoredNudged.has(sessionId)) {
    restoredNudged.add(sessionId)
    const at = new Date(Number(restored.at) || now())
    const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0')
    return `<progress-board-kickoff>
进度板已从上一版会话归档接续（归档 v${restored.seq} · rev ${restored.revision} · ${hhmm}，共 ${state.items.length} 项），版本号从 rev ${restored.revision} 继续，**不要从 0 重建计划**。本回合第一个工具调用仍是 progress_update：先按板上现状对账（完成的标 done、在做的改 current、已作废的移除），再动手；不是新任务就传 changes=[] 确认。
</progress-board-kickoff>`
  }
  if (!state || state.items.length === 0) {
    // 0.12.0 R1/R5：空板的三路文案——命中计划就要求「读 tasks.md 逐条搬家」，
    // 歧义就给候选并要求显式绑定，都没有才退回旧的「2–5 条扁平任务」。
    const plan = scanPlan(sessionId)
    const hint = planHintOf(sessionId)
    if (plan && plan.counts.pending > 0 && cfg.plan.boardProject !== 'off') {
      const drifted = cfg.plan.boardProject !== 'off'
      if (drifted && cfg.plan.boardProject === 'auto') {
        const projected = projectPlanBoard(sessionId, plan)
        if (projected) {
          return `<progress-board-kickoff>
进度板为空，已按 .agents/plans/${plan.slug}/tasks.md 的未勾 task 预建 ${projected.created} 项（共 ${projected.total} 项未完${projected.truncated ? `，超出单次上限只建前 ${projected.created} 项` : ''}，标题保留 task 编号，首项 doing）。先读一次板面快照确认，再增量维护；不要从 0 重建、不要改写 task 标题，spec.md 只作背景。
</progress-board-kickoff>`
        }
      }
      return `<progress-board-kickoff>
进度板当前为空。本回合第一个工具调用仍是 progress_update，但内容必须来自 .agents/plans/${plan.slug}/tasks.md：逐个未勾 task 原样搬成板项（标题保留 task 编号，按 Phase 顺序，共 ${plan.counts.pending} 项），不新增、不合并、不改写；spec.md 只作背景。
</progress-board-kickoff>`
    }
    const candidates = hint && hint.kind === 'ambiguous' && hint.candidates.length
      ? `检测到 ${hint.candidates.length} 份候选计划（${hint.candidates.slice(0, 5).map((x: any) => x.slug).join('、')}），但从本条消息分辨不出属于哪份——先不要按计划展开；需要时用 /progress plan <slug> 显式绑定。`
      : ''
    return `<progress-board-kickoff>
进度板已启用但当前为空。本回合的第一个工具调用必须是 progress_update：先建立 2–5 个扁平任务（第一项设为 doing，current 写正在做什么），然后再调用其他工具或开始实现。${candidates ? '\n' + candidates : ''}
</progress-board-kickoff>`
  }
  // 0.12.0 R2：非 goal 会话的收尾核对——上一回合 completed 但板还有余项时，
  // 下一回合请求先要一次裁决（blocked + 理由 / 先标 done），每回合至多一次。
  const end = o.lastTurnEnd
  if (end && state.goal.phase === 'idle' && end.pending > 0 && end.nudgedTurn !== end.turn) {
    end.nudgedTurn = end.turn
    const doing = Array.isArray(end.doingTitles) && end.doingTitles.length ? `（doing：${end.doingTitles.join('、')}）` : ''
    return `<progress-board-kickoff>
上一回合结束时板还有 ${end.pending} 项未完成${doing}。若已放弃请标 blocked 并写理由；若已完成请先标 done 再结束。
</progress-board-kickoff>`
  }
  // 0.12.0 R5：非空板的漂移提示（每 60s 至多一次；off 时不提示）。
  if (cfg.plan.boardProject !== 'off') {
    const drift = planDriftOf(sessionId)
    if (drift && !drift.aligned) {
      const at = now()
      const last = lastKickoffAt.get(sessionId) ?? 0
      if (at - last >= KICKOFF_COOLDOWN_MS) {
        lastKickoffAt.set(sessionId, at)
        const bits = []
        if (drift.missing.length) bits.push(`缺 ${drift.missing.length} 项（${drift.missing.slice(0, 5).join('、')}）`)
        if (drift.extra.length) bits.push(`多 ${drift.extra.length} 项`)
        if (drift.doneMismatch.length) bits.push(`完成态不符 ${drift.doneMismatch.length} 项（${drift.doneMismatch.slice(0, 5).join('、')}）`)
        return `<progress-board-kickoff>
板与 tasks.md 未对齐：${bits.join('、')}。先补齐/移除再继续；不要用新任务掩盖缺口。
</progress-board-kickoff>`
      }
    }
  }
  // 板走完计划是更新静默停下的地方：空板之外，全完成或超 10 分钟没更新都再推一次。
  const allDone = state.items.every((item: any) => item.status === 'done')
  const idleMs = now() - (finiteNumber(state.updatedAt) ?? 0)
  if (!allDone && idleMs < Number(cfg.staleMs)) return ''
  // 投影每次 model request 重建而非每回合一次：一回合至多推一次，避免每步都邀请 changes=[]。
  const at = now()
  const lastNudge = lastKickoffAt.get(sessionId) ?? 0
  if (at - lastNudge < KICKOFF_COOLDOWN_MS) return ''
  lastKickoffAt.set(sessionId, at)
  const reason = allDone
    ? '进度板上的任务已全部完成'
    : `进度板已有 ${Math.round(idleMs / 60000)} 分钟没有更新`
  return `<progress-board-kickoff>
${reason}。本回合开始前先用 progress_update 处理进度板：用户这条消息是新任务就先增补任务（第一项设为 doing，current 写正在做什么）再动手；不是新任务就传 changes=[] 确认。不要重发整份旧计划。
</progress-board-kickoff>`
}

// ==========================================================================
// B2b. v0.7.0 R4：重大（结构性）变更 → 输入队列
//      running → agent.steer（本回合 next-step，黄档可见可编辑）；
//      idle    → agent.followup（下一回合排队）。消息 source.kind='user'，
//      这样 dsh-input-traffic 的 isHumanSteer（kind===undefined||kind==='user'）
//      会把它当成人话留在黄档；正文裹 <progress-major-change rev="N"> 供幂等与溯源。
//      本插件不拦截、不强制：发完就返回，失败只记日志。
// ==========================================================================

function structuralOf(records: any) {
  return (records || []).filter((r: any) => r && (r.kind === 'add' || r.kind === 'remove'
    || (r.kind === 'edit' && (r.fields || []).some((f: any) => f && f.field === 'order'))))
}

function renderMajorChange(rev: any, structural: any, state: any) {
  const lines = structural.map((r: any) => {
    if (r.kind === 'remove') return `- 删除：${r.title || r.itemId}`
    if (r.kind === 'add') return `+ 新增：${r.title || r.itemId}`
    const f = (r.fields || []).find((x: any) => x && x.field === 'order')
    return `↕ 排序：${r.title || r.itemId}${f ? `（${f.from} → ${f.to}）` : ''}`
  })
  const open = `<${MAJOR_CHANGE_TAG} rev="${rev}">`
  const close = `</${MAJOR_CHANGE_TAG}>`
  return [
    open,
    '进度板发生了结构性变更（用户在面板直接改板，或经侧边栏的 LLM 操作）：',
    ...lines,
    '',
    '当前清单（以此为准）：',
    ...renderChecklist(state, cfg.observer.maxItems),
    '',
    '不要按旧顺序推进；动手前先用 progress_update 对账（无变化传 changes=[]，并带 ackUserRevision）。',
    close,
  ].join('\n')
}

/**
 * 三态返回（绝不抛）：`'sent'` 确实往队列里丢了一条；`'merged'` 本回合/同 rev 已经
 * 提醒过了，这一次被有意合并（客户端不该再另发 wake）；`'none'` 压根没递（非结构性
 * / 关板 / 无活 agent / 派发失败）——客户端保留 0.6.x 的 wake 行为。
 */
function maybeNotifyMajorChange(sid: any, records: any, rev: any) {
  if (!cfg.notifyMajorChanges) return 'none'
  if (!isEnabled(sid)) return 'none'
  const structural = structuralOf(records)
  if (structural.length === 0) return 'none'
  const revN = Math.trunc(Number(rev) || 0)
  if (revN <= 0) return 'none'
  const o = obsOf(sid)
  // 幂等两层：同 rev 不重投（HTTP 重试/重放）；同回合只提一次（多改几次合成一条）。
  if (o.noticeRev === revN) return 'merged'
  if (o.noticeTurn === o.turnSeq) return 'merged'
  const agent = liveAgentOf(sid)
  if (!agent) return 'none'
  const message = {
    id: `pmc-${revN.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    role: 'user',
    content: [{ type: 'text', text: renderMajorChange(revN, structural, ensureState(sid)) }],
    source: { kind: 'user', producer: 'dsh-progress-union', rev: revN },
  }
  const running = agent.status === 'running' && typeof agent.steer === 'function'
  if (!running && typeof agent.followup !== 'function') return 'none'
  try {
    if (running) agent.steer(message)
    else agent.followup(message)
  } catch (err) {
    try {
      ctx.logger?.warn?.(`progress-union: major-change notice failed: ${err instanceof Error ? err.message : String(err)}`)
    } catch (_logErr) {}
    return 'none'
  }
  o.noticeRev = revN
  o.noticeTurn = o.turnSeq
  o.lastNoticeAt = now()
  o.noticeTier = running ? 'next-step' : 'next-turn'
  return 'sent'
}

  return { pendingContext, kickoffContext, maybeNotifyMajorChange }
}
