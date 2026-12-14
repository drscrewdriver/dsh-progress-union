import React from 'react'
const h = React.createElement
import { useEffect, useState } from 'react'
import { API, makeT } from './core.js'
import { CSS } from './styles.js'

/* 设置面：配置表单桥 + 设置卡基础控件 + provider/model 选择器。 */
// 只读状态行：配置面归宿主设置页（设置 → 进度板），  
// 侧边栏不再放编辑表单（避免两处写同一命名空间）。
export function LlmAssistNotice(props) {
  const t = makeT(props)
  const a = props.assistant
  if (!a) return null
  const on = a.enabled === true
  const every = Math.max(1, Math.round((a.minIntervalMs || 0) / 60000))
  const line = on
    ? (a.mode === 'registered'
        ? `${t('llmOn')}：${a.provider} · ${a.model}（≤${every} min/次${a.autoApply ? t('llmAuto') : ''}）`
        : `${t('llmOn')}：${a.baseUrl} · ${a.model}（≤${every} min/次${a.autoApply ? t('llmAuto') : ''}）`)
    : t('llmOff')
  return h(
    'div',
    { className: on ? 'pb-llm' : 'pb-llm pb-llm-off' },
    h('div', { className: 'pb-llm-title' }, t('llmTitle')),
    h('div', { className: 'pb-llm-line' }, line),
    h('div', { className: 'pb-llm-hint' }, t('llmHint')),
  )
}


// ── 设置面：顶层 settings.section + 插件页 plugins.bundle.config 双座位 ──────
// 宿主的既有规则（与 dsh-brief-sidebar / dsh-browser-cdp 一致）：
//  · 顶层 `settings.section`：独立导航分节，id 自定义；
//  · `plugins.bundle.config`：bundle 详情页配置卡，key 必须是 **包名**；
//  · `configForms` 可能在客户端 apply 之后才就绪 → 句柄走 deferred inject，
//    两个座位共用同一句柄，卡内自行降级为空态提示（不静默吞掉入口）。
export let unionConfigForms

export const unionFormsListeners = new Set<() => void>()


export function unionFormsScope() {
  const forms = unionConfigForms
  if (!forms || typeof forms.get !== 'function') return undefined
  // entry id 在 cordis.patch.yml 里是 `progress-union`，包名是 `dsh-progress-union`，两个都试。
  for (const id of ['progress-union', 'dsh-progress-union']) {
    try {
      const scope = forms.get(id)
      if (scope && typeof scope.getSnapshot === 'function' && typeof scope.subscribe === 'function' && typeof scope.set === 'function') return scope
    } catch (_error) {
      // entry 尚未注册时跳过
    }
  }
  return undefined
}


export function bindUnionConfigForms(ctx) {
  try {
    ctx.inject(['configForms'], (scope) => {
      unionConfigForms = scope && scope.configForms
      for (const fn of unionFormsListeners) {
        try {
          fn()
        } catch (_error) {
          // 监听者卸载期失败无关紧要
        }
      }
    })
  } catch (_error) {
    // 宿主无 ctx.inject：卡退化为只读提示
  }
}


export function useUnionScope() {
  const [scope, setScope] = useState(() => unionFormsScope())
  useEffect(() => {
    const sync = () => setScope(unionFormsScope())
    unionFormsListeners.add(sync)
    sync()
    return () => {
      unionFormsListeners.delete(sync)
    }
  }, [])
  return scope
}


// 样式必须注入 document.head：设置页 / 插件详情页是另一个 React 根，
// 数据面板里的 <style> 到不了那里（上一版设置卡「裸奔」的原因）。
export const SETTINGS_STYLE_ID = 'dsh-progress-union-settings-style'

