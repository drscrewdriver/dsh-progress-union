/**
 * ops / 辅助 LLM 的纯决策与提示词（0.26.0 Phase 14 从 index.ts 的模块级段搬出）。
 *
 * validateBoard / validateProposal 是纯校验，directChatRequest 是唯一的自建端点
 * 传输，assistantTimeoutPlan / isLocalRouteName / buildOpsChain / buildAssistantChain
 * 是纯路由决策，OPS_*_SYSTEM 与 ASSISTANT_SYSTEM 是提示词常量。全部不读 apply()
 * 闭包、不碰宿主状态；index.ts 与 src/host/ops.ts 用同名 import 接回。
 */

import { isObject } from './util.js'
import { ASSISTANT_TIMEOUT_LOCAL_MS, ASSISTANT_TIMEOUT_REMOTE_MS, normalizeStatus } from './runtime-pure.js'
import { guardRemovals } from '../intent.js'

// ============================================================================
// v0.7.0 R3：板格式校验（纯函数）+ LLM 任务操作的三个 system 常量
//   validateBoard 只吃数据、不碰状态：ops 路由拿到模型返回后先校验再落盘，
//   errors=必须拦（非法数据），warnings=只提示（可疑但可写）。
// ============================================================================

export const OPS_MAX_ITEMS = 60
export const OPS_MAX_TITLE = 180
export const OPS_MAX_CHANGES = 8
export const OPS_MAX_ATTEMPTS = 3
// 0.18.0 R3：板面按字符预算渲染（三层），另有 20 项相关命中上限。
export const OPS_BOARD_MAX_CHARS = 8000
export const OPS_BOARD_RELEVANT = 20
// v0.8.1：设置面路由链编辑器的链长上限（含主路由那一行）。客户端截断、
// 服务端只读回显，不拿它拒写（配置手写超上限时降级链照旧逐条试）。
export const OPS_MAX_CHAIN = 6
// 0.18.2：prune = 确定性「清理已完成」（本地算目标、零 LLM、可撤销）。
export const OPS_KINDS = new Set(['refine', 'mutate', 'ask', 'validate', 'tidy', 'prune'])
export const OPS_CHANGE_KINDS = new Set(['add', 'edit', 'remove'])
// edit 至少要动这一个字段，否则这条改动落下去什么都没变（模型爱犯的空转）。
export const OPS_EDIT_FIELDS = ['title', 'status', 'percent', 'current', 'next', 'note', 'order']
// R4：只认这三类结构性变更（增/删/排序）——它们会让「板上第几项在做什么」整体位移。
export const MAJOR_CHANGE_TAG = 'progress-major-change'
export const STRUCTURAL_KINDS = new Set(['add', 'remove', 'order'])

/**
 * 校验一份板项集合：接受 `[{...}]` 或 `{items:[...]}`。
 * 硬错（errors）：非数组 / 项数超上限 / 项不是对象 / title 缺失或过长 /
 *   status 不在枚举 / percent 越界 / status=done 但 percent≠100。
 * 软提示（warnings）：空板 / title 重复 / order 重复 / 多个 doing。
 * 绝不抛错：返回 `{ok,count,errors,warnings}`，调用方自己决定拦不拦。
 */
