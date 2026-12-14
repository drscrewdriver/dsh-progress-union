/**
 * 辅助 / ops LLM 失败诊断日志（0.23.0 从 src/index.ts 抽出）。
 *
 * 背景：ops 路由链全挂时只剩一句「调用失败（This operation was aborted）｜
 * （assistant-empty）」，没有日志就不知道是超时、空响应、还是适配器崩了。
 * 记录面：路由（provider/model/host，不含 key）、耗时、abort、HTTP 状态、
 * finish reason、请求摘要、原始响应头尾（空响应时最关键）。
 *
 * 抽模块的方式：原来这些函数是 `apply()` 闭包，直接读 `config.diagRoot` 与
 * `cfg.diagLog`，所以搬不出来。现在**外部量全部作为参数传入**：
 *   - `getRoot()`  → 诊断根目录（测试传 config.diagRoot；测试进程返回 null 即不落盘）
 *   - `isEnabled()`→ `cfg.diagLog === 'off'` 的开关（写一条前短路）
 * 模块本身不碰 process.env / os.homedir / 配置对象，纯 I/O + 纯格式化。
 */

import fs from 'node:fs'
import path from 'node:path'

/** 单个诊断文件的上限与保留份数（4MB / 3 份，原样沿用）。 */
export const DIAG_MAX_BYTES = 4 * 1024 * 1024
export const DIAG_KEEP_FILES = 3

/** 一条诊断记录的最小骨架；其余字段由调用方展开（JSONL 一行一条）。 */
export interface DiagRecord {
  [key: string]: unknown
}

/** 路由摘要：绝不写 apiKey，baseUrl 只留 host。 */
export interface DiagRouteSummary {
  mode: string
  provider: string
  model: string
  baseUrlHost: string
  timeoutMs: number
  hasApiKey: boolean
}

/** `readDiagRecent` 的回执：目录可能为空（未启用/测试进程）。 */
export interface DiagRecent {
  dir: string
  entries: unknown[]
}

export interface DiagOptions {
  /** 诊断根目录；返回 null 表示这次进程不落盘（例如测试进程）。 */
  getRoot: () => string | null
  /** 诊断是否启用（配置 `diagLog === 'off'` 时整条短路）。 */
  isEnabled: () => boolean
}

export interface DiagLogger {
  readonly DIAG_MAX_BYTES: number
  readonly DIAG_KEEP_FILES: number
  /** 诊断根目录本身（未覆盖时是 $DSH_HOME），null = 不落盘。 */
  diagRootDir: () => string | null
  /** 诊断文件所在目录：`<root>/progress-union-diag`。 */
  diagDirOf: () => string | null
  /** 截断成日志里可读的摘要（保留头尾，长度差写进括号，避免静默丢失）。 */
  diagClip: (value: unknown, max: number) => string
  /** Error → `{ name, message, stack(前5行) }`；非 Error 也给出可读串。 */
  diagError: (err: unknown) => { name: string; message: string; stack: string }
  /** 路由摘要（脱敏）。 */
  diagRoute: (route: unknown) => DiagRouteSummary
  /** 写一条诊断记录；失败静默（日志本身绝不影响主流程）。返回落盘路径。 */
  writeDiag: (kind: string, record: DiagRecord) => string
  /** 最近若干条诊断记录（/progress diag 用；只读、按文件倒序）。 */
  readDiagRecent: (limit?: number) => DiagRecent
}

/**
 * 构造诊断器。所有外部依赖（目录来源、开关）都由调用方以闭包传入，
 * 这样本模块在单测里可以完全脱离宿主配置独立驱动。
 */
export function createDiagLogger(options: DiagOptions): DiagLogger {
  const getRoot = options.getRoot
  const isEnabled = options.isEnabled

  function diagRootDir(): string | null {
    const home = getRoot()
    return home || null
  }

  function diagDirOf(): string | null {
    const home = diagRootDir()
    return home ? path.join(home, 'progress-union-diag') : null
  }

  function rotateDiagFile(file: string): void {
    try {
      const st = fs.statSync(file)
      if (!st.isFile() || st.size < DIAG_MAX_BYTES) return
      for (let i = DIAG_KEEP_FILES - 1; i >= 1; i -= 1) {
        const from = `${file}.${i}`
        if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i + 1}`)
      }
      fs.renameSync(file, `${file}.1`)
    } catch (_err) {}
  }

  /** 截断成日志里可读的摘要（保留头尾，长度差写进括号，避免静默丢失）。 */
  function diagClip(value: unknown, max: number): string {
    const raw = typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value))
    if (raw.length <= max) return raw
    const head = Math.max(1, Math.floor(max * 0.6))
    const tail = Math.max(1, max - head)
    return `${raw.slice(0, head)}…(+${raw.length - max})…${raw.slice(-tail)}`
  }

  function diagError(err: unknown): { name: string; message: string; stack: string } {
    if (err instanceof Error) {
      return { name: err.name, message: err.message, stack: String(err.stack || '').split('\n').slice(0, 5).join('\n') }
    }
    return { name: 'Error', message: String(err), stack: '' }
  }

  /** 路由摘要：**绝不写 apiKey**，baseUrl 只留 host（路径/密钥查询在旁路）。 */
  function diagRoute(route: unknown): DiagRouteSummary {
    const a = (route && typeof route === 'object' ? route : {}) as Record<string, any>
    let host = ''
    try {
      if (a.baseUrl) host = new URL(String(a.baseUrl)).host
    } catch (_err) {}
    return {
      mode: String(a.mode || ''),
      provider: String(a.provider || ''),
      model: String(a.model || ''),
      baseUrlHost: host,
      timeoutMs: Number(a.timeoutMs || 0) || 0,
      hasApiKey: Boolean(String(a.apiKey || '') !== ''),
    }
  }

  /** 写一条诊断记录。失败静默（日志本身绝不影响主流程）。返回落盘路径。 */
  function writeDiag(kind: string, record: DiagRecord): string {
    if (!isEnabled()) return ''
    const dir = diagDirOf()
    if (!dir) return ''
    try {
      fs.mkdirSync(dir, { recursive: true })
      const day = new Date().toISOString().slice(0, 10)
      const file = path.join(dir, `${kind}-${day}.jsonl`)
      rotateDiagFile(file)
      const line = `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...record })}\n`
      fs.appendFileSync(file, line, 'utf8')
      return file
    } catch (_err) {
      return ''
    }
  }

  /** 最近若干条诊断记录（/progress diag 用；只读、按文件倒序）。 */
  function readDiagRecent(limit = 10): DiagRecent {
    const dir = diagDirOf()
    if (!dir) return { dir: '', entries: [] }
    let names: string[] = []
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort().reverse()
    } catch (_err) {
      return { dir, entries: [] }
    }
    const entries: unknown[] = []
    for (const name of names) {
      if (entries.length >= limit) break
      try {
        const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).filter(Boolean)
        for (const line of lines.reverse()) {
          if (entries.length >= limit) break
          try { entries.push(JSON.parse(line)) } catch (_err) {}
        }
      } catch (_err) {}
    }
    return { dir, entries }
  }

  return {
    DIAG_MAX_BYTES,
    DIAG_KEEP_FILES,
    diagRootDir,
    diagDirOf,
    diagClip,
    diagError,
    diagRoute,
    writeDiag,
    readDiagRecent,
  }
}
