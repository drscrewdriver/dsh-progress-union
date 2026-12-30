import type { Loose } from './board.js'

/**
 * 宿主绑定面（0.26.0 Phase 14 从 src/index.ts 的 F 段抽出）。
 *
 * 三件工具的 schema 注册（progress_update / progress_goal_report）、两条命令的注册壳
 * （/progress、/progress-goal、/progress-resume）、以及每个 agent 的 systemPrompt
 * section 绑定与卸载兜底。原来这段直接读写 apply() 闭包；现在按既有 createXxx 形态
 * 由调用方注入外部量——注册顺序、effect 文案、when 条件、disposer 语义逐字不变。
 */

/** 外部量：宿主闭包里的既有绑定（模块不新建任何全局状态，只在注册时读）。 */
export interface BindingsDeps {
  /** 宿主 ctx（effect / on）。 */
  ctx: Loose
  /** 工具注册表。 */
  tools: Loose
  /** 命令注册表（可能不存在）。 */
  commands: Loose | undefined
  /** 存量 agent 列表（ctx.get('agents')）。 */
  agents: Loose | undefined
  /** 会话状态表（卸载兜底遍历用）。 */
  states: Map<string, Loose>
  /** 单调取时。 */
  now: () => number
  /** session → agent 表。 */
  agentOfSession: Map<string, Loose>
  /** 当前板的写入口（progress_update 工具）。 */
  applyChanges: (input: any) => Promise<Loose>
  /** 工具失败的回执构造（板域导出）。 */
  boardFail: (...args: any[]) => any
  boardFailureOf: (error: unknown) => Loose
  /** 锚点 builder（progress_update 的拉通道）。 */
  buildAnchor: (sessionId: string, at?: number) => Loose
  /** 计划域投影。 */
  scanPlan: (sessionId: string) => Loose | null
  planHintOf: (sessionId: string) => Loose | null
  buildPlanDrift: (state: Loose | undefined, plan: Loose) => Loose
  planDirCandidates: (cwd: string) => Loose[]
  sessionCwd: (session: Loose) => string
  invalidatePlan: (sessionId: string) => void
  maybeAdoptPlanTitle: (sessionId: string, slug: string, why: string) => unknown
  isEnabled: (sessionId: string) => boolean
  sessionOfAgent: (agent: Loose) => string
  ensureState: (sessionId: string) => Loose
  persist: (sessionId: string) => Promise<unknown> | unknown
  setEnabled: (sessionId: string, enabled: boolean) => void
  readDiagRecent: (...args: any[]) => any
  /** 命令体（src/host/commands.ts）。 */
  registerProgressCommand: (deps: any) => () => void
  registerProgressGoalCommand: (deps: any) => () => void
  /** goal 域。 */
  goalView: (sessionId: string) => Loose
  renderGoalViewText: (view: Loose) => string
  clearGoal: (sessionId: string) => Promise<Loose>
  pauseGoal: (sessionId: string, reason: string) => Promise<Loose>
  resumeGoal: (sessionId: string) => Promise<Loose>
  setGoalBudget: (sessionId: string, value: unknown) => Promise<Loose>
  editGoal: (sessionId: string, objective: string) => Promise<Loose>
  createGoal: (sessionId: string, objective: string) => Promise<Loose>
  applyGoalReport: (sessionId: string, report: Loose) => Promise<Loose>
  performWrapUp: (sessionId: string, agent: Loose, summary: string) => Promise<Loose>
  disposeGoalTimers: () => void
  /** 注入面投影（B / B4 段）。 */
  pendingContext: (sessionId: string) => string
  kickoffContext: (sessionId: string) => string
  resumeContext: (sessionId: string) => string
  observerContext: (sessionId: string) => string
  goalCheckpointContext: (sessionId: string) => string
  /** 0.26.56: optional hard-supervisor factual context. Omitted = no extra section. */
  supervisorContext?: (sessionId: string) => string
  /** 归档面。 */
  archiveDirOf: (sessionId: string) => string | null
  readArchiveVersion: (dir: string, seq: number) => Loose | null
  verifyChecksum: (entry: Loose) => boolean
  loadLatestArchive: (sessionId: string) => Loose
  renderResumeBlock: (loaded: Loose, state: Loose | undefined) => string
  captureArchive: (sessionId: string, reason: string, extra?: Loose) => Loose | null
  archiveTimers: Map<string, any>
  archiveHeadCache: Map<string, Loose | null>
  sweepTimer: any
  /** 事件监听 disposer 栈（卸载时统一调用）。 */
  disposers: Array<() => void>
  /** 跨域小工具。 */
  isObject: (value: unknown) => boolean
  staleItems: (...args: any[]) => any
  /** 常量。 */
  MAX_CHANGES: number
  PROGRESS_POLICY: string
}

