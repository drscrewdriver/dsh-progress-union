// 0.23.0~0.25.0 迁移期：本文件由历史手写 index.js 整体搬入 src/，逐刀把宿主半边
// 按域拆进 src/host/；0.26.0 完成类型收口（整文件类型豁免已删除，本文件与 host/ 下
// 的模块一样受 strict 检查）。新拆出的模块必须自带真类型。
/**
 * dsh-progress-union — host half.
 *
 * 结合原型：
 *  - 槽位真相源 fork 自 l3j3y3/dsh-progress-board (MIT)：per-session 扁平任务板、
 *    revision 补丁 API、`progress_update` 增量工具、policy/user-edits/kickoff 三块
 *    每请求重建的投影注入。
 *  - 时间/ETA 引擎 fork 自 uuhihj/task-progress-bar dsh-progress-widget (MIT)：
 *    事件驱动 (turn/step/todo/subagent) 的步数与耗时统计、ETA 先验 + 本机学习、
 *    `$DSH_HOME/dsh-progress-stats.json` 样本沿用不迁移。
 *  - 新增 progressAnchor 只读锚点平面：board(语义) / time(时间) / userEdits(未确认
 *    用户改动) 三层，service + HTTP 双平面同一 builder，供压缩插件在压缩前取用。
 *    契约见 README「给压缩插件的锚点契约」。
 *
 * 单协议收敛：board 启用的会话不再注入鲸程的文件上报协议（progress_update 是唯一
 * 写通道）；0.9.2 起 protocolHint 默认关——未管理的会话一律不注入，文件上报层与
 * /dsh-progress/status 仅在显式开启后保留鲸程原行为。注入面防抖：宿主（≥0.2）把每次
 * runtime-context 文本变化落一条快照消息进历史，观察块已改为档位化 + refreshMs 窗口
 * 复用，详见 observerContext 注释与 README「观察者」节。
 */

import z from '@deepseek-ai/schemastery'
import { ANCHOR_VERSION } from './anchor.js'
import { guardRemovals } from './intent.js'
import { staleItems } from './stale.js'
import { planTitleOf } from './plan-title.js'
import {
  readArchiveVersion,
  verifyChecksum
} from './archive.js'
import {
  isObject,
  finiteNumber
} from './host/util.js'
import {
  unwrapAct,
  classifyDownload,
  parseProgress,
  isDownloadItem,
  glossCommand,
  describeToolStep,
  resultDigest
} from './host/tool-gloss.js'
import {
  parseChecklistMarkdown,
  buildPlanDrift,
  parseSpecOutline,
  sessionCwd,
  planDirCandidates,
  boardTokens,
  planDirScore,
  pickPlanDir
} from './host/plan-parse.js'
import {
  MAX_CHANGES,
  appendTidyBatch,
  mergeArchiveIntoState,
  summarize,
  compactValue,
  boardFail,
  boardFailureOf
} from './host/board.js'
import {
  todoMirrorOf,
  todoItemsToBoardChanges
} from './host/todo.js'
import { createPlanDomain, planSlugFromText } from './host/plan.js'
import { createObserver } from './host/observer.js'
import { createGoalDomain } from './host/goal.js'
import { registerProgressCommand, registerProgressGoalCommand } from './host/commands.js'
import { registerHostRoutes } from './host/routes.js'
import { buildConfig } from './host/config.js'
import { DEFAULT_CONFIG } from './host/config.js'
import { createKickoff } from './host/kickoff.js'
import { createOps } from './host/ops.js'
import { createInjectFace } from './host/inject-face.js'
import { createTimeEngine } from './host/time-engine.js'
import { createArchiveWiring } from './host/archive-wiring.js'
import { createAnchorView } from './host/anchor-view.js'
import { createBoardFlow } from './host/board-flow.js'
import { registerBindings } from './host/bindings.js'
import { createSupervisor } from './supervisor.js'
import {
  UNIT_NAME,
  normalizeStatus,
  readCapped
} from './host/runtime-pure.js'
import {
  OPS_MAX_CHAIN,
  PROGRESS_POLICY,
  ASSISTANT_SYSTEM,
  TODO_RECONCILE_SYSTEM,
  validateBoard,
  validateProposal,
  withOpsFeedback,
  directChatRequest,
  assistantTimeoutPlan,
  assistantTimeoutError,
  isLocalRouteName,
  buildOpsChain,
  buildAssistantChain
} from './host/ops-llm.js'

