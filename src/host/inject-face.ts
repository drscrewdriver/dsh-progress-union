/**
 * 注入面与回勾（0.26.0 Phase 14 从 src/index.ts 的 B4 段抽出）。
 *
 * systemPrompt 投影（观察块 observerContext〔lean 的滞后催办并入同一块〕 /
 * goal 检查点 goalCheckpointContext）＋ 后台自动整理 maybeAutoTidy ＋ plan 勾选快照
 * （planCheckedStats / workSetOf）＋ board 回勾（maybeEchoBack：板项 done →
 * tasks.md 的 `- [ ]` → `- [x]`）＋ agent 事件钩子（installAgentHook：/progress-goal
 * 身份栅栏、协议注入、会话挂载补点火）。
 *
 * 零行为改动：文本模板、显著性门、回勾三层护栏、pre-step 的身份栅栏与孤儿轮次裁剪
 * 都是原样搬运；外部量逐个注入，模块不持有宿主状态（observers/states 只是同一实例）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { planBoardTidy, tidyChangesOf, type Loose } from './board.js'
import { isDownloadItem } from './tool-gloss.js'
import { GOAL_KICK_DELAY_MS } from './goal.js'
import { OBS_SILENCE_CEIL_MULT, obsFacts, salienceOf, boardShapeSig } from './runtime-pure.js'
import { isObject } from './util.js'

/** 外部量：apply() 闭包里既有的绑定。 */
export interface InjectFaceDeps {
  /** 生效配置。 */
  cfg: Loose
  /** sessionId → 板状态。 */
  states: Map<string, any>
  /** sessionId → 时间引擎派生态。 */
  taskMap: Map<string, any>
  /** 单调取时。 */
  now: () => number
  /** sessionId → agent 表。 */
  agentOfSession: Map<string, Loose>
  /** 板写入口（自动整理落盘）。 */
  applyChanges: (input: any) => Promise<Loose>
  /** 板是否还有未完项（观察块门）。 */
  boardHasWork: (sid: string) => boolean
  /** 下载子进度视图。 */
  downloadView: (state: Loose, at: number) => Loose
  /** goal 域。 */
  driveStateFor: (agent: Loose) => Loose
  isGoalRoundMessage: (message: Loose | null | undefined) => boolean
  kickGoalDrive: (agent: Loose, delayMs?: number) => void
  sameGoalSource: (message: Loose | null | undefined, attempt: Loose | null | undefined) => boolean
  /** plan 域。 */
  scanPlan: (sessionId: string) => Loose | null
  invalidatePlan: (sessionId: string) => void
  planLine: (sid: string) => string
  /** 最近动作的一行标签（观察者域）。 */
  toolLabel: (x: Loose | undefined) => string
  /** 观察者域。 */
  obsOf: (sid: string) => Loose
  renderChecklist: (state: Loose, maxItems: number, windowed?: boolean) => string[]
  modelIsLate: (sid: string, at: number) => boolean
  shortPath: (p: unknown) => string
  liveAssistant: () => Loose
  /** 板是否启用。 */
  isEnabled: (sessionId: string) => boolean
  /** 落盘（pendingTidy / tidyError 回写）。 */
  persist: (sessionId: string) => Promise<unknown> | unknown
  /** ops.tidy 叶子解包。 */
  opsTidyNow: () => Loose
  /** sessionId → agent 表（todo 镜像用）。 */
  sessionOfAgent: (agent: Loose) => string
  /** 落伍项（board 之外由 stale.ts 提供）。 */
  staleItems: (...args: any[]) => any
  /** todo 镜像。 */
  todoMirrorOf: (state: Loose | undefined) => Loose | null
}

/** 对外面：index.ts 解构出同名绑定。 */
export interface InjectFace {
  maybeEchoBack: (sid: string) => number
  maybeAutoTidy: (sid: string) => Loose | null
  observerContext: (sid: string) => string
  planCheckedStats: (sid: string) => Loose | null
  workSetOf: (items: Loose[]) => string
  goalCheckpointContext: (sid: string) => string
  installAgentHook: (agent: Loose) => void
}

