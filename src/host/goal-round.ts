/**
 * goal 轮的提示面渲染（0.26.0 Phase 14，从 src/index.ts 经 src/host/goal.ts 再拆出）。
 *
 * 只放「把板与轮次状态渲染成 followup 消息正文」的两块纯渲染：
 *   - `renderGoalFocusSnapshot`：本轮焦点快照（doing/blocked 全列 + 最多 5 个 todo +
 *     本回合刚完成的 done 最多 3 个，其余折叠成一行）。
 *   - `renderGoalRoundContent`：`<progress_goal_round>` 的完整 content（开轮先清段、
 *     段预算、推进/收尾指令）。
 *
 * 闭包依赖只有四个，全部由 `createGoalRoundText({ ... })` 注入：`states`（取板）、
 * `cfg`（segmentSteps 预算）、`obsOf`（本轮起点时间）、`roundDraftOf`（助手轮次草案）。
 * 渲染之外不写任何状态——同输入同输出，迁移前后逐字一致。
 */

import type { Loose } from './board.js'

/** 目标轮提示面文案常量（自建目标域用，不进官方 goals 域）。 */
export const GOAL_TAG = '<progress_goal_round>'
/** 快照未变时最多沿用多少轮，之后完整重锚一次（防压缩把上一份完整快照丢出窗口）。 */
export const GOAL_SNAPSHOT_REANCHOR_ROUNDS = 5

/** 注入的闭包量：全部由 src/host/goal.ts 的 createGoalDomain 提供。 */
export interface GoalRoundDeps {
  states: Map<string, Loose>
  cfg: Loose
  obsOf: (sid: string) => Loose
  roundDraftOf: (sid: string) => string
}

export interface GoalRoundText {
  renderGoalFocusSnapshot: (state: Loose, round: number) => string[]
  renderGoalRoundContent: (sessionId: string, round: number, view: Loose, snapshotReuse?: { fullRound: number }) => Loose[]
}

