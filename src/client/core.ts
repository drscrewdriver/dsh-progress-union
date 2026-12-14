import { useEffect, useState } from 'react'
import { zh } from './locales.js'
import { STATUS_LABEL } from './styles.js'

/* 面板常量、广播、用量估算与会话用量钩子。 */
export const NS = 'progressUnion'

export const API = '/progress-union'

export const STATUS_API = '/dsh-progress/status'

export const RIGHT_TAB_ID = 'dsh-progress-union'

export const RIGHT_TAB_KIND = 'progress-union'

// better-sidebar 独立页签的 id（= SidebarTab.type）。与 RIGHT_TAB_KIND 是两个不同的入口面。
export const BS_TAB_ID = 'dsh-progress-union:board'

export const PROGRESS_EVENT = 'progress-union:changed';




export function broadcastProgress(sessionId, snapshot) {
  if (typeof window === 'undefined' || !snapshot) return
  window.dispatchEvent(new CustomEvent(PROGRESS_EVENT, { detail: { sessionId, snapshot } }))
}


// 辅助 LLM 的配置面不在客户端：宿主设置页（设置 → 进度板）
// 按插件导出的 Config 逐叶子 .volatile() 自动生成表单，本面板只做只读状态展示。

/*
 * DeepSeek list prices in CNY per 1M tokens (api-docs.deepseek.com,
 * 2026-11). Peak hours are Beijing time Mon–Fri 09:00–12:00 and
 * 14:00–18:00; everything else (including weekends) is idle, at half the
 * peak price. Public holidays are not tracked, so the estimate can be
 * slightly high on a holiday weekday. The bill remains authoritative.
 */
export const TOKEN_PRICING = {
  fallbackModel: 'deepseek-flash',
  models: {
    'deepseek-flash': {
      name: 'DeepSeek-V4.1-Flash',
      peak: { cacheRead: 0.04, input: 2, output: 8 },
      idle: { cacheRead: 0.02, input: 1, output: 4 },
    },
    'deepseek-v4-pro': {
      name: 'DeepSeek-V4-Pro',
      peak: { cacheRead: 0.3, input: 9, output: 27 },
      idle: { cacheRead: 0.15, input: 4.5, output: 13.5 },
    },
  },
}


export function isPeakNow(now = new Date()) {
  const china = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60 * 1000)
  const day = china.getDay()
  if (day === 0 || day === 6) return false
  const minutes = china.getHours() * 60 + china.getMinutes()
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
}


export function usageTotals(usage) {
  const input = Number(usage?.uncachedInputTokens) || 0
  const cacheRead = Number(usage?.cacheReadTokens) || 0
  const cacheWrite = Number(usage?.cacheWriteTokens) || 0
  const output = Number(usage?.outputTokens) || 0
  return { input, cacheRead, cacheWrite, output, total: input + cacheRead + cacheWrite + output }
}


export function estimateCost(totals, model, peak) {
  const pricing = TOKEN_PRICING.models[model] || TOKEN_PRICING.models[TOKEN_PRICING.fallbackModel]
  const rate = peak ? pricing.peak : pricing.idle
  // Cache writes are billed at the cache-miss input rate on DeepSeek.
  return (
    (totals.input * rate.input +
      totals.cacheRead * rate.cacheRead +
      totals.cacheWrite * rate.input +
      totals.output * rate.output) /
    1e6
  )
}


export function usageSummary(state) {
  const usage = state?.usage
  if (!usage) return null
  const totals = usageTotals(usage)
  if (totals.total <= 0) return null
  const model = state.model || TOKEN_PRICING.fallbackModel
  const provider = state.provider || ''
  const pricing = TOKEN_PRICING.models[model] || TOKEN_PRICING.models[TOKEN_PRICING.fallbackModel]
  const peak = isPeakNow()
  // DeepSeek is the only route this table prices; other providers show
  // tokens without a currency figure rather than a wrong one.
  const priced = provider === '' || /deepseek/i.test(provider)
  const cost = priced ? estimateCost(totals, model, peak) : null
  return { ...totals, model, displayName: pricing.name, peak, cost, priced }
}


export function formatTokens(value) {
  if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 2)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}k`
  return String(value)
}


export function formatCny(value) {
  if (!Number.isFinite(value) || value <= 0) return '¥0'
  return `¥${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
}