export function validateBoard(input: any) {
  const errors = []
  const warnings: any[] = []
  const items = Array.isArray(input)
    ? input
    : (isObject(input) && Array.isArray(input.items) ? input.items : null)
  if (!items) {
    return { ok: false, count: 0, errors: ['items 必须是数组'], warnings }
  }
  if (items.length === 0) warnings.push('空板：没有任何任务项')
  if (items.length > OPS_MAX_ITEMS) {
    errors.push(`项数 ${items.length} 超过上限 ${OPS_MAX_ITEMS}`)
  }
  const titles = new Set()
  const orders = new Map()
  let doing = 0
  items.forEach((item: any, index: any) => {
    const at = `第 ${index + 1} 项`
    if (!isObject(item)) {
      errors.push(`${at}不是对象`)
      return
    }
    const title = String(item.title == null ? '' : item.title).trim()
    if (!title) errors.push(`${at}缺少 title`)
    else if (title.length > OPS_MAX_TITLE) errors.push(`${at} title 过长（${title.length} 字 >${OPS_MAX_TITLE}）`)
    else if (titles.has(title)) warnings.push(`${at} title 与前面重复：${title}`)
    else titles.add(title)
    let status: any = 'todo'
    if (item.status !== undefined && item.status !== null && String(item.status).trim() !== '') {
      status = normalizeStatus(item.status)
      if (status === undefined) errors.push(`${at} status 非法：${item.status}（合法值 todo|doing|done|blocked）`)
    }
    if (status === 'doing') doing += 1
    if (item.percent !== undefined && item.percent !== null) {
      const pct = Number(item.percent)
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        errors.push(`${at} percent 越界：${item.percent}（应为 0-100）`)
      } else if (status === 'done' && Math.round(pct) !== 100) {
        errors.push(`${at} status=done 但 percent=${Math.round(pct)}（done 必须 100）`)
      }
    }
    if (item.order !== undefined && item.order !== null) {
      const order = Number(item.order)
      if (!Number.isFinite(order)) errors.push(`${at} order 不是数字：${item.order}`)
      else {
        const o = Math.trunc(order)
        if (orders.has(o)) warnings.push(`order 重复：${o}（第 ${orders.get(o) + 1} 项与第 ${index + 1} 项）`)
        else orders.set(o, index)
      }
    }
  })
  if (doing > 1) warnings.push(`同时 doing ${doing} 项（约定只有一项在做）`)
  return { ok: errors.length === 0, count: items.length, errors, warnings }
}

/**
 * 0.18.0 R5（Phase 7）：direct（OpenAI 兼容端点）的一次推理调用。
 * 带 reasoning_effort；服务端不认这个字段（非 2xx 且回文提到 reasoning/thinking/effort）
 * 就去掉字段重试一次——只重试一次，绝不掩盖真失败。返回 HTTP 现场供诊断。
 */
export async function directChatRequest({ baseUrl, apiKey, model, system, user, maxTokens, effort, signal }: any = {}) {
  const url = String(baseUrl || '').replace(/\/+$/, '') + '/chat/completions'
  const wantEffort = String(effort || '').trim()
  const cap = Number(maxTokens) > 0 ? Math.trunc(Number(maxTokens)) : (wantEffort ? 2000 : 600)
  const post = async (effortValue: any) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(String(apiKey || '') !== '' ? { authorization: 'Bearer ' + String(apiKey) } : {}),
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: cap,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        ...(effortValue ? { reasoning_effort: effortValue } : {}),
      }),
      signal,
    })
    const status = Number(response.status) || 0
    if (!response.ok) {
      let text = ''
      try { text = await response.text() } catch (_err) {}
      const failure: any = new Error('HTTP ' + status)
      failure.httpStatus = status
      failure.httpBody = text
      throw failure
    }
    let body: any = null
    try {
      body = await response.json()
    } catch (err) {
      let text = ''
      try { text = await response.clone().text() } catch (_err) {}
      const bad: any = new Error('assistant-bad-json: ' + (err instanceof Error ? err.message : String(err)))
      bad.httpStatus = status
      bad.httpBody = text
      throw bad
    }
    return { body, httpStatus: status, httpBody: '' }
  }
  try {
    return await post(wantEffort)
  } catch (err) {
    const said = String(((err as any) && (err as any).httpBody) || '')
    // 只认「参数不被支持」这一类回文；网络错/限流/鉴权错照旧原样抛出。
    // 只认「推理参数不被支持」这一类回文（reasoning/thinking/effort）；401/429 等照旧原样抛出。
    const rejected = wantEffort !== '' && /reason|thinking|effort/i.test(said)
    if (!rejected) throw err
    return post('')
  }
}

