
const fs = require('node:fs')
const p = process.argv[2]
let text = fs.readFileSync(p, 'utf8')
const C = (s) => s.replace(/\r?\n/g, '\r\n')
let n = 0
function rep(label, from, to, all = false) {
  const f = C(from)
  const t = C(to)
  const count = text.split(f).length - 1
  if (count === 0) throw new Error('MISS ' + label)
  if (!all && count !== 1) throw new Error('DUP ' + label + ' x' + count)
  text = all ? text.split(f).join(t) : text.replace(f, t)
  n += 1
}

// A. emptyState: undoLog
rep('emptyState',
  "    // 0.18.0 R3：整理批次撤销环（保留最近 TIDY_LOG_MAX 批，每批只记被动过的项的 before/after 快照）\n    tidyLog: [],",
  "    // 0.18.0 R4：统一撤销环（tidy 与 ops 共用；保留最近 TIDY_LOG_MAX 批，每批只记被动过的项的 before/after 快照）\n    undoLog: [],")

// B. helpers before emptyState
rep('helpers',
  "function emptyState(sessionId) {",
  "/**\n * 0.18.0 R4：撤销环统一。tidy 与 ops 共用一条环；旧记录写在 tidyLog 键下，\n * 读时兼容、首次规范化即搬进 undoLog（零迁移脚本）。\n */\nfunction undoLogOf(state) {\n  if (Array.isArray(state.undoLog)) return state.undoLog\n  if (Array.isArray(state.tidyLog)) return state.tidyLog\n  return []\n}\n\nfunction setUndoLog(state, log) {\n  state.undoLog = Array.isArray(log) ? log : []\n  if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog\n}\n\nfunction emptyState(sessionId) {")

// C. normalizeState migration
rep('normalize',
  "    if (!Array.isArray(state.tidyLog)) state.tidyLog = []",
  "    // 0.18.0 R4：撤销环统一为 undoLog；旧板写在 tidyLog 下，读到即搬（兼容一版，不写迁移脚本）。\n    if (!Array.isArray(state.undoLog)) state.undoLog = Array.isArray(state.tidyLog) ? state.tidyLog : []\n    if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog")

// D. before snapshots for ops remove batches too
rep('beforeById',
  "const beforeById = origin === 'tidy' ? new Map(",
  "const beforeById = (origin === 'tidy' || origin === 'ops') ? new Map(")

// E. batch header
rep('batchHeader',
  "    let tidyBatchId = ''\n    if (origin === 'tidy' && records.length > 0) {",
  "    let undoBatchId = ''\n    const wantsUndoBatch = (origin === 'tidy' && records.length > 0) ||\n      (origin === 'ops' && records.some((record) => record.kind === 'remove'))\n    if (wantsUndoBatch) {")

rep('batchLog', "      const log = Array.isArray(working.tidyLog) ? working.tidyLog : []", "      const log = undoLogOf(working)")
rep('batchOrigin', "        origin: 'tidy',", "        origin: origin === 'ops' ? 'ops' : 'tidy',")
rep('batchPush', "      working.tidyLog = appendTidyBatch(log, batch, TIDY_LOG_MAX)", "      setUndoLog(working, appendTidyBatch(log, batch, TIDY_LOG_MAX))")
rep('batchHint', "      pendingArchiveHint.set(sessionId, { reason: 'tidy', batchId: batch.batchId })", "      if (origin === 'tidy') pendingArchiveHint.set(sessionId, { reason: 'tidy', batchId: batch.batchId })")
rep('batchIdAssign', "      tidyBatchId = batch.batchId", "      undoBatchId = batch.batchId")

// F. return receipt
rep('receipt',
  "      // 0.18.0 R3：整理批次号——调用方拿它去 /progress-union/tidy/undo 撤销整批。\n      tidyBatchId,",
  "      // 0.18.0 R4：撤销批次号（tidy/ops 共用环）。tidyBatchId 保留给旧调用方，新调用方读 undoBatchId。\n      tidyBatchId: origin === 'tidy' ? undoBatchId : '',\n      undoBatchId,")

// G. undoBatch rename
rep('undoDecl', "  async function undoTidy(sessionId, batchId) {", "  async function undoBatch(sessionId, batchId) {")
rep('undoLogRead', "    const log = Array.isArray(state.tidyLog) ? state.tidyLog : []", "    const log = undoLogOf(state)", true)
rep('undoLogWrite', "    working.tidyLog = log.filter((entry) => String(entry.batchId || '') !== id)", "    setUndoLog(working, log.filter((entry) => String(entry.batchId || '') !== id))")

// H. undo route: one handler, two entry points
const startMarker = "    // 0.18.0 R3（Phase 5）：整理撤销路由。batchId 来自 /ops 回执（op:tidy 的 undoBatchId）。"
const endMarker = "\r\n    )\r\n"
const i = text.indexOf(startMarker)
if (i < 0) throw new Error('MISS routeStart')
const j = text.indexOf(endMarker, i)
if (j < 0) throw new Error('MISS routeEnd')
const replacement = C([
  "    // 0.18.0 R4：撤销入口。tidy 与 ops 共用一条撤销环（state.undoLog），两条路由只是入口不同。",
  "    // batchId 来自 /ops 回执：op:tidy 的 undoBatchId，或误删批次的 undoBatchId。",
  "    const handleUndo = async (req, res) => {",
  "      if (req.method !== 'POST') {",
  "        res.writeHead(405, { allow: 'POST' })",
  "        res.end()",
  "        return",
  "      }",
  "      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {",
  "        sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })",
  "        return",
  "      }",
  "      try {",
  "        const body = await readJson(req)",
  "        const result = await undoBatch(body.sessionId, body.batchId)",
  "        sendJson(res, 200, {",
  "          ok: true,",
  "          undone: result.undone,",
  "          partial: result.partial,",
  "          batchId: result.batchId,",
  "          ...result.snapshot,",
  "        })",
  "      } catch (error) {",
  "        const status = error && error.statusCode ? error.statusCode : 400",
  "        sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error), code: (error && error.code) || '' })",
  "      }",
  "    }",
  "    for (const undoPath of ['/tidy/undo', '/ops/undo']) {",
  "      routeDisposers.push(webServer.register({ kind: 'exact', path: \`\${ROUTE_BASE}\${undoPath}\`, handler: handleUndo }))",
  "    }",
].join('\n'))
text = text.slice(0, i) + replacement + text.slice(j + endMarker.length)
n += 1

fs.writeFileSync(p, text, 'utf8')
console.log('EDITS', n, 'len', text.length)
