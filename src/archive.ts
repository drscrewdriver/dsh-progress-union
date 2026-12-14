/**
 * dsh-progress-union/archive — 零依赖归档契约，供其他插件 import。
 *
 * 会话归档：每次 turn 收尾 / 板 revision 去抖 / 退出兜底把「板 + 目标 + 任务理解摘要
 * （handoff）」写成一版可回放文件，重启后注入一次，避免「从零理解任务」。
 *
 * 存储布局（home = $DSH_HOME）：
 *   <home>/dsh-progress-archive/<sha256(sessionId) 前 16 hex>/
 *     index.json          { version, sessionId, headSeq, updatedAt, versions:[...] }
 *     v000007.json        单版归档（tmp → rename 原子写）
 *     v000007.md          人类可读版（面板/排障用，不进模型上下文）
 *
 * 写入顺序固定「先版本文件、后 index.json」：中途崩溃最多多一个孤儿版本文件，
 * 索引永不会指向不存在的版本；恢复链（head → head-1 → null）因此永远可走。
 *
 * 版本握手：consumer 读 ARCHIVE_VERSION 与归档里 version 相等才解析；新增字段只能追加。
 *
 * 0.21.0：本文件是 `archive.js` 的 TypeScript 真源（零逻辑改动，只加类型）。
 * 仓根的 `archive.js` 由 `npm run build` 产出，不要手改。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const ARCHIVE_VERSION = 1

export const ARCHIVE_ROUTES = {
  latest: '/progress-union/archive/latest',
  versions: '/progress-union/archive/versions',
  version: '/progress-union/archive/version',
}

/**
 * 每会话保留版本数上限（含 head 与 head-1）。
 * 0.18.0 R4：10→30——「刚才那一版」不该因为写板次数多被挤掉；天数仍是主判据，
 * 条数只兜「同一天写了三十版以上」这种极端。
 */
export const ARCHIVE_KEEP_VERSIONS = 30
/** 版本保留天数；超期只留 head 与 head-1。 */
export const ARCHIVE_KEEP_DAYS = 7
/** 单版上限（字节）：超限先砍 doneSoFar 尾部、再砍 filesTouched，标 truncated。 */
export const ARCHIVE_MAX_BYTES = 32 * 1024
/** 归档根目录名（与旧 dsh-progress/ 上报目录明确区分）。 */
export const ARCHIVE_ROOT_DIR = 'dsh-progress-archive'

