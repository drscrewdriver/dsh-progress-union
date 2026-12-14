/**
 * 命令面（0.26.0 Phase 14 从 src/index.ts 抽出）。
 *
 * 两块：`/progress`（启停 / plan 绑定 / 诊断回声）与 `/progress-goal`（目标状态机
 * 的命令入口）。注册壳（`ctx.effect(() => commands.register(...))`）仍留在 index.ts，
 * 本模块只导出「返回 disposer」的注册函数，effect 的收集语义与迁移前完全一致。
 *
 * 闭包依赖全部注入：板状态（ensureState / persist）、plan 域（invalidatePlan /
 * planDirCandidates / sessionCwd / maybeAdoptPlanTitle）、诊断（readDiagRecent）、
 * 开关（setEnabled）与 goal 域（goalView / renderGoalViewText / createGoal …）。
 * 迁移期类型用 `Loose`（与 src/host/board.ts 同源），0.26.0 收口换真类型。
 */

import type { Loose } from './board.js'

/** 两条命令共用的注入量：全部由 src/index.ts 的 apply() 提供。 */
export interface BaseCommandDeps {
  commands: Loose
  sessionOfAgent: (agent: Loose) => string
}

/** `/progress` 需要的注入量（诊断回声 / plan 绑定 / 开关）。 */
export interface ProgressCommandDeps extends BaseCommandDeps {
  readDiagRecent: (limit: number) => Loose
  ensureState: (sessionId: string) => Loose
  persist: (sessionId: string) => unknown
  invalidatePlan: (sessionId: string) => void
  planDirCandidates: (cwd: string) => Loose[]
  sessionCwd: (session: Loose) => string
  maybeAdoptPlanTitle: (sessionId: string, slug: string, why: string) => boolean
  setEnabled: (sessionId: string, enabled: boolean) => void
}

/** `/progress-goal` 需要的注入量（goal 域状态机的命令入口）。 */
export interface ProgressGoalCommandDeps extends BaseCommandDeps {
  goalView: (sessionId: string) => Loose
  renderGoalViewText: (view: Loose) => string
  clearGoal: (sessionId: string) => Promise<Loose>
  pauseGoal: (sessionId: string, reason: string) => Promise<Loose>
  resumeGoal: (sessionId: string) => Promise<Loose>
  setGoalBudget: (sessionId: string, value: unknown) => Promise<Loose>
  editGoal: (sessionId: string, objective: string) => Promise<Loose>
  createGoal: (sessionId: string, objective: string) => Promise<Loose>
}

