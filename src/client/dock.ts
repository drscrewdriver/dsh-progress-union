import React from 'react'
const h = React.createElement
import { useEffect, useRef, useState } from 'react'
import { API, PROGRESS_EVENT, STATUS_API, controlGoal, errorText, formatMirrorLine, makeT, setAgentEnabled, usageLabel, usageSummary, usageTooltip, useSessionUsage } from './core.js'
import { CSS } from './styles.js'

/* 迷你条（composer dock）：数据钩子、时间面、下载行、目标行。 */
export function useProgressData(sessionId) {
  const [snapshot, setSnapshot] = useState(null)
  const [error, setError] = useState('')
  const [lastSyncAt, setLastSyncAt] = useState(0)
  const [refreshTick, setRefreshTick] = useState(0)
  const sessionRef = useRef(sessionId)

  useEffect(() => {
    if (!sessionId) {
      sessionRef.current = undefined
      setSnapshot(null)
      setError('')
      setLastSyncAt(0)
      return undefined
    }

    const sessionChanged = sessionRef.current !== sessionId
    sessionRef.current = sessionId
    if (sessionChanged) {
      setSnapshot(null)
      setLastSyncAt(0)
    }
    setError('')

    let active = true
    let controller

    const load = async () => {
      if (controller) controller.abort()
      const ownController = (controller = new AbortController())
      try {
        const response = await fetch(
          `${API}/snapshot?sessionId=${encodeURIComponent(sessionId)}`,
          { credentials: 'same-origin', cache: 'no-store', signal: ownController.signal },
        )
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const next = await response.json()
        if (!active) return
        setSnapshot(next)
        setError('')
        setLastSyncAt(Date.now())
      } catch (caught) {
        if (!active || caught?.name === 'AbortError') return
        setError(errorText(caught))
      }
    }

    const onProgressChange = (event) => {
      const detail = event.detail
      if (!detail || detail.sessionId !== sessionId || !detail.snapshot) return
      setSnapshot(detail.snapshot)
      setError('')
      setLastSyncAt(Date.now())
    }
    window.addEventListener(PROGRESS_EVENT, onProgressChange)

    load()
    const interval = window.setInterval(load, 3000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      active = false
      window.clearInterval(interval)
      controller?.abort()
      window.removeEventListener(PROGRESS_EVENT, onProgressChange)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionId, refreshTick])

  return {
    snapshot,
    setSnapshot,
    error,
    lastSyncAt,
    refresh: () => setRefreshTick((value) => value + 1),
  }
}


/*
 * 鲸程时间面：轮询 /dsh-progress/status 取本会话活跃任务的 etaMin/overMin/
 * staleMin——板给语义（到哪一步），时间层给还要多久。失败静默（只少一行）。
 */
export function useUnionTiming(sessionId) {
  const [timing, setTiming] = useState(null)
  useEffect(() => {
    if (!sessionId) {
      setTiming(null)
      return undefined
    }
    let active = true
    const load = async () => {
      try {
        const response = await fetch(STATUS_API, { credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const body = await response.json()
        if (!active) return
        const list = Array.isArray(body.tasks) ? body.tasks : []
        const mine = list.find((x) => x && String(x.id) === String(sessionId)) || (body.task && body.task.id ? body.task : list[0])
        setTiming(mine ? { steps: mine.steps || 0, etaMin: mine.etaMin || 0, overMin: mine.overMin || 0, staleMin: mine.staleMin || 0, etaBasis: mine.etaBasis || 'prior', elapsedSec: mine.elapsedSec || 0 } : null)
      } catch (_caught) {
        // 时间面缺席不影响板本体（capability absence 降级）
      }
    }
    load()
    const interval = window.setInterval(load, 3000)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [sessionId])
  return timing
}


// v0.7.0 R2：下载子条。形态由 basis 定：stdout/board（有真值）画实际宽度，
// elapsed（只有动作记录）走 indeterminate 条纹 + 已用时长。**不拿随机数假扮百分比**。
// 后端不下发 download（关板 / showSubBar=false / 过期）时整行不渲染。
export function downloadRow(dl, t) {
  if (!dl || dl.active !== true) return null
  const basis = String(dl.basis || '')
  const raw = Number(dl.percent)
  const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : null
  const known = (basis === 'stdout' || basis === 'board') && pct !== null
  const verbKey = dl.kind === 'install' ? 'dlInstall' : (dl.kind === 'clone' ? 'dlClone' : (dl.kind === 'pull' ? 'dlPull' : 'dlDownload'))
  const secs = Math.max(0, Math.round(Number(dl.elapsedSec) || 0))
  const spent = secs >= 60 ? `${Math.round(secs / 60)} ${t('dlMinUnit')}` : `${secs} ${t('dlSecUnit')}`
  const basisKey = basis === 'stdout' ? 'dlBasisStdout' : (basis === 'board' ? 'dlBasisBoard' : 'dlBasisElapsed')
  const tip = [t(verbKey), dl.target || t('dlUnnamed'), dl.bytes, spent, t(basisKey)].filter(Boolean).join(' \u00b7 ')
  return h(
    'div',
    { className: 'pb-dock-dl', title: tip },
    h('span', { className: 'pb-dock-dl-ico' }, '\u2b07'),
    h('span', { className: known ? 'pb-dock-dl-bar' : 'pb-dock-dl-bar indeterminate' }, known ? h('i', { style: { width: `${pct}%` } }) : h('i')),
    known ? h('span', { className: 'pb-dock-dl-pct' }, `${pct}%`) : null,
    h('span', { className: 'pb-dock-dl-name' }, `${t(verbKey)} ${(dl.target || t('dlUnnamed'))}`),
    dl.background ? h('span', { className: 'pb-badge-bg' }, t('dlBackground')) : null,
    h('span', { className: 'pb-dock-dl-time' }, dl.bytes || spent),
  )
}


// 0.18.3 R21：goal 子对象取值（老快照没有这些字段时一律当空，不炸）。
export function goalInfoOf(snapshot, key) {
  const goal = snapshot && snapshot.goal
  if (!goal) return ''
  const value = goal[key]
  return typeof value === 'string' ? value : (Number.isFinite(value) ? value : '')
}


// 0.18.3 R21：原因码 → 可读文案。未知原因原样回显——宁可露出机器码，也不吞掉唯一的排障线索。
export function goalReasonLabel(reason, t) {
  const raw = String(reason || '')
  if (raw === 'preempt:user') return t('goalWhyPreempt')
  if (raw === 'no-edge') return t('goalWhyNoEdge')
  if (raw === 'official-goal') return t('goalWhyOfficial')
  if (raw === 'stall:watchdog') return t('goalWhyWatchdog')
  return raw
}


export function ProgressDock(props) {
  const t = makeT(props)
  const { sessionId } = props
  const { snapshot, error: readError, refresh } = useProgressData(sessionId)
  const timing = useUnionTiming(sessionId)
  const usageView = usageSummary(useSessionUsage(sessionId, props.usage))
  const [expanded, setExpanded] = useState(false)
  // 浮窗暂停/继续：请求在飞时禁用按钮，避免连点排两轮或反复切状态。
  const [goalBusy, setGoalBusy] = useState(false)

  useEffect(() => {
    setExpanded(false)
  }, [sessionId])

  if (!sessionId || !snapshot || !snapshot.items || snapshot.items.length === 0) return null

  const summary = snapshot.summary || { total: 0, done: 0, doing: 0, todo: 0, blocked: 0, percent: 0 }
  const items = snapshot.items
  const doing = items.find((item) => item.status === 'doing')
  const blocked = items.find((item) => item.status === 'blocked')
  const todo = items.find((item) => item.status === "todo")

  let focusLine = t('dockAllDone')
  if (doing) focusLine = `${t('doingTitle')}：${doing.title}`
  else if (blocked) focusLine = `${t('blockedTitle')}：${blocked.title}`
  else if (todo) focusLine = `${t('dockNext')}：${todo.title}`

  const sub = [`${summary.done}/${summary.total} ${t('doneCount')}`]
  // 0.18.0 R2：镜像自证行（板项超出官方 todo 上限时才有）——告诉看板的人「少了的那批在哪」。
  const mirrorLine = formatMirrorLine(snapshot.todo && snapshot.todo.mirrorReport, t)
  if (mirrorLine) sub.push(mirrorLine)
  if (summary.blocked) sub.push(`${summary.blocked} ${t('blockedCount')}`)
  // 全部完成时时间面（预计剩/已超预估/中断）没有意义——完成态只留计数与令牌用量。
  const allDone = summary.total > 0 && summary.done === summary.total
  if (!allDone && timing && timing.overMin > 0) sub.push(`${t('etaOver')} ${timing.overMin} min`)
  else if (!allDone && timing && timing.staleMin > 0) sub.push(`${t('staleTag')} ${timing.staleMin} min`)
  else if (!allDone && timing && timing.etaMin > 0) sub.push(`${t('etaLeft')} ${timing.etaMin} min`)
  if (snapshot.pendingUserChanges) sub.push(`${snapshot.pendingUserChanges} ${t('dockPending')}`)
  if (snapshot.enabled === false) sub.push(t('autoOff'))
  const goalPhase = snapshot.goal && snapshot.goal.phase ? String(snapshot.goal.phase) : ''
  const goalActive = goalPhase === 'active'
  const goalStopped = goalPhase === 'paused' || goalPhase === 'blocked'
  const goalPausedReason = goalInfoOf(snapshot, 'pausedReason')
  const goalBlockedReason = goalInfoOf(snapshot, 'blockedReason')
  // 0.18.3 R21：blocked 必须自证原因（面板可见 + 一键继续）；paused 仍只回显原因码。
  if (goalPhase === 'paused') sub.splice(1, 0, goalPausedReason ? `${t('goalPaused')}（${goalPausedReason}）` : t('goalPaused'))
  else if (goalPhase === 'blocked') sub.splice(1, 0, goalBlockedReason ? `${t('goalBlocked')}：${goalReasonLabel(goalBlockedReason, t)}` : t('goalBlocked'))
  // 0.18.3 R21：armed 但零轮在途时给一行诊断（灰字）——说明「在等什么、多久后重查」。
  const stallReason = goalInfoOf(snapshot, 'stallReason')
  const nextKickAt = Number(goalInfoOf(snapshot, 'nextKickAt')) || 0
  const stallArmed = Boolean(snapshot.goal) && snapshot.goal.activation === 'armed' && Number(snapshot.goal.currentRound) === 0
  const stallDiag = stallArmed && stallReason
    ? t('goalStallDiag')
      .replace('{why}', goalReasonLabel(stallReason, t))
      .replace('{sec}', String(Math.max(0, Math.ceil((nextKickAt - Date.now()) / 1000))))
    : ''
  if (usageView) sub.splice(1, 0, usageLabel(usageView))
  if (readError) sub.push(t('syncFailed'))
  sub.push(t('dockHint'))

  const enableAuto = async () => {
    await setAgentEnabled(sessionId, true)
    refresh()
  }

  const onGoalControl = async (action) => {
    if (goalBusy) return
    setGoalBusy(true)
    try {
      await controlGoal(sessionId, action)
    } finally {
      // 以宿主状态为准刷新，不靠本地猜停在哪个 phase。
      refresh()
      setGoalBusy(false)
    }
  }

  const openPanel = () => {
    try {
      props.openPanel?.()
    } catch (_error) {
      // The right sidebar tab stays the only surface for the board.
    }
  }

  const togglePanel = () => {
    try {
      props.togglePanel?.()
    } catch (_error) {
      // The right sidebar chrome remains available.
    }
  }

  const priority = { doing: 0, blocked: 1, todo: 2, done: 3 }
  const ordered = items
    .slice()
    .sort((a, b) => (priority[a.status] ?? 9) - (priority[b.status] ?? 9) || a.order - b.order)
    .slice(0, 8)

  return h(
    React.Fragment,
    null,
    h('style', null, CSS),
    h(
      'div',
      { className: 'pb-dock-wrap' },
      h(
        'div',
        { className: 'pb-dock' },
        h(
          'div',
          { className: 'pb-dock-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'pb-dock-main',
            title: t('dockHint'),
            onClick: togglePanel,
          },
          h('span', { className: 'pb-dock-percent' }, `${summary.percent}%`),
          h('span', { className: 'pb-dock-bar' }, h('i', { style: { width: `${summary.percent}%` } })),
          h(
            'span',
            { className: 'pb-dock-body' },
            h('span', { className: 'pb-dock-title' }, focusLine),
            h('span', { className: 'pb-dock-sub', title: usageView ? usageTooltip(usageView, t) : undefined }, sub.join(' · ')),
          ),
        ),
        h(
          'div',
          { className: 'pb-dock-actions' },
          readError
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'pb-dock-btn',
                  title: t('refresh'),
                  'aria-label': t('refresh'),
                  onClick: refresh,
                },
                '↻',
              )
            : null,
          snapshot.enabled === false
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'pb-dock-btn pb-dock-enable',
                  title: t('autoHint'),
                  onClick: enableAuto,
                },
                t('autoEnable'),
              )
            : null,
          goalActive
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'pb-dock-btn pb-dock-goal pb-dock-goal-pause',
                  title: t('dockPauseHint'),
                  'aria-label': t('dockPause'),
                  disabled: goalBusy,
                  onClick: () => onGoalControl('pause'),
                },
                t('dockPause'),
              )
            : null,
          goalStopped
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'pb-dock-btn pb-dock-goal pb-dock-goal-resume',
                  title: t('dockResumeHint'),
                  'aria-label': t('dockResume'),
                  disabled: goalBusy,
                  onClick: () => onGoalControl('resume'),
                },
                t('dockResume'),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'pb-dock-btn',
              onClick: () => setExpanded((value) => !value),
            },
            expanded ? t('dockCollapse') : t('dockExpand'),
          ),
          h(
            'button',
            { type: 'button', className: 'pb-dock-btn', onClick: openPanel },
            t('dockEdit'),
          ),
        ),
      ),
      stallDiag ? h('div', { className: 'pb-dock-goal-diag', title: stallDiag }, stallDiag) : null,
      downloadRow(snapshot.download, t),
      expanded
        ? h(
            'div',
            { className: 'pb-dock-expanded' },
            ordered.map((item) =>
              h(
                'div',
                { key: item.id, className: 'pb-dock-item' },
                h('i', { className: `pb-dock-dot ${item.status}` }),
                h('span', { className: 'pb-dock-item-title' }, item.title),
                h('span', { className: 'pb-dock-item-meta' }, `${item.percent}%`),
              ),
            ),
            h(
              'button',
              { type: 'button', className: 'pb-dock-more', onClick: openPanel },
              t('dockOpenFull'),
            ),
          )
        : null,
      ),
    ),
  )
}