/**
 * 校验辅助模型「这一次的输出」吃不吃得下 —— 与 validateBoard 分工不同：
 * validateBoard 管板数据本身合不合法，validateProposal 管模型给回来的形状，
 * 它的 errors 就是打回时要逐条喂回去的话术。绝不抛错。
 * 拦下：非对象 / refine-mutate 缺 changes 数组 / 条目不是对象 / kind 非枚举 /
 *   edit-remove 指认板上没有的 id / add 缺 title 或 title 过长 / edit 空转 /
 *   status 非枚举 / percent 越界 / order 非数字 / ask 没给 answer。
 * 不拦（走截断或丢弃）：条数超 OPS_MAX_CHANGES（截断后仍可部分交付）、
 *   ask 硬塞 changes（路由丢弃，不改板就算通过）。
 */
export function validateProposal(state: any, proposal: any, op: any, opts: any) {
  const errors: any[] = []
  if (!isObject(proposal)) {
    return { ok: false, errors: ['输出不是可解析的 JSON 对象（只许输出一个对象，不要解释或代码围栏）'] }
  }
  const answer = typeof proposal.answer === 'string' ? proposal.answer.trim() : ''
  if (op === 'ask') {
    if (!answer) errors.push('answer 必须是非空字符串（问询只回文本，不动板）')
    return { ok: errors.length === 0, errors }
  }
  const raw = Array.isArray(proposal.changes)
    ? proposal.changes
    : (isObject(proposal.board) && Array.isArray(proposal.board.changes) ? proposal.board.changes : null)
  if (!raw) {
    return { ok: false, errors: ['缺少 changes 数组（形状应为 {"thinking":"…","changes":[…],"answer":"…"}）'] }
  }
  const items = state && Array.isArray(state.items) ? state.items : []
  const byId = new Map(items.map((item: any) => [item.id, item]))
  raw.slice(0, OPS_MAX_CHANGES).forEach((c: any, index: any) => {
    const at = `第 ${index + 1} 条`
    if (!isObject(c)) {
      errors.push(`${at} 不是对象`)
      return
    }
    const kind = String(c.kind || (c.id ? 'edit' : 'add')).toLowerCase()
    if (!OPS_CHANGE_KINDS.has(kind)) {
      errors.push(`${at} kind 非法：${c.kind}（合法值 add|edit|remove）`)
      return
    }
    if (kind === 'add') {
      const title = typeof c.title === 'string' ? c.title.trim() : ''
      if (!title) errors.push(`${at} kind=add 缺少 title`)
      else if (title.length > OPS_MAX_TITLE) errors.push(`${at} title 过长（${title.length} 字 >${OPS_MAX_TITLE}）`)
    } else if (!byId.has(String(c.id || ''))) {
      errors.push(`${at} kind=${kind} 指认的 id 不在板上：${String(c.id || '(空)')}（只能用清单里给过的 id）`)
      return
    } else if (kind === 'edit' && !OPS_EDIT_FIELDS.some((field) => c[field] !== undefined && c[field] !== null && String(c[field]).trim() !== '')) {
      errors.push(`${at} kind=edit 没有任何要改的字段`)
    }
    let status
    if (c.status !== undefined && c.status !== null && String(c.status).trim() !== '') {
      status = normalizeStatus(c.status)
      if (status === undefined) errors.push(`${at} status 非法：${c.status}（合法值 todo|doing|done|blocked）`)
    }
    if (c.percent !== undefined && c.percent !== null) {
      const pct = Number(c.percent)
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) errors.push(`${at} percent 越界：${c.percent}（应为 0-100）`)
    }
    if (c.order !== undefined && c.order !== null && !Number.isFinite(Number(c.order))) {
      errors.push(`${at} order 不是数字：${c.order}`)
    }
  })
  // 0.18.0 R5（Phase 7）：remove 必须有指令授权——「已完成/没跟上」是纠错，不是删除。
  const instruction = isObject(opts) ? String(opts.instruction || '') : ''
  if ((op === 'mutate' || op === 'refine') && instruction.trim() !== '') {
    raw.slice(0, OPS_MAX_CHANGES).forEach((c: any, index: any) => {
      if (!isObject(c)) return
      const kind = String(c.kind || (c.id ? 'edit' : 'add')).toLowerCase()
      if (kind !== 'remove') return
      const one = guardRemovals({
        op,
        instruction,
        changes: [{ id: String(c.id || ''), title: String(c.title || ''), remove: true }],
        items,
      })
      if (one.dropped.length === 0) return
      const why = one.dropped[0].reason === 'no-remove-verb'
        ? '本条指令不是删除（缺删除动词）'
        : '删除未点名对象（id 或标题）'
      errors.push(`第 ${index + 1} 条 kind=remove 未获授权：${why}。${one.reask}`)
    })
  }
  return { ok: errors.length === 0, errors }
}