/** `/progress`：启用/关闭进度板、绑定 plan 文档、回声最近失败诊断。 */
export function registerProgressCommand(deps: ProgressCommandDeps): () => void {
  const {
    commands, sessionOfAgent, readDiagRecent, ensureState, persist, invalidatePlan,
    planDirCandidates, sessionCwd, maybeAdoptPlanTitle, setEnabled,
  } = deps
  return commands.register({
    name: 'progress',
    description: '启用/关闭进度板工具；`plan <slug>` 绑定 plan 文档，`plan off` 解绑；`diag [n]` 看最近 n 条失败诊断',
    input: { hint: '[on|off|plan <slug>|plan off|diag [n]]' },
    handler: ({ agent, rawInput }: Loose) => {
      const sessionId = sessionOfAgent(agent)
      const raw = String(rawInput || '').trim()
      const mode = raw.toLowerCase()
      // /progress diag [n] —— 辅助/ops LLM 失败诊断记录（0.12.1）
      if (mode === 'diag' || mode.startsWith('diag ')) {
        const want = Math.trunc(Number(raw.slice(4).trim())) || 5
        const limit = Math.max(1, Math.min(20, want))
        const recent = readDiagRecent(limit)
        if (!recent.dir) {
          return { kind: 'error', text: '诊断日志未启用（设置里 diagLog=off，或测试进程不落盘）。' }
        }
        if (recent.entries.length === 0) {
          return { kind: 'success', text: `诊断目录：${recent.dir}\n暂无失败记录。` }
        }
        const lines = recent.entries.map((e: Loose) => {
          const route = e.route ? `${e.route.provider}/${e.route.model}` : (Array.isArray(e.chain) ? e.chain.map((r: Loose) => `${r.provider}/${r.model}`).join(' → ') : '')
          const err = e.error ? `${e.error.name}: ${e.error.message}` : (Array.isArray(e.failures) ? e.failures[0] : '')
          return `${String(e.at || '').slice(11, 19)} ${String(e.phase || '') || 'ops-chain'} ${route} ${e.elapsedMs || 0}ms${e.aborted ? ' [aborted]' : ''} · ${String(err || '').slice(0, 160)}`
        })
        return { kind: 'success', text: `诊断目录：${recent.dir}\n${lines.join('\n')}` }
      }
      // /progress plan <slug> | /progress plan off —— plan 文档显式绑定
      if (mode === 'plan' || mode.startsWith('plan ')) {
        const state = ensureState(sessionId)
        const arg = raw.slice(4).trim()
        if (!arg || arg.toLowerCase() === 'off') {
          state.planSlug = ''
          void persist(sessionId)
          invalidatePlan(sessionId)
          return { kind: 'success', text: 'plan 文档已解绑；恢复按板标题与用户原话自动选计划目录（歧义时不喂，可用 /progress plan <slug> 显式绑定）。' }
        }
        const cwd = sessionCwd(agent && agent.session)
        if (!cwd) {
          return { kind: 'error', text: '拿不到本会话 cwd，无法校验 plan 目录（宿主版本可能未暴露 session.cwd）。' }
        }
        const list = planDirCandidates(cwd).map((x) => x.slug)
        if (!list.includes(arg)) {
          return {
            kind: 'error',
            text: `找不到计划 "${arg}"（需含 tasks.md 或 checklist.md）。可用：${list.slice(0, 5).join('、') || '(无)'}`,
          }
        }
        state.planSlug = arg
        void persist(sessionId)
        invalidatePlan(sessionId)
        // 0.19.0 R3：显式绑定是主触发点。只在真的写入了标题时才追加后缀文案，
        // 否则用户会以为已经改名（R4/R5 短路时其实一个字都没动）。
        const renamed = maybeAdoptPlanTitle(sessionId, arg, 'command')
        return {
          kind: 'success',
          text: `plan 文档已绑定到 "${arg}"；观察块与助手输入将读取它的 tasks/checklist/spec。${renamed ? '（会话标题已按计划命名）' : ''}`,
        }
      }
      if (mode === 'off') {
        setEnabled(sessionId, false)
        return { kind: 'success', text: '进度板已关闭；Agent 不再加载进度工具，文件上报协议恢复，手动编辑仍会保存。' }
      }
      setEnabled(sessionId, true)
      return {
        kind: 'success',
        text: '进度板已启用；之后在主界面发消息时 Agent 会自动更新，收起侧栏也不会关闭。输入 /progress off 可关闭；/progress plan <slug> 可绑定计划目录。',
      }
    },
  })
}

/** `/progress-goal`：目标创建 / 状态 / 预算 / 编辑 / 暂停 / 恢复 / 清除。 */
export function registerProgressGoalCommand(deps: ProgressGoalCommandDeps): () => void {
  const {
    commands, sessionOfAgent, goalView, renderGoalViewText, clearGoal, pauseGoal,
    resumeGoal, setGoalBudget, editGoal, createGoal,
  } = deps
  return commands.register({
    name: 'progress-goal',
    description: '设置一个长程目标，自动续轮推进（预算/检查/重试），替代 /goal',
    input: { hint: '[<objective>|status|budget <n>|edit <objective>|pause|resume|clear]' },
    handler: async ({ agent, rawInput }: Loose) => {
      const sessionId = sessionOfAgent(agent)
      const raw = String(rawInput || '').trim()
      const lower = raw.toLowerCase()
      try {
        if (lower === 'status' || raw === '') {
          const view = goalView(sessionId)
          return { kind: 'success', text: view.phase === 'idle' ? '没有目标。用法：/progress-goal <objective>' : renderGoalViewText(view) }
        }
        if (lower === 'clear') {
          const current = goalView(sessionId)
          if (current.phase === 'idle') return { kind: 'success', text: '没有目标可清除。' }
          await clearGoal(sessionId)
          return { kind: 'success', text: '目标已清除。' }
        }
        if (lower === 'pause') {
          const view = await pauseGoal(sessionId, 'command')
          return { kind: 'success', text: `目标已暂停\n${renderGoalViewText(view)}` }
        }
        if (lower === 'resume') {
          const view = await resumeGoal(sessionId)
          return { kind: 'success', text: `目标已恢复\n${renderGoalViewText(view)}` }
        }
        if (/^budget(?=\s)/i.test(raw)) {
          const value = raw.slice(6).trim()
          const view = await setGoalBudget(sessionId, Number(value))
          return { kind: 'success', text: `预算已更新\n${renderGoalViewText(view)}` }
        }
        if (/^edit(?=\s)/i.test(raw)) {
          const view = await editGoal(sessionId, raw.slice(4).trim())
          return { kind: 'success', text: `目标已更新\n${renderGoalViewText(view)}` }
        }
        // 其余一律当作新目标 objective
        const view = await createGoal(sessionId, raw)
        return { kind: 'success', text: `目标已创建\n${renderGoalViewText(view)}` }
      } catch (err) {
        return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    },
  })
}