/** 注册全部工具 / 命令 / 注入面（副作用一次性完成，返回 void）。 */
export function registerBindings(deps: BindingsDeps): void {
  const {
    ctx, tools, commands, agents, states, now, agentOfSession, applyChanges,
    boardFail, boardFailureOf, buildAnchor, scanPlan, planHintOf, buildPlanDrift,
    planDirCandidates, sessionCwd, invalidatePlan, maybeAdoptPlanTitle, isEnabled,
    sessionOfAgent, ensureState, persist, setEnabled, readDiagRecent,
    registerProgressCommand, registerProgressGoalCommand, goalView, renderGoalViewText,
    clearGoal, pauseGoal, resumeGoal, setGoalBudget, editGoal, createGoal,
    applyGoalReport, performWrapUp, disposeGoalTimers, pendingContext, kickoffContext,
    resumeContext, observerContext, goalCheckpointContext, supervisorContext,
    archiveDirOf, readArchiveVersion, verifyChecksum, loadLatestArchive, renderResumeBlock,
    captureArchive, archiveTimers, archiveHeadCache, sweepTimer, disposers, isObject,
    staleItems, MAX_CHANGES, PROGRESS_POLICY,
  } = deps

// ==========================================================================
// F. 工具 / 命令 / 注入绑定（board 照板，命名空间改 union）
// ==========================================================================

ctx.effect(
  () =>
    tools.register({
      name: 'progress_update',
      description:
        '维护用户可见进度板。每个用户回合开始时若板为空，先调用本工具建立任务，再执行其他操作。只在子目标完成、状态/百分比实质变化、用户新任务或用户改动时增量更新；只发变化项，不重发整份计划。用户改动处理后传 ackUserRevision；仅确认传 changes=[]。身份约定：更新优先传 id，其次传 key，最后才用 title；**标题是显示字段**，可以改写/截断，改名不会改变身份（key 不变）。title 命中多义会报 AMBIGUOUS_TITLE（附候选 id/key），请改用 id/key；找不到项报 ID_NOT_FOUND 并附近似候选。删除传 remove:true（或 kind:"remove"）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          changes: {
            type: 'array',
            maxItems: MAX_CHANGES,
            description: '增量补丁；新增给 title（id 可省，也可自带以固定后续引用），更新传 id 或精确 title。',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                // 0.18.0 R1：身份字段。更新优先 id，其次 key，最后才用 title；
                // 新增可自带 key 以固定身份（省略时按 plan 任务号/标题任务号/标题指纹派生）。
                key: { type: 'string', description: '任务身份（如 tag:b9 / plan:task_1 / t:1a2b3c4d）；标题可改，key 不变。' },
                kind: { type: 'string', enum: ['add', 'edit', 'remove'], description: '改动类型；remove 与 remove:true 等价。' },
                title: { type: 'string', description: '显示标题；可改写、可截断，改名不改变身份（key 不变）。' },
                status: { type: 'string', enum: ['todo', 'doing', 'done', 'blocked'] },
                percent: { type: 'number', minimum: 0, maximum: 100 },
                current: { type: 'string' },
                next: { type: 'string' },
                approach: { type: 'string' },
                note: { type: 'string' },
                remove: { type: 'boolean' },
              },
            },
          },
          ackUserRevision: { type: 'integer', minimum: 0 },
          // 0.18.0 R1：乐观并发。与板上 revision 不符时返回 REVISION_CONFLICT（不写板）。
          expectedRevision: { type: 'integer', minimum: 0 },
        },
        required: ['changes'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean' },
            revision: { type: 'number' },
            summary: { type: 'object', additionalProperties: true },
            changed: { type: 'array', items: { type: 'object', additionalProperties: true } },
            warnings: { type: 'array', items: { type: 'string' } },
            // 0.18.0 R2：写板收据（applied|noop + {added,edited,removed,boardDigest}）。
            effectState: { type: 'string' },
            verified: { type: 'object', additionalProperties: true },
            // 0.18.0 R4：落伍项（id/key/status/ageMin/evidence），最多 5 条。
            stale: { type: 'array', items: { type: 'object', additionalProperties: true } },
            // 0.12.0：完成度自检与 goal 回退回声（均可缺省）。
            completion: { type: 'object', additionalProperties: true },
            goalReopened: { type: 'boolean' },
          },
        },
        render(_args: any, value: any) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args: any, exec: any) {
        // 0.18.0 R2：失败一律走返回值（error.code/details + 板摘要），不抛给宿主。
        try {
        const agent = exec.agent
        if (!agent) throw boardFail('NO_AGENT_SESSION', 'progress_update 只能在 Agent 会话中调用')
        if (!isObject(args)) throw boardFail('BAD_ARGUMENTS', '参数必须是对象', { kind: typeof args })
        if (!Array.isArray(args.changes)) throw boardFail('INVALID_CHANGES', 'changes 必须是数组', { kind: typeof args.changes })
        const result = await applyChanges({
          sessionId: agent.session.id,
          changes: args.changes,
          origin: 'agent',
          expectedRevision: args.expectedRevision,
          ackUserRevision: args.ackUserRevision,
        })
        // 拉通道：把"观察"塞进模型本来就必调的那一次调用——inFlight 明细 + 时间面
        const anchor = buildAnchor(agent.session.id, now())
        // 0.12.0 R2/R5：每次写板都能自检完成度与板↔tasks 漂移（字段可缺省，旧客户端不受影响）。
        const sid = String(agent.session.id)
        const snap = result.snapshot
        const boardDone = snap.items.filter((item: any) => item.status === 'done').length
        const planData = scanPlan(sid)
        const drift = planData ? buildPlanDrift(states.get(sid), planData) : null
        const hint = planHintOf(sid)
        return {
          ok: true,
          revision: result.snapshot.revision,
          userRevision: result.snapshot.userRevision,
          agentSeenRevision: result.snapshot.agentSeenRevision,
          summary: result.snapshot.summary,
          changed: result.changed,
          // 0.18.0 R2：写板收据——零改动会被点出来，模型不用靠快照 diff 猜。
          effectState: result.effectState,
          verified: result.verified,
          // 0.18.0 R4（Phase 6）：落伍项回声（<=5）——id + 可直接执行的 payload，模型不用自己算时间。
          stale: staleItems({ items: snap.items }, now()).slice(0, 5),
          // PTC 通道绕过 schema，坏词表/坏字段在这里回声，模型下一轮能自己修。
          warnings: result.warnings,
          // P0：必须恒为布尔。`x === true || undefined` 在 false 分支产出
          // `goalReopened: undefined`，键仍被 Reflect.ownKeys 收集，宿主
          // snapshotToolValue→walkJsonValue 整树判死（value is not lossless JSON），
          // 模型会因工具持续报错而不敢再调用。
          goalReopened: result.goalReopened === true,
          completion: {
            boardDone,
            boardTotal: snap.items.length,
            pending: snap.items.length - boardDone,
            goalPhase: snap.goal ? snap.goal.phase : 'idle',
            plan: planData
              ? {
                hit: true,
                slug: planData.slug,
                source: planData.source,
                bound: Boolean((states.get(sid) || {}).planSlug),
                missing: drift!.missing.length,
                extra: drift!.extra.length,
                doneMismatch: drift!.doneMismatch.length,
              }
              : (hint && hint.kind === 'ambiguous'
                ? { hit: false, ambiguous: true, candidates: hint.candidates.slice(0, 5).map((x: any) => x.slug) }
                : null),
          },
          inFlight: anchor.board.inFlight.slice(0, 6),
          time: {
            steps: anchor.time.steps,
            elapsedSec: anchor.time.elapsedSec,
            etaMin: anchor.time.etaMin,
            etaBasis: anchor.time.etaBasis,
            staleMin: anchor.time.staleMin,
          },
        }
        } catch (error) {
          return boardFailureOf(error)
        }
      },
    }, { when: ({ agent }: any) => isEnabled(sessionOfAgent(agent)) }),
  'progress-union: agent tool',
)