export function createInjectFace(deps: InjectFaceDeps): InjectFace {
  const {
    cfg, states, taskMap, now, agentOfSession, applyChanges, boardHasWork, downloadView,
    driveStateFor, isGoalRoundMessage, kickGoalDrive, sameGoalSource, scanPlan,
    invalidatePlan, planLine, toolLabel, obsOf, renderChecklist,
    modelIsLate, shortPath, liveAssistant, isEnabled, persist, opsTidyNow,
    sessionOfAgent, staleItems, todoMirrorOf,
  } = deps

// ==========================================================================
// B4. 回勾（planSync='sync' 才启用）：板项 done → tasks.md 的 `- [ ]` → `- [x]`
//     写用户文件是高风险动作，护栏三层：
//       ① 默认 planSync='read'，sync 必须用户显式开；
//       ② 只改「当前仍未被勾选」且正文匹配的行；用户改过就不动；
//       ③ 只改勾选态 + 追加 ✅ 证据，绝不改任务本体（codeplan 铁律）。
// ==========================================================================

const echoedKeys = new Map() // `${sid}:${slug}:${line}:${title}` → at，防重复回勾

/** 把板里已 done 且能命中 plan 未勾项的任务，回勾到文件。返回改动条数。 */
function maybeEchoBack(sid: any) {
  if (String(cfg.planSync || '') !== 'sync') return 0
  const p = scanPlan(sid)
  if (!p || !p.file || p.counts.pending === 0) return 0
  const state = states.get(sid)
  if (!state) return 0
  const doneItems = state.items.filter((item: any) => item.status === 'done')
  if (!doneItems.length) return 0
  let text: string
  try {
    text = fs.readFileSync(path.join(p.dir, p.file), 'utf8')
  } catch (_err) {
    return 0
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const today = new Date().toISOString().slice(0, 10)
  const TASK_RE = /^(\s{0,6}[-*+]\s+)\[([ xX])\]\s*(.*)$/
  let changed = 0
  for (const item of doneItems) {
    const title = String(item.title || '').trim()
    if (!title) continue
    // 0.12.0 R5：id 优先（板项标题带 task_x.y / t01 时按 id 命中，标题被改写也能回勾），
    // 其次才退回标题子串。行仍未被勾选是硬前提，用户改过的行绝不动。
    const normTitle = title.toLowerCase()
    let target = -1
    for (const phase of p.phases) {
      for (const task of phase.tasks) {
        if (task.checked || !task.id) continue
        if (!normTitle.includes(task.id.toLowerCase())) continue
        target = task.line - 1
        break
      }
      if (target >= 0) break
    }
    if (target < 0) {
      for (let i = 0; i < lines.length; i += 1) {
        const m = lines[i].match(TASK_RE)
        if (!m || String(m[2]).toLowerCase() === 'x') continue
        if (String(m[3] || '').includes(title)) { target = i; break }
      }
    }
    if (target < 0) continue
    const key = `${sid}:${p.slug}:${target}:${title.slice(0, 40)}`
    const last = echoedKeys.get(key)
    if (last && now() - last < 10 * 60 * 1000) continue
    const m = lines[target].match(TASK_RE)
    if (!m) continue
    const evidence = String(item.current || item.next || '板已完成').replace(/\s+/g, ' ').slice(0, 120)
    lines[target] = `${m[1]}[x] ${String(m[3]).replace(/\s*✅.*$/, '').trim()} ✅（验证：${evidence}；${today}）`
    echoedKeys.set(key, now())
    changed += 1
  }
  if (changed > 0) {
    try {
      fs.writeFileSync(path.join(p.dir, p.file), lines.join(eol), 'utf8')
      invalidatePlan(sid) // 文件已变，下次重扫
    } catch (_err) {
      return 0
    }
  }
  return changed
}

/**
 * 观察块：systemPrompt.context 渲染面。宿主（≥0.2）的 RuntimeContextProjection
 * 会把每次文本变化落成一条「Current runtime context」快照进会话历史，累积 token。
 * 防抖两层：① 同板 revision + refreshMs 窗口内逐字复用；② 0.10.0 显著性门。
 * 0.11.0 lean 模式的关键修正：synced 档位（本回合/近期/滞后）翻转原先是硬触发、
 * 绕过显著性门 → 每写一次板或每滞一步就整块重发（实测两个会话 15/20、5/6 次都是
 * 档位翻转）。lean 下把 synced 从大块缓存键里摘掉，档位翻转不再重发大块；滞后
 * 催办拆成独立的小 context section（order 63），只重发那十几字。full 模式行为不变。
 */
// 0.18.0 R3（Phase 5）：后台自动整理。只有一个入口、一个节流、两条出路：
//   auto=true  → 走 applyChanges(origin:tidy) 落盘，回执即撤销 batchId；
//   auto=false → 只把建议写进 state.pendingTidy，等用户/面板一键应用（不偷偷改板）。
const autoTidyAt = new Map()
function maybeAutoTidy(sid: any) {
  const state = states.get(sid)
  if (!state || state.enabled !== true || state.items.length === 0) return null
  const tidyCfg = opsTidyNow()
  const everyMs = tidyCfg.everyMs === undefined ? 120000 : Math.max(0, Number(tidyCfg.everyMs) || 0)
  const at = now()
  const prev = autoTidyAt.get(sid)
  if (prev !== undefined && at - prev < everyMs) return null
  autoTidyAt.set(sid, at)
  const pending = isObject(state.pendingTidy) ? state.pendingTidy : null
  // 同一 revision 上算出来的建议不重复存（pendingTidy 已经代表「这个板版本的整理建议」）。
  if (pending && Number(pending.revision) === state.revision) return pending
  const plan = scanPlan(sid)
  const planTasks = []
  if (plan) for (const phase of plan.phases) for (const task of (phase.tasks || [])) planTasks.push(task)
  const { planned, check } = planBoardTidy(state.items, planTasks)
  if (!check.ok || planned.ops.length === 0) {
    if (pending) {
      state.pendingTidy = null
      void persist(sid)
    }
    return null
  }
  if (tidyCfg.auto !== true) {
    state.pendingTidy = {
      at,
      revision: state.revision,
      ops: planned.ops,
      stats: planned.stats,
      skipped: planned.skipped.slice(0, 20),
    }
    void persist(sid)
    return state.pendingTidy
  }
  const changes = tidyChangesOf(planned)
  state.pendingTidy = null
  void applyChanges({ sessionId: sid, changes, origin: 'tidy' }).catch((error) => {
    // 自动整理失败不许静默：错误落进会话记录，面板/排障能看到。
    const cur = states.get(sid)
    if (cur) {
      cur.tidyError = `自动整理失败：${error instanceof Error ? error.message : String(error)}`
      void persist(sid)
    }
  })
  return null
}

function observerContext(sid: any) {
  if (!cfg.observer.enabled || !isEnabled(sid) || !boardHasWork(sid)) return ''
  const state = states.get(sid)
  // 0.18.0 R3（Phase 5）：后台确定性整理（节流，零 LLM）。auto 时直接落盘；否则只存建议。
  maybeAutoTidy(sid)
  const o = obsOf(sid)
  const shapeSig = boardShapeSig(state.items)
  const at = now()
  const late = modelIsLate(sid, at)
  const synced = late ? '滞后' : o.stepsSinceModel > 0 ? '近期' : '本回合'
  const lean = cfg.observer.detail !== 'full'
  // lean：synced 不进缓存键——档位翻转不改变观察块文本；催办只在块重渲染时并入。
  const cacheSynced = lean ? 'lean' : synced
  const cache = o.obsCache
  if (cache && cache.rev === state.revision && cache.synced === cacheSynced && at - cache.at < cfg.observer.refreshMs) return cache.text
  // 0.10.0 显著性门：同 rev（或 lean 下 rev 变但 id+status 结构指纹不变）且已超 refreshMs 窗时，
  // 先算确定性显著分：仅当 score ≥ emitSalience 或静默触达兜底上限才重渲染。
  // lean 的结构变化（新增/删除/status 翻转）立即绕过此门；full 仍只认同 rev+同档位。
  // emitSalience=0 时 score≥0 恒真 → 超窗即重渲染。
  const sameRev = Boolean(cache) && cache.rev === state.revision
  const soft = sameRev || (lean && Boolean(cache) && cache.shapeSig === shapeSig)
  if (cache && cache.synced === cacheSynced && soft) {
    const thr = Number(cfg.observer.emitSalience) || 0
    const score = salienceOf(cache.facts, obsFacts(o, downloadView(state, at)))
    o.lastScore = score
    const ceiling = at - cache.at >= cfg.observer.refreshMs * OBS_SILENCE_CEIL_MULT
    if (thr > 0 && score < thr && !ceiling) return cache.text
  }
  const lines = []
  lines.push(...renderChecklist(state, cfg.observer.maxItems, lean))
  // 0.18.0 R4（Phase 6）：落伍项（<=2 行）——给出 id 与可直接照着做的下一步，不让模型自己算时间。
  for (const entry of staleItems(state, at).slice(0, 2)) {
    const why = entry.evidence === 'no-progress'
      ? entry.ageMin + ' 分钟无进展'
      : '已有 done 孪生（' + entry.evidence.slice(10) + '）'
    lines.push('【落伍项】' + entry.id + ' ' + entry.title + '（' + entry.status + '，' + why + '）：progress_update 传这个 id 更新 percent；确已无用传 remove:true。')
  }
  const t = taskMap.get(sid)
  if (t && t.todoTotal >= 2) {
    const titles = Array.isArray(t.todoItems) ? t.todoItems.slice(0, 4).join('、') : ''
    lines.push(`[官方todo] 完成 ${t.todoDone}/${t.todoTotal}${titles ? '，未完：' + titles : ''}`)
    // 机械对比（算术，非语义）：两套清单完成数漂移 → 让模型自己核对
    const boardDone = state.items.filter((item: any) => item.status === 'done').length
    const mirror = todoMirrorOf(state)
    if (t.todoDone !== boardDone) {
      // 旧对比行保留（既有 observer 用例断言逐字匹配），新漂移行按 spec 追加。
      lines.push(`对比：官方 todo 完成 ${t.todoDone}/${t.todoTotal} · 板完成 ${boardDone}/${state.items.length}（进度不一致，核对后修正一处）`)
      // 0.12.0：镜像在途窗口（默认 15s）内不制造假漂移——本会话实测 23:46:35 写板、
      // 23:46:43 宿主的 todo/write 才回灌；那 8 秒里官方 todo 还是上一次的旧值，
      // 板与 todo 必然不一致，是时序不是错误。判据：镜像写入晚于最近一次官方 todo
      // 事件（说明宿主还没把我们的镜像回灌），且仍在 15s 窗口内。
      const inflightMs = 15000
      const mirrorInFlight = Boolean(
        mirror && Number(mirror.at) > 0 &&
        Number(mirror.at) > Number(t.todoAt || 0) &&
        now() - Number(mirror.at) < inflightMs,
      )
      if (!mirrorInFlight) lines.push(`[todo 漂移] 官方 ${t.todoDone}/${t.todoTotal} · 板 ${boardDone}/${state.items.length}（待裁决）`)
    }
    if (mirror && mirror.unsupported) {
      lines.push(`[todo 写入] 失败：${mirror.error || 'unknown'}（官方 todolist 不会更新；不得据此删改板项，改板请用 progress_update）`)
    } else if (mirror) {
      lines.push(mirror.truncated
        ? `[todo 镜像] 已同步 rev=${state.revision} · ${mirror.count}/${mirror.total} 条（超上限截断，仅镜像前 ${mirror.count} 项；官方条数少于板是截断所致，不得据此删板）`
        : `[todo 镜像] 已同步 rev=${state.revision} · ${mirror.count} 条`)
      // 0.18.1 R3：让位项逐条报出——模型据此知道「板上还在，只是没进镜像」，不会去补删。
      if (mirror.evictedTotal > 0) {
        const names = mirror.evicted.map((entry: any) => entry.title || entry.key).filter(Boolean)
        const more = mirror.evictedTotal > names.length ? ` 等 ${mirror.evictedTotal} 项` : ''
        lines.push(`[镜像让位] ${mirror.evictedTotal} 项 done 未进镜像（板内保留，不是删除）：${names.join('、')}${more}`)
      }
    }
  }
  if (!lean) {
    if (late) {
      // 催办行不再报分钟（逐分钟跳字会制造新快照）；量化到阈值本身，窗口内文本恒定。
      lines.push(`⚠ 进度已滞后（≥${cfg.observer.maxIdleSteps} 步未同步）：先调用 progress_update 同步再继续；无变化就传 changes=[]。观察者已用最近动作自动刷新 current（updatedBy=observer），但状态/百分比仍需你确认。`)
    }
    const files = Array.isArray(o.files) ? o.files.slice(-4) : []
    if (files.length) lines.push(`最近改动：${files.map((f) => `${shortPath(f.path)}（${f.tool}）`).join(' · ')}`)
    const lastOutput = o.outputs[o.outputs.length - 1]
    if (lastOutput) lines.push(`最近输出：「${lastOutput.text}」`)
    const tools = o.tools.slice(-cfg.observer.maxTools)
    if (tools.length) lines.push(`最近动作：${tools.map(toolLabel).join(' → ')}`)
    if (o.lastToolError) lines.push(`最近失败：${o.lastToolError.name}${o.lastToolError.message ? ' · ' + o.lastToolError.message : ''}`)
    // v0.7.0 R1：下载感知（软：只提醒 + 催办，绝不拦截工具）。关板/全完成在上面已 return。
    const dl = downloadView(state, at)
    if (dl.active) {
      const verb = dl.kind === 'install' ? '安装' : dl.kind === 'clone' ? '克隆' : dl.kind === 'pull' ? '拉取' : '下载'
      const detail = [dl.percent !== null ? `${dl.percent}%` : '', dl.bytes, dl.background ? '后台' : '', dl.elapsedSec >= 60 ? `${Math.round(dl.elapsedSec / 60)} 分钟` : '']
        .filter(Boolean).join(' · ')
      lines.push(`⬇ ${verb}中：${dl.target || '（未具名）'}${detail ? '（' + detail + '）' : ''}`)
      const hooked = state.items.some((item: any) => (item.status === 'doing' || item.status === 'blocked') && isDownloadItem(item))
      if (!hooked) lines.push('↳ 板上没有对应的 doing 下载项：先 progress_update 新增一条把它挂上（无其它变化传 changes=[]）')
    }
    if (o.assistantNote) lines.push(`助手审查：${o.assistantNote}`)
    if (o.roundDraft) lines.push(`助手轮次草案（仅供参考）：${o.roundDraft}`)
    if (o.assistantError === 'provider-not-registered') {
      const la = liveAssistant()
      lines.push(`助手未生效：${String(la.provider || '')}/${String(la.model || '')} 未在 Settings → 模型 注册（到设置里改一家或换模型；仅影响审查建议，不阻断主流程）`)
    } else if (o.assistantError) {
      lines.push(`助手审查失败：${o.assistantError}（仅影响审查建议，不阻断主流程）`)
    }
    const planRow = planLine(sid)
    if (planRow) lines.push(planRow)
    // R5 层 3：静态叙述纪律（只提一行、不逐条 pre-step 注入，softNarrate:false 可关）。
    if (cfg.toolGloss.enabled && cfg.toolGloss.softNarrate) {
      lines.push('▸ 每步工具前用一行写清「▸ <动作> → <本步目的>」（例：▸ 读 index.js → 确认字段名再改），不复述整段计划。')
    }
  }
  if (lean && late) {
    lines.push(`<progress-nudge>⚠ 进度已滞后（≥${cfg.observer.maxIdleSteps} 步未同步）：先用 progress_update 同步（无变化传 changes=[]）再继续。</progress-nudge>`)
  }
  const syncedAttr = lean ? '' : ` synced="${synced}"`
  const out = `<progress-observer revision="${state.revision}"${syncedAttr}>\n${lines.join('\n')}\n</progress-observer>`
  o.obsCache = { at, rev: state.revision, synced: cacheSynced, text: out, facts: obsFacts(o, downloadView(state, at)), shapeSig }
  return out
}

// 计划勾选快照：goal 轮检查点用「完成了几个 task / 整个 phase」作完成信号。
// 只读已绑定计划（planSlug）；未绑定时返回 null，由板项 done 增量单独判定。
function planCheckedStats(sid: any) {
  const state = states.get(sid)
  if (!state || !state.planSlug || String(cfg.planSync || 'off') === 'off') return null
  const plan = scanPlan(String(sid))
  if (!plan || !Array.isArray(plan.phases)) return null
  let checked = 0
  let total = 0
  let completedPhases = 0
  for (const phase of plan.phases) {
    const tasks = Array.isArray(phase.tasks) ? phase.tasks : []
    if (tasks.length === 0) continue
    const done = tasks.filter((task: any) => task && task.checked).length
    checked += done
    total += tasks.length
    if (done === tasks.length) completedPhases += 1
  }
  return total > 0 ? { checked, total, completedPhases } : null
}

/**
 * 本轮工作集的指纹：未完成项的 title+status 排序后拼串。用来回答「这 30 步是
 * 不是一直在啃同一块料」——同一批未完成项、没有新增、没有完成，就说明历史原文
 * 大概还在用，此时催收段会把它挤掉。
 */
function workSetOf(items: any) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && item.status !== 'done')
    .map((item) => `${String(item.status || '')}:${String(item.title || '')}`)
    .sort()
    .join('|')
}

