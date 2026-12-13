/**
 * 0.18.0 R2：板 → 官方 todo 的镜像保真。官方槽位只认 content + status，语义只能进 content：
 *   title · {percent}% · 当前：{current} · 阻塞
 * 选片改状态优先（doing > blocked > todo > done），避免条数预算把全部 doing 挤出窗口。
 * 纯函数、零依赖（与 identity.js 同规格）。
 */

export const MIRROR_MAX_CONTENT = 120
const STATUS_RANK = { doing: 0, blocked: 1, todo: 2, done: 3 }
const STATUSES = { doing: 0, blocked: 0, todo: 0, done: 0 }

function pctOf(item) {
  const n = Math.trunc(Number(item && item.percent))
  if (!Number.isFinite(n)) return undefined
  return Math.max(0, Math.min(100, n))
}

/** 富镜像串：doing 带百分比与当前动作，blocked 带「阻塞」；超长先截标题，保留标记 */
export function mirrorContent(item, { max = MIRROR_MAX_CONTENT } = {}) {
  const title = String((item && item.title) || '').trim()
  if (!title) return ''
  const percent = pctOf(item)
  const current = String((item && item.current) || '').trim().slice(0, 60)
  const suffix = [
    item.status === 'doing' && percent !== undefined ? ` · ${percent}%` : '',
    current ? ` · 当前：${current}` : '',
    item.status === 'blocked' ? ' · 阻塞' : '',
  ].join('')
  const room = Math.max(0, max - suffix.length)
  return `${title.slice(0, room)}${suffix}`.slice(0, Math.max(max, suffix.length))
}

/** 反向解析：{ title, percent?, current?, blocked? }——回环时靠它把富内容认回同一项 */
export function parseMirrorContent(content) {
  let rest = String(content ?? '').trim()
  const out = { title: '' }
  if (rest.endsWith(' · 阻塞')) {
    out.blocked = true
    rest = rest.slice(0, -' · 阻塞'.length)
  }
  const currentAt = rest.lastIndexOf(' · 当前：')
  if (currentAt >= 0) {
    out.current = rest.slice(currentAt + ' · 当前：'.length).trim()
    rest = rest.slice(0, currentAt)
  }
  const percentMatch = rest.match(/ · (\d{1,3})%$/)
  if (percentMatch) {
    out.percent = Math.max(0, Math.min(100, Number(percentMatch[1])))
    rest = rest.slice(0, percentMatch.index)
  }
  out.title = rest.trim()
  return out
}

/**
 * 选片：doing 全留 > blocked > todo > done（done 按 updatedAt 降序占剩余额度）。
 * hiddenByStatus 只在选片口径统计；content 去重造成的隐藏由 buildMirror 再补。
 */
export function selectMirrorItems(state, limit) {
  const items = Array.isArray(state && state.items) ? state.items : []
  const total = items.length
  const cap = Math.max(0, Math.min(total, Math.trunc(Number(limit) || 0) || total))
  const sorted = items.slice().sort((a, b) => {
    const rank = (STATUS_RANK[a.status] ?? STATUS_RANK.todo) - (STATUS_RANK[b.status] ?? STATUS_RANK.todo)
    if (rank !== 0) return rank
    if (a.status === 'done' && b.status === 'done') {
      const byUpdated = (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
      if (byUpdated !== 0) return byUpdated
    }
    return (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id || '').localeCompare(String(b.id || ''))
  })
  const selected = sorted.slice(0, cap)
  const hiddenByStatus = { ...STATUSES }
  for (const item of sorted.slice(cap)) {
    const status = item.status in STATUSES ? item.status : 'todo'
    hiddenByStatus[status] += 1
  }
  return { selected, hidden: total - selected.length, hiddenByStatus, total, limit: cap }
}

/**
 * 完整镜像：选片 + 富 content + 去重 + 状态映射（仅首条 doing → in_progress）。
 * 返回 todos 与可自证报告：listed + hidden（= total - listed）+ hiddenByStatus（和恒等于 hidden）。
 */
export function buildMirror(state, limit, { rich = false } = {}) {
  const selection = selectMirrorItems(state, limit)
  const todos = []
  const seen = new Set()
  const mirrored = { ...STATUSES }
  let doingSeen = false
  for (const item of selection.selected) {
    const status = item.status in STATUSES ? item.status : 'todo'
    const content = mirrorContent(item)
    if (!content || seen.has(content)) continue
    seen.add(content)
    mirrored[status] += 1
    let todoStatus = 'pending'
    if (status === 'done') todoStatus = 'completed'
    else if (status === 'doing' && !doingSeen) {
      todoStatus = 'in_progress'
      doingSeen = true
    }
    const todo = { content, status: todoStatus }
    if (rich) {
      if (item.group) todo.group = String(item.group)
      const percent = pctOf(item)
      if (percent !== undefined) todo.percent = percent
      if (status === 'blocked') todo.blocked = true
    }
    todos.push(todo)
  }
  const total = selection.total
  const hiddenByStatus = { ...STATUSES }
  for (const status of Object.keys(STATUSES)) {
    const boardCount = (Array.isArray(state && state.items) ? state.items : []).filter((item) => item.status === status).length
    hiddenByStatus[status] = Math.max(0, boardCount - mirrored[status])
  }
  const listed = todos.length
  return { todos, listed, total, hidden: total - listed, hiddenByStatus, limit: selection.limit }
}