if (commands) {
  // 0.26.0：命令体搬进 src/host/commands.ts；注册壳留在原位，ctx.effect 的
  //   「回调返回 disposer」语义与迁移前完全一致。
  ctx.effect(
    () => registerProgressCommand({
      commands,
      sessionOfAgent: (agent: any) => sessionOfAgent(agent),
      readDiagRecent: (limit: any) => readDiagRecent(limit),
      ensureState: (sessionId: any) => ensureState(sessionId),
      persist: (sessionId: any) => persist(sessionId),
      invalidatePlan: (sessionId: any) => invalidatePlan(sessionId),
      planDirCandidates: (cwd: any) => planDirCandidates(cwd),
      sessionCwd: (session: any) => sessionCwd(session),
      maybeAdoptPlanTitle: (sessionId: any, slug: any, why: any) => maybeAdoptPlanTitle(sessionId, slug, why),
      setEnabled: (sessionId: any, enabled: any) => setEnabled(sessionId, enabled),
    }),
    'progress-union: /progress command',
  )
}


if (commands) {
  ctx.effect(
    () =>
      commands.register({
        name: 'progress-resume',
        description: '打印本会话最新（或指定 seq）归档的 handoff，纯文本不写板',
        input: { hint: '[seq]' },
        handler: ({ agent, rawInput }: any) => {
          try {
            const sid = sessionOfAgent(agent)
            const dir = archiveDirOf(sid)
            const raw = String(rawInput || '').trim()
            if (/^\d+$/.test(raw)) {
              const seq = Math.trunc(Number(raw))
              const archive = dir ? readArchiveVersion(dir, seq) : null
              if (!archive) return { kind: 'error', text: '找不到 seq=' + String(seq) + ' 的归档' }
              return { kind: 'success', text: renderResumeBlock({ archive, degraded: !verifyChecksum(archive) }, states.get(sid)) }
            }
            const loaded = loadLatestArchive(sid)
            if (!loaded.archive) {
              return {
                kind: 'error',
                text: loaded.degraded
                  ? '归档不可读（head 与 head-1 都坏了），不敢当作从零开始；用 /progress 开板后跑一回合重建。'
                  : '本会话还没有归档（板启用后跑一回合即生成）。',
              }
            }
            return { kind: 'success', text: renderResumeBlock(loaded, states.get(sid)) }
          } catch (err) {
            return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
          }
        },
      }),
    'progress-union: /progress-resume command',
  )
}