// 打回时要重新要一次：把上一轮的不合规条目逐条贴回原提示之后。
export function withOpsFeedback(prompt: any, errors: any) {
  if (!Array.isArray(errors) || errors.length === 0) return prompt
  return `${prompt}\n\n上一次输出不符合校验格式，逐条问题：\n${errors.map((line) => `- ${line}`).join('\n')}\n请重新只输出一个 JSON 对象（字段与格式同上），不要解释、不要代码围栏。`
}

// v0.8.0 介入范围限定：本地命名识别只用于排序与提示，**不参与裁决**。
// 裁决口径是白名单（ops.routeProvider/Model + ops.fallbacks），链外一律 403。
// 两条实际在用的本地路由都能命中：provider=local-35（LOCAL_NAME_RE）、
// model=qwen3.8-flash-iq2_xs（QUANT_RE）。
export const LOCAL_NAME_RE = /(local|ollama|lm-?studio|llama\.cpp|vllm|gguf|npu|self[-_]?host|desktop)/i
export const QUANT_RE = /(?:[:_-]|^)(?:iq[0-9][a-z0-9_]*|q[0-9](?:_[0-9])?(?:_[a-z0-9]+)?|awq|bnb|[48]bit)(?:[:_-]|$)/i

/**
 * 0.13.0：单条路由的超时预算（纯决策）。
 *   显式配置（>0）永远优先；未配时按 provider 名字分档：本地 90s / 远端 30s。
 *   下限 2000ms——再低等于必失败。callAssistant 与断言共用这一份口径。
 */
export function assistantTimeoutPlan(a: any) {
  const src = a && typeof a === 'object' ? a : {}
  const explicit = Math.max(0, Number(src.timeoutMs) || 0)
  const route = isLocalRouteName(src.provider, src.model) ? ASSISTANT_TIMEOUT_LOCAL_MS : ASSISTANT_TIMEOUT_REMOTE_MS
  return Math.max(2000, explicit > 0 ? explicit : route)
}

/** 0.13.0：超时错误（带 code，链层据此做 timeout-skipped 降级而不是逐条重试）。 */
export function assistantTimeoutError(timeoutMs: any) {
  const error: any = new Error(`assistant-timeout: ${timeoutMs}ms 内未完成`)
  error.code = 'assistant-timeout'
  error.timeoutMs = timeoutMs
  return error
}

/** 该 provider/model 看上去是不是本地档（名字判定，不作裁决）。 */
export function isLocalRouteName(provider: any, model: any) {
  return LOCAL_NAME_RE.test(String(provider || '')) || QUANT_RE.test(String(model || ''))
}

/**
 * 组装 ops 允许介入的路由链（纯决策，照 prime-memory buildRouteChain 的防御姿态）：
 * 主路由在前、回退条目按配置顺序在后；provider/model 任一缺失的条目剔除；
 * 完全相同的 provider::model 只留第一条（注定失败的重复尝试不值得占位）。
 * preferLocal=true 且链上同时有本地与云端候选时，把本地排到前面（只重排、不删）。
 * 返回空链 = 未钉定，调用侧一律 403。
 */