export const SETTINGS_CSS = `
  .dsu-set { display: grid; gap: 14px; font-size: 12px; color: inherit; }
  .dsu-topline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .dsu-chip { font-size: 11px; line-height: 1.6; padding: 1px 9px; border-radius: 999px; background: rgba(47,111,237,.12); color: #2f6fed; white-space: nowrap; }
  .dsu-chip-warn { background: rgba(217,119,6,.14); color: #b45309; }
.dsu-warn-line { font-size: 12px; line-height: 1.6; padding: 6px 8px; border-radius: 8px; background: rgba(217,119,6,.10); color: #b45309; }
  .dsu-picker { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; width: 100%; }
  .dsu-picker .dsu-select, .dsu-picker .dsu-input { flex: 1 1 120px; }
  /* 字段级校验：行内红字，不再靠顶部一条泛化提示（R6）。 */
  .dsu-field-error { flex: 1 0 100%; font-size: 11px; line-height: 1.6; color: #d33f3f; }
  .dsu-card { border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,.04)); overflow: hidden; }
  .dsu-card-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; cursor: pointer; user-select: none; }
  .dsu-card-head:hover { background: rgba(128,128,128,.06); }
  .dsu-card-title { font-size: 13px; font-weight: 650; }
  .dsu-card-badge { font-size: 10px; line-height: 1.7; padding: 0 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.25)); opacity: .72; white-space: nowrap; }
  .dsu-card-chev { margin-left: auto; opacity: .55; font-size: 11px; }
  .dsu-card-body { display: grid; gap: 10px; padding: 2px 14px 14px; }
  .dsu-hint { font-size: 11px; line-height: 1.6; opacity: .66; }
  .dsu-row { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 12px; align-items: center; }
  .dsu-row-hint { grid-column: 2; }
  .dsu-label { opacity: .84; }
  .dsu-control { min-width: 0; display: flex; align-items: center; gap: 8px; }
  .dsu-input, .dsu-select { flex: 1; min-width: 0; padding: 7px 10px; font: inherit; font-size: 12px; color: inherit; background: var(--dsw-alias-bg-base, rgba(255,255,255,.04)); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); border-radius: 8px; outline: none; transition: border-color .15s, box-shadow .15s; }
  .dsu-input:focus, .dsu-select:focus { border-color: #2f6fed; box-shadow: 0 0 0 3px rgba(47,111,237,.14); }
  .dsu-input[disabled] { opacity: .6; }
  .dsu-chain { display: grid; gap: 8px; min-width: 0; }
  .dsu-chain-row { display: grid; grid-template-columns: 30px minmax(0, 1fr) minmax(0, 1fr) auto; gap: 6px; align-items: center; }
  .dsu-chain-idx { font-size: 11px; opacity: .7; text-align: center; white-space: nowrap; }
  .dsu-chain-tools { display: flex; gap: 4px; }
  .dsu-chain-btn { font: inherit; font-size: 11px; padding: 4px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); background: transparent; color: inherit; cursor: pointer; white-space: nowrap; }
  .dsu-chain-btn:hover:not([disabled]) { background: rgba(128,128,128,.1); }
  .dsu-chain-btn[disabled] { opacity: .45; cursor: default; }
  .dsu-chain-foot { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .dsu-chain-eff { font-size: 11px; line-height: 1.6; opacity: .72; word-break: break-all; }
  .dsu-unit { flex: none; font-size: 11px; opacity: .6; min-width: 18px; }
  .dsu-switch { position: relative; display: inline-flex; width: 38px; height: 21px; flex: none; }
  .dsu-switch input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
  .dsu-switch > i { position: absolute; inset: 0; border-radius: 999px; background: rgba(128,128,128,.38); transition: background .16s; pointer-events: none; }
  .dsu-switch > i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 17px; height: 17px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.24); transition: transform .16s; }
  .dsu-switch input:checked + i { background: #2f6fed; }
  .dsu-switch input:checked + i::after { transform: translateX(17px); }
  .dsu-seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 9px; background: rgba(128,128,128,.14); }
  .dsu-seg > button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 7px; cursor: pointer; opacity: .72; white-space: nowrap; }
  /* 选中态底板不能用 bg-base：玻璃皮肤把它设成 transparent，选中段就"消失"了。 */
  .dsu-seg > button[data-on="true"] { background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 1px 3px rgba(0,0,0,.14); opacity: 1; font-weight: 600; }
  .dsu-actions { display: flex; align-items: center; gap: 10px; padding-top: 2px; }
  .dsu-actions .dsu-spacer { flex: 1; }
  .dsu-btn { appearance: none; font: inherit; font-size: 12px; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); background: transparent; color: inherit; }
  .dsu-btn:disabled { opacity: .45; cursor: default; }
  .dsu-btn-primary { background: #2f6fed; border-color: #2f6fed; color: #fff; font-weight: 600; }
  .dsu-api { display: grid; gap: 6px; font-size: 11px; }
  .dsu-api > div { display: flex; gap: 8px; padding: 6px 9px; border-radius: 7px; background: rgba(128,128,128,.09); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
  .dsu-api b { flex: none; font-family: inherit; font-weight: 600; opacity: .72; }
  .dsu-empty { padding: 12px 14px; border-radius: 10px; border: 1px dashed var(--dsw-alias-border-l1, rgba(128,128,128,.35)); font-size: 12px; line-height: 1.6; opacity: .8; }
`


