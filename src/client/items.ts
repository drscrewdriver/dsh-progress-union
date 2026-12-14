import React from 'react'
const h = React.createElement
import { useEffect, useState } from 'react'
import { makeT, statusLabel } from './core.js'
import { ensureUnionBoardStyle } from './settings.js'
import { CSS, STATUS_KEYS } from './styles.js'

/* 头部入口 + 编辑控件 + 任务卡 + 新建任务 + 分节容器。 */
export function ProgressNavIcon({ size = 20 }) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': true,
      style: { display: 'block' },
    },
    h('path', {
      d: 'M4 7.2h8.2M4 12h11.2M4 16.8h6.2',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
    }),
    h('circle', { cx: 18.1, cy: 7.2, r: 2.25, stroke: 'currentColor', strokeWidth: 1.7 }),
    h('path', {
      d: 'M17.2 7.2l.7.7 1.4-1.5',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
    h('circle', { cx: 18.1, cy: 16.8, r: 2.25, stroke: 'currentColor', strokeWidth: 1.7 }),
  )
}


/*
 * 内联兜底：.pb-header-btn 的样式来自插件 CSS，而这段 CSS 只在面板挂载时
 * 才进 DOM。头部按钮比面板先出现，没有兜底就会露出浏览器默认按钮
 * （浅底 + 边框 = 深色头部上的反色块）。这里把「不依赖样式表」的那层
 * 关键外壳写成内联 style 兜底；全局注入（ensureUnionBoardStyle）是主路径，
 * 两端任一到位都不会再露出默认按钮。
 */
export const HEADER_BTN_FALLBACK = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  padding: 0,
  border: '1px solid transparent',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--dsw-alias-label-secondary, currentColor)',
  cursor: 'pointer',
  lineHeight: 1,
  boxShadow: 'none',
  appearance: 'none',
  WebkitAppearance: 'none',
  font: 'inherit',
}


export function ProgressHeaderButtonInner(props) {
  const t = makeT(props)
  // 内联样式优先级高于样式表，hover 变色只能自己管：样式表没到场也要有反馈。
  const [hovered, setHovered] = useState(false)
  const style = hovered
    ? {
        ...HEADER_BTN_FALLBACK,
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.16))',
        color: 'var(--dsw-alias-label-primary, currentColor)',
      }
    : HEADER_BTN_FALLBACK
  return h(
    'button',
    {
      type: 'button',
      className: 'pb-header-btn',
      style,
      title: t('nav'),
      'aria-label': t('nav'),
      onMouseEnter: () => setHovered(true),
      onMouseLeave: () => setHovered(false),
      onClick: () => {
        try {
          // 快捷入口是开关：板已经在右栏展开时先收起，其余情况才打开。
          // togglePanel 缺失时退回旧行为（只打开），入口不因此变哑。
          const activate = props.togglePanel || props.openPanel
          activate?.()
        } catch (_error) {
          // The mini bar and sidebar remain available.
        }
      },
    },
    h(ProgressNavIcon, { size: 17 }),
  )
}


/*
 * 渲染期兜底：宿主的 utilities 是一行内联渲染的列表，本组件若在渲染中抛错
 * 会连带整排图标一起消失。错误边界把异常挡在入口内部（失败就渲染空），
 * 最坏表现是「这一枚不出现」，而不是「一排都不出现」。
 */
export class HeaderEntryBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error) {
    console.warn('[progress-union] header entry render failed', error)
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}


export function ProgressHeaderButton(props) {
  return h(HeaderEntryBoundary, null, h(ProgressHeaderButtonInner, props))
}


export function EditableText({ value, placeholder, onCommit, multiline, className, disabled, ariaLabel }) {
  const [draft, setDraft] = useState(value || '')
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setDraft(value || '')
  }, [value, focused])

  const commit = () => {
    setFocused(false)
    const next = draft.trim()
    setDraft(next)
    if (next !== (value || '')) onCommit(next)
  }

  const shared = {
    value: draft,
    placeholder,
    disabled,
    className,
    'aria-label': ariaLabel || placeholder,
    onFocus: () => setFocused(true),
    onChange: (event) => setDraft(event.target.value),
    onBlur: commit,
  }

  if (multiline) {
    return h('textarea', {
      ...shared,
      rows: 2,
      onKeyDown: (event) => {
        if (event.key === 'Escape') {
          setDraft(value || '')
          event.currentTarget.blur()
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      },
    })
  }

  return h('input', {
    ...shared,
    type: 'text',
    onKeyDown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.blur()
      }
      if (event.key === 'Escape') {
        setDraft(value || '')
        event.currentTarget.blur()
      }
    },
  })
}


export function PercentEditor({ value, onCommit, disabled, label }) {
  const [draft, setDraft] = useState(String(value))
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setDraft(String(value))
  }, [value, focused])

  const commit = () => {
    setFocused(false)
    const number = Number(draft)
    if (!Number.isFinite(number)) {
      setDraft(String(value))
      return
    }
    const next = Math.max(0, Math.min(100, Math.round(number)))
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return h(
    'label',
    { className: 'pb-percent', title: label },
    h('input', {
      type: 'number',
      min: 0,
      max: 100,
      step: 1,
      value: draft,
      disabled,
      'aria-label': label,
      onFocus: () => setFocused(true),
      onChange: (event) => setDraft(event.target.value),
      onBlur: commit,
      onKeyDown: (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      },
    }),
    h('span', null, '%'),
  )
}