export function buildOpsChain(primary: any, fallbacks: any, preferLocal: any) {
  const routes: any[] = []
  const seen = new Set()
  const push = (rawProvider: any, rawModel: any) => {
    const provider = String(rawProvider || '').trim()
    const model = String(rawModel || '').trim()
    if (!provider || !model) return
    const key = `${provider}::${model}`
    if (seen.has(key)) return
    seen.add(key)
    routes.push({ provider, model, local: isLocalRouteName(provider, model) })
  }
  push(primary && primary.provider, primary && primary.model)
  for (const entry of Array.isArray(fallbacks) ? fallbacks : []) {
    push(entry && entry.provider, entry && entry.model)
  }
  if (preferLocal === true && routes.some((r) => r.local) && routes.some((r) => !r.local)) {
    return routes.filter((r) => r.local).concat(routes.filter((r) => !r.local))
  }
  return routes
}

/**
 * 0.12.0：辅助 LLM 的有序路由链（纯决策，与 buildOpsChain 同姿态但**不做本地重排**）。
 *   registered → 主路由在前、assistant.fallbacks 按配置顺序在后；provider/model 任一缺失
 *                的条目剔除，完全相同的 provider::model 只留第一条。
 *   direct     → 单条自建端点（无目录、无回退链）。
 *   ''         → 空链（关着，调用侧不发起）。
 * 顺序即用户意图：链的价值是「前一条传输失败就换下一条」，重排会打乱这个语义。
 */
export function buildAssistantChain(a: any) {
  const src = a && typeof a === 'object' ? a : {}
  const mode = String(src.mode || '')
  if (mode === 'direct') {
    const model = String(src.model || '').trim()
    const baseUrl = String(src.baseUrl || '').trim()
    if (model === '' || baseUrl === '') return []
    return [{
      provider: '',
      model,
      baseUrl,
      apiKey: String(src.apiKey || ''),
      direct: true,
    }]
  }
  if (mode !== 'registered') return []
  const routes: any[] = []
  const seen = new Set()
  const push = (rawProvider: any, rawModel: any) => {
    const provider = String(rawProvider || '').trim()
    const model = String(rawModel || '').trim()
    if (!provider || !model) return
    const key = `${provider}::${model}`
    if (seen.has(key)) return
    seen.add(key)
    routes.push({ provider, model })
  }
  push(src.provider, src.model)
  for (const entry of Array.isArray(src.fallbacks) ? src.fallbacks : []) {
    push(entry && entry.provider, entry && entry.model)
  }
  return routes
}

// ops 三路 system：严格 JSON、统一形状 `{thinking,changes,answer}`、最多 8 条改动。
// 只有 refine/mutate 会动板；ask 只回文本，模型若硬塞 changes 也会被路由丢掉。
// thinking 是给面板「思考区」看的一句话理由，不参与格式判定（缺了不打回）。
export const OPS_JSON_SHAPE = '{"thinking":"<一句话说明你为什么这样改，与板同语言，≤200 字>",'
  + '"changes":[{"kind":"add|edit|remove","id"?:string,"title"?:string,"status"?:"todo|doing|done|blocked","percent"?:0-100,"current"?:string,"next"?:string,"order"?:number}],'
  + '"answer":"<一行结论，同语言>"}'
export const OPS_STRICT_NOTE = ' Your output is checked line by line before it touches the board: every id must exist in the list given to you, '
  + 'kind must be add|edit|remove, status must be one of todo|doing|done|blocked, percent must be 0-100. '
  + 'If anything fails you get the exact reasons back and must output the object again.'

// 0.18.0 R5（Phase 7）：删除规则硬化。「已完成/没跟上/进度不对」是纠错，不是删除。
export const OPS_REMOVE_RULE = ' Removal rule: when the instruction says a task is done, finished, behind, out of date, or needs syncing/updating, '
  + 'that is a PROGRESS CORRECTION — use kind="edit" to change status/percent and NEVER kind="remove". '
  + 'Only remove when the instruction explicitly asks to delete/remove/drop AND names the item by id or title. '
  + 'When unsure, propose zero changes and say why in the answer.'