/**
 * 把一段 CSS 挂到 document.head（幂等）。
 *
 * 组件内的 `h('style', null, CSS)` 只覆盖「该组件自己渲染出来的子树」：
 * - 会话头部工具区（conversation.session.header.utilities）比面板先挂载；
 * - 输入框 dock 在进度板为空时会提前 return，连自己的 <style> 都不渲染。
 * 两处都可能出现「样式还没到、节点已经画出来」，于是退化成浏览器默认按钮
 * （浅底 ButtonFace + 1px 边框 + 深色 ButtonText），在深色头部上就是反色块。
 * 头部图标那枚 .pb-header-btn 正踩在这个时序里。
 */
export function ensureHeadStyle(id, css) {
  try {
    if (typeof document === 'undefined') return
    if (document.getElementById(id)) return
    const el = document.createElement('style')
    el.id = id
    el.textContent = css
    document.head.appendChild(el)
  } catch (_error) {
    // 无 DOM（SSR / 测试环境）时静默跳过
  }
}


export function ensureUnionSettingsStyle() {
  ensureHeadStyle(SETTINGS_STYLE_ID, SETTINGS_CSS)
}


export const BOARD_STYLE_ID = 'dsh-progress-union-board-style'


/**
 * 进度板 / dock / 头部按钮共用的那套 CSS，必须在 apply() 时就进 head，
 * 不能等某个组件挂载——否则头部图标先画出来就是无样式默认按钮。
 */
export function ensureUnionBoardStyle() {
  ensureHeadStyle(BOARD_STYLE_ID, CSS)
}


export function SettingsSwitch(props) {
  return h(
    'span',
    { className: 'dsu-switch' },
    h('input', { type: 'checkbox', checked: props.checked === true, disabled: props.disabled === true, onChange: (e) => props.onChange(e.target.checked) }),
    h('i', null),
  )
}


export function SettingsSegment(props) {
  return h(
    'span',
    { className: 'dsu-seg' },
    props.options.map((opt) =>
      h(
        'button',
        {
          key: opt[0],
          type: 'button',
          'data-on': String(props.value === opt[0]),
          disabled: props.disabled === true,
          onClick: () => {
            if (props.value !== opt[0]) props.onChange(opt[0])
          },
        },
        opt[1],
      ),
    ),
  )
}


export function SettingsCard(props) {
  const [open, setOpen] = useState(props.defaultOpen !== false)
  return h(
    'div',
    { className: 'dsu-card' },
    h(
      'div',
      {
        className: 'dsu-card-head',
        role: 'button',
        tabIndex: 0,
        onClick: () => setOpen((v) => !v),
        onKeyDown: (e) => {
          if (e && (e.key === 'Enter' || e.key === ' ')) setOpen((v) => !v)
        },
      },
      h('span', { className: 'dsu-card-title' }, props.title),
      props.badge ? h('span', { className: 'dsu-card-badge' }, props.badge) : null,
      h('span', { className: 'dsu-card-chev' }, open ? '▾' : '▸'),
    ),
    open
      ? h(
          'div',
          { className: 'dsu-card-body' },
          props.hint ? h('div', { className: 'dsu-hint' }, props.hint) : null,
          props.children,
        )
      : null,
  )
}


export function SettingsRow(props) {
  return h(
    'div',
    { className: 'dsu-row' },
    h('span', { className: 'dsu-label' }, props.label),
    h('span', { className: 'dsu-control' }, props.children),
    props.hint ? h('span', { className: 'dsu-hint dsu-row-hint' }, props.hint) : null,
  )
}


/** 配置里的链拆成编辑行：第 1 行恒是主路由，其后是降级链。 */
export function chainRowsOf(ops) {
  const o = ops && typeof ops === 'object' ? ops : {}
  const out = []
  const primary = { provider: String(o.routeProvider || ''), model: String(o.routeModel || '') }
  if (primary.provider !== '' || primary.model !== '') out.push(primary)
  for (const e of Array.isArray(o.fallbacks) ? o.fallbacks : []) {
    if (!e || typeof e !== 'object') continue
    const provider = String(e.provider || '')
    const model = String(e.model || '')
    if (provider === '' && model === '') continue
    out.push({ provider, model })
  }
  return out
}