export function ItemCard({ item, t, disabled, canMoveUp, canMoveDown, onPatch, onRemove, onMove }) {
  const [showNote, setShowNote] = useState(Boolean(item.note))
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    if (item.note) setShowNote(true)
  }, [item.note])
  useEffect(() => {
    setConfirmDelete(false)
  }, [item.status, item.title])

  return h(
    'article',
    { className: `pb-item pb-${item.status}` },
    h(
      'div',
      { className: 'pb-item-head' },
      h(
        'select',
        {
          className: `pb-status pb-s-${item.status}`,
          value: item.status,
          disabled,
          'aria-label': t('statusTodo'),
          onChange: (event) => onPatch({ status: event.target.value }),
        },
        STATUS_KEYS.map((status) =>
          h('option', { key: status, value: status }, statusLabel(t, status)),
        ),
      ),
      h(EditableText, {
        value: item.title,
        placeholder: t('titlePh'),
        disabled,
        className: 'pb-input pb-title-input',
        ariaLabel: t('titlePh'),
        onCommit: (value) => onPatch({ title: value }),
      }),
      h(PercentEditor, {
        value: item.percent,
        disabled,
        label: t('percent'),
        onCommit: (value) => onPatch({ percent: value }),
      }),
      h(
        'div',
        { className: 'pb-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'pb-btn pb-icon-btn',
            title: t('moveUp'),
            'aria-label': t('moveUp'),
            disabled: disabled || !canMoveUp,
            onClick: () => onMove(-1),
          },
          '↑',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'pb-btn pb-icon-btn',
            title: t('moveDown'),
            'aria-label': t('moveDown'),
            disabled: disabled || !canMoveDown,
            onClick: () => onMove(1),
          },
          '↓',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `pb-btn pb-icon-btn ${confirmDelete ? 'pb-btn-danger' : ''}`,
            title: confirmDelete ? t('confirmDelete') : t('delete'),
            'aria-label': confirmDelete ? t('confirmDelete') : t('delete'),
            disabled,
            onClick: () => {
              if (confirmDelete) {
                setConfirmDelete(false)
                onRemove()
              } else {
                setConfirmDelete(true)
              }
            },
          },
          confirmDelete ? '!' : '×',
        ),
      ),
    ),
    h(
      'div',
      { className: 'pb-subgrid' },
      h(
        'label',
        null,
        h('span', { className: 'pb-field-label' }, t('current')),
        h(EditableText, {
          value: item.current,
          placeholder: t('currentPh'),
          disabled,
          className: 'pb-input',
          ariaLabel: t('current'),
          onCommit: (value) => onPatch({ current: value }),
        }),
      ),
      h(
        'label',
        null,
        h('span', { className: 'pb-field-label' }, t('next')),
        h(EditableText, {
          value: item.next,
          placeholder: t('nextPh'),
          disabled,
          className: 'pb-input',
          ariaLabel: t('next'),
          onCommit: (value) => onPatch({ next: value }),
        }),
      ),
    ),
    h(
      'label',
      { className: 'pb-approach-label' },
      h('span', { className: 'pb-field-label' }, t('approach')),
      h(EditableText, {
        value: item.approach || '',
        placeholder: t('approachPh'),
        disabled,
        multiline: true,
        className: 'pb-approach',
        ariaLabel: t('approach'),
        onCommit: (value) => onPatch({ approach: value }),
      }),
    ),
    showNote
      ? h(EditableText, {
          value: item.note,
          placeholder: t('notePh'),
          disabled,
          multiline: true,
          className: 'pb-note',
          ariaLabel: t('note'),
          onCommit: (value) => onPatch({ note: value }),
        })
      : null,
    h(
      'div',
      { className: 'pb-meta' },
      h(
        'div',
        { className: 'pb-meta-left' },
        h('span', { className: 'pb-by' }, item.updatedBy === 'user' ? t('you') : t('agent')),
        h('span', null, new Date(item.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
        h(
          'button',
          {
            type: 'button',
            className: 'pb-note-toggle',
            onClick: () => setShowNote((visible) => !visible),
          },
          showNote ? t('hideNote') : t('addNote'),
        ),
      ),
      h('span', null, `${item.percent}%`),
    ),
  )
}


export function AddTask({ t, disabled, onAdd }) {
  const [title, setTitle] = useState('')
  const [adding, setAdding] = useState(false)

  const submit = async (event) => {
    event.preventDefault()
    const next = title.trim()
    if (!next || adding) return
    setAdding(true)
    try {
      const ok = await onAdd(next)
      if (ok) setTitle('')
    } finally {
      setAdding(false)
    }
  }

  return h(
    'form',
    { className: 'pb-add', onSubmit: submit },
    h('input', {
      className: 'pb-input',
      type: 'text',
      value: title,
      placeholder: t('addPlaceholder'),
      disabled: disabled || adding,
      'aria-label': t('addPlaceholder'),
      onChange: (event) => setTitle(event.target.value),
    }),
    h(
      'button',
      { className: 'pb-btn pb-btn-primary', type: 'submit', disabled: disabled || adding || !title.trim() },
      adding ? t('adding') : t('add'),
    ),
  )
}


export function Section({ title, count, hint, children }) {
  return h(
    'section',
    { className: 'pb-section' },
    h(
      'div',
      { className: 'pb-section-head' },
      h('h2', { className: 'pb-section-title' }, title),
      h('span', { className: 'pb-section-count' }, String(count)),
    ),
    hint ? h('p', { className: 'pb-blocked-hint' }, hint) : null,
    h('div', { className: 'pb-list' }, children),
  )
}