// —— 模型侧 progress_goal_report 工具（报告轮次状态；助手草案不自动调这里）——
ctx.effect(
  () =>
    tools.register({
      name: 'progress_goal_report',
      description:
        '在 /progress-goal 续轮里报告本轮状态。complete 需 evidence 且进度板已全部完成；blocked 需 blocker（连续 3 轮同因才落 blocked）；continue 表示仍在推进。wrapUp=true 时先收段：落一版 segment 归档（segmentSummary 写 3 行段摘要），wrapUpCompact=on/auto 时再触发一次宿主上下文整理。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['continue', 'complete', 'blocked'] },
          summary: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } },
          nextSteps: { type: 'array', items: { type: 'string' } },
          blocker: { type: 'string' },
          // 0.12.0 R4：收段。
          wrapUp: { type: 'boolean' },
          segmentSummary: { type: 'string' },
        },
        required: ['status'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean' },
            goal: { type: 'object', additionalProperties: true },
            wrappedUp: { type: 'boolean' },
            archiveSeq: { type: 'number' },
            compaction: { type: 'string' },
          },
        },
        render(_args: any, value: any) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args: any, exec: any) {
        const agent = exec.agent
        if (!agent) throw new Error('progress_goal_report 只能在 Agent 会话中调用')
        if (!isObject(args)) throw new Error('参数必须是对象')
        const sessionId = String(agent.session?.id ?? agent.id)
        const view = await applyGoalReport(sessionId, args)
        if (args.wrapUp !== true) return { ok: true, goal: view }
        const wrapped = await performWrapUp(sessionId, agent, args.segmentSummary || args.summary || '')
        return { ok: true, goal: view, wrappedUp: true, archiveSeq: wrapped.archiveSeq, compaction: wrapped.compaction, segmentSummary: wrapped.segmentSummary }
      },
    }, { when: ({ agent }: any) => isEnabled(sessionOfAgent(agent)) }),
  'progress-union: progress_goal_report tool',
)

if (commands) {
  // 0.26.0：命令体搬进 src/host/commands.ts（注册壳同 /progress）。
  ctx.effect(
    () => registerProgressGoalCommand({
      commands,
      sessionOfAgent: (agent: any) => sessionOfAgent(agent),
      goalView,
      renderGoalViewText,
      clearGoal: (sessionId: any) => clearGoal(sessionId),
      pauseGoal: (sessionId: any, reason: any) => pauseGoal(sessionId, reason),
      resumeGoal: (sessionId: any) => resumeGoal(sessionId),
      setGoalBudget: (sessionId: any, value: any) => setGoalBudget(sessionId, value),
      editGoal: (sessionId: any, objective: any) => editGoal(sessionId, objective),
      createGoal: (sessionId: any, objective: any) => createGoal(sessionId, objective),
    }),
    'progress-union: /progress-goal command',
  )
}


