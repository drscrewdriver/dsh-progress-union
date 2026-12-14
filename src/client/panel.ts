import React from 'react'
const h = React.createElement
import { useCallback, useEffect, useRef, useState } from 'react'
import { broadcastProgress, errorText, formatCny, formatMirrorLine, formatTokens, makeT, postChanges, setAgentEnabled, setPanelActive, statusLabel, usageSummary, usageTooltip, useSessionUsage } from './core.js'
import { useProgressData } from './dock.js'
import { AddTask, EditableText, PercentEditor } from './items.js'
import { LlmOpsBlock } from './ops.js'
import { LlmAssistNotice } from './settings.js'
import { CSS, STATUS_KEYS } from './styles.js'

/* 侧栏任务卡编辑器 + 右栏 / better-sidebar 页签的完整面板。 */
export function SideTaskEditor({ item, t, disabled, onPatch }) {
  const [showNote, setShowNote] = useState(Boolean(item.note))
  useEffect(() => {
    if (item.note) setShowNote(true)
  }, [item.note])

  return h(
    'div',
    { className: 'pb-side-card' },
    h(
      'div',
      { className: 'pb-side-task-head' },
      h(
        'select',
        {
          className: `pb-status pb-s-${item.status}`,
          value: item.status,
          disabled,
          'aria-label': t('statusTodo'),
          onChange: (event) => onPatch({ status: event.target.value }),
        },
        STATUS_KEYS.map((status) => h('option', { key: status, value: status }, statusLabel(t, status))),
      ),
      h(EditableText, {
        value: item.title,
        placeholder: t('titlePh'),
        disabled,
        className: 'pb-side-input',
        ariaLabel: t('titlePh'),
        onCommit: (value) => onPatch({ title: value }),
      }),
      h(PercentEditor, {
        value: item.percent,
        disabled,
        label: t('percent'),
        onCommit: (value) => onPatch({ percent: value }),
      }),
    ),
    h('div', { className: 'pb-side-bar' }, h('i', { style: { width: `${item.percent}%` } })),
    h(
      'label',
      { className: 'pb-side-field' },
      h('span', { className: 'pb-field-label' }, t('current')),
      h(EditableText, {
        value: item.current,
        placeholder: t('currentPh'),
        disabled,
        className: 'pb-side-input',
        ariaLabel: t('current'),
        onCommit: (value) => onPatch({ current: value }),
      }),
    ),
    h(
      'label',
      { className: 'pb-side-field' },
      h('span', { className: 'pb-field-label' }, t('approach')),
      h(EditableText, {
        value: item.approach || '',
        placeholder: t('approachPh'),
        disabled,
        multiline: true,
        className: 'pb-side-textarea',
        ariaLabel: t('approach'),
        onCommit: (value) => onPatch({ approach: value }),
      }),
    ),
    h(
      'label',
      { className: 'pb-side-field' },
      h('span', { className: 'pb-field-label' }, t('next')),
      h(EditableText, {
        value: item.next,
        placeholder: t('nextPh'),
        disabled,
        className: 'pb-side-input',
        ariaLabel: t('next'),
        onCommit: (value) => onPatch({ next: value }),
      }),
    ),
    showNote
      ? h(EditableText, {
          value: item.note,
          placeholder: t('notePh'),
          disabled,
          multiline: true,
          className: 'pb-side-textarea',
          ariaLabel: t('note'),
          onCommit: (value) => onPatch({ note: value }),
        })
      : h(
          'button',
          {
            type: 'button',
            className: 'pb-side-link',
            style: { marginTop: '6px' },
            onClick: () => setShowNote(true),
          },
          t('addNote'),
        ),
  )
}