export const OPS_REFINE_SYSTEM = 'You refine a user-facing task board so the work is easier to track. '
  + 'Given the board checklist and an optional focus item, split coarse items into smaller verifiable ones, '
  + 'give each a concrete title and (when known) current/next text. '
  // v0.9.x 顺序性强化（模拟评测二轮结论）：依赖按「消费产物」判定，独立任务与链首同波；
  // 已验证 V4 文案即使无 <plan> 原料也能拿到与完整 spec 相同的 8/9 分。
  + "Dependency rule: a task truly depends on another only when it CONSUMES that task's output "
  + '(its result file, table, version number, etc.), not merely because they touch the same area. '
  + "Order the board by execution waves: wave 1 = the dependency chain's head plus all independent tasks (they run in parallel), "
  + 'each later wave = tasks whose inputs the previous wave just produced. '
  + 'In the answer, name the dependency chain and the parallel waves explicitly. '
  + 'When a <plan> block is given, it is the outline of record: derive the breakdown from its unfinished tasks, '
  + 'order the result by phase so dependencies come first, and prefix each title with its phase short name so the batch is visible. '
  + 'Never claim you cannot read files: the plan text is already in front of you. '
  + 'Rules: at most ' + OPS_MAX_CHANGES + ' changes; only ONE item may be doing; keep existing ids when editing; '
  + 'never invent completed work; never touch items outside the given board. '
  + OPS_REMOVE_RULE
  + 'Output strictly ONE JSON object: '
  + OPS_JSON_SHAPE + '.' + OPS_STRICT_NOTE
  + ' Respond with the JSON object only — no prose, no code fences.'

export const OPS_MUTATE_SYSTEM = 'You apply one user instruction to a user-facing task board: add, edit, reorder or remove items. '
  + 'When a <plan> block is given, use its wording and task ids as the source of truth for what you add or edit. '
  + 'Rules: change only what the instruction asks for; at most ' + OPS_MAX_CHANGES + ' changes; use the ids given in the board for edit/remove; '
  + 'use "order" (0-based) to reorder; never invent completed work; if the instruction is not actionable on a task board, '
  + 'return zero changes and say why in the answer. '
  + OPS_REMOVE_RULE
  + 'Output strictly ONE JSON object: '
  + OPS_JSON_SHAPE + '.' + OPS_STRICT_NOTE
  + ' Respond with the JSON object only — no prose, no code fences.'

export const OPS_ASK_SYSTEM = 'You answer ONE short question about a task board, using the board checklist and the <plan> block given to you. '
  + 'You must not change the board: always return an empty changes array. '
  + 'If neither the board nor the plan block contains the answer, say so plainly instead of guessing; never say you cannot open files. '
  + 'Answer in the same language as the board, in at most 600 characters. '
  + 'Output strictly ONE JSON object: {"thinking":"<你凭什么这么答，≤200 字>","changes":[],"answer":"<text>"}. '
  + 'Respond with the JSON object only — no prose, no code fences.'

// 纯解析函数导出（仅供 test/plan.test.mjs 单测；不在 dsh 契约面上，勿在插件间消费）。