// 设置页可见性：0.1.7+ 宿主把 composition entry 当设置节，直接按导出的 Config
// **逐叶子**的 .volatile() 标记生成「设置 → 插件」里的表单，并把 volatile 字段以
// live ref（带 .get()）注入 apply。整对象套一层 .volatile() 不生成字段表单（面板
// 只会空空如也），所以必须每个叶子单独标——与 dsh-llm-openai-completions 同式。
export const Config = z.object({
  // 0.9.2：默认关。未管理的会话不应被注入文件上报协议（历史注入实测每回合 ~1.5KB 落盘累积）；
  // 需要鲸程兼容行为的用户在设置/patch 里显式打开。
  protocolHint: z.boolean().default(false).volatile(),
  // /progress-goal 重启自愈：宿主重启/崩溃后，armed 目标在会话重新挂载时补一次续轮点火。
  // 设 false 则恢复成「必须有人发消息产生回合收尾边沿」才动（旧行为，目标会静默停摆）。
  goalResumeOnLoad: z.boolean().default(true).volatile(),
  assistant: z.object({
    mode: z.union(['', 'registered', 'direct']).default('').volatile(),
    provider: z.string().default('').volatile(),
    model: z.string().default('').volatile(),
    baseUrl: z.string().default('').volatile(),
    apiKey: z.string().role('secret').default('').volatile(),
    authority: z.union(['slots', 'rounds', 'both']).default('both').volatile(),
    minIntervalMs: z.number().step(1000).min(0).default(90000).volatile(),
    // 0.13.0：单条路由的超时预算（原来只在代码里写死 20000，UI 改不了）。
    // 默认 0 = 按 provider 分档自动取值（本地路由 90000 / 远端 30000），
    // 显式配置永远优先；下限 2000 由 callAssistant 兜底。
    timeoutMs: z.number().step(1000).min(0).default(0).volatile(),
    autoApply: z.boolean().default(true).volatile(),
    // 0.18.0 R4：自动改板默认禁删。模型自己推出「这条没用了」就删是误删的主要来源，
    // 要删必须显式打开（默认 false）；关着时 remove 一律经 guardRemovals 丢弃并回报。
    allowRemove: z.boolean().default(false).volatile(),
    // 0.12.0：registered 模式的有序回退链（与 ops.fallbacks 同构、同合法性依据）。
    // 主路由传输失败才切下一条，每条各享全额 assistant.timeoutMs；顺序即用户意图，
    // 不做本地优先重排。必须是**叶级** volatile：assistant 节本身未标 volatile，
    // 宿主才接受这个数组叶子（ops.fallbacks 是既有先例）。
    fallbacks: z.array(z.object({
      provider: z.string().default(''),
      model: z.string().default(''),
    })).default([]).volatile(),
  }).default({}),
  // 0.13.0：停滞判定阈值（原硬编码常量）。与观察节流（refreshMs/autoSyncThrottleMs/
  // maxIdleMs）严格区分——后者只决定「多久重发一次文本/多久催办」，不判定停滞。
  //   staleMs     = 板整体多久没更新 → kickoff 再推一次（原 STALE_MS）
  //   idleEndMs   = turn 打开但多久无活动 → 兜底结束（原 IDLE_END_MS）
  //   fileStaleMs = 上报/板数据多久未更新 → 显示为陈旧（原 FILE_STALE_MS）
  staleMs: z.number().step(1000).min(1000).default(600000).volatile(),
  idleEndMs: z.number().step(1000).min(1000).default(600000).volatile(),
  fileStaleMs: z.number().step(1000).min(1000).default(120000).volatile(),
  observer: z.object({
    enabled: z.boolean().default(true).volatile(),
    // 0.11.0：观察块详略。lean（默认）= 清单 + 权威 todo + 块内滞后催办（无 synced），
    // 结构指纹（id:status）变化立即重渲染，文本型 rev 变化走 emitSalience/天花板；
    // 砍掉最近输出/动作/失败/改动/助手草案/自动同步 current 等噪音（≥0.2 宿主的
    // runtime-context 快照增长主要来自它们）。full = 保留 0.10.x 的完整观察块（行为不变）。
    detail: z.union(['lean', 'full']).default('lean').volatile(),
    maxIdleSteps: z.number().step(1).min(1).default(6).volatile(),
    maxIdleMs: z.number().step(1000).min(1000).default(180000).volatile(),
    autoSyncCurrent: z.boolean().default(true).volatile(),
    // 0.14.0 心跳双触发：自补检查的「最慢」与「最快」两条边界。
    //   heartbeatMaxMs = 板静默多久必查（时间上限，默认 100s；旧行为由 maxIdleMs=180s 兜出来，实测 171–239s）
    //   heartbeatSteps = 距上次写板多少步必查（步数下限，默认 3）
    // 两者任一命中即检查一次；真正的写板仍受下面 autoSyncThrottleMs 限速（防快步骤连发刷屏）。
    heartbeatMaxMs: z.number().step(1000).min(10000).default(100000).volatile(),
    heartbeatSteps: z.number().step(1).min(1).default(3).volatile(),
    // 0.10.0：60s→170s，≥ refreshMs 防自补 rev bump 击穿显著性门；0.14.0 起心跳由
    // heartbeatMaxMs/heartbeatSteps 决定，这里只留「两次自补的最小间隔」防抖，降到 20s。
    autoSyncThrottleMs: z.number().step(1000).min(0).default(20000).volatile(),
    maxItems: z.number().step(1).min(1).default(12).volatile(),
    // 观察块防抖窗口：≥0.2 宿主把 runtime-context 每次文本变化落一条快照消息进历史。
    // lean 下按结构指纹（id:status）门控，窗口内复用上次文本；文本型 rev 变化走显著性/天花板。
    refreshMs: z.number().step(1000).min(5000).default(100000).volatile(),
    // 0.10.0 显著性门：lean 文本型 rev 变化/同 rev 超窗后仅当 salienceOf ≥ 此值或达 refreshMs×3 天花板才发新快照；0=关闭门（退回超窗即重渲染）；full 行为不变。
    emitSalience: z.number().step(0.05).min(0).max(1).default(0.8).volatile(),
    // 0.13.0：大幅不符的升级阈值。buildPlanDrift 的 missing 或 doneMismatch 达到这个
    // 数量即视为「观察到的现实与计划表大幅对不上」→ 观察块切 full 完整清单，并在
    // 助手输入里注入 PLAN-DRIFT 结构化事实，要求它产出真实 board.changes 改板。
    // 0 = 关闭升级（退回 0.12.x：只喂增量、不改板）。
    escalateMismatchCount: z.number().step(1).min(0).default(3).volatile(),
  }).default({}),
  todoSync: z.union(['off', 'mirror', 'reconcile']).default('reconcile').volatile(),
  todo: z.object({
    maxReconcileIntervalMs: z.number().step(1000).min(0).default(60000).volatile(),
    mirrorThrottleMs: z.number().step(1).min(0).default(200).volatile(),
  // 0.13.0-rc.4 R1：镜像条数硬上限；0 = 跟随 MIRROR_MAX_ITEMS（= MAX_CHANGES = 50）。
  maxMirrorItems: z.number().step(1).min(0).default(0).volatile(),
  }).default({}),
  // v0.5.0：plan 文档（.agents/plans/<slug>/{spec,tasks,checklist}.md）喂给任务管理 LLM。
  //   off  = 完全不读盘
  //   read = 读 + 解析 + 喂助手 + 板从 tasks.md 细化（默认；只读，不动用户文件）
  //   sync = read + 板项完成时回勾 tasks.md 的 `- [ ]` → `- [x]`（会写用户文件）
  planSync: z.union(['off', 'read', 'sync']).default('read').volatile(),
  plan: z.object({
    maxFiles: z.number().step(1).min(1).default(3).volatile(),
    maxBytes: z.number().step(1024).min(4096).default(48 * 1024).volatile(),
    maxTasks: z.number().step(1).min(1).default(40).volatile(),
    rescanMs: z.number().step(1000).min(1000).default(5000).volatile(),
    echoBack: z.boolean().default(true).volatile(),
    // 0.12.0 R1：命中唯一计划时自动写 state.planSlug（一次绑定，后续回合稳定）。
    // 关掉即退回「每回合按标题重打一次分」的旧行为。
    autoBind: z.boolean().default(true).volatile(),
    // 0.12.0 R5：板与 tasks.md 的投影模式。
    //   off     = 不做漂移投影（kickoff 不提示）
    //   suggest = 只给提示，由模型照 tasks.md 建板（默认）
    //   auto    = 命中且板空时插件直接按未勾 task 建板
    boardProject: z.union(['off', 'suggest', 'auto']).default('suggest').volatile(),
    // 0.12.0 R5：完成校验的 task 门（仅 planSlug 非空时生效）。
    taskGate: z.boolean().default(true).volatile(),
    // 0.19.0 R7：绑定计划时把会话标题改成计划名（spec.md 的 H1，缺失回落 slug）。
    // false = 逐字退回旧行为（不留标题痕迹）。与 taskGate 同待遇：不进设置卡 UI。
    titleAdopt: z.boolean().default(true).volatile(),
  }).default({}),
  // 0.12.0 R3/R4：超长回合的 goal 建议与段预算。
  //   goalAuto=off 时零注入（逐字退回 0.11.x）；suggest 只建议；arm 直接开插件目标。
  goalAuto: z.union(['off', 'suggest', 'arm']).default('suggest').volatile(),
  // Total goal round budget cap (1..100, default 25). One goal at a time; switching goals
  // recalculates the budget from this value. Lowering clamps the current goal immediately;
  // raising only affects new goals and later /progress-goal budget <n>.
  goalMaxRounds: z.number().step(1).min(1).max(100).default(25).volatile(),
  // 0.18.3 R17：用户插话的语义。yield = 只让出当前轮、目标继续（默认）；
  // block = 显式停下等用户点继续。事件路径永不写 paused；旧值 'pause' 运行期按 'block' 处理。
  goalPreempt: z.union(['yield', 'block']).default('yield').volatile(),
  // 0.18.3 R19：G-INV 兜底周期（补点火 + 不变式巡检）。0 = 关闭（不建议：裸 return 会重回静默半死）。
  goalWatchdogMs: z.number().step(1000).min(0).default(60000).volatile(),
  // 单位是 **step**（模型步），不是工具调用数：PTC 一步可能派发几十条工具，
  // 按调用数计会把「120 次调用」压成「约 40 步」，且同一阈值在 PTC/非 PTC 会话里
  // 代表的工作量完全不同。步数是两种模式共有的时间轴（非 PTC 一步≈一两次调用）。
  goalAutoSteps: z.number().step(1).min(1).default(40).volatile(),
  goalAutoMinItems: z.number().step(1).min(1).default(3).volatile(),
  // goal 轮内单回合操作预算：达到后要求停止开新方向并 wrapUp（0=关闭）。单位同为 step。
  segmentSteps: z.number().step(1).min(0).default(30).volatile(),
  // goal 轮内检查点：本回合步数达到该值、且本轮出现完成信号（板项 done 增加，
  // 或 tasks.md 勾选增加 / 整个 phase 完成）时，注入一小块提示先收段总结；0=关闭。
  // 与 segmentSteps 互补：segmentSteps 是开轮时写死的静态预算说明，这里是真到点的提醒。
  // 单位是 **step**（一次模型步），不是工具调用数：实测长回合 ops/step ≈ 3.1，
  // 按调用数计 30 会在第 10 步就催，等于把「30 步」压成了「10 步」。
  goalCheckpointSteps: z.number().step(1).min(0).default(30).volatile(),
  // 检查点是「建议」还是「要求」。suggest（默认）= 提示可以收段，模型可自行判断
  // 继续；require = 措辞改为「先收段再开新方向」；off 等价于 goalCheckpointSteps=0。
  // 收段从来不是强制的：宿主有 agent/turn-stopping + agent.steer 阻断缝，本插件故意不用；
  // 预算提示三级阶梯只是把收口的选择权交回模型。
  goalCheckpointMode: z.union(['off', 'suggest', 'require']).default('suggest').volatile(),
  // 历史有用度门：本回合的工作集与轮次起点相比没换过（同一批未完成项、无新增、
  // 无完成）时，说明这 30 步一直在啃同一块料——此时收段会把仍在用的历史原文挤掉，
  // 所以只按 2× 阈值兜底轻提示，不在 1× 阈值就催。
  goalCheckpointHistoryGate: z.boolean().default(true).volatile(),
  // 收段时是否顺带调宿主 compaction（CCI 挂载时由其装配 digest）。
  // 0.13.0-rc.4：auto = 仅 goal active 且 wrapUp:true 时触发 compactNow（默认）。
  wrapUpCompact: z.union(['off', 'auto', 'on']).default('auto').volatile(),
  // 0.12.1：辅助 LLM / ops 路由链失败诊断日志。失败时必须留下可分析的详细记录
  // （路由、耗时、abort、原始响应、请求摘要），否则只剩一句「调用失败」无从排障。
  // 关掉即不落盘（隐私敏感环境可关；日志里不含 apiKey）。
  diagLog: z.union(['on', 'off']).default('on').volatile(),
  // v0.6.0：会话归档（每回合落一版 + handoff + 重启注入一次）。
  archiveEnabled: z.boolean().default(true).volatile(),
  archiveKeepVersions: z.number().step(1).min(2).default(10).volatile(),
  archiveKeepDays: z.number().step(1).min(0).default(7).volatile(),
  archiveHandoffTurns: z.number().step(1).min(0).default(3).volatile(),
  archiveInjectOnResume: z.boolean().default(true).volatile(),
  archiveMaxBytes: z.number().step(1024).min(4096).default(32 * 1024).volatile(),
  // v0.7.0 R1/R2：下载感知与子进度条（逐叶子 volatile，设置页改完即生效）。
  download: z.object({
    enabled: z.boolean().default(true).volatile(),
    ttlMs: z.number().step(1000).min(1000).default(480000).volatile(),
    showSubBar: z.boolean().default(true).volatile(),
    markBackground: z.boolean().default(true).volatile(),
  }).default({}),
  // v0.7.0 R5：工序可解释（规则推导 + 可选软引导；关闭即逐字退回旧文案）。
  toolGloss: z.object({
    enabled: z.boolean().default(true).volatile(),
    softNarrate: z.boolean().default(true).volatile(),
    maxLen: z.number().step(1).min(10).default(46).volatile(),
  }).default({}),
  // v0.7.0 R4：任务板重大（结构性）变更提醒落输入队列。
  notifyMajorChanges: z.boolean().default(true).volatile(),
  // v0.7.0 R3：侧边栏 LLM 任务操作面（整块开关）。
  // v0.8.0：介入范围限定——只有链上（主路由 + ops.fallbacks）显式写出的
  // provider/model 才能动板。链为空即 403，不再悄悄沿用宿主主模型烧高价 token。
  ops: z.object({
    enabled: z.boolean().default(true).volatile(),
    // 主路由（钉定才准介入）：两者都必填才算配好；走宿主已注册渠道（registered）。
    routeProvider: z.string().default('').volatile(),
    routeModel: z.string().default('').volatile(),
    // 本地优先：只把按名字判定的本地候选排到链首，不参与裁决、不删条目。
    preferLocal: z.boolean().default(true).volatile(),
    // 0.18.0 R3（Phase 5）：后台自动整理。auto=false 时只把建议存进 pendingTidy 供面板一键应用；
    // everyMs 是扫描节流（0 表示每次观察者渲染都算一遍，测试用）。
    tidy: z.object({
      auto: z.boolean().default(false).volatile(),
      everyMs: z.number().default(120000).volatile(),
    }).default({}),
    // 0.18.0 R4：ops 提示词里板面的字符预算（第二层额度；第一层相关命中最多 OPS_BOARD_RELEVANT 项）。
    boardCharBudget: z.number().step(100).min(1200).default(8000).volatile(),
    // 0.18.0 R5（Phase 7）：思考强度（'' / off 表示不带推理字段）。软校验见 opsEffortOf：
    // 非法值回落宿主默认并 warn，绝不因为一个错字就封掉动板。
    thinkingEffort: z.string().default('').volatile(),
    // 有序降级链（每条各享全额 timeoutMs；与主路由同 provider+model 的条目剔除）。
    // v0.8.1：改叶级 volatile，让设置面的路由链编辑器能直接增删排序并即时落盘。
    // 宿主成文规则（vendor/schemastery/src/index.ts:481-496）：数组可以作为 volatile
    // 值（递归冻结的纯数据快照），前提是它在固定对象路径上且外面没有包着别的
    // volatile——本键位于 ops.fallbacks，ops 节本身未标 volatile，因此合法。
    fallbacks: z.array(z.object({
      provider: z.string().default(''),
      model: z.string().default(''),
    })).default([]).volatile(),
  }).default({}),
  // 0.26.56: 只读硬监工事实面。holdOnBackground 默认 false，保持旧 turn/end 行为。
  supervisor: z.object({
    enabled: z.boolean().default(true).volatile(),
    holdOnBackground: z.boolean().default(false).volatile(),
    quietGraceMs: z.number().step(1000).min(1000).default(30000).volatile(),
    stallMs: z.number().step(1000).min(5000).default(300000).volatile(),
    idleStallMs: z.number().step(1000).min(5000).default(120000).volatile(),
    bgWatchMaxMs: z.number().step(1000).min(10000).default(900000).volatile(),
    sectionMaxChars: z.number().step(50).min(200).default(800).volatile(),
  }).default({}),
})

