/**
 * 观察者域（0.25.0 从 src/index.ts 抽出）。
 *
 * 这里放「观察者」整条链路：会话事件（assistant/message、tool/call、tool/result、
 * step/start）落进 per-session 的 observers 条目；再由 item/tick 渲染出注入用的
 * 观察块（renderChecklist / renderAssistantWindow）、下载子进度（downloadView）、
 * 以及辅助 LLM 的排程与落地（assistantReady / maybeAskAssistant /
 * applyAssistantSlotChanges）。显著性门与 obsFacts 仍在 index.ts，本模块只产事实量。
 *
 * 抽法（与 diag / archive-routes / board / todo 同一形态）：原来这些是 `apply()`
 * 闭包，直接读 `cfg` / `states` / `now` / `applyChanges` / 宿主 llm 面。现在外部量
 * 逐个作为 `createObserver({ ... })` 的参数注入，模块自身只持有 observers 这一张
 * per-session 表（本来就是 apply 级 Map，生命周期不变）。
 *
 * 行为契约与迁移前逐字一致：observers 条目字段、环长上限（outputs 4 / tools 8 /
 * files 6）、下载 TTL 与驻留、观察块 lean/full 两种窗口的字节序都不改。
 */

import {
  MAX_TITLE,
  MAX_TEXT,
  MAX_NOTE,
  STATUSES,
} from './board.js'
import { isObject, text } from './util.js'
import { classifyDownload, describeToolStep, formatBytes, isDownloadItem, parseProgress, resultDigest } from './tool-gloss.js'
import type { Loose } from './board.js'


/** 观察者一条动作记录（tool/call 的收敛形态，最多 8 条）。 */
export interface ObsTool {
  at: number
  name: string
  brief: string
  count: number
  gloss: string
  result: string
  cid: string
}

/** 观察者一条输出记录（assistant/message 的尾部 160 字，最多 4 条）。 */
export interface ObsOutput {
  at: number
  text: string
}

/** 文件改动事实（带路径类参数的工具调用，最多 6 条）。 */
export interface ObsFile {
  path: string
  tool: string
  at: number
}

/** 下载事实态（tool/result 解析出的百分比 + 字节数）。 */
export interface ObsDownload {
  at: number
  kind: string
  target: string
  background: boolean
  toolName: string
  callId: string
}

/** 观察块渲染缓存（板 rev / 同步档位 / 刷新窗口任一变化即失效）。 */
export interface ObsCache {
  at: number
  rev: number
  synced: unknown
  text: string
  facts?: Loose
}

/**
 * 从消息对象里取正文（text 块拼一行）。
 * 0.25.0 从 src/index.ts 模块级搬入；index.ts 仍 import 同一绑定，行为不变。
 */
export function textOf(msg: unknown): string {
  try {
    const m = msg as Loose
    if (!m) return ''
    if (Array.isArray(m.content)) {
      return m.content
        .filter((b: Loose) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b: Loose) => b.text)
        .join(' ')
        .trim()
    }
    if (typeof m.content === 'string') return m.content.trim()
    return ''
  } catch (_err) {
    return ''
  }
}

/** createObserver 的外部量：全部是宿主闭包里的既有绑定，模块不新建任何全局状态。 */
export interface ObserverOptions {
  /** 生效配置（observer / download / toolGloss / goalAuto* 子键）。 */
  cfg: Loose
  /** sessionId → 板状态（槽位真相源仍在 index.ts）。 */
  states: Map<string, Loose>
  /** 单调取时（测试可注入假时钟）。 */
  now: () => number
  /** 唯一的写板入口（观察者自动补 current 走它，origin='observer'）。 */
  applyChanges: (input: Loose) => Promise<Loose>
  /** 辅助 LLM 的配置视图（live ref 展开）。 */
  liveAssistant: () => Loose
  /** 宿主 llm 服务（ctx.get('llm')；absent 时辅助面整体降级）。 */
  llm: Loose | undefined
  /** 模型目录/家清单（registered 模式的注册校验）。 */
  catalogProviders: () => Promise<Loose[]>
  catalogModels: (providerId: string) => Promise<Loose | undefined>
  /** 辅助调用链（逐条路由 + 超时/未注册分类）。 */
  callAssistantChain: (input: Loose) => Promise<{ raw: string }>
  /** 助手 system prompt（index.ts 的 ASSISTANT_SYSTEM，避免两份真相源）。 */
  assistantSystem: string
  /** /progress-goal 开目标（goalAuto='arm' 时用）。 */
  createGoal: (sessionId: string, objective: string) => Promise<unknown>
  /** sessionId → agent（官方 goal 让路判定）。 */
  agentOfSession: Map<string, Loose>
  /** 宿主上下文（ctx.get('goals')）。 */
  ctx: Loose
  /** 计划面投影（助手输入的 <plan> 段与 PLAN-DRIFT 判据）。 */
  planBrief: (sid: string) => string
  planDriftOf: (sid: string) => Loose | null
  /** 自动路径的删项护栏（assistant.allowRemove !== true 时丢弃 remove）。 */
  guardRemovals: (input: Loose) => { changes: Loose[]; dropped: Loose[] }
}