export const PROGRESS_POLICY = `## 进度板
progress_update 维护用户可见的实时进度板。每项含 title/status/percent/current/next/approach/note。
- 每个用户回合开始时先检查进度板：如果板是空的，你的第一个工具调用必须是 progress_update，先建立扁平任务，再执行任何其他工具。不要等做完才补计划。
- 每个用户回合至少调用一次 progress_update：这条消息是新任务就先增补任务（第一项设为 doing），不是新任务就传 changes=[] 确认。上一轮的任务已全部完成时同样要这样做，不要整回合都不碰进度板。
- 准备开始一项任务时先把该项设为 doing，current 写正在准备/做什么；完成时立即设为 done；若还有下一步，把下一条设为 doing。除每回合的确认调用外，只在完成任务、状态/百分比实质变化、思路转向或应用用户改动时更新；只发变化项，不重发整份计划。
- 用户每发来一段新的需求或反馈，先判断是否新任务；若是，在该回合开头新增/调整任务，再动手。
- 用户改动会以“进度板用户改动”注入，只含变化字段；以它为准，处理完传 ackUserRevision。
- 聊天只说明推进、下一步和待决策点，不复述整份计划。

## 提问
禁止猜。只有三类立即停：不可逆/高后果；目标根本歧义且在前 10%；需要价值判断或策略取舍。
其余采用可逆默认并标注假设；只有答案会显著改变路径、且至少两个维度各有三种合理解读时才问。
输入/约束澄清最晚约 50%，任何澄清不拖到中后段。每任务最多 2 轮、每轮最多 3 问；选项化、给推荐默认、先复述理解。问前把相关任务标 blocked 并写清等什么。`

// 辅助 LLM（审查/监视 + 槽位管理 + 轮次草案）的 system prompt。
// 事实进输入、判断不进输入：助手可改槽位/产轮次草案，但判断权归主模型。
export const ASSISTANT_SYSTEM = OPS_REMOVE_RULE + ' ' + 'You are a progress assistant for a task board in a long-running goal session. ' +
  'Given the board checklist and recent assistant output / tool activity / file changes, produce two things: ' +
  '(1) board slot changes that make the board match reality (you MAY add, edit, or remove items); ' +
  '(2) a ROUND suggestion stating whether work should continue, is complete, or is blocked, with evidence. ' +
  'Your round suggestion is ADVICE only — the main model decides; never claim the goal is done yourself. ' +
  'Output strictly ONE JSON object with this shape: ' +
  '{"board":{"changes":[{"id":"<existing id for edit/remove, omit for add>","kind":"add|edit|remove","title"?:string,"status"?:"todo|doing|done|blocked","percent"?:0-100,"current"?:string,"next"?:string,"note"?:string}]},' +
  '"round":{"status":"continue|complete|blocked","summary":string,"evidence":string[],"nextSteps":string[],"blocker":string},"note":"<one line verdict>"}. ' +
  'Use "add" with a title to create items; "edit" with an id to update; "remove" with an id to delete. ' +
  'For "complete" you MUST list concrete evidence and the board should already be all done. ' +
  'For "blocked" you MUST give a concrete blocker string. ' +
  'Emit at most 8 changes. If nothing needs changing, use {"board":{"changes":[]},"round":{...},"note":"..."}. ' +
  'Respond with the JSON object only — no prose, no code fences.'

// v0.3.0 todo 裁决 system：只做差异裁决，不改写事实；输出严格三选一。
export const TODO_RECONCILE_SYSTEM = 'You reconcile a task board with an external official todo list. ' +
  'The board is the user-facing source of truth; the todo list is the model work list. ' +
  'Given both lists plus recent assistant output/tool activity, decide ONE resolution: ' +
  '"adopt-todo" (todo is newer/correct, replace board), "keep-board" (board is correct, re-mirror it), ' +
  'or "merge" (apply incremental board.changes without dropping board facts). ' +
  'Output strictly ONE JSON object: ' +
  '{"resolution":"adopt-todo|keep-board|merge","board":{"changes":[{"id"?:string,"kind"?:string,"title"?:string,"status"?:string}]},"todo":{"todos"?:[]},"note":"<one line>"}. ' +
  'For "merge", board.changes must use the same shape as the board assistant changes. ' +
  'Emit at most 8 changes. For adopt-todo: only change statuses of items explicitly mentioned in the todo list; NEVER delete board items that the todo list does not mention. ' +
  'When the input marks the mirror as truncated, missing items do NOT mean they were deleted. ' +
  'Respond with the JSON object only — no prose, no code fences.'