// 0.18.0 R2：镜像自证行（纯函数，面板两处共用）。
// 输入就是 snapshot.todo.mirrorReport：listed=真正进官方 todo 的条数，hidden=被上限挡掉的条数，
// hiddenByStatus 给出被挡掉那批的状态分布。没有隐藏项（或没开镜像）返回空串，面板不占行。
export function formatMirrorLine(report, t) {
  if (!report) return ''
  const listed = Number(report.listed) || 0
  const hidden = Number(report.hidden) || 0
  if (listed <= 0 || hidden <= 0) return ''
  const byStatus = report.hiddenByStatus || {}
  const parts = []
  for (const status of ['doing', 'blocked', 'todo', 'done']) {
const n = Number(byStatus[status]) || 0
if (n > 0) parts.push(`${status} ${n}`)
  }
  const detail = parts.length > 0 ? `${t('mirrorHidden')} ${hidden}：${parts.join(' / ')}` : `${t('mirrorHidden')} ${hidden}`
  let line = `${t('mirrorTag')} ${listed}/${listed + hidden}（${detail}）`
  // 0.18.1 R3：被 cap 挡掉的 done 逐条报出——让位 = 隐藏，板内仍保留，不是删板。
  const evictedTotal = Number(report.evictedTotal) || 0
  const evicted = Array.isArray(report.evicted) ? report.evicted : []
  if (evictedTotal > 0) {
const names = evicted.map((x) => String((x && x.title) || (x && x.key) || '')).filter(Boolean)
const tail = evictedTotal > names.length ? ` +${evictedTotal - names.length}` : ''
line += ` · ${t('mirrorEvicted')} ${evictedTotal}${tail}：${names.join('、')}（${t('mirrorEvictedKeep')}）`
  }
  return line
}


export function formatTidyLine(tidy, t) {
  if (!tidy) return ''
  const pending = Number(tidy.pendingCount) || 0
  if (pending > 0) {
return tidy.auto === true ? t('tidyAutoHint') : t('tidyPendingHint').replace('{n}', String(pending))
  }
  if (Number(tidy.undoable) > 0) return t('tidyUndoHint')
  return ''
}


export function usageLabel(view) {
  if (!view) return ''
  const tokens = `${formatTokens(view.total)} tok`
  return view.cost == null ? tokens : `${tokens} · ≈${formatCny(view.cost)}`
}


export function usageTooltip(view, t) {
  if (!view) return t('usageHint')
  return `${t('usageHint')}\n${view.displayName} · ${view.peak ? t('usagePeak') : t('usageIdle')} · ${t('usageInput')} ${view.input.toLocaleString()} · ${t('usageCache')} ${view.cacheRead.toLocaleString()} · ${t('usageOutput')} ${view.output.toLocaleString()}`
}


export function useSessionUsage(sessionId, usageApi) {
  const [state, setState] = useState(null)
  useEffect(() => {
    if (!sessionId || !usageApi) {
      setState(null)
      return undefined
    }
    let alive = true
    const read = () => {
      if (!alive) return
      try {
        setState(usageApi.read(sessionId))
      } catch (_error) {
        setState(null)
      }
    }
    read()
    const off = usageApi.subscribe(sessionId, read)
    return () => {
      alive = false
      try {
        off?.()
      } catch (_error) {
        // Projection teardown is best-effort.
      }
    }
  }, [sessionId, usageApi])
  return state
}


export function makeT(props) {
  return (key) => {
    try {
      const value = props.t ? props.t(key) : undefined
      if (typeof value === 'string' && value) return value
    } catch (_error) {
      // Fall through to the built-in Chinese dictionary.
    }
    return zh[key] || key
  }
}


export function statusLabel(t, status) {
  return t(STATUS_LABEL[status] || status)
}


export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}


export async function postChanges(sessionId, expectedRevision, changes) {
  const response = await fetch(`${API}/action`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, expectedRevision, changes }),
  })
  const body = await response.json().catch(() => null)
  return { response, body }
}


export async function setPanelActive(sessionId, active, source = 'panel') {
  try {
    const response = await fetch(`${API}/active`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, active, source }),
    })
    return await response.json().catch(() => null)
  } catch (_error) {
    // The board still works; only automatic Agent updates are unavailable.
    return null
  }
}


/** Persist "the agent should keep this board up to date" for one session. */
export async function setAgentEnabled(sessionId, enabled) {
  const body = await setPanelActive(sessionId, enabled, 'user')
  return body && body.ok === true ? body : null
}


/** 浮窗/面板的目标控制面：pause | resume | status（宿主 /progress-union/goal）。 */
export async function controlGoal(sessionId, action) {
  try {
    const response = await fetch(`${API}/goal`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, action }),
    })
    const body = await response.json().catch(() => null)
    return body && body.ok === true ? body : null
  } catch (_error) {
    // The board still works; only the goal control is unavailable.
    return null
  }
}
