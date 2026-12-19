/**
 * dsh-progress-union — connect 系列 provider（trae / workbuddy）的 API 异常识别。
 *
 * 纯逻辑、零依赖、可单测。口径与 dsh-session-guard 的 `src/connect-api.ts` 一致，
 * 但**不跨插件 import**（两个插件各自打包，不能互为依赖）：同一份常量在本仓独立维护。
 *
 * 本仓只做「识别 + 停止自动续轮」：
 * - provider 从 `request/header` / `model/selection` 会话事件跟踪（同一会话可中途切换）；
 * - 失败事实从 `assistant/attempt` 的 `stream` 里取 finish error（结构化 code/status）；
 * - 只有回合最终 `turn/end error` 才落 blocked；失败尝试被恢复后成功的回合不受影响。
 */

/** connect 家族前缀（`^(trae|workbuddy)(-|$)`）。 */
export const CONNECT_PROVIDER_FAMILIES: readonly string[] = Object.freeze(['trae', 'workbuddy'])

/**
 * 非异常白名单：用户取消与合法的上下文/图片恢复
 * （`ABORTED` 已由既有 preempt 逻辑处理，`CONTEXT_WINDOW_EXCEEDED` / `IMAGE_OFFLOAD_REQUIRED` 是恢复通路）。
 */
export const CONNECT_API_EXEMPT_CODES: ReadonlySet<string> = Object.freeze(new Set([
  'ABORTED',
  'CONTEXT_WINDOW_EXCEEDED',
  'IMAGE_OFFLOAD_REQUIRED',
]))

/** failure 的最小形状。 */
export interface FailureLike {
  code?: unknown
  status?: unknown
  message?: unknown
}

/** 从 attempt stream 提取出的失败事实。 */
export interface AttemptFailure {
  code: string
  status?: number
  message: string
}

/** provider 归一：去空白 + 小写。 */
export function normalizeProvider(provider: unknown): string {
  return typeof provider === 'string' ? provider.trim().toLowerCase() : ''
}

/** 是否 connect 家族 provider。 */
export function isConnectProvider(provider: unknown): boolean {
  const p = normalizeProvider(provider)
  if (p === '') return false
  for (const family of CONNECT_PROVIDER_FAMILIES) {
    if (p === family || p.startsWith(`${family}-`)) return true
  }
  return false
}

/** failure.code 归一：去空白 + 大写（空/非字符串 → 空串）。 */
export function normalizeFailureCode(failure: FailureLike | null | undefined): string {
  const raw = failure?.code
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}

/** 是否 connect API 异常（值得停止自动续轮的失败）。 */
export function isConnectApiAnomaly(provider: unknown, failure?: FailureLike | null): boolean {
  if (!isConnectProvider(provider)) return false
  return !CONNECT_API_EXEMPT_CODES.has(normalizeFailureCode(failure))
}

/** 稳定短标签 `<provider>:<CODE>`（阻塞原因/日志用，不注入上游长文案）。 */
export function connectApiLabel(provider: unknown, failure?: FailureLike | null): string {
  const p = normalizeProvider(provider) || 'unknown'
  const code = normalizeFailureCode(failure) || 'UNKNOWN'
  return `${p}:${code}`
}

/** 一层 stream 记录可能是 `{chunk:{...}}`（真实形态）或直接就是 chunk。 */
function chunkOf(record: unknown): any {
  if (!record || typeof record !== 'object') return undefined
  const inner = (record as any).chunk
  if (inner && typeof inner === 'object') return inner
  return record
}

/**
 * 从 `assistant/attempt.data.stream` 取最后一次失败尝试的 finish error。
 * 找不到 finish/error 时返回 null（fail-open：识别不到就不 block）。
 */
export function extractAttemptFailure(stream: unknown): AttemptFailure | null {
  if (!Array.isArray(stream)) return null
  let found: AttemptFailure | null = null
  for (const record of stream) {
    const chunk = chunkOf(record)
    if (!chunk || chunk.type !== 'finish') continue
    const reason = chunk.reason
    if (!reason || typeof reason !== 'object' || reason.kind !== 'error') continue
    const failure = reason.failure ?? reason.error ?? {}
    const out: AttemptFailure = {
      code: normalizeFailureCode(failure) || 'UNKNOWN',
      message: typeof failure?.message === 'string' ? failure.message : '',
    }
    const status = failure?.status
    if (typeof status === 'number' && Number.isFinite(status)) out.status = status
    found = out
  }
  return found
}

/** 落 blocked 的原因文案（≤200 字，含 provider 与 code，可复现排查）。 */
export function connectApiBlockReason(provider: unknown, failure?: FailureLike | null): string {
  const label = connectApiLabel(provider, failure)
  const text = `connect API 异常（${label}），已停止自动续轮；修复后可 /progress-goal resume`
  return text.length <= 200 ? text : `${text.slice(0, 197)}...`
}
