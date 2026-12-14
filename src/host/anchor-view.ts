/**
 * progressAnchor 只读锚点面（0.26.0 Phase 14 从 src/index.ts 的 D 段抽出）。
 *
 * service（ctx.provide('progressAnchor')）与 HTTP 双平面共用同一个 builder：板(board)
 * / 时间(time) / 用户未确认改动(userEdits) 三层，外加归档头（archive）与会话投影
 * （sessionProjections）。契约见 README「给压缩插件的锚点契约」——ANCHOR_VERSION 与
 * 字段只追加不改名，本文件只搬代码 + 注入依赖，投影 schema 与 notify 语义逐字不变。
 */

import type { Loose } from './board.js'

/** 外部量：apply() 闭包里既有的绑定。 */
export interface AnchorViewDeps {
  /** 宿主 ctx（provide / inject）。 */
  ctx: Loose
  /** sessionId → 板状态。 */
  states: Map<string, any>
  /** sessionId → 时间引擎派生态。 */
  taskMap: Map<string, any>
  /** 单调取时。 */
  now: () => number
  /** 板摘要（board.ts）。 */
  summarize: (items: Loose[]) => Loose
  /** 变更字段压缩（board.ts）。 */
  compactValue: (value: unknown) => unknown
  /** 归档头视图（C1b）。 */
  archiveViewOf: (sessionId: string) => Loose | null
  /** 时间层（C 段）。 */
  staleOf: (sessionId: string, atMs: number) => number
  computeEta: (t: Loose, items: Loose[] | null, atMs: number, smoothing: boolean) => Loose
  /** 时间设置（未使用，保留注入点以对齐旧闭包）。 */
  observers: Map<string, any>
  /** 存储可用（board-flow 私有 unit 的只读投影）。 */
  isPersistent: () => boolean
  /** 卸载收集器（service / projection 的 disposer）。 */
  disposers: Array<() => void>
  /** 数值兜底（util.ts）。 */
  finiteNumber: (value: unknown) => number | undefined
  isObject: (value: unknown) => boolean
  /** 锚点版本。 */
  ANCHOR_VERSION: number
}

/** 对外面。 */
export interface AnchorView {
  buildAnchor: (sessionId: string, atMs?: number) => Loose
  notifyAnchor: (sessionId: string, revision: number) => void
}