/** createObserver 的对外面：index.ts 解构出同名绑定，原调用点一字不改。 */
export interface Observer {
  /** sessionId → 观察条目（publicSnapshot / 锚点面直接读计数）。 */
  observers: Map<string, Loose>
  obsOf: (sid: string) => Loose
  noteBoardWrite: (sid: string, origin: string, at: number) => void
  briefArgs: (raw: unknown) => string
  toolLabel: (x: Loose | undefined) => string
  maybeSuggestGoal: (sid: string, o: Loose) => void
  recordTool: (sid: string, data: Loose) => void
  recordToolResult: (sid: string, data: Loose) => void
  downloadView: (state: Loose, at: number) => Loose
  shortPath: (p: unknown) => string
  recordOutput: (sid: string, data: Loose) => void
  boardHasWork: (sid: string) => boolean
  modelIsLate: (sid: string, at: number) => boolean
  maybeAutoSync: (sid: string, at: number) => void
  assistantReady: () => boolean
  assistantRegistration: (a: Loose | undefined) => Promise<string>
  obsErrorOfLive: () => string
  parseProposal: (raw: unknown) => Loose | null
  applyAssistantSlotChanges: (state: Loose, sid: string, proposal: Loose, a: Loose) => Loose
  applyAssistantRoundDraft: (sid: string, proposal: Loose, a: Loose) => void
  maybeAskAssistant: (sid: string, at: number) => Promise<void>
  renderAssistantWindow: (state: Loose, sinceAt: number, maxItems: number) => string[]
  renderChecklist: (state: Loose, maxItems: number, windowed?: boolean) => string[]
}