/**
 * goal 轮检查点：长回合跑到 `goalCheckpointSteps` 步、且本轮出现完成信号
 * （板项 done 增加 / tasks.md 勾选增加 / 整个 phase 完成）时，注入一小块
 * 「可以先收段」的提示。信号全部来自事实（板状态与计划文件勾选），不做语义猜测；
 * 每轮只发一次，派发新轮或收段时复位。步数没有完成信号时由 2×阈值兜底。
 *
 * 三条边界：
 *   1. 收段从不强制——宿主有 agent/turn-stopping + agent.steer 阻断缝，本插件故意不用；
 *      三级预算阶梯（1×/1.5×/2×）只是把收口的选择权交回模型，不阻断回合。
 *   2. 历史有用度门（`goalCheckpointHistoryGate`）：工作集自本轮起点没变过时，
 *      1× 阈值不催，只等 2× 兜底轻提示——那 30 步还在啃同一批料，原文还在用。
 *   3. 达到阈值但完成信号为空、又没过 2× 阈值：不发。
 */
function goalCheckpointContext(sid: any) {
  const mode = String(cfg.goalCheckpointMode || 'suggest')
  if (mode === 'off') return ''
  const threshold = Math.trunc(Number(cfg.goalCheckpointSteps) || 0)
  if (threshold <= 0) return ''
  const state = states.get(sid)
  if (!state || !isEnabled(sid)) return ''
  const g = state.goal
  if (!g || g.phase !== 'active' || g.activation !== 'armed') return ''
  const round = Math.trunc(Number(g.currentRound) || 0)
  if (round <= 0) return ''
  const o = obsOf(sid)
  if (Math.trunc(Number(o.checkpointRound) || 0) === round) return String(o.checkpointText || '')
  const start = o.goalRoundStart && Math.trunc(Number(o.goalRoundStart.round) || 0) === round ? o.goalRoundStart : null
  // 轮次已派发但本轮的 turn 还没打开（回合间隙）：计数还停在上个回合，不能算进本轮。
  if (!start || start.started !== true) return ''
  // 单位是 step（模型步）：一步可能派发几十条工具，按调用数计会把「30 步」压成「10 步」。
  const steps = Number(o.turnSteps) || 0
  if (steps < threshold) return ''
  // 0.13.0-rc.4 R4：三级阶梯。同一轮逐级加码，L3 后只复述一行，不阻断回合。
  // suggest 档只走 L1/L2（L2 含旧 2× 兜底）；require 档启用 L3 与 latch。
  const level = steps >= threshold * 2 ? 3 : steps >= Math.ceil(threshold * 1.5) ? 2 : 1
  // suggest 档的 L2 兜底仍只在 2× 触发（旧语义不回归）；require 档才用 1.5× 提前催。
  const reached = mode === 'require' ? level : (steps >= threshold * 2 ? 2 : 1)
  const prevLevel = Math.trunc(Number(o.checkpointLevel) || 0)
  const effLevel = reached
  // L3 latch 优先于缓存：2× 之后每一步只复述一行，不重复整块（不阻断回合）。
  if (effLevel === 3 && Math.trunc(Number(o.checkpointRound) || 0) === round) {
    o.budgetLatch = round
    const tiny = `<progress-goal-checkpoint>本回合已 ${steps} 步：预算已耗尽，只做收尾（标 done + 3 行摘要 + wrapUp:true），不再开新方向。\n</progress-goal-checkpoint>`
    return tiny
  }
  if (Math.trunc(Number(o.checkpointRound) || 0) === round && o.checkpointText) return String(o.checkpointText || '')
  o.checkpointLevel = Math.max(prevLevel, effLevel)
  const done = state.items.filter((item: any) => item.status === 'done').length
  const plan = planCheckedStats(sid)
  const startPlan = start.plan || null
  const doneDelta = Math.max(0, done - (Number(start.done) || 0))
  const checkedDelta = plan ? Math.max(0, plan.checked - (startPlan ? Number(startPlan.checked) || 0 : 0)) : 0
  const phaseDelta = plan ? Math.max(0, plan.completedPhases - (startPlan ? Number(startPlan.completedPhases) || 0 : 0)) : 0
  const hasSignal = doneDelta > 0 || checkedDelta > 0 || phaseDelta > 0
  // 历史有用度门（`goalCheckpointHistoryGate`，默认开）：本回合的工作集（未完成项的
  // title+status）自轮次起点换过，说明这几十步已经从旧料挪到新料上，历史原文在后续
  // 步骤里大概不再被引用 —— 这本身就是「可以收段」的证据，不必等板项标 done。
  // 关掉即退回 0.14.x 的严格口径：只有完成信号（或 2× 兜底）才催。
  const churned = typeof start.workSet === 'string' && workSetOf(state.items) !== start.workSet
  const churnCounts = cfg.goalCheckpointHistoryGate === true && churned
  const signal = []
  if (doneDelta > 0) signal.push(`板完成 +${doneDelta} 项`)
  if (checkedDelta > 0) signal.push(`tasks.md 勾选 +${checkedDelta} 项`)
  if (phaseDelta > 0) signal.push(`完成 ${phaseDelta} 个 phase`)
  if (signal.length === 0 && churnCounts) signal.push('本回合工作集已换（旧料大概不再引用）')
  const why = signal.length ? signal.join('、') : '已跑满步数上限'
  if (effLevel === 1 && !hasSignal && !churnCounts) return ''
  const soft = effLevel === 3
    ? '本回合预算已耗尽。先收段再开新方向，现在只做收尾'
    : effLevel === 2 && mode === 'require' ? '建议现在收段' : '可以考虑先收段'
  const suffix = effLevel === 3
    ? '：标 done + 3 行摘要 + progress_goal_report({wrapUp:true})，不再开新方向。'
    : '：把已推进项标 done 并写证据，写 3 行段摘要（完成/证据/下一步），然后调用 progress_goal_report({status:\'continue\', wrapUp:true, summary:\'…\'})；已全部完成则报 complete。'
  const text = `<progress-goal-checkpoint>\n本回合已 ${steps} 步（模型步），${why}。${soft}${suffix}\n</progress-goal-checkpoint>`
  o.checkpointRound = round
  o.checkpointText = text
  return text
}