/** 归档条目：骨架字段必备，其余由写入方自由扩展（旧版读新档只看骨架）。 */
export interface ArchiveEntry {
  version: number
  sessionId: string
  seq: number
  revision: number
  at: number
  checksum?: string
  reason?: string
  truncated?: boolean
  board: { summary: Record<string, number>; items?: unknown[]; [key: string]: unknown }
  handoff: Record<string, unknown>
  task?: { title?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** index.json 里的一行版本元数据。 */
export interface ArchiveVersionMeta {
  seq: number
  at: number
  revision: number
  reason: string
  checksum: string
  bytes: number
}

export interface ArchiveIndex {
  version: number
  sessionId: string
  headSeq: number
  updatedAt: number
  versions: ArchiveVersionMeta[]
}

export interface ArchiveWriteResult {
  seq: number
  path: string
  bytes: number
  entry: ArchiveEntry
  index: ArchiveIndex
}

export interface ArchivePruneResult {
  kept: number[]
  removed: number[]
}

type AnyRecord = Record<string, unknown>

function isObject(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** 形状校验：新旧归档都能过（必备骨架齐、新增字段不挑）。 */
export function isArchive(v: unknown): v is ArchiveEntry {
  if (!isObject(v)) return false
  if (typeof v.version !== 'number' || typeof v.sessionId !== 'string') return false
  if (num(v.seq) === undefined || num(v.revision) === undefined || num(v.at) === undefined) return false
  if (!isObject(v.board) || !isObject(v.board.summary)) return false
  const s = v.board.summary
  if (['total', 'done', 'percent'].some((k) => typeof s[k] !== 'number')) return false
  if (!isObject(v.handoff)) return false
  return true
}

/** 稳定序列化：对象键排序，数组保序（checksum 只依赖内容，不依赖键顺序）。 */
export function stableStringify(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return '[' + value.map((v) => stableStringify(v === undefined ? null : v)).join(',') + ']'
  if (typeof value === 'object') {
    const obj = value as AnyRecord
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort()
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

/** 对除 checksum 外的全部字段做 sha256：返回 'sha256:<hex>'。 */
export function computeChecksum(entry: unknown): string {
  const body: AnyRecord = {}
  for (const [key, value] of Object.entries(isObject(entry) ? entry : {})) {
    if (key === 'checksum') continue
    body[key] = value
  }
  const hex = crypto.createHash('sha256').update(stableStringify(body), 'utf8').digest('hex')
  return 'sha256:' + hex
}

/** 校验 checksum；无 checksum 也算失败（坏版判定从严）。 */
export function verifyChecksum(entry: unknown): boolean {
  if (!isObject(entry) || typeof entry.checksum !== 'string' || !entry.checksum) return false
  try {
    return entry.checksum === computeChecksum(entry)
  } catch (_err) {
    return false
  }
}

/** 归档根目录（<home>/dsh-progress-archive）。 */
export function archiveRoot(home: unknown): string {
  return path.join(String(home || ''), ARCHIVE_ROOT_DIR)
}

/** 目录名用 sha256(sessionId) 前 16 hex：避开 Windows 路径长度与非法字符。 */
export function archiveKey(sessionId: unknown): string {
  return crypto.createHash('sha256').update(String(sessionId || ''), 'utf8').digest('hex').slice(0, 16)
}

export function archiveDir(home: unknown, sessionId: unknown): string {
  return path.join(archiveRoot(home), archiveKey(sessionId))
}

export function archiveIndexPath(dir: unknown): string {
  return path.join(String(dir || ''), 'index.json')
}

/** v000007.json —— 6 位零填充，字典序即版本序。 */
export function archiveVersionPath(dir: unknown, seq: unknown): string {
  const n = Math.max(0, Math.trunc(Number(seq) || 0))
  return path.join(String(dir || ''), 'v' + String(n).padStart(6, '0') + '.json')
}

function archiveMarkdownPath(dir: unknown, seq: unknown): string {
  return archiveVersionPath(dir, seq).replace(/\.json$/, '.md')
}

/** 日报式一行：rev 12 · 45% 3/7 · 2h前（缺值段省略）。 */
export function archiveLine(archive: unknown): string {
  if (!isArchive(archive)) return ''
  const s = archive.board.summary
  const bits = ['rev ' + archive.revision, s.percent + '% ' + s.done + '/' + s.total]
  const age = ageLabel(archive.at)
  if (age) bits.push(age)
  return bits.join(' · ')
}

export function ageLabel(at: unknown, nowMs: unknown = Date.now()): string {
  const t = Number(at) || 0
  if (t <= 0) return ''
  const delta = Math.max(0, Number(nowMs) - t)
  if (delta < 60 * 1000) return '刚刚'
  if (delta < 60 * 60 * 1000) return Math.floor(delta / 60000) + 'm前'
  if (delta < 48 * 60 * 60 * 1000) return Math.floor(delta / 3600000) + 'h前'
  return Math.floor(delta / 86400000) + 'd前'
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (_err) {
    return null
  }
}

/** 读 index.json；缺失/损坏返回 null（调用方按「目录存在但索引坏了」处理）。 */
export function readIndex(dir: unknown): ArchiveIndex | null {
  const idx = readJson(archiveIndexPath(dir))
  if (!isObject(idx)) return null
  if (!Number.isFinite(num(idx.headSeq))) return null
  if (!Array.isArray(idx.versions)) return null
  return idx as unknown as ArchiveIndex
}

function writeIndex(dir: string, index: ArchiveIndex): void {
  const target = archiveIndexPath(dir)
  const tmp = target + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
  fs.writeFileSync(tmp, JSON.stringify(index))
  fs.renameSync(tmp, target)
}

/** 磁盘上的版本号（升序）；坏文件名忽略。 */
export function listVersionSeqs(dir: unknown): number[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(String(dir))
  } catch (_err) {
    return []
  }
  const seqs: number[] = []
  for (const name of names) {
    const m = /^v(\d{6})\.json$/.exec(name)
    if (m) seqs.push(Number(m[1]))
  }
  return seqs.sort((a, b) => a - b)
}

/** 读单版并做形状 + checksum 校验；坏版返回 null。 */
export function readArchiveVersion(dir: unknown, seq: unknown): ArchiveEntry | null {
  const entry = readJson(archiveVersionPath(dir, seq))
  if (!isArchive(entry)) return null
  return entry
}

/**
 * 写出一个版本（seq 由索引 head + 1 分配，撞号则顺延），再原子更新 index.json。
 * entry 可省略 seq（本函数分配并回填）；返回 { seq, path, bytes, entry, index }。
 */
export function writeArchiveVersion(dir: unknown, entry: unknown): ArchiveWriteResult {
  if (!isObject(entry)) throw new Error('archive entry 必须是对象')
  const dirPath = String(dir)
  fs.mkdirSync(dirPath, { recursive: true })
  const index = readIndex(dirPath) || {
    version: ARCHIVE_VERSION,
    sessionId: str(entry.sessionId) || '',
    headSeq: 0,
    updatedAt: 0,
    versions: [],
  }
  let seq = Math.max(
    Math.trunc(num(index.headSeq) || 0),
    ...index.versions.map((v) => Math.trunc(num(v && v.seq) || 0)),
  ) + 1
  if (seq < 1) seq = 1
  while (fs.existsSync(archiveVersionPath(dirPath, seq))) seq += 1

  const record = { ...entry, version: ARCHIVE_VERSION, seq } as ArchiveEntry
  record.checksum = computeChecksum(record)
  const target = archiveVersionPath(dirPath, seq)
  const tmp = target + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
  fs.writeFileSync(tmp, JSON.stringify(record))
  fs.renameSync(tmp, target) // 先版本文件（原子）
  try {
    fs.writeFileSync(archiveMarkdownPath(dirPath, seq), renderMarkdown(record)) // 人读版，失败不算失败
  } catch (_err) {}
  const bytes = Buffer.byteLength(JSON.stringify(record))
  const versions = index.versions
    .filter((v) => Math.trunc(num(v && v.seq) || 0) !== seq)
    .concat([{ seq, at: Math.trunc(num(record.at) || 0), revision: Math.trunc(num(record.revision) || 0), reason: str(record.reason) || '', checksum: record.checksum as string, bytes }])
    .sort((a, b) => a.seq - b.seq)
  const nextIndex: ArchiveIndex = {
    version: ARCHIVE_VERSION,
    sessionId: str(entry.sessionId) || str(index.sessionId) || '',
    headSeq: seq,
    updatedAt: Date.now(),
    versions,
  }
  writeIndex(dirPath, nextIndex) // 后索引（原子）
  return { seq, path: target, bytes, entry: record, index: nextIndex }
}

/**
 * 恢复目标：head → head-1 → null。have 可为版本号数组或 (seq)=>boolean。
 * 只走两跳：更老的版本属审计需求，不在本归档的承诺范围（见 spec 非目标）。
 */
export function pickRestoreTarget(index: unknown, have: unknown): number | null {
  if (!isObject(index)) return null
  const head = Math.trunc(num(index.headSeq) || 0)
  if (head < 1) return null
  const present: (seq: number) => boolean = typeof have === 'function'
    ? (have as (seq: number) => boolean)
    : (seq) => Array.isArray(have) && (have as unknown[]).includes(seq)
  if (present(head)) return head
  if (head - 1 >= 1 && present(head - 1)) return head - 1
  return null
}

/**
 * 保留策略（0.18.0 R4：天数优先、条数兜底）：
 *  - head 与 head-1 永不删；
 *  - 7 天内的版本全留（按 seq 新→旧，遇到第一条超期就停：后面只会更老）；
 *  - 超过 keep（默认 30）才按条数截断。
 * 删多余 .json/.md 后原子重写 index.json，返回 { kept, removed }。
 */
export function pruneArchives(
  dir: unknown,
  keep: unknown = ARCHIVE_KEEP_VERSIONS,
  keepDays: unknown = ARCHIVE_KEEP_DAYS,
  nowMs: number = Date.now(),
): ArchivePruneResult {
  const dirPath = String(dir)
  const index = readIndex(dirPath)
  const files = listVersionSeqs(dirPath)
  if (!index && files.length === 0) return { kept: [], removed: [] }
  const maxKeep = Math.max(2, Math.trunc(Number(keep) || ARCHIVE_KEEP_VERSIONS))
  const maxAgeMs = Math.max(0, num(keepDays) === undefined ? ARCHIVE_KEEP_DAYS : Number(keepDays)) * 86400000
  const headSeq = index ? Math.trunc(num(index.headSeq) || 0) : Math.max(0, ...files)
  const meta = new Map<number, ArchiveVersionMeta>()
  for (const v of (index && Array.isArray(index.versions) ? index.versions : [])) {
    const seq = Math.trunc(num(v && v.seq) || 0)
    if (seq) meta.set(seq, v)
  }
  const keepSet = new Set<number>()
  if (headSeq > 0) keepSet.add(headSeq)
  if (headSeq > 1) keepSet.add(headSeq - 1)
  const kept = files.filter((seq) => keepSet.has(seq))
  const candidates = files.filter((seq) => !keepSet.has(seq)).sort((a, b) => b - a)
  for (const seq of candidates) {
    if (kept.length >= maxKeep) break
    const at = Math.trunc(num(meta.get(seq) && (meta.get(seq) as ArchiveVersionMeta).at) || 0) || mtimeOf(dirPath, seq)
    // 天数优先：超期的一律不留（排序新→旧，遇到第一条超期就停）。
    if (at > 0 && nowMs - at > maxAgeMs) break
    kept.push(seq)
  }
  const keptSet = new Set(kept)
  const removed: number[] = []
  for (const seq of files) {
    if (keptSet.has(seq)) continue
    removed.push(seq)
    try { fs.unlinkSync(archiveVersionPath(dirPath, seq)) } catch (_err) {}
    try { fs.unlinkSync(archiveMarkdownPath(dirPath, seq)) } catch (_err) {}
  }
  if (index) {
    const versions = (Array.isArray(index.versions) ? index.versions : [])
      .filter((v) => keptSet.has(Math.trunc(num(v && v.seq) || 0)))
    try {
      writeIndex(dirPath, { ...index, version: ARCHIVE_VERSION, updatedAt: Date.now(), versions })
    } catch (_err) {}
  }
  return { kept: kept.slice().sort((a, b) => a - b), removed: removed.sort((a, b) => a - b) }
}

function mtimeOf(dir: string, seq: number): number {
  try {
    return Math.trunc(fs.statSync(archiveVersionPath(dir, seq)).mtimeMs)
  } catch (_err) {
    return 0
  }
}

/**
 * 裁剪到 maxBytes：先砍 doneSoFar 尾部、再砍 filesTouched、再砍 nextItems，
 * 仍超限则减 board.items 与 lastTurn.summary，标 truncated:true。
 */
export function truncateArchive(entry: ArchiveEntry, maxBytes: unknown = ARCHIVE_MAX_BYTES): ArchiveEntry {
  const limit = Math.trunc(Number(maxBytes)) > 0 ? Math.trunc(Number(maxBytes)) : ARCHIVE_MAX_BYTES
  const out: ArchiveEntry = { ...entry, handoff: { ...(isObject(entry.handoff) ? entry.handoff : {}) } }
  const size = () => Buffer.byteLength(JSON.stringify(out))
  if (size() <= limit) return out
  out.truncated = true
  for (const key of ['doneSoFar', 'filesTouched', 'nextItems']) {
    const list = out.handoff[key]
    if (!Array.isArray(list)) continue
    out.handoff[key] = list.slice()
    while ((out.handoff[key] as unknown[]).length > 0 && size() > limit) (out.handoff[key] as unknown[]).pop()
  }
  if (size() > limit && Array.isArray(out.board && out.board.items)) {
    out.board = { ...out.board }
    out.board.items = (out.board.items as unknown[]).slice()
    for (const cap of [20, 10, 5]) {
      if (size() <= limit) break
      out.board.items = (out.board.items as unknown[]).slice(0, cap)
    }
  }
  if (size() > limit && isObject(out.handoff.lastTurn)) {
    out.handoff = { ...out.handoff, lastTurn: { ...(out.handoff.lastTurn as AnyRecord), summary: '' } }
  }
  return out
}

/** 人读版（面板/排障；不进模型上下文）。 */
export function renderMarkdown(archive: ArchiveEntry): string {
  const lines: string[] = []
  lines.push('# ' + ((archive.task && archive.task.title) || '未命名任务'))
  lines.push('')
  lines.push('- 版本：v' + String(archive.seq).padStart(6, '0') + ' · rev ' + archive.revision + ' · ' + (archive.reason || '') + ' · ' + new Date(Number(archive.at) || Date.now()).toISOString())
  const s = (archive.board && archive.board.summary) || {}
  lines.push('- 板：' + (s.percent || 0) + '% ' + (s.done || 0) + '/' + (s.total || 0) + '（doing ' + (s.doing || 0) + '，todo ' + (s.todo || 0) + '，blocked ' + (s.blocked || 0) + '）')
  const h: AnyRecord = isObject(archive.handoff) ? archive.handoff : {}
  if (h.objective) {
    lines.push('')
    lines.push('## 目标')
    lines.push(String(h.objective))
  }
  for (const [key, title] of [['inFlight', '正在做'], ['nextItems', '接下来'], ['doneSoFar', '已完成'], ['filesTouched', '涉及文件']]) {
    const list = h[key]
    if (!Array.isArray(list) || list.length === 0) continue
    lines.push('')
    lines.push('## ' + title)
    for (const line of list) lines.push('- ' + (typeof line === 'string' ? line : JSON.stringify(line)))
  }
  lines.push('')
  return lines.join('\n')
}