const agentDisposers = new Map()

/** 插件提示词全是字面文本：用户数据里的 {{...}} 不许被宿主当模板变量解释（宿主默认插值）。 */
function literalPrompt<T extends object>(definition: T): T & { interpolate: false } {
  return { ...definition, interpolate: false }
}

function bindAgentContext(agent: any) {
  const sessionId = sessionOfAgent(agent)
  if (agentDisposers.has(sessionId)) return
  const dispose = agent.ctx.effect(
    () => {
      const offPolicy = agent.ctx.systemPrompt.section(literalPrompt({
        name: 'progress-union-policy',
        order: 520,
        text: () => (isEnabled(sessionId) ? PROGRESS_POLICY : ''),
      }))
      const offContext = agent.ctx.systemPrompt.context(literalPrompt({
        name: 'progress-union-user-edits',
        order: 60,
        text: () => pendingContext(sessionId),
      }))
      const offKickoff = agent.ctx.systemPrompt.context(literalPrompt({
        name: 'progress-union-kickoff',
        order: 61,
        text: () => kickoffContext(sessionId),
      }))
      // v0.6.0：重启恢复块——每进程每会话只注入一次（首个模型请求）。
      const offResume = agent.ctx.systemPrompt.context(literalPrompt({
        name: 'progress-union-resume',
        order: 59,
        text: () => resumeContext(sessionId),
      }))
      // 观察块：清单 + 官方 todo + 滞后催办（full 原样）；lean 下催办在块重渲染时并入同一块
      const offObserver = agent.ctx.systemPrompt.context(literalPrompt({
        name: 'progress-union-observer',
        order: 62,
        text: () => observerContext(sessionId),
      }))
      //  goal 轮检查点——长回合出现完成信号时提示先收段总结。
      const offGoalCheckpoint = agent.ctx.systemPrompt.context(literalPrompt({
        name: 'progress-union-goal-checkpoint',
        order: 64,
        text: () => goalCheckpointContext(sessionId),
      }))
      const offSupervisor = typeof supervisorContext === 'function'
        ? agent.ctx.systemPrompt.context(literalPrompt({
            name: 'progress-union-supervisor',
            order: 65,
            text: () => supervisorContext(sessionId),
          }))
        : undefined
      return () => {
        offPolicy()
        offContext()
        offKickoff()
        offResume()
        offObserver()
        offGoalCheckpoint()
        if (offSupervisor !== undefined) offSupervisor()
      }
    },
    'progress-union: prompt policy, user edits and empty-board kickoff',
  )
  agentDisposers.set(sessionId, dispose)
}

ctx.effect(() => {
  // 存量 agent 不回放 agent/created：显式绑定，让中途启用的插件也能收到用户改动 diff。
  for (const agent of agents?.list?.() ?? []) bindAgentContext(agent)
  const offCreated = ctx.on('agent/created', ({ agent }: any) => bindAgentContext(agent))
  const offDisposed = ctx.on('agent/disposed', ({ agent }: any) => {
    agentOfSession.delete(sessionOfAgent(agent))
    const dispose = agentDisposers.get(sessionOfAgent(agent))
    if (dispose) {
      dispose()
      agentDisposers.delete(sessionOfAgent(agent))
    }
  })
  return () => {
    offCreated()
    offDisposed()
    for (const dispose of agentDisposers.values()) dispose()
    agentDisposers.clear()
  }
}, 'progress-union: agent contexts')

ctx.effect(() => () => {
  // v0.6.0：插件卸载兜底——所有启板会话同步写一版 reason:'dispose'（不依赖异步 flush）。
  try {
    for (const [sid, state] of states) {
      if (!state || state.enabled !== true) continue
      const head = archiveHeadCache.get(sid)
      if (head && Number(head.revision) === Number(state.revision)) continue
      captureArchive(sid, 'dispose')
    }
  } catch (_err) {}
  for (const timer of archiveTimers.values()) clearTimeout(timer)
  archiveTimers.clear()
  clearInterval(sweepTimer)
  // 0.26.0：goal 域的定时器（watchdog / 点火 / 退避重查）由模块自己收口。
  disposeGoalTimers()
  for (const dispose of disposers.splice(0)) {
    try {
      dispose()
    } catch (_err) {}
  }
}, 'progress-union: timers and listeners')
}
