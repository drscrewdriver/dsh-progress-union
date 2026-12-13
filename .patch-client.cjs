
const fs = require('node:fs')
const p = process.argv[2]
let text = fs.readFileSync(p, 'utf8')
const C = (s) => s.replace(/\r?\n/g, '\r\n')
let n = 0
function rep(label, from, to) {
  const f = C(from); const t = C(to)
  const count = text.split(f).length - 1
  if (count !== 1) throw new Error((count === 0 ? 'MISS ' : 'DUP ') + label + ' x' + count)
  text = text.replace(f, t); n += 1
}

// 1) zh + en 文案
rep('zh', "      opsThink: '思考',", "      opsThink: '思考',\n      opsEffort: '思考强度 {v}',\n      opsDropped: '已拦截 {n} 条未授权删除（未落盘）',\n      opsUndo: '撤销本次改动',\n      opsUndoDone: '已撤销本次改动',")
rep('en', "      opsThink: 'Thinking',", "      opsThink: 'Thinking',\n      opsEffort: 'Effort {v}',\n      opsDropped: 'Blocked {n} unauthorised removal(s), nothing was written',\n      opsUndo: 'Undo this change',\n      opsUndoDone: 'This change was undone',")

// 2) opsOutcome：reasoning 优先、删除警告分流、effort 行、撤销批次号
rep('think', "      const think = String(json.thinking || '').trim()", "      // 0.18.0 R4：思考区优先用 reasoning（完整推理），没有才退回一句 thinking。\n      const think = String(json.reasoning || json.thinking || '').trim()")
rep('notes', "      const notes = [].concat(json.warnings || [])", "      // 0.18.0 R4：删除拦截已有专行（droppedRemoves），warning 里同一句不再重复。\n      const dropped = Array.isArray(json.droppedRemoves) ? json.droppedRemoves.length : 0\n      const notes = [].concat(json.warnings || []).filter((line) => !/^已丢弃 \\d+ 条删除/.test(String(line)))")
rep('extra', "      const text = [filler, answer, verdict, retried, downgraded, grounded, notes.join('\\n'), lines.join('\\n')].filter(Boolean).join('\\n')", "      const effort = String(json.effort || '').trim() ? t('opsEffort').replace('{v}', String(json.effort)) : ''\n      const droppedLine = dropped > 0 ? t('opsDropped').replace('{n}', String(dropped)) : ''\n      const text = [filler, answer, verdict, retried, downgraded, grounded, effort, droppedLine, notes.join('\\n'), lines.join('\\n')].filter(Boolean).join('\\n')")
rep('kind', "      const kind = v && v.ok !== true ? 'bad' : (notes.length || lines.length ? 'warn' : 'ok')\n      return { think, kind, text }", "      const kind = v && v.ok !== true ? 'bad' : (notes.length || lines.length || dropped > 0 ? 'warn' : 'ok')\n      // 0.18.0 R4：ops 批次号（含删除时才给）——面板据此给「撤销本次改动」。\n      return { think, kind, text, undoBatchId: String(json.undoBatchId || ''), applied: json.applied === true }")

// 3) 思考区折叠
rep('thinkRender', "        out && out.think ? h(\n          'div',\n          { className: 'pb-ops-think' },\n          h('span', { className: 'pb-ops-area-label' }, t('opsThink')),\n          h('div', { className: 'pb-ops-think-body' }, out.think),\n        ) : null,", "        // 0.18.0 R4：思考越长越该折叠——默认收起，点开才看，不抢占输出区。\n        out && out.think ? h(\n          'details',\n          { className: 'pb-ops-think' },\n          h('summary', { className: 'pb-ops-area-label' }, t('opsThink')),\n          h('div', { className: 'pb-ops-think-body' }, out.think),\n        ) : null,")

// 4) 撤销本次改动：状态 + 动作
rep('undoState', "      const [tidyBusy, setTidyBusy] = React.useState(false)", "      const [tidyBusy, setTidyBusy] = React.useState(false)\n      const [undoBusy, setUndoBusy] = React.useState(false)")
rep('undoFn', "      if (off) return null", "      // 0.18.0 R4：ops 误删可整批撤销——批次号来自回执，服务端按 before 快照逐字还原。\n      async function undoOpsBatch() {\n        if (undoBusy || disabled || !sessionId || !out || !out.undoBatchId) return\n        setUndoBusy(true)\n        try {\n          const response = await fetch(API + '/ops/undo', {\n            method: 'POST',\n            credentials: 'same-origin',\n            headers: { 'content-type': 'application/json' },\n            body: JSON.stringify({ sessionId, batchId: out.undoBatchId }),\n          })\n          const body = await response.json().catch(() => null)\n          if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status))\n          setOut({ kind: 'ok', text: t('opsUndoDone') })\n          if (typeof onRefresh === 'function') onRefresh()\n          else if (body.snapshot) onApplied(body.snapshot)\n        } catch (caught) {\n          const message = errorText(caught)\n          setOut({ kind: 'bad', text: message })\n          onError(message)\n        } finally {\n          setUndoBusy(false)\n        }\n      }\n\n      if (off) return null")

// 5) 撤销按钮
rep('undoBtn', "        out && out.text ? h(\n          'div',\n          { className: out.kind === 'ok' ? 'pb-ops-out' : \`pb-ops-out \${out.kind}\` },\n          h('span', { className: 'pb-ops-area-label' }, t('opsOut')),\n          out.text,\n        ) : null,", "        out && out.text ? h(\n          'div',\n          { className: out.kind === 'ok' ? 'pb-ops-out' : \`pb-ops-out \${out.kind}\` },\n          h('span', { className: 'pb-ops-area-label' }, t('opsOut')),\n          out.text,\n        ) : null,\n        out && out.undoBatchId ? h(\n          'div',\n          { className: 'pb-ops-btns' },\n          h(\n            'button',\n            {\n              type: 'button',\n              className: 'pb-btn',\n              disabled: Boolean(busy) || undoBusy || disabled,\n              onClick: () => { void undoOpsBatch() },\n            },\n            undoBusy ? t('opsBusy') : t('opsUndo'),\n          ),\n        ) : null,")

fs.writeFileSync(p, text, 'utf8')
console.log('EDITS', n, 'len', text.length)