export function createAnchorView(deps: AnchorViewDeps): AnchorView {
  const {
    ctx, states, taskMap, now, summarize, compactValue, archiveViewOf, staleOf,
    computeEta, observers, isPersistent, disposers, finiteNumber, isObject, ANCHOR_VERSION,
  } = deps

// ==========================================================================
// D. progressAnchor 只读锚点面（service + HTTP 双平面，同一 builder）
//    消费契约（保护区必嵌 / userEdits 硬约束 / rev 对账 / staleMin 标注）见 README。
// ==========================================================================

function buildAnchor(sessionId: any, atMs = now()) {
  const state = states.get(sessionId)
  const t = taskMap.get(sessionId)
  const items = state ? state.items.slice().sort((a: any, b: any) => a.order - b.order) : []
  const summary = summarize(items)
  const inFlight = items
    .filter((item: any) => item.status === 'doing' || item.status === 'blocked')
    .map((item: any) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      percent: item.percent,
      current: item.current || '',
      next: item.next || '',
    }))
  const pendingChanges = state ? state.userChanges.filter((c: any) => c.revision > state.agentSeenRevision) : []
  const userEdits = pendingChanges.slice(-20).map((c: any) => ({
    revision: c.revision,
    at: c.at,
    kind: c.kind,
    itemId: c.itemId,
    title: c.title,
    fields: (c.fields || [])
      .filter((f: any) => f.field !== 'order')
      .map((f: any) => ({ field: f.field, from: compactValue(f.from), to: compactValue(f.to) })),
  }))
  // 无在场任务（含 turn/end 后）时时间层给零值 + etaBasis='none'（不给伪 ETA，
  // steps 保留供"上一回合跑了多久"参考）；在场时走纯函数 computeEta
  // (smoothing=false)——同 (revision, steps, now) 必同字节。
  const onAir = Boolean(t && t.startedAt && t.active)
  let time
  if (!onAir) {
    time = {
      startedAt: 0, elapsedSec: 0, steps: t ? Number(t.steps) || 0 : 0, etaMin: 0,
      etaBasis: 'none', etaP75Min: 0, overMin: 0, staleMin: staleOf(sessionId, atMs),
      todoDone: t ? Number(t.todoDone) || 0 : 0, todoTotal: t ? Number(t.todoTotal) || 0 : 0,
    }
  } else {
    const eta = computeEta(t, state && state.enabled && items.length ? items : null, atMs, false)
    time = {
      startedAt: Number(t.startedAt) || 0,
      elapsedSec: eta.elapsedSec,
      steps: Number(t.steps) || 0,
      etaMin: eta.etaMin,
      etaBasis: eta.etaBasis,
      etaP75Min: eta.etaP75Min,
      overMin: eta.overMin,
      staleMin: staleOf(sessionId, atMs),
      todoDone: Number(t.todoDone) || 0,
      todoTotal: Number(t.todoTotal) || 0,
    }
  }
  return {
    version: ANCHOR_VERSION,
    sessionId: String(sessionId || ''),
    revision: state ? state.revision : 0,
    updatedAt: state ? Number(state.updatedAt) || 0 : 0,
    // 0.17.1：显式绑定的计划目录名（空串=未绑定）。只追加字段，ANCHOR_VERSION 保持 1。
    planSlug: String((state && state.planSlug) || ''),
    board: {
      enabled: Boolean(state && state.enabled),
      summary,
      inFlight,
      pendingUserChanges: pendingChanges.length,
      // 0.12.0 R4：段信息（只追加字段）。CCI 的 forward view 直接读 handoff/board，
      // 老 consumer 忽略未知键即可——ANCHOR_VERSION 保持 1。
      segment: {
        index: state && state.goal ? Math.trunc(Number(state.goal.roundsStarted) || 0) : 0,
        ops: Number((observers.get(String(sessionId || '')) || {}).turnCalls) || 0,
        // 0.13.0：步数（模型步）——阈值全部按步计，消费方应优先读这个；ops 保留给
        // 老 consumer（它是工具调用数，PTC 会话里比步数大好几倍，不可当阈值单位）。
        steps: Number((observers.get(String(sessionId || '')) || {}).turnSteps) || 0,
        objective: String((state && state.goal && state.goal.objective) || '').slice(0, 300),
        at: state ? Math.trunc(Number(state.updatedAt) || 0) : 0,
        // 0.13.0-rc.4 R4：CCI 在 handoff 缺失时只读 anchor——段摘要走零 I/O 通道。
        summary: (() => { const av = archiveViewOf(sessionId); return av && av.handoff && av.handoff.segmentSummary ? String(av.handoff.segmentSummary) : '' })(),
        archiveSeq: state ? Math.trunc(Number(state.archiveSeq) || 0) : 0,
      },
    },
    time,
    userEdits,
    persistent: isPersistent(),
    // 预留位：prime-memory 关闭槽位尾迹扇出（定性方案见 docs/，本轮恒 null）。
    slotTrail: null,
    // v0.6.0：会话归档头（只追加字段；ANCHOR_VERSION 保持 1，老 consumer 忽略即可）。
    archive: archiveViewOf(sessionId),
  }
}

