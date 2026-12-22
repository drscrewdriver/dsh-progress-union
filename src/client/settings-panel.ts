import React from 'react'
const h = React.createElement
import { useEffect, useState } from 'react'
import { API, makeT } from './core.js'
import { ProviderModelPicker, SettingsCard, SettingsChainEditor, SettingsRow, SettingsSegment, SettingsSwitch, pickerModelsOf, useUnionScope } from './settings.js'

/* 「进度板」设置卡本体。 */
export function ProgressUnionSettings(props) {
  const t = makeT(props)
  const scope = useUnionScope()
  const [snap, setSnap] = useState(null)
  const [draft, setDraft] = useState({})
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  // v0.12.0（R6）：监控卡与「模型路由链」同一个目录源（GET /ops/catalog）。
  // 读失败不白屏：picker 自己降级成手输，行内再标一句「目录不可用，已切手输」。
  // catalogDown 只在「真失败」时置位——目录为空但请求成功不算不可用。
  const [catalog, setCatalog] = useState(null)
  const [catalogDown, setCatalogDown] = useState(false)

  useEffect(() => {
    let alive = true
    fetch(`${API}/ops/catalog`, { method: 'GET', credentials: 'same-origin' })
      .then((response) => {
        if (!response || response.ok === false) throw new Error(`HTTP ${response && response.status}`)
        return response.json()
      })
      .then((body) => {
        if (!alive) return
        if (body && typeof body === 'object') {
          setCatalog(body)
          setCatalogDown(false)
        }
      })
      .catch(() => {
        // 目录读失败：不抛白屏，下面按「不可用」降级为手输
        if (alive) setCatalogDown(true)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!scope) return undefined
    let alive = true
    const read = () => {
      if (!alive) return
      try {
        setSnap(scope.getSnapshot())
      } catch (_error) {
        // 句柄随 entry 重载重建；读失败保持上一帧
      }
    }
    read()
    let off
    try {
      off = scope.subscribe(read)
    } catch (_error) {
      off = undefined
    }
    return () => {
      alive = false
      if (typeof off === 'function') {
        try {
          off()
        } catch (_error) {
          // 卸载期失败无关紧要
        }
      }
    }
  }, [scope])

  const value = (snap && snap.value) || {}
  const writable = Boolean(scope) && (!snap || snap.writable !== false)
  const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
  const assistant = asObject(value.assistant)
  const observer = asObject(value.observer)
  const todo = asObject(value.todo)
  // v0.7.5：download/toolGloss/ops 三组也要能在设置卡里拨——此前只有
  // assistant/observer/todo 进了表单，导致 ops.enabled=false 这个整块开关
  // 没有用户可达的入口（宿主不会为外部插件另生成通用表单）。
  const download = asObject(value.download)
  const toolGloss = asObject(value.toolGloss)
  const ops = asObject(value.ops)
  const buckets = { assistant, observer, todo, download, toolGloss, ops }

  // 文本/数字走草稿（避免逐字符写盘），开关与分段直接落盘（即时生效）。
  const readField = (group, key, fallback) => {
    const bucket = draft[group]
    if (bucket && Object.prototype.hasOwnProperty.call(bucket, key)) return bucket[key]
    const stored = (buckets[group] || observer)[key]
    return stored === undefined || stored === null ? fallback : stored
  }
  const setDraftField = (group, key, v) => setDraft((prev) => ({ ...prev, [group]: { ...(prev[group] || {}), [key]: v } }))
  // 脏键按「草稿值 ≠ 存值」算，不是「草稿里有这个键」：开关与分段拨完
  // 即落盘（也会先写一份乐观草稿），快照追平后那份草稿已经和存储一致，
  // 若仍计为脏，页脚会永久挂着「有未保存的改动」、点「保存」还会把同样的值
  // 再写一轮（真机 0.7.6 实测并存）。
  const dirtyKeys = (group) => {
    const bucket = buckets[group] || {}
    return Object.keys(draft[group] || {}).filter((key) => draft[group][key] !== bucket[key])
  }
  const scalarDirty = (key) => Object.prototype.hasOwnProperty.call(draft, key) && draft[key] !== value[key]

  // 宿主 ConfigForm 的写面（0.2.2 实证）：`set(field, value)` 只支持**顶层标量**
  // —— 它把 path 拼成单段 [field]，而 Config 的 volatile 是逐叶子标的（组对象
  // 本身没标），于是整对象写嵌套组一律被 settings/rejected 挡掉：
  //   Config field "ops" is not volatile
  // 症状就是“拨了开关→保存失败→值不落盘”（0.7.5 真机实测）。嵌套组必须走
  // scope.mutate 的多段 path；顺带也避免把整组铺回去——assistant 里有
  // role('secret') 的 apiKey，前端只拿到脱敏后的值，整对象写回会抹掉真密钥。
  const canMutate = () => Boolean(scope) && typeof scope.mutate === 'function'
  const writeOps = async (ops) => {
    if (!scope) {
      setStatus(t('setNoScope'))
      return false
    }
    if (!writable) {
      setStatus(t('setReadOnly'))
      return false
    }
    setBusy(true)
    try {
      const ok = await scope.mutate(ops)
      setStatus(ok === false ? t('setFailed') : t('setSaved'))
      return ok !== false
    } catch (_error) {
      setStatus(t('setFailed'))
      return false
    } finally {
      setBusy(false)
    }
  }
  const commit = async (group, patch) => {
    if (canMutate()) return writeOps([{ op: 'set', path: [group], value: patch }])
    if (!scope) {
      setStatus(t('setNoScope'))
      return false
    }
    if (!writable) {
      setStatus(t('setReadOnly'))
      return false
    }
    setBusy(true)
    try {
      const ok = await scope.set(group, patch)
      setStatus(ok === false ? t('setFailed') : t('setSaved'))
      return ok !== false
    } catch (_error) {
      setStatus(t('setFailed'))
      return false
    } finally {
      setBusy(false)
    }
  }
  // 单字段落盘：有 mutate 就只写这一条 path，老宿主才退回整组铺回。
  const commitNow = (group, base, key, next) => {
    if (canMutate()) return void writeOps([{ op: 'set', path: [group, key], value: next }])
    return void commit(group, { ...(base || {}), [key]: next })
  }
  // 路由链整块提交（v0.8.1）：三个键一起写，不留「主路由已改、降级链还是旧的」。
  // 不成对的行（只选了 provider 没选 model）不入库：链构建本来也会剔除它，
  // 写进去只会让下次打开看到一个填不动的幽灵行。
  // 只能走 mutate 的多段 path：嵌套组不能整组铺回（宿主只认 volatile 叶子，
  // `Config field "ops" is not volatile` 是 0.7.5 的真机实测），本仓的写面闸
  // settings.test 就是拿这条拦它的，所以这里不留 commit('ops', …) 分支。
  const commitChain = (rows) => {
    if (!canMutate()) {
      setStatus(t('setNoScope'))
      return
    }
    const list = Array.isArray(rows) ? rows : []
    const primary = list[0] || { provider: '', model: '' }
    const fallbacks = list.slice(1)
      .filter((row) => row && row.provider && row.model)
      .map((row) => ({ provider: String(row.provider), model: String(row.model) }))
    void writeOps([
      { op: 'set', path: ['ops', 'routeProvider'], value: String(primary.provider || '') },
      { op: 'set', path: ['ops', 'routeModel'], value: String(primary.model || '') },
      { op: 'set', path: ['ops', 'fallbacks'], value: fallbacks },
    ])
  }
  // 0.12.0：辅助 LLM 的回退链整块提交——同样是三个键一起写（主路由两键 + 链），
  // 不留「主路由已改、回退链还是旧的」这种半截状态。只能走 mutate 的多段 path：
  // 嵌套组整组铺回会被宿主 settings/rejected 拒（理由见上方 commitChain）。
  const commitAssistantChain = (rows) => {
    if (!canMutate()) {
      setStatus(t('setNoScope'))
      return
    }
    const list = Array.isArray(rows) ? rows : []
    const primary = list[0] || { provider: '', model: '' }
    const fallbacks = list.slice(1)
      .filter((row) => row && row.provider && row.model)
      .map((row) => ({ provider: String(row.provider), model: String(row.model) }))
    void writeOps([
      { op: 'set', path: ['assistant', 'provider'], value: String(primary.provider || '') },
      { op: 'set', path: ['assistant', 'model'], value: String(primary.model || '') },
      { op: 'set', path: ['assistant', 'fallbacks'], value: fallbacks },
    ])
  }
  const flush = async () => {
    for (const group of ['assistant', 'observer', 'todo', 'download', 'toolGloss', 'ops']) {
      const keys = dirtyKeys(group)
      if (!keys.length) continue
      if (canMutate()) {
        await writeOps(keys.map((key) => ({ op: 'set', path: [group, key], value: draft[group][key] })))
      } else {
        await commit(group, { ...(buckets[group] || {}), ...draft[group] })
      }
    }
    setDraft({})
  }

  const textInput = (group, key, fallback, placeholder) =>
    h('input', {
      className: 'dsu-input',
      type: 'text',
      value: String(readField(group, key, fallback) ?? ''),
      placeholder: placeholder || '',
      disabled: !writable,
      onChange: (e) => setDraftField(group, key, e.target.value),
    })
  const secretInput = (group, key, placeholder) =>
    h('input', {
      className: 'dsu-input',
      type: 'password',
      value: String(readField(group, key, '') ?? ''),
      placeholder: placeholder || '',
      disabled: !writable,
      onChange: (e) => setDraftField(group, key, e.target.value),
    })
  const numberInput = (group, key, fallback, step, unit) => [
    h('input', {
      key: 'input',
      className: 'dsu-input',
      type: 'number',
      step,
      value: String(readField(group, key, fallback)),
      disabled: !writable,
      onChange: (e) => setDraftField(group, key, Number(e.target.value)),
    }),
    unit ? h('span', { key: 'unit', className: 'dsu-unit' }, unit) : null,
  ]
  // 0.13.0：顶层标量输入（staleMs/idleEndMs/fileStaleMs 不属于任何分组，
  // 宿主 mutate 的 path 是单段）。改完立即落盘，与 todoSync/notifyMajorChanges 同式。
  const topNumberInput = (key, fallback, step, unit) => [
    h('input', {
      key: 'input',
      className: 'dsu-input',
      type: 'number',
      step,
      value: String(Object.prototype.hasOwnProperty.call(draft, key)
        ? draft[key]
        : (value[key] === undefined || value[key] === null ? fallback : value[key])),
      disabled: !writable,
      onChange: (e) => {
        const next = Number(e.target.value)
        setDraft((prev) => ({ ...prev, [key]: next }))
        void commit(key, next)
      },
    }),
    unit ? h('span', { key: 'unit', className: 'dsu-unit' }, unit) : null,
  ]
  const switchInput = (group, base, key, fallback) =>
    h(SettingsSwitch, {
      checked: readField(group, key, fallback) !== false,
      disabled: !writable || busy,
      onChange: (v) => {
        setDraftField(group, key, v)
        commitNow(group, base, key, v)
      },
    })
  const segmentInput = (group, base, key, fallback, options) =>
    h(SettingsSegment, {
      value: readField(group, key, fallback),
      disabled: !writable || busy,
      options,
      onChange: (v) => {
        setDraftField(group, key, v)
        commitNow(group, base, key, v)
      },
    })

  const hasDirty = ['assistant', 'observer', 'todo', 'download', 'toolGloss', 'ops'].some((g) => dirtyKeys(g).length > 0) || scalarDirty('todoSync') || scalarDirty('notifyMajorChanges') ||
    ['staleMs', 'idleEndMs', 'fileStaleMs', 'goalCheckpointSteps', 'goalAutoSteps', 'goalMaxRounds', 'segmentSteps', 'goalCheckpointMode', 'goalCheckpointHistoryGate'].some((k) => scalarDirty(k))
  const mode = readField('assistant', 'mode', '')

  // ── 监控/审查 LLM 的 provider/model（R6）────────────────────────────────
  // 目录读得到才做注册校验：读不到时一律不判「未注册」（否则网络抖一下就把
  // 合法配置标红）。该家不供模型清单时只校验 provider，model 手输不算未注册。
  const catalogProviders = catalog && Array.isArray(catalog.providers) ? catalog.providers : []
  const catalogRead = catalogProviders.length > 0
  const assistantProvider = String(readField('assistant', 'provider', '') || '')
  const assistantModel = String(readField('assistant', 'model', '') || '')
  const catalogModels = pickerModelsOf(catalogProviders, assistantProvider)
  const providerKnown = catalogProviders.some((p) => p && p.id === assistantProvider)
  const modelKnown = catalogModels.length === 0 || catalogModels.some((m) => m && m.id === assistantModel)
  const assistantUnregistered = mode === 'registered'
    && catalogRead
    && assistantProvider !== ''
    && (!providerKnown || !modelKnown)
  // 一键沿用路由链主路由：与表单同一写入路径（ops 组下的叶子 path），
  // 不另开旁路，避免「设置页改了但配置没动」。
  const useRoutePrimary = () => {
    const routeProvider = String(ops.routeProvider || '')
    const routeModel = String(ops.routeModel || '')
    if (routeProvider === '' && routeModel === '') return
    setDraftField('assistant', 'provider', routeProvider)
    setDraftField('assistant', 'model', routeModel)
    if (canMutate()) {
      void writeOps([
        { op: 'set', path: ['assistant', 'provider'], value: routeProvider },
        { op: 'set', path: ['assistant', 'model'], value: routeModel },
      ])
    } else {
      void commitNow('assistant', assistant, 'provider', routeProvider)
      void commitNow('assistant', assistant, 'model', routeModel)
    }
  }

  return h(
    'div',
    { className: 'dsu-set' },
    h(
      'div',
      { className: 'dsu-topline' },
      h('span', { className: writable ? 'dsu-chip' : 'dsu-chip dsu-chip-warn' }, writable ? t('setLive') : t('setReadOnly')),
      h('span', { className: 'dsu-hint' }, writable ? t('setTopHint') : t('setNoScope')),
    ),
    h(
      SettingsCard,
      { title: t('setOpsGroup'), badge: t('setOpsBadge'), hint: t('setOpsHint') },
      h(SettingsRow, { label: t('setOpsEnabled') }, switchInput('ops', ops, 'enabled', true)),
      h(SettingsRow, { label: t('setOpsChain'), hint: t('setOpsChainHint') },
        h(SettingsChainEditor, {
          t,
          ops,
          writable,
          busy,
          onSubmit: commitChain,
        })),
      h(SettingsRow, { label: t('setOpsPreferLocal'), hint: t('setOpsPreferLocalHint') }, switchInput('ops', ops, 'preferLocal', true)),
      // 0.18.0 R4：思考强度下拉。空 = 不带推理字段（沿用宿主默认）；其余原样透传。
      h(SettingsRow, { label: t('setOpsEffort'), hint: t('setOpsEffortHint') },
        segmentInput('ops', ops, 'thinkingEffort', '', [
          ['', t('setOpsEffortDefault')],
          ['off', 'off'],
          ['low', 'low'],
          ['medium', 'medium'],
          ['high', 'high'],
        ])),
      h(SettingsRow, { label: t('setNotifyMajor'), hint: t('setNotifyMajorHint') },
        h(SettingsSwitch, {
          checked: Object.prototype.hasOwnProperty.call(draft, 'notifyMajorChanges') ? draft.notifyMajorChanges : value.notifyMajorChanges !== false,
          disabled: !writable || busy,
          onChange: (v) => { setDraft((prev) => ({ ...prev, notifyMajorChanges: v })); void commit('notifyMajorChanges', v) },
        })),
    ),
    h(
      SettingsCard,
      { title: t('setLlmGroup'), badge: t('setLlmBadge'), hint: t('setLlmHint') },
      h(SettingsRow, { label: t('setMode') },
        segmentInput('assistant', assistant, 'mode', '', [['', t('setModeOff')], ['registered', t('setModeRegistered')], ['direct', t('setModeDirect')]])),
      // registered：provider/model 两级下拉（目录与路由链同源），换家自动带模型；
      // 目录失败或该家不供清单时 picker 自己降级为手输，不留空下拉。
      mode === 'registered'
        ? h(SettingsRow, { label: t('setProvider'), hint: t('setProviderHint') },
            h(ProviderModelPicker, {
              providers: catalogProviders,
              provider: assistantProvider,
              model: assistantModel,
              disabled: !writable || busy,
              onChange: (next) => {
                setDraftField('assistant', 'provider', next.provider)
                setDraftField('assistant', 'model', next.model)
              },
              t,
              error: assistantUnregistered ? t('setAssistantUnregistered') : '',
              providerPlaceholder: 'local-35',
              modelPlaceholder: 'Qwen3.6-35B-A3B',
            }))
        : null,
      mode === 'registered' && catalogDown && !catalogRead
        ? h('div', { className: 'dsu-warn-line' }, t('setAssistantCatalogDown'))
        : null,
      // 目录读不到时不误判「未注册」；这里只在真填不全时提示（保留唯一一条泛化提示）。
      mode === 'registered' && (!String(readField('assistant', 'provider', '')).trim() || !String(readField('assistant', 'model', '')).trim())
        ? h('div', { className: 'dsu-warn-line' }, t('setAssistantIncomplete'))
        : null,
      mode === 'registered'
        ? h('div', { className: 'dsu-actions' },
            h('button', {
              type: 'button',
              className: 'dsu-btn',
              disabled: !writable || busy || String(ops.routeProvider || '') === '',
              onClick: useRoutePrimary,
            }, t('setUseRoute')))
        : null,
      // 0.12.0：registered 模式的有序回退链。复用 ops 的路由链编辑器（同一份增删/
      // 排序/换家带模型/目录降级逻辑），只把文案换成监控面说法、并关掉「实际链」
      // 预览——目录里的 routes 是 ops 链的，拿它冒充辅助链就是假信息。
      mode === 'registered'
        ? h(SettingsRow, { label: t('setAssistantChain'), hint: t('setAssistantChainHint') },
            h(SettingsChainEditor, {
              t,
              writable,
              busy,
              ops: {
                routeProvider: assistantProvider,
                routeModel: assistantModel,
                fallbacks: readField('assistant', 'fallbacks', []),
              },
              onSubmit: commitAssistantChain,
              showEffective: false,
              labels: {
                primary: t('setAssistantChainPrimary'),
                add: t('setAssistantChainAdd'),
                clear: t('setAssistantChainClear'),
                empty: t('setAssistantChainEmpty'),
                max: t('setAssistantChainMax'),
              },
            }))
        : null,
      // direct：端点自建，provider/model 仍手输（目录与它无关）。
      mode === 'direct' ? h(SettingsRow, { label: t('setModel') }, textInput('assistant', 'model', '', 'qwen2.5-3b')) : null,
      mode === 'direct' ? h(SettingsRow, { label: t('setBaseUrl') }, textInput('assistant', 'baseUrl', '', 'http://127.0.0.1:8000/v1')) : null,
      mode === 'direct' ? h(SettingsRow, { label: t('setApiKey'), hint: t('setApiKeyHint') }, secretInput('assistant', 'apiKey', assistant.hasApiKey ? '••••••' : '')) : null,
      mode === ''
        ? null
        : h(SettingsRow, { label: t('setAuthority') },
            segmentInput('assistant', assistant, 'authority', 'both', [['both', t('setAuthorityBoth')], ['slots', t('setAuthoritySlots')], ['rounds', t('setAuthorityRounds')]])),
      mode === '' ? null : h(SettingsRow, { label: t('setInterval'), hint: t('setIntervalHint') }, numberInput('assistant', 'minIntervalMs', 90000, 1000, 'ms')),
      // 0.13.0：单条路由超时预算。0 = 按 provider 分档（本地 90s / 远端 30s）。
      mode === '' ? null : h(SettingsRow, { label: t('setTimeoutMs'), hint: t('setTimeoutMsHint') }, numberInput('assistant', 'timeoutMs', 0, 1000, 'ms')),
      mode === '' ? null : h(SettingsRow, { label: t('setAutoApply') }, switchInput('assistant', assistant, 'autoApply', true)),
    ),
    h(
      SettingsCard,
      { title: t('setObserverGroup'), badge: t('setObserverBadge'), hint: t('setObserverHint') },
      h(SettingsRow, { label: t('setObserverEnabled') }, switchInput('observer', observer, 'enabled', true)),
      h(SettingsRow, { label: t('setObserverDetail'), hint: t('setObserverDetailHint') },
        segmentInput('observer', observer, 'detail', 'lean', [[ 'lean', t('setObserverDetailLean') ], [ 'full', t('setObserverDetailFull') ]])),
      h(SettingsRow, { label: t('setMaxIdleSteps') }, numberInput('observer', 'maxIdleSteps', 6, 1, '步')),
      h(SettingsRow, { label: t('setMaxIdleMs') }, numberInput('observer', 'maxIdleMs', 180000, 1000, 'ms')),
      h(SettingsRow, { label: t('setHeartbeatMaxMs'), hint: t('setHeartbeatMaxMsHint') }, numberInput('observer', 'heartbeatMaxMs', 100000, 10000, 'ms')),
      h(SettingsRow, { label: t('setHeartbeatSteps'), hint: t('setHeartbeatStepsHint') }, numberInput('observer', 'heartbeatSteps', 3, 1, '步')),
      h(SettingsRow, { label: t('setAutoSyncCurrent') }, switchInput('observer', observer, 'autoSyncCurrent', true)),
      h(SettingsRow, { label: t('setAutoSyncThrottleMs') }, numberInput('observer', 'autoSyncThrottleMs', 20000, 1000, 'ms')),
      h(SettingsRow, { label: t('setMaxItems') }, numberInput('observer', 'maxItems', 12, 1, '项')),
      h(SettingsRow, { label: t('setRefreshMs'), hint: t('setRefreshMsHint') }, numberInput('observer', 'refreshMs', 100000, 5000, 'ms')),
      h(SettingsRow, { label: t('setEmitSalience'), hint: t('setEmitSalienceHint') }, numberInput('observer', 'emitSalience', 0.8, 0.05, '')),
      // 0.13.0：大幅不符升级阈值（0=关闭升级，退回 0.12.x 只喂增量不改板）。
      h(SettingsRow, { label: t('setEscalateMismatchCount'), hint: t('setEscalateMismatchCountHint') }, numberInput('observer', 'escalateMismatchCount', 3, 1, '项')),
      // 0.13.0：停滞判定阈值（原硬编码常量）。
      h(SettingsRow, { label: t('setStaleMs'), hint: t('setStaleMsHint') }, topNumberInput('staleMs', 600000, 1000, 'ms')),
      h(SettingsRow, { label: t('setIdleEndMs'), hint: t('setIdleEndMsHint') }, topNumberInput('idleEndMs', 600000, 1000, 'ms')),
      h(SettingsRow, { label: t('setFileStaleMs'), hint: t('setFileStaleMsHint') }, topNumberInput('fileStaleMs', 120000, 1000, 'ms')),
      // goal 轮检查点：跑到步数就提示收段（建议而非强制）。
      h(SettingsRow, { label: t('setGoalCheckpointSteps'), hint: t('setGoalCheckpointStepsHint') }, topNumberInput('goalCheckpointSteps', 30, 1, '步')),
      h(SettingsRow, { label: t('setGoalCheckpointMode'), hint: t('setGoalCheckpointModeHint') },
        h(SettingsSegment, {
          value: Object.prototype.hasOwnProperty.call(draft, 'goalCheckpointMode') ? draft.goalCheckpointMode : (value.goalCheckpointMode === undefined ? 'suggest' : value.goalCheckpointMode),
          disabled: !writable || busy,
          options: [['off', t('setGoalCheckpointOff')], ['suggest', t('setGoalCheckpointSuggest')], ['require', t('setGoalCheckpointRequire')]],
          onChange: (v) => { setDraft((prev) => ({ ...prev, goalCheckpointMode: v })); void commit('goalCheckpointMode', v) },
        })),
      h(SettingsRow, { label: t('setGoalCheckpointHistoryGate'), hint: t('setGoalCheckpointHistoryGateHint') },
        h(SettingsSwitch, {
          checked: Object.prototype.hasOwnProperty.call(draft, 'goalCheckpointHistoryGate') ? draft.goalCheckpointHistoryGate : value.goalCheckpointHistoryGate !== false,
          disabled: !writable || busy,
          onChange: (v) => { setDraft((prev) => ({ ...prev, goalCheckpointHistoryGate: v })); void commit('goalCheckpointHistoryGate', v) },
        })),
      h(SettingsRow, { label: t('setGoalAutoSteps'), hint: t('setGoalAutoStepsHint') }, topNumberInput('goalAutoSteps', 40, 1, '步')),
      h(SettingsRow, { label: t('setSegmentSteps'), hint: t('setSegmentStepsHint') }, topNumberInput('segmentSteps', 30, 1, '步')),
      // 总目标轮次预算上限：放本卡最后一行（用户反馈：不要夹在目标步数中间）。
      h(SettingsRow, { label: t('setGoalMaxRounds'), hint: t('setGoalMaxRoundsHint') }, topNumberInput('goalMaxRounds', 25, 1, '轮')),
    ),
    h(
      SettingsCard,
      { title: t('setDlGroup'), badge: t('setDlBadge'), hint: t('setDlHint'), defaultOpen: false },
      h(SettingsRow, { label: t('setDlEnabled') }, switchInput('download', download, 'enabled', true)),
      h(SettingsRow, { label: t('setDlSubBar'), hint: t('setDlSubBarHint') }, switchInput('download', download, 'showSubBar', true)),
      h(SettingsRow, { label: t('setDlBg') }, switchInput('download', download, 'markBackground', true)),
      h(SettingsRow, { label: t('setDlTtlMs') }, numberInput('download', 'ttlMs', 480000, 1000, 'ms')),
      h(SettingsRow, { label: t('setGlossEnabled') }, switchInput('toolGloss', toolGloss, 'enabled', true)),
      h(SettingsRow, { label: t('setGlossNarrate') }, switchInput('toolGloss', toolGloss, 'softNarrate', true)),
      h(SettingsRow, { label: t('setGlossMaxLen') }, numberInput('toolGloss', 'maxLen', 46, 1, '')),
    ),
    h(
      SettingsCard,
      { title: t('setTodoGroup'), badge: t('setTodoSync'), hint: t('setTodoHint'), defaultOpen: false },
      h(SettingsRow, { label: t('setTodoSync') },
        h(SettingsSegment, {
          value: Object.prototype.hasOwnProperty.call(draft, 'todoSync') ? draft.todoSync : (value.todoSync === undefined ? 'reconcile' : value.todoSync),
          disabled: !writable || busy,
          options: [['off', t('setTodoOff')], ['mirror', t('setTodoMirror')], ['reconcile', t('setTodoReconcile')]],
          onChange: (v) => { setDraft((prev) => ({ ...prev, todoSync: v })); void commit('todoSync', v) },
        })),
      h(SettingsRow, { label: t('setTodoReconcileMs') }, numberInput('todo', 'maxReconcileIntervalMs', 60000, 1000, 'ms')),
      h(SettingsRow, { label: t('setTodoThrottleMs') }, numberInput('todo', 'mirrorThrottleMs', 200, 1, 'ms')),
      h(SettingsRow, { label: t('setMaxMirrorItems'), hint: t('setMaxMirrorItemsHint') }, numberInput('todo', 'maxMirrorItems', 0, 1, '项')),
      h('div', { className: 'dsu-hint' }, t('setTodoWriteNote')),
    ),
    h(
      SettingsCard,
      { title: t('setApiGroup'), badge: t('setApiBadge'), hint: t('setApiHint'), defaultOpen: false },
      h('div', { className: 'dsu-api' },
        h('div', null, h('b', null, t('setApiService')), "ctx.get('progressAnchor').get(sessionId) / .list()"),
        h('div', null, h('b', null, t('setApiAnchor')), 'GET /progress-union/anchor?sessionId=<id>'),
        h('div', null, h('b', null, t('setApiSnapshot')), 'GET /progress-union/snapshot?sessionId=<id>'),
        h('div', null, h('b', null, t('setApiStatus')), 'GET /dsh-progress/status?sessionId=<id>'),
      ),
    ),
    h(
      'div',
      { className: 'dsu-actions' },
      h('button', { type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: !hasDirty || busy || !writable, onClick: () => void flush() }, busy ? t('setSaving') : t('setSave')),
      h('button', {
        type: 'button',
        className: 'dsu-btn',
        disabled: !hasDirty || busy,
        onClick: () => {
          setDraft({})
          setStatus('')
        },
      }, t('setReset')),
      h('span', { className: 'dsu-hint dsu-spacer' }, hasDirty ? t('setDirty') : ''),
      status ? h('span', { className: 'dsu-hint' }, status) : null,
    ),
    // star 快车道行（内联手写，_tools/star-row 阶梯；改本段无效，回 gens/inline.star-panel.js 真源）
    h('div', {
      key: 'dsh-star-settings',
      ref: (n) => { if (n && !n.firstChild && window.__StarPanel) n.appendChild(window.__StarPanel.mount()) },
    }),
  )
}