export function ProgressSidePanel(props) {
  const t = makeT(props)
  const { sessionId } = props
  const { snapshot, setSnapshot, error: readError, lastSyncAt, refresh } = useProgressData(sessionId)
  const usageView = usageSummary(useSessionUsage(sessionId, props.usage))
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const revisionRef = useRef(0)

  useEffect(() => {
    if (!sessionId) return undefined
    // Opening the board enables agent updates for this session. There is
    // deliberately no cleanup: collapsing the sidebar, switching tabs or
    // opening the full main panel must not silently disable the tool.
    setPanelActive(sessionId, true)
    return undefined
  }, [sessionId])

  const enableAuto = async () => {
    await setAgentEnabled(sessionId, true)
    refresh()
  }

  useEffect(() => {
    revisionRef.current = snapshot?.revision ?? 0
  }, [snapshot?.revision])

  const mutate = useCallback(
    async (changes) => {
      if (!sessionId) return false
      setSaving(true)
      setActionError('')
      try {
        let result = await postChanges(sessionId, revisionRef.current, changes)
        if (result.response.status === 409 && result.body?.snapshot) {
          revisionRef.current = result.body.snapshot.revision
          setSnapshot(result.body.snapshot)
          result = await postChanges(sessionId, revisionRef.current, changes)
        }
        const { response, body } = result
        if (!response.ok || !body || body.ok === false) {
          if (body?.snapshot) {
            revisionRef.current = body.snapshot.revision
            setSnapshot(body.snapshot)
          }
          throw new Error(body?.error || `HTTP ${response.status}`)
        }
        revisionRef.current = body.revision
        setSnapshot(body)
        broadcastProgress(sessionId, body)
        const addedTitles = (Array.isArray(changes) ? changes : [])
          .filter((change) => change && !change.id && !change.remove && typeof change.title === 'string')
          .map((change) => change.title.trim())
          .filter(Boolean)
        if (addedTitles.length > 0 && body.notified !== true && body.noticeMerged !== true) {
          // v0.7.0 R4：服务端已经把「板结构变了」递进输入队列（notified=true）、或本回合
          // 已经提醒过被合并（noticeMerged=true）时，客户端不再另发一条 wake
          // 消息 —— 同一次改板在队列里只留一条。
          props.wakeAgent?.(
            sessionId,
            `我在进度板新增了任务。请按新任务推进。`,
          )
        }
        return true
      } catch (caught) {
        setActionError(errorText(caught))
        return false
      } finally {
        setSaving(false)
      }
    },
    [sessionId, setSnapshot],
  )

  // v0.7.0 R3：侧边栏 LLM 操作落盘后，直接拿 /ops 回执里的 snapshot 刷新本板
  // （不再多发一次 GET），同时广播给 dock/头部按钮。
  const applyRemoteSnapshot = useCallback(
    (snap) => {
      if (!snap) return
      if (typeof snap.revision === 'number') revisionRef.current = snap.revision
      setSnapshot(snap)
      broadcastProgress(sessionId, snap)
    },
    [sessionId, setSnapshot],
  )


  const items = snapshot?.items || []
  const latestDone = items
    .filter((item) => item.status === 'done')
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  const otherDone = items
    .filter((item) => item.status === 'done' && item.id !== latestDone?.id)
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const current = items.find((item) => item.status === 'doing') || items.find((item) => item.status === 'blocked')
  const pending = items.filter(
    (item) => (item.status === 'todo' || item.status === 'blocked') && item.id !== current?.id,
  )

  if (!sessionId) {
    return h(
      'div',
      { className: 'pb-side' },
      h('style', null, CSS),
      h('div', { className: 'pb-side-empty' }, t('noSessionBody')),
    )
  }

  const mirrorLine = formatMirrorLine(snapshot?.todo?.mirrorReport, t)

  return h(
    React.Fragment,
    null,
    h('style', null, CSS),
    h(
      'div',
      { className: 'pb-side' },
      h(
        'div',
        { className: 'pb-side-head' },
        h('h2', { className: 'pb-side-title' }, t('nav')),
        h(
          'div',
          { className: 'pb-side-head-actions' },
          h(
            'button',
            {
              type: 'button',
              className: snapshot?.enabled === false ? 'pb-btn pb-btn-primary' : 'pb-btn',
              title: t('autoHint'),
              onClick: async () => {
                await setAgentEnabled(sessionId, snapshot?.enabled === false)
                refresh()
              },
            },
            snapshot?.enabled === false ? t('autoOff') : t('autoOn'),
          ),
        ),
      ),
      h('p', { className: 'pb-side-sub' }, t('subtitle')),
      mirrorLine
        ? h('p', { className: 'pb-side-sub pb-side-mirror', title: t('mirrorHiddenHint') }, mirrorLine)
        : null,
      snapshot?.restoredFrom
        ? h(
            'div',
            { className: 'pb-side-restore' },
            t('sideRestore')
              .replace('{seq}', String(snapshot.restoredFrom.seq))
              .replace('{revision}', String(snapshot.restoredFrom.revision))
              .replace('{n}', String(snapshot.restoredFrom.items || 0)),
          )
        : null,
      readError ? h('div', { className: 'pb-side-error' }, `${t('readError')}${readError}`) : null,
      h(LlmAssistNotice, { assistant: snapshot?.assistant, t: props.t }),
      actionError ? h('div', { className: 'pb-side-error' }, `${t('saveError')}${actionError}`) : null,
      usageView
        ? h(
            'div',
            { className: 'pb-usage', title: usageTooltip(usageView, t) },
            h('span', { className: 'pb-usage-label' }, t('usageTotal')),
            h('b', null, `${formatTokens(usageView.total)} tok`),
            usageView.cost == null
              ? null
              : h('span', { className: 'pb-usage-cost' }, `≈ ${formatCny(usageView.cost)}`),
          )
        : null,
      snapshot?.enabled === false
        ? h(
            'div',
            { className: 'pb-side-error' },
            `${t('autoWarn')} `,
            h('button', { type: 'button', className: 'pb-side-link', onClick: enableAuto }, t('autoEnable')),
          )
        : null,
      !snapshot
        ? h('div', { className: 'pb-loading' }, t('loading'))
        : h(
            React.Fragment,
            null,
            h(
              'section',
              { className: 'pb-side-section' },
              h(
                'div',
                { className: 'pb-side-label' },
                h('span', null, t('sideCompleted')),
                h('span', null, `${items.filter((item) => item.status === 'done').length}`),
              ),
              latestDone
                ? h(
                    'div',
                    { className: 'pb-side-card pb-side-done-card' },
                    h(
                      'div',
                      { className: 'pb-side-task-head' },
                      h('span', { className: 'pb-side-check' }, '✓'),
                      h('span', { className: 'pb-side-done-title' }, latestDone.title),
                      h('span', { className: 'pb-side-meta' }, '100%'),
                    ),
                    latestDone.approach
                      ? h(
                          'div',
                          { className: 'pb-side-detail-line' },
                          h('b', null, t('approach')),
                          `：${latestDone.approach}`,
                        )
                      : null,
                    latestDone.note ? h('p', { className: 'pb-side-note' }, latestDone.note) : null,
                    h(
                      'div',
                      { className: 'pb-side-detail-line' },
                      `${t('lastUpdate')} ${new Date(latestDone.updatedAt).toLocaleString()}`,
                    ),
                  )
                : h('div', { className: 'pb-side-empty' }, t('sideEmptyDone')),
              otherDone.length
                ? h(
                    'details',
                    { className: 'pb-side-done-all' },
                    h('summary', null, `${t('sideAllDone')} (${otherDone.length})`),
                    otherDone.map((item) =>
                      h(
                        'details',
                        { key: item.id, className: 'pb-side-done-item' },
                        h(
                          'summary',
                          null,
                          h('span', { className: 'pb-side-check' }, '✓'),
                          h('span', { className: 'pb-side-done-title' }, item.title),
                          h('span', { className: 'pb-side-meta' }, '100%'),
                        ),
                        item.approach
                          ? h(
                              'div',
                              { className: 'pb-side-detail-line' },
                              h('b', null, t('approach')),
                              `：${item.approach}`,
                            )
                          : null,
                        item.note ? h('p', { className: 'pb-side-note' }, item.note) : null,
                        h(
                          'div',
                          { className: 'pb-side-detail-line' },
                          `${t('lastUpdate')} ${new Date(item.updatedAt).toLocaleString()}`,
                        ),
                      ),
                    ),
                  )
                : null,
            ),
            h(
              'section',
              { className: 'pb-side-section' },
              h(
                'div',
                { className: 'pb-side-label' },
                h('span', null, t('sideDetails')),
                current ? h('span', null, `${current.percent}%`) : null,
              ),
              current
                ? h(SideTaskEditor, {
                    key: current.id,
                    item: current,
                    t,
                    disabled: saving,
                    onPatch: (fields) => mutate([{ id: current.id, ...fields }]),
                  })
                : h('div', { className: 'pb-side-empty' }, t('noDoing')),
            ),
            h(
              'section',
              { className: 'pb-side-section' },
              h(
                'div',
                { className: 'pb-side-label' },
                h('span', null, t('sidePending')),
                h('span', null, `${pending.length}`),
              ),
              pending.length
                ? pending.map((item) =>
                    h(SideTaskEditor, {
                      key: item.id,
                      item,
                      t,
                      disabled: saving,
                      onPatch: (fields) => mutate([{ id: item.id, ...fields }]),
                    }),
                  )
                : h('div', { className: 'pb-side-empty' }, t('sideEmptyPending')),
            ),
            h(AddTask, {
              t,
              disabled: saving,
              onAdd: (title) =>
                mutate([{ title, status: 'todo', percent: 0, current: '', next: '', approach: '', note: '' }]),
            }),
            h(LlmOpsBlock, {
              t,
              sessionId,
              disabled: saving,
              onApplied: applyRemoteSnapshot,
              onError: setActionError,
              tidy: snapshot.tidy,
              doneCount: items.filter((item) => item.status === 'done').length,
              onRefresh: refresh,
            }),
            h(
              'footer',
              { className: 'pb-side-footer' },
              h('button', { type: 'button', className: 'pb-side-link', onClick: refresh }, t('refresh')),
              h('span', null, `${t('revision')} ${snapshot.revision}`),
              h(
                'span',
                null,
                `${t('lastSync')} ${
                  lastSyncAt
                    ? new Date(lastSyncAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : '—'
                }`,
              ),
              h('span', null, snapshot.persistent ? t('saved') : t('memoryOnly')),
            ),
            // star 快车道行（内联手写，_tools/star-row 阶梯；改本段无效，回 gens/inline.star-panel.js 真源）
            h('div', {
              key: 'dsh-star-panel',
              ref: (n) => { if (n && !n.firstChild && window.__StarPanel) n.appendChild(window.__StarPanel.mount()) },
            }),
          ),
    ),
  )
}
