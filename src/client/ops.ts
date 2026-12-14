import React from 'react'
const h = React.createElement
import { useEffect, useRef, useState } from 'react'
import { API, errorText, formatTidyLine } from './core.js'
import { pickerModelFor, pickerModelsOf, pickerOptions } from './settings.js'

/* 侧边栏「LLM 操作」块。 */
// v0.7.0 R3：侧边栏「LLM 操作」小块。选模型口径学 prime-memory——provider/model
// 两个下拉由 GET /ops/providers 喂（宿主没给 llm 服务时退回「沿用设置页」）。
// 三个动作一律 POST /ops，结果就地写回本板（onApplied），不新开顶级标签。
// v0.7.9：「校验」不再是按钮——板面体检随每次回答自动跑，输出不合格服务端直接打回重问。
export const OPS_ACTIONS = [
  ['refine', 'opsRefine'],
  ['mutate', 'opsMutate'],
  ['ask', 'opsAsk'],
]


export async function postOps(payload) {
  const response = await fetch(`${API}/ops`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = await response.json().catch(() => null)
  return { response, body }
}


// ops 开关位的重探间隔：比快照轮询慢一档（省一次宿主 listProviders），
// 但足够让设置页拨完开关后无需重挂载就跟上。
export const OPS_POLL_MS = 15000


export async function fetchOpsProviders() {
  const response = await fetch(`${API}/ops/providers`, { method: 'GET', credentials: 'same-origin' })
  const body = await response.json().catch(() => null)
  return {
    providers: body && Array.isArray(body.providers) ? body.providers : [],
    default: body && body.default ? body.default : null,
    // 宿主侧 ops.enabled=false 时的整块开关信号（旧版回执没这个字段 = 未关）。
    disabled: !!(body && body.disabled === true),
    // v0.8.0：白名单链为空 = 未钉定。块照常渲染，但按钮禁用 + 给引导文案。
    unconfigured: !!(body && body.unconfigured === true),
  }
}


export function opsIdOf(m) {
  return String(m && typeof m === 'object' ? (m.id ?? m.value ?? m.label ?? '') : (m || ''))
}


export function opsLabelOf(m) {
  return String(m && typeof m === 'object' ? (m.label || m.id || '') : (m || ''))
}


/** 候选后面挂「本地 / 云端」标记（服务端名字判定的结果，只作提示不作裁决）。 */
export function opsModelLabel(t, m) {
  const base = opsLabelOf(m)
  if (!m || typeof m !== 'object' || m.local === undefined || !base) return base
  return `${base} · ${t(m.local ? 'opsLocalTag' : 'opsCloudTag')}`
}


/**
 * 把 /ops 回执拆成两区：think = 模型给的一句话理由，text = 结论区。
 * kind 只决定结论区左边条颜色（ok / warn / bad）。
 * 体检结论不再单独占一个按钮：refine/mutate 回执里的 validation 顺利通过时
 * 不占输出区，只有硬错或提醒才落进结论；op=validate（仅剩外部/单测在用）依旧给结论。
 */
export function opsOutcome(t, json) {
  // 0.18.0 R4：思考区优先用 reasoning（完整推理），没有才退回一句 thinking。
  const think = String(json.reasoning || json.thinking || '').trim()
  const v = json.validation && typeof json.validation === 'object' ? json.validation : null
  const answer = String(json.answer || '').trim()
  const changed = Array.isArray(json.changes) ? json.changes.length : 0
  // 0.18.0 R4：删除拦截已有专行（droppedRemoves），warning 里同一句不再重复。
  const dropped = Array.isArray(json.droppedRemoves) ? json.droppedRemoves.length : 0
  const notes = [].concat(json.warnings || []).filter((line) => !/^已丢弃 \d+ 条删除/.test(String(line)))
  const lines = v ? [].concat(v.errors || [], v.warnings || []) : []
  const verdict = v && (json.op === 'validate' || v.ok !== true || lines.length > 0)
    ? `${v.ok ? t('opsValidOk') : t('opsValidBad')} · ${Number(v.count) || 0} ${t('opsItemsUnit')}`
    : ''
  const retried = Number(json.attempts) > 1 ? `${t('opsRetried')} ${Number(json.attempts) - 1}` : ''
  // v0.8.0：降级过才报一行（哪条路由真正服了这次动作），一次过不占输出区。
  const downgraded = Number(json.routeIndex) > 0
    ? t('opsRouteDowngraded').replace('N', String(Number(json.routeIndex) + 1))
    : ''
  // v0.9.0：计划原料到底有没有喂进去必须可见 —— 否则用户分不出
  // 「模型读不到文件」与「模型拿到了但答不上」，也分不清点名落空与命中。
  const pl = json.plan && typeof json.plan === 'object' ? json.plan : null
  const grounded = pl && pl.ok && pl.slug
    ? `${t('opsPlanGrounded')} ${pl.slug}/${pl.file} · ${pl.done}/${pl.total} · ${t('opsPlanPending')} ${Number(pl.listed) || 0}${pl.truncated ? ` ${t('opsPlanTruncated')}` : ''}`
    : (pl && pl.ok === false && pl.asked ? `${t('opsPlanMiss')} ${pl.asked}` : '')
  const filler = (answer || changed || json.op === 'validate') ? '' : t('opsNoChanges')
  const effort = String(json.effort || '').trim() ? t('opsEffort').replace('{v}', String(json.effort)) : ''
  const droppedLine = dropped > 0 ? t('opsDropped').replace('{n}', String(dropped)) : ''
  const text = [filler, answer, verdict, retried, downgraded, grounded, effort, droppedLine, notes.join('\n'), lines.join('\n')].filter(Boolean).join('\n')
  const kind = v && v.ok !== true ? 'bad' : (notes.length || lines.length || dropped > 0 ? 'warn' : 'ok')
  // 0.18.0 R4：ops 批次号（含删除时才给）——面板据此给「撤销本次改动」。
  return { think, kind, text, undoBatchId: String(json.undoBatchId || ''), applied: json.applied === true }
}


export function LlmOpsBlock({ t, sessionId, disabled, onApplied, onError, tidy, onRefresh, doneCount }) {
  const [providers, setProviders] = useState([])
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState('')
  const [out, setOut] = useState(null)
  const [off, setOff] = useState(false)
  // 白名单链为空（未钉定路由）：块照常渲染，但三个动作一律禁用 + 给引导文案。
  const [unconf, setUnconf] = useState(false)
  const primed = useRef(false)

  // 开关位不能只信首帧：ops.enabled 是 volatile，设置页改完服务端立刻 403/放行，
  // 但客户端若在挂载前就拿到旧值，块会一直缺席（或一直留着）。因此按 OPS_POLL_MS
  // 重探一次，并只在首次探测时回填默认 provider/model，避免覆掉用户手选。
  useEffect(() => {
    let alive = true
    const probe = () => {
      fetchOpsProviders()
        .then((data) => {
          if (!alive) return
          if (data.disabled) {
            setOff(true)
            return
          }
          // 改回开：块得自己回来，不能等重挂载。
          setOff(false)
          setProviders(data.providers)
          setUnconf(data.unconfigured)
          if (primed.current) return
          primed.current = true
          const d = data.default || {}
          if (d.provider) setProvider(String(d.provider))
          if (d.model) setModel(String(d.model))
        })
        .catch(() => {})
    }
    probe()
    const timer = setInterval(probe, OPS_POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [sessionId])

  // 未钉定时连输入一起锁住：避免用户写完一句指令才撞 403。
  const locked = Boolean(disabled) || unconf

  // 数据源是 /ops/providers（形状与 /ops/catalog 略异），先归一到 picker 口径，
  // 再共用 pickerOptions / pickerModelFor，避免第三份「换 provider 带 model」。
  const pickerProviders = providers.map((p) => ({
    id: p.id,
    label: opsModelLabel(t, p) || p.id,
    modelsAvailable: Array.isArray(p.models),
    models: (Array.isArray(p.models) ? p.models : []).map((m) => ({ id: opsIdOf(m), label: opsModelLabel(t, m) })),
  }))
  const modelList = pickerModelsOf(pickerProviders, provider)

  const pickProvider = (id) => {
    setProvider(id)
    setModel(pickerModelFor(pickerProviders, id, model))
  }

  const run = async (op) => {
    if (busy || !sessionId || unconf) return
    setBusy(op)
    setOut(null)
    try {
      const { response, body } = await postOps({
        sessionId,
        op,
        question: question.trim(),
        ...(provider && model ? { provider, model } : {}),
      })
      if (!response.ok || !body || body.ok === false) {
        throw new Error((body && body.error) || `HTTP ${response.status}`)
      }
      const digest = opsOutcome(t, body)
      setOut(digest)
      if (body.applied === true && body.snapshot) onApplied(body.snapshot)
    } catch (caught) {
      const message = errorText(caught)
      setOut({ kind: 'bad', text: message })
      onError(message)
    } finally {
      setBusy('')
    }
  }

  // 0.18.2 R1：清理已完成 = 零 LLM 的确定性集合动作（服务端 planPrune + 单批原子删除 + 撤销批次）。
  // 板满 50 槽、done 堆成山时，这颗按钮就是「不用背 id、不用调模型」的出口。
  const [pruneBusy, setPruneBusy] = React.useState(false)
  async function runPrune() {
    if (pruneBusy || disabled || !sessionId) return
    setPruneBusy(true)
    setOut(null)
    try {
      const { response, body } = await postOps({ sessionId, op: 'prune' })
      if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || ('HTTP ' + response.status))
      const digest = opsOutcome(t, body)
      // 板面自证：清掉 0 项时把服务端给的理由（保留 N / 计划未勾 N）原样透出。
      setOut(digest)
      if (body.applied === true && body.snapshot) onApplied(body.snapshot)
      else if (typeof onRefresh === 'function') onRefresh()
    } catch (caught) {
      const message = errorText(caught)
      setOut({ kind: 'bad', text: message })
      onError(message)
    } finally {
      setPruneBusy(false)
    }
  }

  const tidyLine = formatTidyLine(tidy, t)
  const [tidyBusy, setTidyBusy] = React.useState(false)
  const [undoBusy, setUndoBusy] = React.useState(false)
  async function runTidy() {
    if (tidyBusy || disabled || !sessionId) return
    setTidyBusy(true)
    setOut(null)
    try {
      const { response, body } = await postOps({ sessionId, op: 'tidy' })
      if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || ('HTTP ' + response.status))
      setOut({ kind: 'ok', text: String(body.answer || '') })
      if (body.applied === true && body.snapshot) onApplied(body.snapshot)
      else if (typeof onRefresh === 'function') onRefresh()
    } catch (caught) {
      const message = errorText(caught)
      setOut({ kind: 'bad', text: message })
      onError(message)
    } finally {
      setTidyBusy(false)
    }
  }
  async function undoLastTidy() {
    if (tidyBusy || disabled || !sessionId || !tidy || !tidy.lastBatchId) return
    setTidyBusy(true)
    setOut(null)
    try {
      const response = await fetch(API + '/tidy/undo', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, batchId: tidy.lastBatchId }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status))
      setOut({ kind: 'ok', text: t('tidyUndoDone') })
      if (typeof onRefresh === 'function') onRefresh()
    } catch (caught) {
      const message = errorText(caught)
      setOut({ kind: 'bad', text: message })
      onError(message)
    } finally {
      setTidyBusy(false)
    }
  }

  // 0.18.0 R4：ops 误删可整批撤销——批次号来自回执，服务端按 before 快照逐字还原。
  async function undoOpsBatch() {
    if (undoBusy || disabled || !sessionId || !out || !out.undoBatchId) return
    setUndoBusy(true)
    try {
      const response = await fetch(API + '/ops/undo', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, batchId: out.undoBatchId }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status))
      setOut({ kind: 'ok', text: t('opsUndoDone') })
      if (typeof onRefresh === 'function') onRefresh()
      else if (body.snapshot) onApplied(body.snapshot)
    } catch (caught) {
      const message = errorText(caught)
      setOut({ kind: 'bad', text: message })
      onError(message)
    } finally {
      setUndoBusy(false)
    }
  }

  const pruneButton = h(
    'button',
    {
      key: 'prune',
      type: 'button',
      className: 'pb-btn',
      disabled: Boolean(busy) || pruneBusy || disabled || doneCount <= 0,
      title: t('opsPruneHint'),
      onClick: () => { void runPrune() },
    },
    pruneBusy ? t('opsBusy') : t('opsPrune').replace('{n}', String(doneCount)),
  )

  // 0.18.2：清理已完成不花 token、不需要模型——ops 关了也保留这颗按钮，
  // 否则「板堆满想清」的人会撞在一个整块消失的开关上。
  if (off) {
    return h(
      'section',
      { className: 'pb-ops' },
      h(
        'div',
        { className: 'pb-ops-head' },
        h('span', { className: 'pb-ops-title' }, t('opsTitle')),
        h('span', { className: 'pb-ops-hint' }, t('opsPruneHint')),
      ),
      h('div', { className: 'pb-ops-btns' }, pruneButton),
      out && out.text ? h(
        'div',
        { className: out.kind === 'ok' ? 'pb-ops-out' : `pb-ops-out ${out.kind}` },
        out.text,
      ) : null,
    )
  }

  return h(
    'section',
    { className: 'pb-ops' },
    h(
      'div',
      { className: 'pb-ops-head' },
      h('span', { className: 'pb-ops-title' }, t('opsTitle')),
      h('span', { className: 'pb-ops-hint' }, t('opsHint')),
    ),
    unconf
      // 未钉定：不给「沿用设置页」这种误导选项，直接说清该去哪配。
      ? h('div', { className: 'pb-ops-note' }, t('opsUnconfigured'))
      : h(
        'div',
        { className: 'pb-ops-row' },
        h(
          'label',
          { className: 'pb-ops-field' },
          h('span', null, t('opsProvider')),
          h(
            'select',
            {
              className: 'pb-ops-select',
              value: provider,
              disabled: Boolean(busy) || locked || providers.length === 0,
              'aria-label': t('opsProvider'),
              onChange: (event) => pickProvider(event.target.value),
            },
            pickerOptions(pickerProviders, provider, t('setUnregistered')),
          ),
        ),
        h(
          'label',
          { className: 'pb-ops-field' },
          h('span', null, t('opsModel')),
          h(
            'select',
            {
              className: 'pb-ops-select',
              value: model,
              disabled: Boolean(busy) || locked || modelList.length === 0,
              'aria-label': t('opsModel'),
              onChange: (event) => setModel(event.target.value),
            },
            pickerOptions(modelList, model, t('setUnregistered')),
          ),
        ),
      ),
    h('input', {
      className: 'pb-ops-input',
      type: 'text',
      value: question,
      placeholder: t('opsQuestion'),
      'aria-label': t('opsQuestion'),
      disabled: Boolean(busy) || locked,
      onChange: (event) => setQuestion(event.target.value),
      onKeyDown: (event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) run('mutate')
      },
    }),
    h(
      'div',
      { className: 'pb-ops-btns' },
      OPS_ACTIONS.map((pair) => h(
        'button',
        {
          key: pair[0],
          type: 'button',
          className: pair[0] === 'refine' ? 'pb-btn pb-btn-primary' : 'pb-btn',
          disabled: Boolean(busy) || locked,
          onClick: () => run(pair[0]),
        },
        busy === pair[0] ? t('opsBusy') : t(pair[1]),
      )),
      pruneButton,
    ),
    tidyLine ? h(
      'div',
      { className: 'pb-ops-tidy' },
      h('span', { className: 'pb-ops-area-label' }, t('tidyTitle')),
      h('div', { className: 'pb-ops-tidy-line' }, tidyLine),
      h(
        'div',
        { className: 'pb-ops-btns' },
        tidy && tidy.pending && Number(tidy.pendingCount) > 0 ? h(
          'button',
          {
            type: 'button',
            className: 'pb-btn pb-btn-primary',
            disabled: Boolean(busy) || tidyBusy || disabled,
            onClick: () => { void runTidy() },
          },
          tidyBusy ? t('opsBusy') : t('tidyApply').replace('{n}', String(tidy.pendingCount)),
        ) : null,
        tidy && Number(tidy.undoable) > 0 && tidy.lastBatchId ? h(
          'button',
          {
            type: 'button',
            className: 'pb-btn',
            disabled: Boolean(busy) || tidyBusy || disabled,
            onClick: () => { void undoLastTidy() },
          },
          t('tidyUndo'),
        ) : null,
      ),
    ) : null,
    // 0.18.0 R4：思考越长越该折叠——默认收起，点开才看，不抢占输出区。
    out && out.think ? h(
      'details',
      { className: 'pb-ops-think' },
      h('summary', { className: 'pb-ops-area-label' }, t('opsThink')),
      h('div', { className: 'pb-ops-think-body' }, out.think),
    ) : null,
    out && out.text ? h(
      'div',
      { className: out.kind === 'ok' ? 'pb-ops-out' : `pb-ops-out ${out.kind}` },
      h('span', { className: 'pb-ops-area-label' }, t('opsOut')),
      out.text,
    ) : null,
    out && out.undoBatchId ? h(
      'div',
      { className: 'pb-ops-btns' },
      h(
        'button',
        {
          type: 'button',
          className: 'pb-btn',
          disabled: Boolean(busy) || undoBusy || disabled,
          onClick: () => { void undoOpsBatch() },
        },
        undoBusy ? t('opsBusy') : t('opsUndo'),
      ),
    ) : null,
  )
}
