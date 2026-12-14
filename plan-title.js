/**
 * plan-title —— 计划会话命名用的纯函数（0.19.0 W1）。
 *
 * 三个导出：
 *   planTitleFromSpec(dir)             spec.md 的首个 H1（跳围栏、剥前缀、折叠空白）
 *   truncateTitleBytes(input, maxBytes) UTF-8 字节安全截断（不切 code point、不加省略号）
 *   planTitleOf(dir, slug, maxBytes)    H1 || slug → 截断
 *
 * 为什么不塞进 index.js：H1 提取与字节截断是纯函数，可以脱离宿主整套 mock 单测；
 * 塞进去只会让 8794 行的 index.js 更长。
 *
 * 读盘上限与 index.js 的 readCapped 一致（48KB）：spec.md 是背景文档，头部的 H1
 * 一定在前几 KB 里，读整份大文件没有收益。
 */
import fs from 'node:fs'
import path from 'node:path'

/** spec 的读盘上限：与 index.js readCapped 的默认值一致，避免两处口径漂移。 */
export const PLAN_SPEC_MAX_BYTES = 48 * 1024
/** 宿主 sessionTitle 的 maxTitleBytes（bundle/base/cordis.patch.yml:65）。 */
export const PLAN_TITLE_MAX_BYTES = 80

const SPEC_FILE = 'spec.md'
/** 「Spec: xxx」/「规范：xxx」这类前缀——标题里不需要，剥掉才像会话名。 */
const TITLE_PREFIX = /^(?:Spec|Specification|规范)\s*[:：]\s*/i
/** 只认一级标题：`# ` 后必须还有内容。 */
const H1 = /^#\s+(.*)$/

function readCappedUtf8(file, maxBytes = PLAN_SPEC_MAX_BYTES) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size <= 0) return ''
    const cap = Math.max(4096, Number(maxBytes) || PLAN_SPEC_MAX_BYTES)
    if (st.size <= cap) return fs.readFileSync(file, 'utf8')
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(cap)
      const read = fs.readSync(fd, buf, 0, cap, 0)
      return buf.subarray(0, read).toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch (_err) {
    return ''
  }
}

/**
 * 首个 H1 当标题。围栏内的 `#` 是代码注释（shell / yaml / markdown 示例），不是标题，
 * 所以维护 in-fence 状态：``` 与 ~~~ 都算，同种围栏才闭合。
 * 无 H1 / 读不到 / 目录为空 → 返回 ''（调用方回落 slug，绝不抛错）。
 */
export function planTitleFromSpec(dir) {
  if (!dir || typeof dir !== 'string') return ''
  const markdown = readCappedUtf8(path.join(dir, SPEC_FILE))
  if (!markdown) return ''
  let fence = ''
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim()
    const fenceMark = /^(`{3,}|~{3,})/.exec(line)
    if (fenceMark) {
      const char = fenceMark[1][0]
      if (!fence) fence = char
      else if (fence === char) fence = ''
      continue
    }
    if (fence) continue
    const hit = H1.exec(line)
    if (!hit) continue
    const body = hit[1].replace(TITLE_PREFIX, '').replace(/\s+/g, ' ').trim()
    if (body) return body
    // `# ` 空标题：继续找下一个 H1，别把整份文档当成没标题。
  }
  return ''
}

/**
 * 按 UTF-8 字节截断，绝不切半个 code point，也不加省略号（与宿主 normalizeSessionTitle 同口径）。
 * 不 trim 内部空白、不 trim 尾部（截断就是截断，语义交给调用方）。
 */
export function truncateTitleBytes(input, maxBytes = PLAN_TITLE_MAX_BYTES) {
  const text = typeof input === 'string' ? input : String(input == null ? '' : input)
  const cap = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Math.trunc(Number(maxBytes)) : PLAN_TITLE_MAX_BYTES
  if (!text) return ''
  if (Buffer.byteLength(text, 'utf8') <= cap) return text
  let used = 0
  let out = ''
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (used + size > cap) break
    used += size
    out += char
  }
  return out
}

/**
 * 目标标题：spec.md 的 H1 优先，缺失回落 slug 原文；最后统一按字节截断。
 * 返回 { title, fromSpec, truncated } 不算过度设计——diag 要记「为什么叫这个名字」。
 */
export function planTitleOf(dir, slug, maxBytes = PLAN_TITLE_MAX_BYTES) {
  const cleanSlug = typeof slug === 'string' ? slug.trim() : ''
  const fromSpec = planTitleFromSpec(dir)
  const source = fromSpec || cleanSlug
  if (!source) return { title: '', fromSpec: false, truncated: false }
  const title = truncateTitleBytes(source, maxBytes)
  return {
    title,
    fromSpec: Boolean(fromSpec),
    truncated: title.length !== source.length || Buffer.byteLength(source, 'utf8') > Buffer.byteLength(title, 'utf8'),
  }
}