// —— 路由与存储标识（0.26.0：前缀常量与请求体上限随路由块搬进 src/host/routes.ts）——

export const name = 'dsh-progress-union'
export const inject = ['tools', 'systemPrompt', 'webServer', 'agents', 'commands', 'llm', 'settings']

export { mergeArchiveIntoState, todoItemsToBoardChanges }
export { directChatRequest, appendTidyBatch, parseChecklistMarkdown, parseSpecOutline, buildPlanDrift, normalizeStatus, planDirCandidates, pickPlanDir, boardTokens, planDirScore, classifyDownload, parseProgress, unwrapAct, isDownloadItem, describeToolStep, glossCommand, resultDigest, validateBoard, validateProposal, withOpsFeedback, isLocalRouteName, buildOpsChain, buildAssistantChain, planSlugFromText, assistantTimeoutPlan, DEFAULT_CONFIG }
export { dlBucketOf, obsFacts, salienceOf } from './host/runtime-pure.js'




export async function apply(ctx: any, config: any) {
  // 0.26.0：配置解包（DEFAULT_CONFIG / volatile getter / 嵌套节合并）搬进 src/host/config.ts。
  const settings = ctx.get('settings')
  const { cfg, now, liveAssistant, opsTidyNow } = buildConfig(config, settings)
  const supervisor = createSupervisor(cfg.supervisor)
  // —— 状态容器 ——
  const states = new Map() // sessionId -> board state（槽位真相源）
  const lastKickoffAt = new Map()
  const taskMap = new Map() // sessionId -> 时间引擎派生态
  const userTextMap = new Map()
  // 0.12.0 R1：最近一条用户原话（不随 turn/start 清空）——计划打分要拿它当信号。
  const lastPromptBySession = new Map()
  // 0.26.0：归档面的内存容器提前到这里声明——A 段（board-flow）与 C1b/C2 段都要注入同一批 Map 实例。
  const archiveTimers = new Map()
  // 0.18.0 R3（Phase 5）：下一次归档要带的原因/批次号（整理批次 → reason:tidy + batchId）。
  // 放 map 不放 state：这是排障提示，不是板状态，不该被 persist 进会话记录。
  const pendingArchiveHint = new Map() // sessionId -> revision 去抖 timer
  const archiveMemoMap = new Map() // sessionId -> { turn, lastSeq, filesTouched, turnSummaries }
  const archiveEventsMap = new Map() // sessionId -> 最近事件环（handoff 原料）
  const resumeInjected = new Set<string>() // 本进程已注入过归档的会话（一次性）
  const archiveHeadCache = new Map() // sessionId -> 归档头视图 | null（锚点面内存头）
  const ARCHIVE_EVENT_RING = 240
  /** session/agent id 归一（0.26.0：从 C 段提到 prelude，供 installAgentHook 等同步使用）。 */
  function sessionOfAgent(agent: any) {
    return String(agent.session?.id ?? agent.id ?? 'default')
  }

  const live = { status: 'idle', steps: 0, startAt: 0, lastActivityAt: 0 }
  const disposers: Array<() => void> = []

  const storage = ctx.get('storage')
  const webServer = ctx.get('webServer')
  const systemPrompt = ctx.get('systemPrompt')
  const tools = ctx.get('tools')
  const agents = ctx.get('agents')
  const commands = ctx.get('commands')
  const llm = ctx.get('llm')
  if (!systemPrompt || !tools) throw new Error('dsh-progress-union 需要 systemPrompt 与 tools 服务')



  // ==========================================================================
  // A. board 核心（0.26.0：整段搬进 src/host/board-flow.ts；存储三件套随段私有）
  // ==========================================================================
  const boardFlow = await createBoardFlow({
    cfg, now, storage, states, pendingArchiveHint,
    archiveHeadCache,
    archiveMemoOf: (sessionId) => archiveMemoOf(sessionId),
    loadLatestArchive: (sessionId) => loadLatestArchive(sessionId),
    maybeEchoBack: (sessionId) => maybeEchoBack(sessionId),
    maybeNotifyMajorChange: (sessionId, records, revision) => maybeNotifyMajorChange(sessionId, records, revision),
    notifyAnchor: (sessionId, revision) => notifyAnchor(sessionId, revision),
    scheduleArchive: (sessionId) => scheduleArchive(sessionId),
    enforceGoalComplete: (state) => enforceGoalComplete(state),
    liveAssistant: () => liveAssistant(),
    assistantReady: () => assistantReady(),
    obsErrorOfLive: () => obsErrorOfLive(),
    assistantRegistration: (a) => assistantRegistration(a),
    obsOf: (sid) => obsOf(sid),
    observersOf: () => observers,
    toolLabel: (x) => toolLabel(x),
    noteBoardWrite: (sid, origin, at) => noteBoardWrite(sid, origin, at),
    renderChecklist: (state, maxItems, windowed) => renderChecklist(state, maxItems, windowed),
    downloadView: (state, at) => downloadView(state, at),
    goalView: (sessionId) => goalView(sessionId),
    opsTidyNow: () => opsTidyNow(),
    parseProposal: (raw) => parseProposal(raw),
    applyAssistantSlotChanges: (state, sid, proposal, a) => applyAssistantSlotChanges(state, sid, proposal, a),
    writeDiag: (channel, payload) => writeDiag(channel, payload),
    diagClip: (value, max) => diagClip(value, max),
    diagError: (error) => diagError(error),
    diagRoute: (a) => diagRoute(a),
    directChatRequest: (input) => directChatRequest(input),
    assistantTimeoutPlan: (a) => assistantTimeoutPlan(a),
    assistantTimeoutError: (timeoutMs) => assistantTimeoutError(timeoutMs),
    buildAssistantChain: (a) => buildAssistantChain(a),
    llm, UNIT_NAME, TODO_RECONCILE_SYSTEM, normalizeStatus,
  })
  const {
    agentOfSession, reconcileCallsThisTurn, restoredNudged, isEnabled, setEnabled,
    ensureState, persist, publicSnapshot, maybeReconcileTodo, callAssistantDetailed,
    callAssistantChain, applyChanges, undoBatch, isPersistent, closeStorage,
  } = boardFlow
  // ==========================================================================
  // A2. /progress-goal 迷你目标域（预算 / 检查 / 重试 三件套）
  //     自建、不走官方 goals 域：避免 /goal 的 pre-step 身份校验被本插件注入污染。
  //     0.26.0：整段（状态机 / 续轮驱动器 / 重试与阻断出口 / G-INV watchdog）搬进
  //     src/host/goal.ts；宿主闭包量逐个注入，解构出同名绑定，原调用点一字不改。
  // ==========================================================================
  const {
    goalView, enforceGoalComplete, saveGoal, createGoal, editGoal, setGoalBudget,
    pauseGoal, resumeGoal, clearGoal, applyGoalReport, performWrapUp, renderGoalViewText,
    isGoalRoundMessage, sameGoalSource, retryGoalDrive, blockGoal, requestGoalDrive,
    kickGoalDrive, controlGoal, liveAgentOf, driveStateFor, driveStatePeekOf, goalPreemptMode,
    scheduleGoalWatchdog, disposeGoalTimers,
  } = createGoalDomain({
    cfg,
    ctx,
    states,
    agents,
    agentOfSession,
    // 下列外部量的**绑定**在 apply 后段才就绪（plan 域 / 观察者域 / 归档 / persist）；
    // 一律包一层箭头，把解析推迟到真实调用时刻，构造期不读。
    ensureState: (sessionId) => ensureState(sessionId),
    persist: (sessionId) => persist(sessionId),
    now: () => now(),
    obsOf: (sid) => obsOf(sid),
    captureArchive: (sessionId, reason, extra) => captureArchive(sessionId, reason, extra),
    scanPlan: (sessionId) => scanPlan(sessionId),
    maybeAdoptPlanTitle: (sessionId, slug, why) => maybeAdoptPlanTitle(sessionId, slug, why),
    planCheckedStats: (sid) => planCheckedStats(sid),
    workSetOf: (items) => workSetOf(items),
    sessionOfAgent: (agent) => sessionOfAgent(agent),
    // 助手轮次草案存在观察者条目上（辅助 LLM 写、这里只读）——同样延迟解析。
    roundDraftOf: (sid) => {
      const o = observers.get(sid)
      return o && typeof o.roundDraft === 'string' && o.roundDraft ? o.roundDraft.slice(0, 400) : ''
    },
    defaultGoalWatchdogMs: DEFAULT_CONFIG.goalWatchdogMs,
  })


  // ==========================================================================
  // B. 注入面（0.26.0：B + B2b 整段搬进 src/host/kickoff.ts）
  // ==========================================================================
  const kickoffDomain = createKickoff({
    cfg, states, now,
    ensureState: (sessionId) => ensureState(sessionId),
    isEnabled: (sessionId) => isEnabled(sessionId),
    obsOf: (sid) => obsOf(sid),
    renderChecklist: (state, maxItems, windowed) => renderChecklist(state, maxItems, windowed),
    scanPlan: (sessionId) => scanPlan(sessionId),
    planHintOf: (sessionId) => planHintOf(sessionId),
    planDriftOf: (sessionId) => planDriftOf(sessionId),
    applyChanges: (input) => applyChanges(input),
    liveAgentOf: (sessionId) => liveAgentOf(sessionId),
    ctx,
    lastKickoffAt,
    restoredNudged,
  })
  const { pendingContext, kickoffContext, maybeNotifyMajorChange } = kickoffDomain

  // ==========================================================================
  // B2c. 侧边栏 ops 域（0.26.0：整段搬进 src/host/ops.ts）
  // ==========================================================================
  const opsDomain = createOps({
    cfg, now, llm,
    liveAssistant: () => liveAssistant(),
    ensureState: (sessionId) => ensureState(sessionId),
    applyChanges: (input) => applyChanges(input),
    callAssistantDetailed: (input) => callAssistantDetailed(input),
    parseProposal: (raw) => parseProposal(raw),
    scanPlan: (sessionId) => scanPlan(sessionId),
    opsPlanBrief: (sessionId, question) => opsPlanBrief(sessionId, question),
    writeDiag: (channel, payload) => writeDiag(channel, payload),
    diagClip: (value, max) => diagClip(value, max),
    normalizeStatus: (raw) => normalizeStatus(raw),
  })
  const { opsProviders, opsCatalog, catalogProviders, catalogModels, runOps } = opsDomain

  // ==========================================================================
  // 0.25.0：plan 域（B3 计划文档 / 绑定命名 / 漂移投影）搬进 src/host/plan.ts。
  //   原来这些是 apply 闭包，直接读 cfg / states / persist / ctx / 诊断；现在逐个注入。
  //   解构出同名绑定，原调用点一字不改。
  // ==========================================================================
  const planDomain = createPlanDomain({
    cfg,
    states,
    now,
    persist: (sessionId) => persist(sessionId),
    agentOfSession,
    lastPromptBySession,
    ctx,
    liveAgentOf: (sessionId) => liveAgentOf(sessionId),
    // writeDiag 在本文件后段（C1b 诊断段）才由 createDiagLogger 解构出来；
    // 这里包一层箭头，把绑定解析推迟到真实写入时刻（apply 结束时早已就绪）。
    writeDiag: (channel, payload) => writeDiag(channel, payload),
    readCapped,
    planTitleOf: (dir, slug) => planTitleOf(dir, slug),
  })
  const { planHintOf, scanPlan, planDriftOf, planBrief, planLine, opsPlanBrief, maybeAdoptPlanTitle, invalidatePlan, noteCwd } = planDomain

  // ==========================================================================
  // 0.25.0：观察者域（B2 观察块 / 下载子进度 / 辅助 LLM 排程）搬进 src/host/observer.ts。
  //   排在这里而不是原位置，是因为助手输入要吃 plan 域的 planBrief / planDriftOf；
  //   本文件里对它们的引用全在函数体内，运行时晚于本次解构，顺序安全。
  // ==========================================================================
  const {
    observers, obsOf, noteBoardWrite, briefArgs, toolLabel, maybeSuggestGoal, recordTool, recordToolResult,
    downloadView, shortPath, recordOutput, boardHasWork, modelIsLate, maybeAutoSync,
    assistantReady, assistantRegistration, obsErrorOfLive, parseProposal, applyAssistantSlotChanges,
    maybeAskAssistant, renderChecklist,
  } = createObserver({
    cfg,
    states,
    now,
    applyChanges: (input: any) => applyChanges(input),
    liveAssistant: () => liveAssistant(),
    llm,
    catalogProviders: () => catalogProviders(),
    catalogModels: (providerId) => catalogModels(providerId),
    callAssistantChain: (input: any) => callAssistantChain(input),
    assistantSystem: ASSISTANT_SYSTEM,
    createGoal: (sessionId, objective) => createGoal(sessionId, objective),
    agentOfSession,
    ctx,
    planBrief: (sid) => planBrief(sid),
    planDriftOf: (sid) => planDriftOf(sid),
    guardRemovals: (input) => guardRemovals(input),
  })

  // ==========================================================================
  // B4. 注入面与回勾（0.26.0：整段搬进 src/host/inject-face.ts）
  // ==========================================================================
  const injectFace = createInjectFace({
    cfg, states, taskMap, now, agentOfSession,
    applyChanges: (input) => applyChanges(input),
    boardHasWork: (sid) => boardHasWork(sid),
    downloadView: (state, at) => downloadView(state, at),
    driveStateFor: (agent) => driveStateFor(agent),
    isGoalRoundMessage: (message) => isGoalRoundMessage(message),
    kickGoalDrive: (agent, delayMs) => kickGoalDrive(agent, delayMs),
    sameGoalSource: (message, attempt) => sameGoalSource(message, attempt),
    scanPlan: (sessionId) => scanPlan(sessionId),
    invalidatePlan: (sessionId) => invalidatePlan(sessionId),
    planLine: (sid) => planLine(sid),
    toolLabel: (x) => toolLabel(x),
    obsOf: (sid) => obsOf(sid),
    renderChecklist: (state, maxItems, windowed) => renderChecklist(state, maxItems, windowed),
    modelIsLate: (sid, at) => modelIsLate(sid, at),
    shortPath: (p) => shortPath(p),
    liveAssistant: () => liveAssistant(),
    isEnabled: (sessionId) => isEnabled(sessionId),
    persist: (sessionId) => persist(sessionId),
    opsTidyNow: () => opsTidyNow(),
    sessionOfAgent: (agent) => sessionOfAgent(agent),
    staleItems: (input, at) => staleItems(input, at),
    todoMirrorOf: (state) => todoMirrorOf(state as any),
  })
  const {
    maybeEchoBack, observerContext,
    planCheckedStats, workSetOf, goalCheckpointContext, installAgentHook,
  } = injectFace

  // ==========================================================================
  // C. 时间引擎（0.26.0：整段搬进 src/host/time-engine.ts）
  // ==========================================================================
  const timeEngine = createTimeEngine({
    ctx, cfg, now, states, taskMap, userTextMap, lastPromptBySession, live, disposers,
    agents,
    ensureState: (sessionId) => ensureState(sessionId),
    isEnabled: (sessionId) => isEnabled(sessionId),
    obsOf: (sid) => obsOf(sid),
    maybeSuggestGoal: (sid, o) => maybeSuggestGoal(sid, o),
    maybeAskAssistant: (sid, at) => maybeAskAssistant(sid, at),
    maybeAutoSync: (sid, at) => maybeAutoSync(sid, at),
    recordTool: (sid, data) => recordTool(sid, data),
    recordToolResult: (sid, data) => recordToolResult(sid, data),
    recordOutput: (sid, data) => recordOutput(sid, data),
    maybeReconcileTodo: (sid, todos, hash) => maybeReconcileTodo(sid, todos, hash),
    recordArchiveEvent: (sessionId, type, data) => recordArchiveEvent(sessionId, type, data),
    captureArchive: (sessionId, reason) => captureArchive(sessionId, reason),
    pruneAllArchives: () => pruneAllArchives(),
    archiveTimers,
    noteCwd: (sid, session) => noteCwd(sid, session),
    reconcileCallsThisTurn,
    blockGoal: (sessionId, reason) => blockGoal(sessionId, reason),
    driveStateFor: (agent) => driveStateFor(agent),
    driveStatePeekOf: (agent) => driveStatePeekOf(agent),
    goalPreemptMode: () => goalPreemptMode(),
    requestGoalDrive: (agent) => requestGoalDrive(agent),
    retryGoalDrive: (sessionId, reason, delayMs, opts) => retryGoalDrive(sessionId, reason, delayMs, opts),
    sameGoalSource: (message, attempt) => sameGoalSource(message, attempt),
    saveGoal: (sessionId) => saveGoal(sessionId),
    installAgentHook: (agent) => installAgentHook(agent),
    supervisor,
  })
  const { activeCount, buildTask, listActiveTasks, computeEta, staleOf, sweepTimer } = timeEngine
  if (typeof sweepTimer?.unref === 'function') sweepTimer.unref()

  // 0.26.0：goalWatchdog（G-INV 兜底）随 goal 域搬进 src/host/goal.ts。
  //   定时器仍在原位启动，保持与原 4887 行同序（构造期不提前开钟）。
  scheduleGoalWatchdog()


  // ==========================================================================
  // C2 / C1b. 会话归档写入面 + 诊断日志（0.26.0：整段搬进 src/host/archive-wiring.ts）
  // ==========================================================================
  const archiveWiring = createArchiveWiring({
    cfg,
    config,
    states,
    now,
    persist: (sessionId) => persist(sessionId),
    isEnabled: (sessionId) => isEnabled(sessionId),
    archiveTimers, pendingArchiveHint, archiveMemoMap, archiveEventsMap,
    briefArgs: (raw) => briefArgs(raw),
    resumeInjected, archiveHeadCache, ARCHIVE_EVENT_RING,
  })
  const {
    archiveDirOf, archiveMemoOf, archiveViewOf, captureArchive, scheduleArchive,
    loadLatestArchive, renderResumeBlock, resumeContext, pruneAllArchives,
    recordArchiveEvent, diagClip, diagError, diagRoute, writeDiag, readDiagRecent,
  } = archiveWiring

  // ==========================================================================
  // D. progressAnchor 只读锚点面（0.26.0：整段搬进 src/host/anchor-view.ts）
  // ==========================================================================
  const { buildAnchor, notifyAnchor } = createAnchorView({
    ctx, states, taskMap, now, summarize, compactValue,
    archiveViewOf: (sessionId) => archiveViewOf(sessionId),
    staleOf: (sessionId, atMs) => staleOf(sessionId, atMs),
    computeEta: (t, items, atMs, smoothing) => computeEta(t, items, atMs, smoothing),
    observers,
    isPersistent: () => isPersistent(),
    disposers, finiteNumber, isObject, ANCHOR_VERSION,
  })

  // ==========================================================================
  // E. HTTP 路由（union 主前缀 + board 旧前缀别名一版）
  // ==========================================================================

  // 0.26.0：整块路由注册搬进 src/host/routes.ts——回执/读面/域入口逐个注入，
  // 路由表与分支顺序逐字保留（含 /progress-board 旧前缀别名一版）。
  const routeDisposers: Array<() => void> = []
  // 板快照附 supervisor 摘要（每项 + 顶层）；关闭时保持原形状零漂移。
  const snapshotWithSupervisor = (state: any) => {
    const snap = publicSnapshot(state)
    if (!supervisor.enabled) return snap
    const info = supervisor.summary(state.sessionId, now())
    return {
      ...snap,
      supervisor: info,
      items: Array.isArray(snap.items) ? snap.items.map((item: any) => ({ ...item, supervisor: info })) : snap.items,
    }
  }

  registerHostRoutes({
    webServer,
    routeDisposers,
    cfg,
    live,
    activeCount,
    buildTask,
    listActiveTasks,
    publicSnapshot: snapshotWithSupervisor,
    ensureState,
    applyChanges,
    undoBatch,
    controlGoal,
    setEnabled,
    isEnabled,
    buildAnchor,
    opsProviders,
    opsCatalog,
    runOps,
    opsMaxChain: OPS_MAX_CHAIN,
    loadLatestArchive,
    archiveDirOf,
    now,
    supervisor,
  })

  ctx.effect(() => () => {
    for (const dispose of routeDisposers.splice(0)) dispose()
    closeStorage()
  }, 'progress-union: http routes and storage')

  // ==========================================================================
  // F. 工具 / 命令 / 注入绑定（0.26.0：整段搬进 src/host/bindings.ts）
  // ==========================================================================
  registerBindings({
    ctx, tools, commands, agents, states, now, agentOfSession, applyChanges,
    boardFail, boardFailureOf, buildAnchor, scanPlan, planHintOf, buildPlanDrift,
    planDirCandidates, sessionCwd, invalidatePlan, maybeAdoptPlanTitle, isEnabled,
    sessionOfAgent, ensureState, persist, setEnabled, readDiagRecent,
    registerProgressCommand, registerProgressGoalCommand, goalView, renderGoalViewText,
    clearGoal, pauseGoal, resumeGoal, setGoalBudget, editGoal, createGoal,
    applyGoalReport, performWrapUp, disposeGoalTimers, pendingContext, kickoffContext,
    resumeContext, observerContext, goalCheckpointContext,
    archiveDirOf, readArchiveVersion, verifyChecksum, loadLatestArchive, renderResumeBlock,
    captureArchive, archiveTimers, archiveHeadCache, sweepTimer, disposers, isObject,
    staleItems, MAX_CHANGES, PROGRESS_POLICY,
    supervisorContext: (sessionId) => supervisor.context(sessionId, now()),
  })

  // 注意：apply 不要 return 任何内省面。cordis 会把 apply 的 resolved value 当 effect
  // 收集，非函数非空即抛 TypeError("Invalid effect")，整条 entry 不激活（宿主只打一行
  // "warning: 1 entry did not activate"，插件页显示异常）。对外面由 progressAnchor
  // service 与 /progress-union/* 路由承担。
}