export function createObserver(opts: ObserverOptions): Observer {
  const {
    cfg, states, now, applyChanges, liveAssistant, llm, catalogProviders, catalogModels,
    callAssistantChain, assistantSystem, createGoal, agentOfSession, ctx, planBrief, planDriftOf,
    guardRemovals,
  } = opts

  // ==========================================================================
  // B2. 观察者（辅助主模型观察最近输出/清单；板滞后先自动补事实性 current，再催办）
  //     依据：assistant/message（最近输出）、tool/call（最近动作）、
  //     step/start（距上一次写板的步数）——都是会话事件里的事实，不做语义猜测。
  // ==========================================================================

  const observers = new Map<string, Loose>()

  function obsOf(sid: string): Loose {
    let o = observers.get(sid)
    if (!o) {
      const at = now()
      o = { outputs: [], tools: [], lastBoardAt: at, lastModelAt: at, stepsSinceBoard: 0, stepsSinceModel: 0, lastAutoSyncAt: 0,
        // 0.9.2 防抖：观察块上次渲染文本与失效条件（板 rev / 同步档位 / 刷新窗口）。
        obsCache: null,
        lastScore: 0, // 0.10.0 显著性门：上次软路径评估出的 score，供 snapshot/取证观测
        assistantCalls: 0, lastAssistantAt: 0, assistantNote: '', assistantError: '', assistantSkips: 0, assistantEscalations: 0,
        // v0.7.0 R4：重大变更提醒的去重位。turnSeq 每个用户回合 +1，noticeTurn 记
        // 「哪个回合已经提醒过」——同回合再改板只提一次（合并），同 rev 不重投。
        turnSeq: 0, noticeTurn: -1, noticeRev: 0, lastNoticeAt: 0, noticeTier: '',
        // 0.12.0 R3/R2：本回合工具调用计数、上一回合收尾事实、一次性 goal 建议。
        turnCalls: 0, turnSteps: 0, lastTurnCalls: 0, lastTurnEnd: null, goalSuggest: null,
        // goal 轮检查点：本轮起点基线、已发检查点的轮次与文本（每轮一次）。
        goalRoundStart: null, checkpointRound: 0, checkpointText: '',
        // v0.7.0 R1/R2：下载事实态。都是单值（非环）：长会话下 observers 不随事件数增长。
        lastDownload: null, lastResult: null, downloadGuess: null }
      observers.set(sid, o)
    }
    return o
  }

  // board 写后重置计数器：origin='observer'/'assistant' 只刷新"板新鲜度"，不抵消"模型未同步"。
  // v0.7.0 R3：origin='ops' 同理——侧边栏的 LLM 操作不是主模型写的，不能让它
  // 看起来像「模型刚刚同步过」（否则催办会被静默掉，stepsSinceModel 也不会归零）。
  function noteBoardWrite(sid: string, origin: string, at: number): void {
    const o = obsOf(sid)
    o.lastBoardAt = at
    o.stepsSinceBoard = 0
    if (origin !== 'observer' && origin !== 'assistant' && origin !== 'ops') {
      o.lastModelAt = at
      o.stepsSinceModel = 0
    }
  }

  function briefArgs(raw: unknown): string {
    // P0：PTC 通道（run_code 内 tools.x(...)）传进来的 arguments 已经是**对象**，
    // 直接 String(raw) 会得到 "[object Object]" 并被写进 current 污染模型看到的文本。
    // 对象先 stringify 再走同一条解析路径。
    const source = raw !== null && typeof raw === 'object' ? JSON.stringify(raw) : String(raw || '')
    try {
      const v = JSON.parse(source)
      if (isObject(v)) {
        for (const key of ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'name', 'title']) {
          if (typeof v[key] === 'string' && v[key].trim()) return `${key}=${v[key].trim().slice(0, 70)}`
        }
        const lines = JSON.stringify(v)
        return lines.length > 90 ? lines.slice(0, 90) + '…' : lines
      }
    } catch (_err) {}
    const s = source.trim()
    return s.length > 90 ? s.slice(0, 90) + '…' : s
  }

  // 动作标签：工具有人话就说「name 人话（→ 结果）」，猜不出或关了工具解释时
  // 逐字退回 0.6.x 的 `name` / `name×count`（新用例断言两者字节一致）。
  function toolLabel(x: Loose | undefined): string {
    const v: Loose = x || {}
    const head = v.count > 1 ? `${v.name}×${v.count}` : String(v.name || '')
    if (!cfg.toolGloss.enabled) return head
    const gloss = String(v.gloss || '')
    const tail = v.result ? ' → ' + String(v.result) : ''
    return head + (gloss ? ' ' + gloss : '') + tail
  }

  /**
   * 0.12.0 R3：回合步数触达阈值时给一次 goal 建议（或 arm 直接开插件目标）。
   * 触发条件：goalAuto≠off、本回合**步数**正好等于阈值（只触发一次）、无目标、
   * 板上至少有 goalAutoMinItems 项（一两个小任务不值得开续轮）。
   *
   * 单位必须是 step 而不是工具调用数：PTC 一步可派发几十条工具，按调用数计会让
   * 同一阈值在 PTC 会话里早到 3 倍以上，两种模式的语义无法对齐。计数器在
   * `step/start` 里自增（见 turnSteps），这里只读。
   */
  function maybeSuggestGoal(sid: string, o: Loose): void {
    const mode = String(cfg.goalAuto || 'off')
    if (mode === 'off') return
    const threshold = Math.trunc(Number(cfg.goalAutoSteps) || 0)
    if (threshold <= 0 || Number(o.turnSteps) !== threshold) return
    const state = states.get(sid)
    if (!state || state.goal.phase !== 'idle') return
    if (state.items.length < Math.max(1, Number(cfg.goalAutoMinItems) || 3)) return
    // arm 也让路官方 goal：官方目标 active 时不抢续轮。
    try {
      const agent = agentOfSession.get(sid)
      const official = agent ? ctx.get('goals')?.get?.(agent) : null
      if (official && official.phase === 'active') return
    } catch (_err) {}
    if (mode === 'arm') {
      const seed = state.items.find((item: Loose) => item.status === 'doing') || state.items[0]
      const objective = String((seed && seed.title) || state.taskTitle || '').slice(0, 600) || '推进当前任务'
      void createGoal(sid, objective).catch(() => {})
      return
    }
    o.goalSuggest = { steps: o.turnSteps, calls: o.turnCalls, items: state.items.length, at: now() }
  }

  function recordTool(sid: string, data: Loose): void {
    const d = data || {}
    if (typeof d.name !== 'string' || !d.name) return
    const o = obsOf(sid)
    const at = now()
    // 0.12.0 R3：本回合工具调用计数（tool/call 与 PTC 终态 dispatch 各算一次）——
    // 「回合操作量」是 goal 建议与段预算的唯一触发面。
    o.turnCalls = (Number(o.turnCalls) || 0) + 1
    const brief = briefArgs(d.arguments)
    // R5 层 1：规则表出人话（开关关掉时完全不算，o.tools 里就不会出现 gloss）。
    const gloss = cfg.toolGloss.enabled ? describeToolStep(d.name, d.arguments, cfg.toolGloss.maxLen) : ''
    // PTC 一步可能派发几十条同名工具（实测某会话单会话 86 次 shell），全量 push 会把
    // 真实动作挤出 o.tools 窗口。同 name+brief 与末条相同时只推进时间戳。
    const last = o.tools[o.tools.length - 1]
    if (last && last.name === d.name && last.brief === brief) {
      last.at = at
      last.count = (last.count || 1) + 1
      if (gloss && !last.gloss) last.gloss = gloss
      last.result = ''
    } else {
      o.tools.push({ at, name: d.name, brief, count: 1, gloss, result: '', cid: String(d.callId || '') })
      if (o.tools.length > 8) o.tools.splice(0, o.tools.length - 8)
    }
    // 文件改动（事实级）：任何带路径类参数的工具调用都记一笔，同路径去重留最新
    const file = filePathOf(d.arguments)
    if (file) {
      o.files = (o.files || []).filter((x: Loose) => x.path !== file)
      o.files.push({ path: file, tool: d.name, at })
      if (o.files.length > 6) o.files.splice(0, o.files.length - 6)
    }
    // v0.7.0 R1：下载/安装类动作（词表命中才记，猜不出不记）。新一轮下载开始时丢掉
    // 上一轮的推测态，避免把旧下载的百分比顶在新下载上。
    if (cfg.download.enabled) {
      const hit = classifyDownload(d.name, d.arguments)
      if (hit) {
        o.lastDownload = { at, kind: hit.kind, target: hit.target, background: hit.background === true, toolName: d.name, callId: String(d.callId || '') }
        o.downloadGuess = null
      }
    }
  }

  // R5 层 2 回显：把结果摘要挂到对应那条动作上（callId 优先，无 id 退到末条且未回显）。
  // 失败只写自己的尾巴，不动既有 lastToolError（观察块的「最近失败」行另有其人）。
  function attachToolResult(o: Loose, at: number, callId: string, digest: string): void {
    if (!cfg.toolGloss.enabled || !digest) return
    let target = null
    if (callId) {
      for (let i = o.tools.length - 1; i >= 0; i -= 1) {
        if (o.tools[i].cid === callId) { target = o.tools[i]; break }
      }
    }
    if (!target) {
      const x = o.tools[o.tools.length - 1]
      if (x && !x.result && at - x.at < 120000) target = x
    }
    if (target) target.result = digest
  }

  /**
   * v0.7.0 R2 + R5 层 2：一次 tool/result —— 既喂下载真值（downloadGuess），
   * 也给末条动作补上「→ 结果：…」尾巴。只留末条、截 400 字、不进归档事件环
   * （归档侧的 interesting 白名单刻意不收 tool/result，就是怕工具输出这种大 payload 常驻内存）。
   */
  function recordToolResult(sid: string, data: Loose): void {
    const d = data || {}
    const msg = isObject(d.message) ? d.message : {}
    const raw = textOf(msg)
    if (!raw) {
      const o = obsOf(sid)
      if (msg.isError === true || d.error) {
        const at0 = now()
        o.lastResult = { at: at0, name: '', callId: String(msg.toolCallId || ''), text: '', failed: true }
        attachToolResult(o, at0, String(msg.toolCallId || d.callId || ''), resultDigest('', true))
      }
      return
    }
    const o = obsOf(sid)
    const at = now()
    // 进度条靠 \r 覆写，拼成一行后取**尾部** 400 字才是最新状态。
    const flat = raw.replace(/[\r\t]+/g, ' ').replace(/ {2,}/g, ' ').trim()
    const tail = flat.length > 400 ? flat.slice(-400) : flat
    const callId = String(msg.toolCallId || d.callId || '')
    const failed = msg.isError === true || Boolean(d.error)
    o.lastResult = { at, name: String(msg.toolName || ''), callId, text: tail, failed }
    attachToolResult(o, at, callId, resultDigest(tail, failed))
    const ld = o.lastDownload
    if (!ld || !cfg.download.enabled) return
    const ttl = Math.max(1000, Number(cfg.download.ttlMs) || 480000)
    if (at - ld.at > ttl) return
    // 同一 callId 优先；无 callId 时退到时间窗口（宿主两侧都带 id，实际总能配上）。
    if (callId && ld.callId && callId !== ld.callId) return
    const guess = parseProgress(ld.toolName, tail)
    if (guess) o.downloadGuess = { at, percent: guess.percent, bytesDone: guess.bytesDone, bytesTotal: guess.bytesTotal }
  }

  /**
   * v0.7.0 R2：把下载态收敛成快照里的一个 ≤8 键对象。
   * 真值优先级：自解析 tool/result（'stdout'）> 模型自己写的板项百分比（'board'）> 只有动作记录（'elapsed'）。
   * 过期或跑满 100% 后短暂驻留，然后整块清掉——宁可子条消失，也不拿旧百分比假扮在跑。
   */
  function downloadView(state: Loose, at: number): Loose {
    const idle = { active: false, basis: '', kind: '', target: '', percent: null, bytes: '', background: false, elapsedSec: 0 }
    if (!cfg.download.enabled || cfg.download.showSubBar === false) return idle
    const o = obsOf(state.sessionId)
    const ttl = Math.max(1000, Number(cfg.download.ttlMs) || 480000)
    const ld = o.lastDownload
    if (!ld || at - Number(ld.at) > ttl) {
      if (ld) { o.lastDownload = null; o.downloadGuess = null }
      return idle
    }
    const target = String(ld.target || ld.kind || '').slice(0, 90)
    const background = cfg.download.markBackground === true && ld.background === true
    const elapsedSec = Math.max(0, Math.round((at - Number(ld.at)) / 1000))
    const guess = o.downloadGuess && at - Number(o.downloadGuess.at) <= ttl ? o.downloadGuess : null
    if (guess && (guess.percent !== null || guess.bytesTotal !== null)) {
      const percent = guess.percent !== null ? Math.min(100, Math.max(0, Number(guess.percent))) : null
      const bytesText = [formatBytes(guess.bytesDone), formatBytes(guess.bytesTotal)].filter(Boolean).join('/')
      // 跑满：再驻留 30 秒让前端看到收尾，之后清掉下载态。
      if (percent === 100 && at - Number(guess.at) > 30000) {
        o.lastDownload = null
        o.downloadGuess = null
        return idle
      }
      return { active: true, basis: 'stdout', kind: String(ld.kind || ''), target, percent, bytes: bytesText, background, elapsedSec }
    }
    const onBoard = state.items
      .filter((item: Loose) => item.status === 'doing' && isDownloadItem(item))
      .sort((a: Loose, b: Loose) => Number(b.updatedAt) - Number(a.updatedAt))[0]
    if (onBoard) {
      const pct = Number(onBoard.percent)
      if (Number.isFinite(pct) && pct > 0 && pct < 100) {
        return { active: true, basis: 'board', kind: String(ld.kind || ''), target: String(onBoard.title || target).slice(0, 90), percent: Math.round(pct * 10) / 10, bytes: '', background, elapsedSec }
      }
    }
    return { active: true, basis: 'elapsed', kind: String(ld.kind || ''), target, percent: null, bytes: '', background, elapsedSec }
  }

  // 只认路径类参数（覆盖主流 fs 工具命名），拿不到就不记——不猜。
  function filePathOf(raw: unknown): string {
    try {
      const v = JSON.parse(String(raw || ''))
      if (isObject(v)) {
        for (const key of ['file_path', 'path', 'abs_path', 'target_file', 'filePath']) {
          if (typeof v[key] === 'string' && v[key].trim()) return v[key].trim()
        }
      }
    } catch (_err) {}
    return ''
  }

  function shortPath(p: unknown): string {
    const s = String(p || '')
    return s.length > 64 ? '…' + s.slice(-64) : s
  }

  function recordOutput(sid: string, data: Loose): void {
    const msg = data && data.message ? data.message : data
    const t = textOf(msg).replace(/\s+/g, ' ').trim()
    if (!t) return
    const o = obsOf(sid)
    o.outputs.push({ at: now(), text: t.length > 160 ? t.slice(0, 160) + '…' : t })
    if (o.outputs.length > 4) o.outputs.splice(0, o.outputs.length - 4)
  }

  // 板上还有活干才算"需要催"：全完成/空板不打扰。
  function boardHasWork(sid: string): boolean {
    const s = states.get(sid)
    return Boolean(s && s.enabled && s.items.some((item: Loose) => item.status !== 'done'))
  }

  function modelIsLate(sid: string, at: number): boolean {
    const o = obsOf(sid)
    return o.stepsSinceModel >= cfg.observer.maxIdleSteps || at - o.lastModelAt >= cfg.observer.maxIdleMs
  }

  // 观察者自动补 current：只用事实（最近一次工具调用），不动 status/percent。
  // 0.14.0 心跳：时间上限 heartbeatMaxMs（默认 100s）或步数下限 heartbeatSteps（默认 3 步），
  // 任一命中即检查；autoSyncThrottleMs 只做两次写入之间的最小间隔（默认 20s）。
  function maybeAutoSync(sid: string, at: number): void {
    if (!cfg.observer.autoSyncCurrent) return
    if (!cfg.observer.enabled || !boardHasWork(sid)) return
    const o = obsOf(sid)
    const hbMaxMs = Number(cfg.observer.heartbeatMaxMs) > 0 ? Number(cfg.observer.heartbeatMaxMs) : 100000
    const hbSteps = Math.max(1, Number(cfg.observer.heartbeatSteps) || 3)
    const dueByTime = at - o.lastBoardAt >= hbMaxMs
    const dueByStep = o.stepsSinceBoard >= hbSteps
    if (!dueByTime && !dueByStep) return
    if (at - o.lastAutoSyncAt < cfg.observer.autoSyncThrottleMs) return
    const lastTool = o.tools[o.tools.length - 1]
    if (!lastTool || at - lastTool.at > cfg.observer.maxIdleMs) return
    const state = states.get(sid)
    const doing = state!.items.find((item: Loose) => item.status === 'doing')
    if (!doing) return
    const line = `自动同步：${lastTool.name}${lastTool.brief ? ' · ' + lastTool.brief : ''}`.slice(0, MAX_TEXT)
    if (doing.current === line) return
    o.lastAutoSyncAt = at
    void applyChanges({ sessionId: sid, changes: [{ id: doing.id, current: line }], origin: 'observer' }).catch(() => {})
  }

  // —— 辅助 LLM：registered（宿主 llm.stream） / direct（自建端点），默认关 ——
  function assistantReady(): boolean {
    const a = liveAssistant()
    if (a.mode === 'registered') {
      return Boolean(llm && typeof llm.stream === 'function')
        && String(a.provider || '').trim() !== ''
        && String(a.model || '').trim() !== ''
    }
    if (a.mode === 'direct') {
      return String(a.baseUrl || '').trim() !== '' && String(a.model || '').trim() !== ''
    }
    return false
  }

  /**
   * 0.12.0 R6：registered 模式下「看着配好、实际调不通」的前移校验。
   * 返回 'skipped'（非 registered/空值）、'known'、'unknown'（目录里解析不到）、
   * 'unknown-dir'（宿主没给目录/目录为空 → 不判死，避免误杀第三方适配器）。
   * 只在目录可读时下结论，与设置面「目录不可用不判未注册」同一口径。
   */
  async function assistantRegistration(a: Loose | undefined): Promise<string> {
    if (!a || a.mode !== 'registered') return 'skipped'
    const provider = String(a.provider || '').trim()
    const model = String(a.model || '').trim()
    if (!provider || !model) return 'skipped'
    if (!llm || typeof llm.listProviders !== 'function') return 'unknown-dir'
    let providers: any[]
    try {
      providers = await catalogProviders()
    } catch (_err) {
      return 'unknown-dir'
    }
    if (!Array.isArray(providers) || providers.length === 0) return 'unknown-dir'
    if (!providers.some((p) => p.id === provider)) return 'unknown'
    const entry = await catalogModels(provider)
    // 该家不供清单（第三方适配器常见）：只能校验 provider，别把 model 判死。
    if (!entry || !entry.available || !Array.isArray(entry.models) || entry.models.length === 0) return 'known'
    return entry.models.some((m) => m.id === model) ? 'known' : 'unknown'
  }

  /** 快照里的助手块：把「注册校验失败」作为独立字段回显（只追加，旧客户端忽略）。 */
  function obsErrorOfLive(): string {
    // 任一在场会话记下的 provider-not-registered 都值得回显（单值足够，避免扫全表）。
    // 0.13.0：timeout-skipped 同样要能读到——否则「超时降级」在界面上等于静默。
    for (const o of observers.values()) {
      if (o && o.assistantError === 'provider-not-registered') return o.assistantError
    }
    for (const o of observers.values()) {
      if (o && o.assistantError === 'timeout-skipped') return o.assistantError
    }
    return ''
  }

  // 从模型回复里抠出唯一 JSON 对象（容忍 ```json 围栏与前后废话）。
  function parseProposal(raw: unknown): Loose | null {
    const text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const value = JSON.parse(text.slice(start, end + 1))
      return isObject(value) ? value : null
    } catch (_err) {
      return null
    }
  }

  /**
   * 板滞后（或模型久未同步）时问一次辅助模型。失败静默（记 assistantError），
   * 绝不阻断主流程；每回合至多 maxCallsPerTurn 次、两次至少间隔 minIntervalMs。
   */
  // 把助手 proposal 的 board.changes 校验+落地。护栏：≤maxSlotChanges、用户改动优先（先 ack）。
  function applyAssistantSlotChanges(state: Loose, sid: string, proposal: Loose, a: Loose): Loose {
    const board = isObject(proposal.board) ? proposal.board : {}
    const rawChanges = Array.isArray(board.changes) ? board.changes : []
    if (rawChanges.length === 0) return { count: 0, ackUserRevision: undefined }
    const byId = new Map<string, Loose>((state.items as Loose[]).map((item: Loose) => [item.id, item]))
    const changes: Loose[] = []
    // 用户未确认的改动优先：本次先 ack，助手不得覆盖它们。
    const ackUserRevision = state.userRevision > state.agentSeenRevision ? state.userRevision : undefined
    for (const candidate of rawChanges.slice(0, Math.max(1, Number(a.maxSlotChanges) || 8))) {
      if (!isObject(candidate)) continue
      const kind = String(candidate.kind || (candidate.id ? 'edit' : 'add'))
      if (kind === 'add') {
        const title = text(candidate.title, MAX_TITLE)
        if (!title) continue
        const patch: Loose = { title }
        if (STATUSES.has(candidate.status)) patch.status = candidate.status
        if (typeof candidate.percent === 'number' && Number.isFinite(candidate.percent)) patch.percent = Math.max(0, Math.min(100, Math.round(candidate.percent)))
        if (typeof candidate.current === 'string') patch.current = text(candidate.current, MAX_TEXT) || ''
        if (typeof candidate.next === 'string') patch.next = text(candidate.next, MAX_TEXT) || ''
        if (typeof candidate.note === 'string') patch.note = text(candidate.note, MAX_NOTE) || ''
        changes.push(patch)
      } else if (kind === 'remove') {
        const target = byId.get(String(candidate.id || ''))
        if (target) changes.push({ id: target.id, remove: true })
      } else if (kind === 'edit') {
        const target = byId.get(String(candidate.id || ''))
        if (!target) continue
        const patch: Loose = { id: target.id }
        if (STATUSES.has(candidate.status)) patch.status = candidate.status
        if (typeof candidate.percent === 'number' && Number.isFinite(candidate.percent)) patch.percent = Math.max(0, Math.min(100, Math.round(candidate.percent)))
        for (const field of ['current', 'next', 'note']) {
          if (typeof candidate[field] === 'string') patch[field] = text(candidate[field], field === 'note' ? MAX_NOTE : MAX_TEXT) || ''
        }
        if (Object.keys(patch).length > 1) changes.push(patch)
      }
    }
    // 0.18.0 R4：自动路径（observer 助手）默认禁删——remove 一律经 guardRemovals 丢弃，
    // 只有显式 assistant.allowRemove=true 才放行；丢弃明细回给调用方（绝不静默）。
    let droppedRemoves: Loose[] = []
    if (a.allowRemove !== true) {
      const guarded = guardRemovals({ op: 'mutate', instruction: '', changes, items: state.items })
      if (guarded.dropped.length > 0) droppedRemoves = guarded.dropped.map((drop) => ({ id: drop.id || '', title: drop.title || '', reason: drop.reason || '' }))
      // 注意：无删除时 guardRemovals 原样返回同一个数组（别名），先拷贝再清空，
      // 否则 changes.length=0 会把 kept 一起抹掉——自动改板会变成「零改动」。
      const kept = guarded.changes.slice()
      changes.length = 0
      changes.push(...kept)
    }
    return { count: changes.length, changes, ackUserRevision, droppedRemoves }
  }

  function applyAssistantRoundDraft(sid: string, proposal: Loose, a: Loose): void {
    if (a.authority !== 'rounds' && a.authority !== 'both') return
    const round = isObject(proposal.round) ? proposal.round : {}
    const status = ['continue', 'complete', 'blocked'].includes(String(round.status)) ? String(round.status) : 'continue'
    const bits = [`建议状态：${status}`]
    if (typeof round.summary === 'string' && round.summary.trim()) bits.push(`摘要：${text(round.summary, 240)}`)
    if (Array.isArray(round.evidence) && round.evidence.length) bits.push(`证据：${round.evidence.slice(0, 4).map((e) => String(e).slice(0, 120)).join('；')}`)
    if (Array.isArray(round.nextSteps) && round.nextSteps.length) bits.push(`下一步：${round.nextSteps.slice(0, 4).map((e) => String(e).slice(0, 120)).join('；')}`)
    if (status === 'blocked' && typeof round.blocker === 'string' && round.blocker.trim()) bits.push(`阻塞：${text(round.blocker, 240)}`)
    const o = obsOf(sid)
    o.roundDraft = bits.join(' · ').slice(0, 400)
  }

  async function maybeAskAssistant(sid: string, at: number): Promise<void> {
    const a = liveAssistant()
    if (!assistantReady() || !boardHasWork(sid)) return
    const o = obsOf(sid)
    // 0.12.0：注册校验下沉到链层（buildAssistantChain + callAssistantChain 逐条判），
    // 这里不再单独早退——否则配了回退链也永远走不到第二条。
    if (!modelIsLate(sid, at) && o.stepsSinceBoard < cfg.observer.maxIdleSteps) return
    if (at - o.lastAssistantAt < Number(a.minIntervalMs || 0)) return
    if (o.assistantCalls >= Number(a.maxCallsPerTurn || 1)) return
    const state = states.get(sid)
    if (!state) return
    const sinceAt = o.lastAssistantAt
    o.assistantCalls += 1
    o.lastAssistantAt = at
    const lastOutput = o.outputs[o.outputs.length - 1]
    const files = Array.isArray(o.files) ? o.files.slice(-4).map((f) => f.path) : []
    const planText = planBrief(sid)
    // 0.13.0：大幅不符 → 升级。判据复用 buildPlanDrift（零重复真相源）：
    // missing 或 doneMismatch 达到 escalateMismatchCount 即视为「现实与计划表大幅对不上」。
    // 命中时：① 板面切 full 完整清单（不再只喂增量）；② 注入 PLAN-DRIFT 结构化事实，
    // 强制助手产出真实 board.changes —— 这就是「LLM 真实改板 reconcile」。
    const drift = planDriftOf(sid)
    const escalateThreshold = Number(cfg.observer.escalateMismatchCount) || 0
    const escalated = Boolean(drift && escalateThreshold > 0 &&
      (drift.missing.length >= escalateThreshold || drift.doneMismatch.length >= escalateThreshold))
    if (escalated) o.assistantEscalations += 1
    const lines = [
      `目标：${state.goal && state.goal.phase === 'active' ? JSON.stringify(state.goal.objective) : '(无)'}`,
      // 请求瘦身：未升级时只喂「未关闭项 + 本轮变化项」，不再塞整块板快照
      // （整板 renderChecklist 是 userChars 1.3~2.1k 的主要来源）。
      ...(escalated
        ? renderChecklist(state, cfg.observer.maxItems, false)
        : renderAssistantWindow(state, sinceAt, cfg.observer.maxItems)),
      lastOutput ? `最近输出：${lastOutput.text}` : '最近输出：—',
      o.tools.length ? `最近动作：${o.tools.slice(-cfg.observer.maxTools).map(toolLabel).join(' → ')}` : '最近动作：—',
      files.length ? `最近改动：${files.join(' · ')}` : '最近改动：—',
    ]
    if (escalated) {
      lines.push([
        'PLAN-DRIFT：板与 tasks.md 大幅不符，必须产出 board.changes 改板（add 缺项 / edit 完成态）。',
        `缺项 ${drift!.missing.length}：${drift!.missing.slice(0, 10).join('、') || '—'}`,
        `完成态不符 ${drift!.doneMismatch.length}：${drift!.doneMismatch.slice(0, 10).join('、') || '—'}`,
        `多余项 ${drift!.extra.length}：${drift!.extra.slice(0, 10).join('、') || '—'}`,
      ].join('\n'))
    }
    // plan 文档是**助手细化板的主原料**：用户明确要求让任务管理 LLM 读 spec/tasks/checklist。
    if (planText) lines.push(planText)
    try {
      const { raw } = await callAssistantChain({ system: assistantSystem, user: lines.join('\n'), a, sessionId: sid, phase: 'assistant-review' })
      const proposal = parseProposal(raw)
      if (!proposal) throw new Error('proposal-unparsable')
      o.assistantError = ''
      o.assistantNote = String(proposal.note || '').slice(0, 200)
      // 轮次草案：写进 observers，供下一次 followup 的 <progress_goal_round> 拼入。
      applyAssistantRoundDraft(sid, proposal, a)
      // 槽位管理：护栏后落地，每项 updatedBy='assistant'（applyChanges 用 origin 保证）。
      if (a.autoApply !== false && (a.authority === 'slots' || a.authority === 'both')) {
        const g = applyAssistantSlotChanges(state, sid, proposal, a)
        if (g.count > 0) await applyChanges({ sessionId: sid, changes: g.changes, origin: 'assistant', ackUserRevision: g.ackUserRevision })
        if (g.droppedRemoves && g.droppedRemoves.length > 0) {
          o.assistantNote = (o.assistantNote ? o.assistantNote + ' · ' : '') + 'dropped-removes:' + g.droppedRemoves.length
        }
      }
    } catch (err) {
      // 全链都解析不到 → 沿用既有的「未注册」点名；其余（含 chain-exhausted 的逐条
      // 原因汇总）按原样进 assistantError。坏 JSON 不走这里，仍记 proposal-unparsable。
      if (err instanceof Error && (err as Loose).code === 'timeout-skipped') {
        // 超时不是失败而是「本轮跳过」：只记一次指标，等 minIntervalMs 窗口再试。
        o.assistantSkips += 1
        o.assistantError = 'timeout-skipped'
        return
      }
      o.assistantError = err instanceof Error && (err as Loose).code === 'all-unregistered'
        ? 'provider-not-registered'
        : (err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 0.13.0：助手输入的瘦身窗口——只给「未关闭项 + 自上次检查以来变化过的项」。
   * 与 renderChecklist 的差别：done 项只在刚变化时出现一次，之后不再重复占字节。
   * 顺序沿用板的 order，保证同一状态两次渲染字节稳定（缓存/回归断言都靠这个）。
   */
  function renderAssistantWindow(state: Loose, sinceAt: number, maxItems: number): string[] {
    const limit = Math.max(1, Number(maxItems) || 12)
    const items = state.items.slice().sort((a: Loose, b: Loose) => a.order - b.order)
    const changed: Loose[] = []
    const open: Loose[] = []
    // sinceAt=0 表示「本会话还没问过」：此时没有「本轮变化」可言，只喂未关闭项，
    // 否则 updatedAt>0 恒真，整板 done 项又会被塞回来（瘦身形同虚设）。
    const hasWindow = Number(sinceAt || 0) > 0
    for (const item of items) {
      const touched = hasWindow && Number(item.updatedAt) > Number(sinceAt)
      if (item.status !== 'done') open.push(item)
      else if (touched) changed.push(item)
    }
    const picked = changed.concat(open)
    if (picked.length === 0) return ['（板无未关闭项，本窗口也无变化）']
    const marks: Record<string, string> = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const rows = picked.slice(0, limit).map((item: Loose) => {
      const bits = [`${marks[item.status] || '[ ]'} ${item.title}（${item.percent}%）`]
      if (item.status === 'doing' && item.current) bits.push(`当前：${item.current}`)
      if (item.status === 'doing' && item.next) bits.push(`下一步：${item.next}`)
      if (item.status === 'blocked') bits.push(`阻塞：${item.note || '等待中'}`)
      return '- ' + bits.join(' · ')
    })
    if (picked.length > limit) rows.push(`- …另有 ${picked.length - limit} 项未列出`)
    return rows
  }

  function renderChecklist(state: Loose, maxItems: number, windowed = false): string[] {
    const items = state.items.slice().sort((a: Loose, b: Loose) => a.order - b.order)
    const marks: Record<string, string> = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const row = (item: Loose) => {
      const bits = [`${marks[item.status] || '[ ]'} ${item.title}（${item.percent}%）`]
      if (item.status === 'doing' && item.current) {
        // 观察者自补的 current 标注待确认：模型不能把事实刷新闻当状态已同步
        const mark = item.current.startsWith('自动同步：') ? '（观察者补，待确认）' : ''
        bits.push(`当前：${item.current}${mark}`)
      }
      if (item.status === 'doing' && item.next) bits.push(`下一步：${item.next}`)
      if (item.status === 'blocked') bits.push(`阻塞：${item.note || '等待中'}`)
      return '- ' + bits.join(' · ')
    }
    if (!windowed) {
      // full 模式（0.13.x）：以 doing 为 0 开窗 [-5, +∞)——doing 前只留最近 5 项做
      // 上下文，更早的完成项遮蔽；doing 及其后（剩余计划）**全部**列出，不再按
      // maxItems 截断、也不再另起「另有 N 项」。隐藏项仍用行内 … 标注（不占行数）。
      const FULL_LOOKBACK = 5
      let focus = items.findIndex((it: Loose) => it.status === 'doing')
      if (focus < 0) focus = items.findIndex((it: Loose) => it.status !== 'done')
      if (focus < 0) focus = 0
      const start = Math.max(0, focus - FULL_LOOKBACK)
      const lines = items.slice(start).map(row)
      if (start > 0) lines[0] = `- …${lines[0].slice(2)}`
      return lines
    }
    // 0.11.1 lean 窗口：以 doing 为中心上下各留 3 行、总行数 ≤7；隐藏项用行内省略号
    // 标注而不另起一行（不占行数），避免长板把每步注入的观察块撑大。
    const WINDOW = 7
    const PAD = 3
    const limit = Math.max(1, Math.min(Number(maxItems) || WINDOW, WINDOW))
    if (items.length <= limit) return items.map(row)
    let focus = items.findIndex((it: Loose) => it.status === 'doing')
    if (focus < 0) focus = items.findIndex((it: Loose) => it.status !== 'done')
    if (focus < 0) focus = 0
    const start = Math.max(0, Math.min(focus - PAD, items.length - limit))
    const end = Math.min(items.length, start + limit)
    const lines = items.slice(start, end).map(row)
    if (start > 0) lines[0] = `- …${lines[0].slice(2)}`
    if (end < items.length) lines[lines.length - 1] += ' …'
    return lines
  }

  return {
    observers, obsOf, noteBoardWrite, briefArgs, toolLabel, maybeSuggestGoal, recordTool,
    recordToolResult, downloadView, shortPath, recordOutput, boardHasWork, modelIsLate,
    maybeAutoSync, assistantReady, assistantRegistration, obsErrorOfLive, parseProposal,
    applyAssistantSlotChanges, applyAssistantRoundDraft, maybeAskAssistant,
    renderAssistantWindow, renderChecklist,
  }
}
