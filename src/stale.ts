/**
 * 0.18.0 R4（Phase 6）：按项的落伍判定。纯函数、零依赖、无时钟（now 由调用方给）。
 *
 * 两类落伍：
 *  - doing 停摆：percentChangedAt（缺省回退 updatedAt）距今 >= doingMs；
 *  - todo 有 done 孪生：同 key 的另一条已 done（完成 >= twinMs），这条 todo 是它的重复记录。
 * 判定只读取、不改板：要不要改由模型/ops 决定（本阶段只提示，不自动改）。
 *
 * 0.21.0：本文件是 `stale.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `stale.js` 由 `npm run build` 产出，不要手改。
 */
const DEFAULT_DOING_MS = 20 * 60 * 1000
const DEFAULT_TWIN_MS = 10 * 60 * 1000

/** 落伍判定读到的板项字段（其余字段对判定无意义）。 */
interface StaleItem {
  id?: unknown
  key?: unknown
  title?: unknown
  status?: unknown
  percentChangedAt?: unknown
  updatedAt?: unknown
}

interface StaleState {
  items?: StaleItem[]
}

interface StaleOptions {
  doingMs?: number
  twinMs?: number
}

export interface StaleEntry {
  id: string
  key: string
  title: string
  status: string
  ageMin: number
  evidence: string
}

function finite(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 进度最后推进时间：percentChangedAt 优先，legacy 项回退 updatedAt。 */
function stampOf(item: StaleItem | null | undefined): number {
  if (!item) return 0
  const changed = finite(item.percentChangedAt, 0)
  if (changed > 0) return changed
  return finite(item.updatedAt, 0)
}

function ageMinutes(at: number, since: number): number {
  return Math.max(0, Math.round((at - since) / 60000))
}

/**
 * 按 ageMin 降序（最久没动的最先）。
 */
export function staleItems(state: StaleState | null | undefined, now: unknown, opts: StaleOptions = {}): StaleEntry[] {
  const items: StaleItem[] = state && Array.isArray(state.items) ? state.items : []
  const at = finite(now, 0) || Date.now()
  const doingMs = Math.max(0, finite(opts.doingMs, DEFAULT_DOING_MS))
  const twinMs = Math.max(0, finite(opts.twinMs, DEFAULT_TWIN_MS))
  const doneByKey = new Map<string, StaleItem>()
  for (const item of items) {
    if (!item || String(item.status || '') !== 'done') continue
    const key = String(item.key || '')
    if (!key || doneByKey.has(key)) continue
    doneByKey.set(key, item)
  }
  const out: StaleEntry[] = []
  for (const item of items) {
    if (!item) continue
    const status = String(item.status || '')
    if (status === 'done') continue
    const id = String(item.id || '')
    const key = String(item.key || '')
    const title = String(item.title || '')
    const twin = key ? doneByKey.get(key) : null
    if (twin) {
      const since = stampOf(twin)
      if (since > 0 && at - since >= twinMs) {
        out.push({ id, key, title, status, ageMin: ageMinutes(at, since), evidence: 'done-twin:' + String(twin.id || '') })
        continue
      }
    }
    if (status !== 'doing') continue
    const since = stampOf(item)
    if (since <= 0) continue
    if (at - since < doingMs) continue
    out.push({ id, key, title, status, ageMin: ageMinutes(at, since), evidence: 'no-progress' })
  }
  out.sort((a, b) => b.ageMin - a.ageMin || a.id.localeCompare(b.id))
  return out
}