// 鲸程文件上报协议：仅 board 关闭的会话注入（开板会话 progress_update 是唯一写通道）。
function protocolText(sid: any) {
  const who = String(sid || '')
  return '执行任务时维护**你自己的**进度文件 $DSH_HOME/dsh-progress/<你的会话id>.json（目录不存在就建；文件名就用会话 id，例如 $DSH_HOME/dsh-progress/' + (who || 'session-xxx') + '.json）。⚠️**千万不要写 $DSH_HOME/dsh-progress.json 那个单文件**——那里是所有会话共用的旧位置，谁写谁覆盖，会把别人的任务条顶掉。开工第一步写 {"task":"总结性任务名","session":"' + who + '","stages":["阶段1",...],"current":0,"pct":10,"action":"正在…","etaMin":N,"status":"running","startedAt":毫秒,"updatedAt":毫秒}；session 必须原样填当前会话 id（插件据此把你这条上报合并到本会话的任务上，避免同一任务显示两条）。' +
    '⚠️**每完成一个可交付的小步就更新** current/pct/action/etaMin/updatedAt，不要只在阶段边界更新；**任何单步预计超过 60 秒的，先在 action 里写清"正在做什么（第 N/M 个）"再去做**，做完立刻更新一次。action 要写具体动作（如"渲染第 7/24 张"），不要写"处理中/排队中"这类空话。' +
    '⚠️遇到报错、等待用户确认、卡住不动时，立刻写 {"status":"blocked","issue":"一句话说清卡在哪","updatedAt":毫秒}，恢复后改回 status:"running"；插件会把 blocked 显示成橙色并展示 issue，用户就不会以为还在跑。' +
    '任务真正结束才标 {"status":"done","pct":100,"endedAt":毫秒}。ETA 按阶段数×复杂度推算并在回复中说明依据，简单任务≤3分钟。'
}

