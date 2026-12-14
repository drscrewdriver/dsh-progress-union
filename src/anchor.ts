/**
 * dsh-progress-union/anchor — 零依赖锚点契约，供其他插件 import。
 * 版本握手：consumer 读 ANCHOR_VERSION，与 service.version 相等才解析字段。
 *
 * 0.20.0 试点：本文件是 `anchor.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `anchor.js` 由 `npm run build`（tsc，rootDir=src / outDir=仓根）产出，不要手改。
 */
export const ANCHOR_VERSION = 1

export const ANCHOR_ROUTES = {
  anchor: '/progress-union/anchor',
  snapshot: '/progress-union/snapshot',
  status: '/dsh-progress/status',
} as const

export const BOARD_STATUSES = ['todo', 'doing', 'done', 'blocked'] as const

/** 快照里的板面摘要（只声明本文件读到的字段，其余是消费者的自由空间）。 */
export interface AnchorSummary {
  total: number
  done: number
  percent: number
  doing?: number
  todo?: number
  blocked?: number
}

export interface AnchorBoard {
  enabled: boolean
  summary: AnchorSummary
  [key: string]: unknown
}

export interface AnchorTime {
  etaMin?: number
  staleMin?: number
  [key: string]: unknown
}

export interface Anchor {
  version: number
  sessionId: string
  board: AnchorBoard
  time: AnchorTime
  [key: string]: unknown
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 形状校验：新旧快照都能过（version/board/time 必备，不挑新增字段）。 */
export function isAnchor(v: unknown): v is Anchor {
  if (!isObject(v)) return false
  if (typeof v.version !== 'number' || typeof v.sessionId !== 'string') return false
  if (!isObject(v.board) || typeof v.board.enabled !== 'boolean' || !isObject(v.board.summary)) return false
  if (!isObject(v.time)) return false
  const s = v.board.summary as Record<string, unknown>
  return ['total', 'done', 'percent'].every((k) => typeof s[k] === 'number')
}

/** 单行摘要：45% 3/7 · ETA 6m · stale 12m（缺值段省略）。 */
export function anchorLine(anchor: unknown): string {
  if (!isAnchor(anchor)) return ''
  const s = anchor.board.summary
  const bits: string[] = [`${s.percent}% ${s.done}/${s.total}`]
  const eta = Number(anchor.time && anchor.time.etaMin)
  if (Number.isFinite(eta) && eta > 0) bits.push(`ETA ${Math.round(eta)}m`)
  const stale = Number(anchor.time && anchor.time.staleMin)
  if (Number.isFinite(stale) && stale > 0) bits.push(`stale ${Math.round(stale)}m`)
  return bits.join(' · ')
}