export function createGoalRoundText(deps: GoalRoundDeps): GoalRoundText {
  const { states, cfg, obsOf, roundDraftOf } = deps

  // 0.13.0-rc.4 R5：goal 轮焦点快照。doing/blocked 全列 + 第一个非 done 起最多 5 个
  // todo + 本回合刚完成的 done 最多 3 个；其余折叠成一行（不进明细、不可误删）。
  // 文本必须只由板内容决定：年龄是逐轮递增的，写进文本会让未变板面的快照每轮变样。
  function renderGoalFocusSnapshot(state: Loose, round: number): string[] {
    const items = (state && Array.isArray(state.items) ? state.items : [])
      .slice().sort((a, b) => a.order - b.order)
    if (items.length === 0) return ['(空板)']
    const marks: Record<string, string> = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const row = (item: Loose) => {
      const age = round > 0 && Number(item.touchedRound) > 0 ? round - Number(item.touchedRound) : 0
      const stale = age >= 3 ? '[陈旧]' : ''
      const bits = [`${marks[item.status] || '[ ]'} ${item.id} ${item.title}（${item.percent}%）${stale}`]
      if ((item.status === 'doing' || item.status === 'blocked') && item.current) bits.push(`当前：${item.current}`)
      if (item.status === 'doing' && item.next) bits.push(`下一步：${item.next}`)
      if (item.status === 'blocked') bits.push(`阻塞：${item.note || '等待中'}`)
      // 元任务（板关于板的项）单独标注，不占焦点区。
      const meta = /审计|板漂移|todolist|进度板/.test(String(item.title || ''))
      return '- ' + bits.join(' · ') + (meta ? ' · [元任务：仅标注，本轮不处理]' : '')
    }
    const lines = []
    const focused = new Set()
    for (const item of items) {
      if (item.status === 'doing' || item.status === 'blocked') { lines.push(row(item)); focused.add(item.id) }
    }
    const firstOpen = items.findIndex((it) => it.status !== 'done')
    if (firstOpen >= 0) {
      let taken = 0
      for (const item of items.slice(firstOpen)) {
        if (taken >= 5) break
        if (item.status !== 'todo' || focused.has(item.id)) continue
        lines.push(row(item)); focused.add(item.id); taken += 1
      }
    }
    let closed = 0
    const roundAt = obsOf(state.sessionId).goalRoundStart && obsOf(state.sessionId).goalRoundStart.at
    for (const item of items.slice().reverse()) {
      if (closed >= 3) break
      if (item.status !== 'done' || focused.has(item.id)) continue
      if (roundAt && Number(item.closedAt) < Number(roundAt)) continue
      lines.push(row(item)); focused.add(item.id); closed += 1
    }
    const rest = items.filter((it) => !focused.has(it.id))
    if (rest.length > 0) {
      const orders = rest.map((it) => Number(it.order) || 0)
      lines.push(`…另有 ${rest.length} 项不在本轮焦点（order ${Math.min(...orders)}–${Math.max(...orders)}）：本轮不处理，也不得因此删除；确认无关请标 blocked 并写一句理由。`)
    }
    return lines
  }

  // 构造 followup 消息的 content，把板清单与助手轮次草案（若有）拼进去。
  function renderGoalRoundContent(sessionId: string, round: number, view: Loose, snapshotReuse?: { fullRound: number }): Loose[] {
    const state = states.get(sessionId)
    const checklist = state
      ? (snapshotReuse
          ? `同第 ${snapshotReuse.fullRound} 轮（板面无变化，仍以该轮 <progress-board-snapshot> 为准）`
          : renderGoalFocusSnapshot(state, Math.trunc(Number(round) || 0)).join('\n'))
      : '(空板)'
    const parts = [
      `${GOAL_TAG}`,
      `Objective: ${JSON.stringify(view.objective)}`,
      `Round: ${round}/${view.maxRounds}`,
      '',
      '<progress-board-snapshot>',
      checklist,
      '</progress-board-snapshot>',
    ]
    if (roundDraftOf(sessionId)) parts.push('', `助手建议：${roundDraftOf(sessionId)}`)
    // 0.12.0 R3：开轮先清段 + 段预算。两条都是硬规则，写在「继续推进」之前——
    // 旧提示只要求「继续 + 全完成才 complete」，没有收口出口，长目标会无限堆任务。
    // 【开轮先清段】列出具体陈旧项 id + 可执行的 progress_update 形态。
    if (state && Array.isArray(state.items)) {
      const stale = state.items.filter((it) => round > 0 && Number(it.touchedRound) > 0 && round - Number(it.touchedRound) >= 3)
      if (stale.length > 0) {
        const ids = stale.slice(0, 8).map((it) => it.id + '（' + String(it.title || '').slice(0, 24) + '）').join('、')
        parts.push('', `【开轮先清段】以下项已连续 ≥3 轮未动：${ids}。确认与 objective 无关就执行 progress_update({changes:[{id:'<项id>',remove:true,note:'连续3轮未动且无关，移到下一段'}]})；仍相关则标 blocked 并写理由。不许把上一段的旧任务带进新轮。`)
      } else parts.push('', '【开轮先清段】与 objective 无关、或连续 3 轮未更新、或已完成但未验证的板项，先标 blocked（current 写「移到下一段」）或移除；不许把上一段的旧任务带进新轮。')
    } else parts.push('', '【开轮先清段】与 objective 无关、或连续 3 轮未更新、或已完成但未验证的板项，先标 blocked（current 写「移到下一段」）或移除；不许把上一段的旧任务带进新轮。')
    const segmentSteps = Math.trunc(Number(cfg.segmentSteps) || 0)
    if (segmentSteps > 0) {
      parts.push(`【段预算】本回合步数达到 ${segmentSteps} 步（一步 = 一次模型步，不是工具调用数）就停止开新方向：把已推进项标 done 并写证据，写 3 行段摘要，然后调用 progress_goal_report({status:'continue', wrapUp:true, summary:'…'}) 收段。`)
    }
    parts.push(
      '',
      '继续在**同一会话**朝目标推进：以当前工作区、工具结果与持久化状态为准，先核对进度板再行动；做出实质进展并验证。',
      '若要收尾，先确保进度板全部完成，再调用 progress_goal_report 报 status=complete 并给出 evidence。若受阻，报 status=blocked 并写清 blocker。否则报 status=continue，本目标会自动进入下一轮。',
      '每轮至少用 progress_update 同步一次进度板（无变化传 changes=[]）。',
      `${GOAL_TAG}`,
    )
    return [{ type: 'text', text: parts.join('\n') }]
  }

  return { renderGoalFocusSnapshot, renderGoalRoundContent }
}