const hookedAgents = new WeakSet()
/** 纯上下文提醒消息：不是用户任务，也不能单独撑起一次 enter。 */
const CONTEXT_REMINDER_KINDS = new Set(['agent-instructions', 'runtime-context', 'skill-catalog'])
function isContextReminder(message: any): boolean {
  const kind = String((message && message.source && message.source.kind) || '')
  return CONTEXT_REMINDER_KINDS.has(kind)
}
function installAgentHook(agent: any) {
  if (!agent || !agent.id || !agent.ctx) return
  if (hookedAgents.has(agent)) return
  hookedAgents.add(agent)
  agentOfSession.set(sessionOfAgent(agent), agent)
  try {
    agent.ctx.on('agent/pre-step', async (payload: any, next: any) => {
      const sid = String(agent.session?.id ?? agent.id)
      const stepMessages = ((payload && payload.messages) || [])

      // /progress-goal 身份栅栏：目标续轮消息必须精确匹配 attempt，否则拒绝本步。
      // 但拒绝要精确到「这一条」：整步 reject 会把同一步里用户真正说的话一起丢掉。
      const goalRounds = stepMessages.filter((m: any) => isGoalRoundMessage(m))
      const goalRound = goalRounds[0]
      let orphanRound = false
      if (goalRound) {
        const ds = driveStateFor(agent)
        const attempt = ds.attempt
        const src = goalRound.source
        const current = states.get(sid)
        const g = current && current.goal
        // 与目标本体的一致性：同一目标 + 仍 active/armed + 轮次对齐。
        // 0.26.52：派发时 roundsStarted 与 currentRound 同时写成本轮；正在跑的这一轮以二者任一命中为准
        // （只有 roundsStarted 会随后续计数前进，currentRound 只属于在飞的那一轮）。
        const roundAligned = Boolean(g) && (src.round === Number(g.roundsStarted) || src.round === Number(g.currentRound))
        const goalCurrent = Boolean(
          g && g.id === src.goalId && g.phase === 'active' && g.activation === 'armed' &&
          roundAligned &&
          goalRounds.every((m: any) => m.source.goalId === src.goalId && m.source.round === src.round && m.source.revision === src.revision)
        )
        if (goalCurrent) {
          // 认领 + 自愈（0.26.52）：来源绑定「当前目标 + 当前轮次」（source kind 由本插件独占），就是合法续轮。
          // 内存 attempt 丢失、被误标 stale 或与消息漂移都不能把正在跑的这一轮当孤儿剥掉——旧逻辑只在
          // `attempt 缺失或完全匹配` 时放行，漂移时会把 goal 消息从 decision 里摘掉，模型只见环境提醒、
          // 回合却记成正常完成；下一轮又因剥离后空列表被 reject，直到 25 轮预算烧完。
          if (attempt && sameGoalSource(goalRound, attempt)) attempt.phase = 'claimed'
          ds.attempt = {
            goalId: src.goalId,
            revision: src.revision,
            round: src.round,
            messageId: goalRound.id,
            phase: 'claimed',
            stale: false,
            at: attempt && sameGoalSource(goalRound, attempt) && attempt.at ? attempt.at : now(),
          }
        } else {
          // 孤儿轮次：目标已 clear/换目标/轮次已推进（或显式 stale）。
          if (attempt && attempt.goalId === src.goalId) { attempt.stale = true; ds.attempt = undefined }
          orphanRound = true
        }
      }

      const decision = await next()

      if (orphanRound) {
        if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
        const kept = decision.messages.filter((m: any) => !isGoalRoundMessage(m))
        if (kept.length === 0) return { kind: 'reject' }
        // 0.26.52：剥掉孤儿轮次后若只剩运行环境提醒（instructions / runtime-context / skill-catalog），
        // 必须整步 reject——把这些送进模型只会得到「没有具体任务」的一次空转，还会被记成正常完成。
        if (kept.every((m: any) => isContextReminder(m))) return { kind: 'reject' }
        return { ...decision, messages: kept }
      }
      try {
        if (!cfg.protocolHint) return decision
        // /progress-goal 续轮消息绝不注入协议消息：避免重蹈 /goal 身份污染覆辙。
        if (stepMessages.some((m: any) => isGoalRoundMessage(m))) return decision
        // 单协议收敛：本会话板已启用 → 不再注入文件上报协议。
        if (isEnabled(sid)) return decision
        if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
        const freshUser = stepMessages.find((m: any) => m && m.source && m.source.kind === 'user')
        if (!freshUser) return decision
        decision.messages.push({
          id: 'dpg-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
          role: 'user',
          content: [{ type: 'text', text: protocolText(agent.id) }],
          // session format v4 拒收旧 {kind:'plugin'} 包装：第三方必须用 producer-owned kind。
          source: { kind: 'plugin:dsh-progress-union', form: 'notice', summary: '任务进度上报协议' },
        })
        return decision
      } catch (_err) {
        return decision
      }
    })
  } catch (_err) {}
  // 重启/新开会话：会话一挂载就给 armed 目标补点火（延迟等宿主把这回合的基础设施铺好）。
  kickGoalDrive(agent, GOAL_KICK_DELAY_MS)
}

  return {
    maybeEchoBack,
    maybeAutoTidy,
    observerContext,
    planCheckedStats,
    workSetOf,
    goalCheckpointContext,
    installAgentHook,
  }
}