/*
 * v0.12.0（R6）：provider/model 两级选择的公共口径。
 *
 * 三处共用同一份「option 构造 + 换 provider 带 model」逻辑：侧栏「LLM 操作」块、
 * 设置页「模型路由链」编辑器、设置页「辅助 LLM（监控/审查）」卡。此前各写一遍，
 * v0.9.0 的 provider/model 错配串（换家后留着上一家的 model）就是漏改了一处。
 *
 * 目录条目形状统一为 `{ id, label, models?: [{ id, label }], modelsAvailable?: boolean }`；
 * 只有 `modelsAvailable === true` 且清单非空才给下拉——宿主不供列表的适配器要给手输，
 * 否则用户面对一个填不了的空下拉（0.8.1 链编辑器的既有教训）。
 */
export function pickerModelsOf(providers, providerId) {
  const bucket = (Array.isArray(providers) ? providers : []).find((p) => p && p.id === providerId) || null
  return bucket && bucket.modelsAvailable === true && Array.isArray(bucket.models) ? bucket.models : []
}

// 换 provider：旧 model 还在新家清单里就保留，否则预填该家第一个；清单拿不到则清空，
// 逼用户重选而不是留一个原 provider 的错值。
export function pickerModelFor(providers, providerId, held) {
  const list = pickerModelsOf(providers, providerId)
  const ids = list.map((m) => String((m && m.id) || '')).filter(Boolean)
  if (held && ids.indexOf(held) >= 0) return held
  return ids.length ? ids[0] : ''
}

// 当前值不在目录里（手写配置、或该渠道刚被删）也要能回显：补一个带标注的额外 option。
export function pickerOptions(list, current, unlistedLabel) {
  const items = Array.isArray(list) ? list : []
  const out = items.map((item) => h('option', { key: `opt-${item.id}`, value: item.id }, item.label || item.id))
  if (current && !items.some((item) => item.id === current)) {
    out.unshift(h('option', { key: `__unlisted-${current}`, value: current }, `${current} · ${unlistedLabel}`))
  }
  return out
}


/**
 * v0.12.0（R6）：监控/审查卡的 provider/model 两级选择器。
 * 目录来自 `GET /ops/catalog`（与路由链同一个源）；providers 为空（目录失败 /
 * 宿主不供列表）时两级都降级为手输，不白屏也不给填不了的空下拉。
 */
export function ProviderModelPicker(props) {
  const t = props.t
  const providers = Array.isArray(props.providers) ? props.providers : []
  const disabled = props.disabled === true
  const provider = String(props.provider || '')
  const model = String(props.model || '')
  const models = pickerModelsOf(providers, provider)
  const emit = (next) => {
    if (typeof props.onChange === 'function') props.onChange(next)
  }
  // 目录可用时换家带模型；目录不可用（两级都是手输）时不能顺手把用户已经
  // 手打的 model 抹掉，只改 provider。
  const pickProvider = (value) => emit(
    providers.length
      ? { provider: value, model: pickerModelFor(providers, value, model) }
      : { provider: value, model },
  )
  return h(
    'div',
    { className: 'dsu-picker' },
    providers.length
      ? h(
          'select',
          {
            className: 'dsu-select',
            value: provider,
            disabled,
            'aria-label': t('setProvider'),
            'data-dsu-picker': 'provider',
            onChange: (e) => pickProvider(e.target.value),
          },
          pickerOptions(providers, provider, t('setUnregistered')),
        )
      : h('input', {
          className: 'dsu-input',
          type: 'text',
          value: provider,
          disabled,
          placeholder: props.providerPlaceholder || '',
          'aria-label': t('setProvider'),
          'data-dsu-picker': 'provider',
          onChange: (e) => pickProvider(e.target.value),
        }),
    models.length
      ? h(
          'select',
          {
            className: 'dsu-select',
            value: model,
            disabled: disabled || !provider,
            'aria-label': t('setModel'),
            'data-dsu-picker': 'model',
            onChange: (e) => emit({ provider, model: e.target.value }),
          },
          pickerOptions(models, model, t('setUnregistered')),
        )
      : h('input', {
          className: 'dsu-input',
          type: 'text',
          value: model,
          disabled: disabled || !provider,
          placeholder: props.modelPlaceholder || '',
          'aria-label': t('setModel'),
          'data-dsu-picker': 'model',
          onChange: (e) => emit({ provider, model: e.target.value }),
        }),
    props.error ? h('div', { className: 'dsu-field-error' }, props.error) : null,
  )
}