// —— service 平面（同进程零 I/O；宿主无 provide 面时静默只留 HTTP）——
const anchorListeners = new Map() // sessionId -> Set<listener>
const lastAnchorRevision = new Map() // sessionId -> 已推送的 revision
const anchorApi = {
  version: ANCHOR_VERSION,
  get(sessionId: any, atMs: any) {
    return buildAnchor(String(sessionId || ''), finiteNumber(atMs) ?? now())
  },
  list(atMs: any) {
    const ids = new Set([...states.keys(), ...taskMap.keys()])
    return [...ids].map((sid) => buildAnchor(sid, finiteNumber(atMs) ?? now()))
  },
  // v0.6.0：会话归档读面（CCI 等 consumer 拿 handoff 当「工作预期」）。
  archive(sessionId: any) {
    return archiveViewOf(String(sessionId || ''))
  },
  handoff(sessionId: any) {
    const view = archiveViewOf(String(sessionId || ''))
    return view ? view.handoff : null
  },
  subscribe(listener: any, sessionId: any) {
    if (typeof listener !== 'function') return () => {}
    if (sessionId === undefined) {
      const offs = [...states.keys(), ...taskMap.keys()].map((sid) => anchorApi.subscribe(listener, sid))
      return () => offs.forEach((off) => off())
    }
    const sid = String(sessionId)
    let set = anchorListeners.get(sid)
    if (!set) { set = new Set(); anchorListeners.set(sid, set) }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) anchorListeners.delete(sid)
    }
  },
}
function notifyAnchor(sessionId: any, revision: any) {
  const set = anchorListeners.get(sessionId)
  if (!set || set.size === 0) return
  if (lastAnchorRevision.get(sessionId) === revision) return
  lastAnchorRevision.set(sessionId, revision)
  for (const listener of [...set]) {
    try { listener({ sessionId, revision }) } catch (_err) {}
  }
}
if (typeof ctx.provide === 'function') {
  try {
    const off = ctx.provide('progressAnchor', anchorApi)
    if (typeof off === 'function') disposers.push(off)
  } catch (_err) {
    // 宿主 provide 面形状不符：service 平面缺席，HTTP 平面照旧（锚点主出口）。
  }
}

// —— sessionProjection 平面：全局多会话聚合（rev 稳定字段；时间字段走 HTTP/service）——
function aggregateVersion() {
  let v = 0
  for (const s of states.values()) v += s.revision * 2 + (s.enabled === true ? 1 : 0)
  for (const t of taskMap.values()) v += (Number(t.steps) || 0) + (t.active ? 1 : 0)
  return v
}

function buildProjectionState() {
  const sessions = []
  for (const [sid, s] of states) {
    const t = taskMap.get(sid)
    const items = s.items.slice().sort((a: any, b: any) => a.order - b.order)
    sessions.push({
      sessionId: sid,
      enabled: s.enabled === true,
      revision: s.revision,
      summary: summarize(items),
      pendingUserChanges: s.userChanges.filter((c: any) => c.revision > s.agentSeenRevision).length,
      steps: t ? Number(t.steps) || 0 : 0,
      startedAt: t ? Number(t.startedAt) || 0 : 0,
      boardUpdatedAt: Number(s.updatedAt) || 0,
    })
  }
  sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  return { version: ANCHOR_VERSION, agg: aggregateVersion(), sessions }
}

const projectionParse = (value: any, what: any) => {
  if (!isObject(value)) throw new Error(`${what}: 期望普通对象`)
  if (typeof value.version !== 'number' || typeof value.agg !== 'number' || !Array.isArray(value.sessions)) {
    throw new Error(`${what}: version/agg/sessions 形状不符`)
  }
  return value
}

ctx.inject(['sessionProjections'], (injected: any) => {
  const registry = injected && injected.sessionProjections
  if (!registry || typeof registry.register !== 'function') return
  try {
    const definition = {
      key: 'progressAnchor',
      stateSchema: { parse: (v: any) => projectionParse(v, 'progressAnchor.state') },
      init: () => buildProjectionState(),
      apply: (state: any) => (aggregateVersion() === state.agg ? state : buildProjectionState()),
      wire: {
        viewSchema: { parse: (v: any) => projectionParse(v, 'progressAnchor.view') },
        view: (state: any) => state,
      },
      schema: { parse: (v: any) => projectionParse(v, 'progressAnchor.view') },
      view: (state: any) => state,
      stateVersion: 0,
    }
    const off = registry.register(definition)
    if (typeof off === 'function') disposers.push(off)
  } catch (_err) {
    // 投影平面缺席/形状不符：消费方按 capability absence 降级，不影响板与锚点主出口。
  }
})

  return { buildAnchor, notifyAnchor }
}