/**
 * v0.8.1 模型路由链编辑器：形态照 dsh-prime-memory 的「全局默认链」——统一列表，
 * 第 1 行主路由、其后为回退链，每行两个下拉 + 上移/下移/删除，底部添加与清空。
 * 数据源 GET /ops/catalog：provider 目录走宿主 listProviders()，模型清单走逐
 * provider listModels()。目录拿不到（宿主无该方法、超时、或该家不供列表）时
 * 该行降级为手输——只给下拉会让不供列表的适配器把整个编辑器填不了。
 * 写入一次提交整链三个键，不留「主路由已改、降级链还是旧的」这种半截状态。
 */
export function SettingsChainEditor(props) {
  const t = props.t
  const stored = chainRowsOf(props.ops)
  const storedSig = JSON.stringify(stored)
  const [draft, setDraft] = useState(null)
  const [catalog, setCatalog] = useState(null)
  const [tick, setTick] = useState(0)
  const rows = draft || stored
  const maxChain = Number(catalog && catalog.maxChain) > 0 ? Number(catalog.maxChain) : 6
  const providers = catalog && Array.isArray(catalog.providers) ? catalog.providers : []
  const routes = catalog && Array.isArray(catalog.routes) ? catalog.routes : []
  const disabled = props.writable !== true || props.busy === true
  // 0.12.0：文案可覆盖——辅助 LLM 的回退链复用本编辑器，但用自己那套说法。
  // 未传 props.labels（或该键为空串）时逐字回落到 ops 链的既有文案，
  // 「模型路由链」那张卡的显示与写入行为零变化。
  const label = (key, fallbackKey) => {
    const custom = props.labels && props.labels[key]
    return typeof custom === 'string' && custom.trim() !== '' ? custom : t(fallbackKey)
  }
  // 目录里的 routes 是 **ops 链**的生效预览；辅助链没有对应的服务端预览，
  // 传 showEffective:false 宁可不显示，也不拿另一条链的结果冒充。
  const showEffective = props.showEffective !== false

  useEffect(() => {
    setDraft(null)
  }, [storedSig])

  useEffect(() => {
    let alive = true
    fetch(`${API}/ops/catalog`, { method: 'GET', credentials: 'same-origin' })
      .then((response) => response.json().catch(() => null))
      .then((body) => {
        if (alive && body && typeof body === 'object') setCatalog(body)
      })
      .catch(() => {
        // 目录读失败不抛白屏：两个下拉退成手输框
      })
    return () => {
      alive = false
    }
    // storedSig 也必须进依赖：真机实测只挂 tick 时，重取与写盘并发，拿回的是写前
    // 快照，「实际链」预览会停在旧路由（快照追平后没人再取一次）。
  }, [tick, storedSig])

  const apply = (next) => {
    setDraft(next)
    setTick((v) => v + 1)
    props.onSubmit(next)
  }
  const patchRow = (index, key, value) => {
    apply(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
  }
  // 换 provider 时模型必须跟着走（v0.9.0 真机反馈）：旧写法只 patch provider，
  // 上一个 provider 的 model 原样留着，配出 provider/model 错配串，调用必失败。
  // 共用 pickerModelFor：清单里还有当前值就保留，否则预填该家第一个；拿不到清单则清空。
  const pickProviderRow = (index, value) => {
    const nextModel = pickerModelFor(providers, value, rows[index].model)
    apply(rows.map((row, i) => (i === index ? { ...row, provider: value, model: nextModel } : row)))
  }
  // 手输框必须带 onChange：React 对「有 value 没 onChange」的字段当只读处理，
  // 下一次重渲染就把用户刚打的字抹回空串（真机 0.8.1 实测：blur 后读回 value=''、
  // 链也没动）。所以打字只走本地草稿，blur 才提交整链。
  const editRow = (index, key, value) => {
    setDraft(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
  }
  const commitRows = () => {
    setTick((v) => v + 1)
    props.onSubmit(rows)
  }
  const move = (index, delta) => {
    const to = index + delta
    if (to < 0 || to >= rows.length) return
    const next = rows.slice()
    const held = next[index]
    next[index] = next[to]
    next[to] = held
    apply(next)
  }
  const remove = (index) => apply(rows.filter((_row, i) => i !== index))
  const add = () => {
    if (rows.length >= maxChain) return
    apply(rows.concat([{ provider: '', model: '' }]))
  }

  // 当前值不在目录里也要能回显（手写配置、或该渠道刚被删）：补一个带标注的选项。
  // 构造走 pickerOptions（与监控卡、侧栏 LLM 块共用同一份）。

  const rowEls = rows.map((row, index) => {
    const models = pickerModelsOf(providers, row.provider)
    const manualModel = !models.length
    return h(
      'div',
      { key: `row-${index}`, className: 'dsu-chain-row', 'data-row': String(index) },
      h('span', { className: 'dsu-chain-idx' }, index === 0 ? label('primary', 'setOpsChainPrimary') : String(index + 1)),
      providers.length
        ? h(
            'select',
            {
              className: 'dsu-select',
              value: row.provider,
              disabled,
              onChange: (e) => pickProviderRow(index, e.target.value),
            },
            h('option', { key: '__none', value: '' }, label('provider', 'setOpsChainProvider')), ...pickerOptions(providers, row.provider, label('unlisted', 'setOpsChainUnlisted')),
          )
        : h('input', {
            className: 'dsu-input',
            type: 'text',
            value: row.provider,
            disabled,
            placeholder: label('providerManual', 'setOpsChainProviderManual'),
            onChange: (e) => editRow(index, 'provider', e.target.value),
            onBlur: (e) => {
              const v = e.target.value.trim()
              if (v === row.provider) return
              commitRows()
            },
          }),
      manualModel
        ? h('input', {
            className: 'dsu-input',
            type: 'text',
            value: row.model,
            disabled: disabled || !row.provider,
            placeholder: label('modelManual', 'setOpsChainModelManual'),
            onChange: (e) => editRow(index, 'model', e.target.value),
            onBlur: (e) => {
              const v = e.target.value.trim()
              if (v === row.model) return
              commitRows()
            },
          })
        : h(
            'select',
            {
              className: 'dsu-select',
              value: row.model,
              disabled: disabled || !row.provider,
              onChange: (e) => patchRow(index, 'model', e.target.value),
            },
            h('option', { key: '__none', value: '' }, label('model', 'setOpsChainModel')), ...pickerOptions(models, row.model, label('unlisted', 'setOpsChainUnlisted')),
          ),
      h(
        'span',
        { className: 'dsu-chain-tools' },
        h('button', { type: 'button', className: 'dsu-chain-btn', title: label('up', 'setOpsChainUp'), disabled: disabled || index === 0, onClick: () => move(index, -1) }, '↑'),
        h('button', { type: 'button', className: 'dsu-chain-btn', title: label('down', 'setOpsChainDown'), disabled: disabled || index === rows.length - 1, onClick: () => move(index, 1) }, '↓'),
        h('button', { type: 'button', className: 'dsu-chain-btn', title: label('remove', 'setOpsChainRemove'), disabled, onClick: () => remove(index) }, '×'),
      ),
    )
  })

  const effective = routes.map((r) => `${r.provider}/${r.model} · ${t(r.local === true ? 'opsLocalTag' : 'opsCloudTag')}`).join(' → ')
  return h(
    'div',
    { className: 'dsu-chain' },
    rowEls.length ? rowEls : h('div', { className: 'dsu-hint' }, label('empty', 'setOpsChainEmpty')),
    h(
      'div',
      { className: 'dsu-chain-foot' },
      h('button', { type: 'button', className: 'dsu-chain-btn', disabled: disabled || rows.length >= maxChain, onClick: add }, label('add', 'setOpsChainAdd')),
      rows.length
        ? h('button', { type: 'button', className: 'dsu-chain-btn', disabled, onClick: () => apply([]) }, label('clear', 'setOpsChainClear'))
        : null,
      rows.length >= maxChain ? h('span', { className: 'dsu-hint' }, label('max', 'setOpsChainMax').replace('N', String(maxChain))) : null,
    ),
    showEffective && effective
      ? h('div', { className: 'dsu-chain-eff' }, `${label('effective', 'setOpsChainEffective')}：${effective}`)
      : null,
  )
}
