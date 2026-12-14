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

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import z from '@deepseek-ai/schemastery'
import { ANCHOR_VERSION, ANCHOR_ROUTES, BOARD_STATUSES } from './anchor.js'
import { classifyOpsInstruction, guardRemovals } from './intent.js'
import { deriveKey, findItemCandidates, suggestSimilar, normalizeTitle as normalizeIdentityTitle } from './identity.js'
import { buildMirror, parseMirrorContent, selectMirrorItems } from './mirror.js'
import { MAX_TIDY_OPS, planTidy, validateTidy } from './tidy.js'
import { MAX_PRUNE_OPS, planPrune, validatePrune } from './prune.js'
import { staleItems } from './stale.js'
import { planTitleOf } from './plan-title.js'
import {
  ARCHIVE_VERSION, ARCHIVE_ROUTES, ARCHIVE_KEEP_VERSIONS, ARCHIVE_KEEP_DAYS, ARCHIVE_MAX_BYTES,
  archiveDir, archiveRoot, writeArchiveVersion, readIndex, readArchiveVersion, verifyChecksum,
  pickRestoreTarget, truncateArchive, pruneArchives, isArchive,
} from './archive.js'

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
    // 0.11.0：观察块详略。lean（默认）= 只注入清单 + 权威 todo 一行 + 极简滞后提示，
    // 砍掉最近输出/动作/失败/改动/助手草案/自动同步 current 等噪音（这些在 ≥0.2 宿主
    // 每次文本变化都落一条 runtime-context 快照进历史，长会话累积成几万 token）。
    // full = 保留 0.10.x 的完整观察块。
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
    // 观察块防抖窗口：≥0.2 宿主把 runtime-context 每次文本变化落一条快照消息进历史，
    // 板版本与同步档位不变时窗口内复用上次文本，快照条数从「每步一条」降到每窗口至多一条。
    refreshMs: z.number().step(1000).min(5000).default(100000).volatile(),
    // 0.10.0 显著性门：超窗后仅当 salienceOf ≥ 此值才发新快照；0=关闭门（退回每窗重渲染）。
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
})

// —— 路由与存储标识 ——
const ROUTE_BASE = '/progress-union'
const LEGACY_BASE = '/progress-board' // 别名保留一版，与 board 原面板/脚本兼容
const WIDGET_STATUS_ROUTE = ANCHOR_ROUTES.status
const ANCHOR_ROUTE = ANCHOR_ROUTES.anchor
const SNAPSHOT_ROUTE = ANCHOR_ROUTES.snapshot
const UNIT_NAME = 'progress_union'

// —— board 侧限额（fork 原值，不放宽）——
const MAX_BODY_BYTES = 256 * 1024
const MAX_ITEMS = 200
const MAX_CHANGES = 50
// 0.13.0-rc.4：镜像上限与单次改动上限同源；>50 显式标截断，不静默丢弃。
const MIRROR_MAX_ITEMS = MAX_CHANGES
const MAX_USER_CHANGES = 80
const MAX_TITLE = 180
const MAX_TEXT = 600
const MAX_APPROACH = 2000
const MAX_NOTE = 1600
const MAX_GROUP = 80
const STALE_MS = 10 * 60 * 1000
// 0.13.0：辅助 LLM 的超时预算分档默认值（未显式配置 assistant.timeoutMs 时使用）。
// 本地路由的 35B 级模型一次 review 远超 20s，远端 API 通常 30s 内可完成。
const ASSISTANT_TIMEOUT_LOCAL_MS = 90_000
const ASSISTANT_TIMEOUT_REMOTE_MS = 30_000
const KICKOFF_COOLDOWN_MS = 60 * 1000
const STATUSES = new Set(BOARD_STATUSES)

// —— v0.5.0：plan 文档（codeplan 的 spec/tasks/checklist）——
const PLAN_DIR = '.agents/plans'
const PLAN_FILES = ['tasks.md', 'checklist.md', 'spec.md']
// 0.19.0 R5：计划会话命名的内存幂等键（`sessionId\0slug`）。
// 只放内存：重启后丢了不影响正确性（R4 的 source.kind==='user' 判断仍在），Set 只是省一次比较。
const adoptedPlanTitles = new Set()
// 0.19.0 R4 的必要补充：`rename` 会把 source.kind 写成 'user'（F3），于是「我们自己写的标题」
// 与「用户手写的标题」在宿主看来一模一样。这个 Set 记住「这些会话的标题是本插件写的」，
// 只有这样换 slug 时才能继续命名；用户真手写的标题依旧一次也不动。
const planTitledSessions = new Set()
// 候选目录判定只用勾选类文件：只有 spec.md 的计划还没拆任务，既无可喂也没法回勾。
const PLAN_CHECK_FILES = ['tasks.md', 'checklist.md']
// 状态别名归一：PTC 通道（run_code 内 tools.progress_update）**不经过工具 schema**，
// 模型会按官方 todo 词表传 pending/in_progress/completed——旧版直接抛「未知状态」，
// 整批 changes 全灭（session-1969 实测）。这里只做词表归一，不猜语义。
const STATUS_ALIASES = new Map([
  ['todo', 'todo'], ['pending', 'todo'], ['open', 'todo'], ['not-started', 'todo'],
  ['doing', 'doing'], ['in_progress', 'doing'], ['in-progress', 'doing'], ['inprogress', 'doing'],
  ['running', 'doing'], ['active', 'doing'], ['started', 'doing'], ['wip', 'doing'],
  ['done', 'done'], ['completed', 'done'], ['complete', 'done'], ['finished', 'done'],
  ['blocked', 'blocked'], ['blocker', 'blocked'], ['failed', 'blocked'], ['error', 'blocked'],
  ['stuck', 'blocked'], ['waiting', 'blocked'],
])
function normalizeStatus(raw) {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim().toLowerCase()
  if (!key) return undefined
  if (STATUSES.has(key)) return key
  return STATUS_ALIASES.get(key)
}

// —— 0.10.0 观察块显著性门（salience gate）：确定性纯函数，无 Date.now / 随机 / 异步，保同态 ——
// 兜底静默上限 = refreshMs × 此倍数（默认 100s×3=300s），防假阴性让模型长时间看不到板。
const OBS_SILENCE_CEIL_MULT = 3
// 下载进度收敛成档（0→<25→<50→<75→<100→满）：跨档才算显著，同档内抖字节不算。
export function dlBucketOf(percent) {
  if (percent === null || percent === undefined) return 'none'
  const n = Number(percent)
  if (!Number.isFinite(n)) return 'none'
  if (n < 25) return 'a'
  if (n < 50) return 'b'
  if (n < 75) return 'c'
  if (n < 100) return 'd'
  return 'e'
}
// 从观察者事实态 + 下载视图抽出「会抖动的软行」指纹（板 done/blocked/结构变更属硬触发，不在此）。
export function obsFacts(o, dl) {
  const lastTool = o.tools[o.tools.length - 1]
  const err = o.lastToolError
  return {
    toolErrSig: err ? `${err.name} ${String(err.message || '').slice(0, 48)}` : '',
    noteSig: String(o.assistantNote || ''),
    dlBucket: dl && dl.active ? dlBucketOf(dl.percent) : '',
    toolSig: lastTool ? `${lastTool.name}|${lastTool.brief || ''}` : '',
  }
}
// 加权显著分（0..1）：工具失败 0.8 > 助手结论 0.5 > 下载跨档 0.4 > 动作漂移 0.3。同输入同分。
export function salienceOf(prev, cur) {
  if (!prev) return 1
  let s = 0
  if (cur.toolErrSig && cur.toolErrSig !== prev.toolErrSig) s += 0.8
  if (cur.noteSig && cur.noteSig !== prev.noteSig) s += 0.5
  if (cur.dlBucket !== prev.dlBucket) s += 0.4
  if (cur.toolSig && cur.toolSig !== prev.toolSig) s += 0.3
  return Math.min(1, s)
}

// —— /progress-goal 迷你目标域常量（自建，不复用官方 goals 域）——
const GOAL_PHASES = new Set(['idle', 'active', 'paused', 'blocked', 'complete'])
const GOAL_SOURCE_KIND = 'plugin:progress-goal-goal' // producer-owned source kind（身份栅栏用）
// 0.18.1 R2：抢占白名单——只有用户消息可以打断并暂停目标。后台任务完成（tool-jobs）、
// 指令注入（agent-instructions）、插件回声、未知来源一律不得把 goal.phase 打成 paused。
const PREEMPT_SOURCE_KINDS = new Set(['user'])
// pauseGoal 的合法归因：控制面（HTTP /goal）与命令（/progress-goal pause）。
const PAUSE_REASONS = new Set(['control-plane', 'command'])
const GOAL_DEFAULT_MAX_ROUNDS = 256
const GOAL_BLOCK_STREAK = 3 // blocked 连续 N 轮同一条件才落 phase（对齐 tool-goal 默认）
const GOAL_TAG = '<progress_goal_round>'

// —— widget 侧时间与统计（DSH_HOME 与鲸程共文件，样本不迁移）——
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const PROGRESS_FILE = path.join(DSH_HOME, 'dsh-progress.json')
const PROGRESS_DIR = path.join(DSH_HOME, 'dsh-progress')
const PROGRESS_DIR_KEEP_MS = 24 * 60 * 60 * 1000
const STATS_FILE = path.join(DSH_HOME, 'dsh-progress-stats.json')
const STATS_MAX = 400
const IDLE_END_MS = 10 * 60 * 1000 // 兜底：turn 打开但 10 分钟无活动视为卡死结束
const FILE_STALE_MS = 2 * 60 * 1000 // 上报/板数据 2 分钟未更新视为陈旧
const SWEEP_MS = 4000
const BAD_READ_GRACE_MS = 2000

export const name = 'dsh-progress-union'
export const inject = ['tools', 'systemPrompt', 'webServer', 'agents', 'commands', 'llm', 'settings']

// ============================================================================
// v0.7.0 R1/R2：下载语义与进度真值（纯函数，模块级；只认词表与数字，不做语义推断）
//   纪律同 filePathOf：命中即记，猜不出就返回 null——绝不臆造百分比/字节/目标。
// ============================================================================

// 跑命令的工具名（跨宿主常见命名，大小写不敏感）。
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'terminal', 'terminal_send', 'terminal_exec', 'exec', 'execute', 'run', 'run_command', 'command', 'cmd', 'shell_exec', 'shell_run', 'run_shell', 'terminal_run'])
// 本身就是「把东西拉到本地」语义的工具名（非 shell 通道）。
const FETCH_TOOL_NAMES = new Set(['download', 'download_file', 'fetch_file', 'git_clone'])
// 明确的后台执行器：走 shell 词表，但默认记为 background。
const BACKGROUND_TOOL_NAMES = new Set(['background_exec', 'exec_background', 'shell_background', 'run_in_background', 'terminal_spawn'])
// 0.7.4 真机回灌：宿主会把「跑命令」的工具名直接报成解释器本身——Windows 上实测是
// `pwsh`（不是 `Bash`）。只列 bash/shell/terminal 家族的话 isShell=false，下载识别
// 与工序人话在第一道门就整体失效，UI 永远看不到子进度条。
const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'ksh', 'dash', 'fish', 'nu', 'xonsh', 'busybox', 'pwsh', 'powershell', 'powershell_ise', 'cmd', 'command.com'])

/** 这个工具名是不是「跑一条命令」的通道（含后台执行器与解释器名形态）。 */
function isShellToolName(raw) {
  const key = String(raw || '').toLowerCase()
  if (!key) return false
  if (SHELL_TOOL_NAMES.has(key) || BACKGROUND_TOOL_NAMES.has(key)) return true
  const name = key.split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat|ps1)$/, '')
  return SHELL_INTERPRETERS.has(name)
}

// 包管理器 / 安装器的「动词」集合：只在这些动词后才是真正的下载/安装。
// 排除 test/list/status/run/show/freeze —— 它们不产生网络拉取（误判会把每次 npm test 当下载）。
const INSTALLERS = new Map([
  ['npm', { verbs: new Set(['install', 'i', 'add', 'ci', 'isntall', 'link']), exclude: new Set(['test', 'run', 'ls', 'list', 'view', 'info', 'show', 'outdated', 'audit', 'doctor', 'prune', 'cache', 'exec', 'shell', 'start', 'stop', 'version', 'help']) }],
  ['pnpm', { verbs: new Set(['add', 'install', 'i', 'fetch', 'get']), exclude: new Set(['test', 'run', 'list', 'ls', 'why', 'store', 'server', 'deploy', 'exec', 'patch', 'remove', 'rm', 'uninstall']) }],
  ['yarn', { verbs: new Set(['add', 'install']), exclude: new Set(['test', 'run', 'remove', 'upgrade-interactive', 'info', 'why']) }],
  ['bun', { verbs: new Set(['add', 'install', 'i']), exclude: new Set(['test', 'run', 'x', 'remove']) }],
  ['pip', { verbs: new Set(['install', 'download', 'wheel']), exclude: new Set(['list', 'show', 'freeze', 'check', 'cache', 'index', 'search', 'uninstall']) }],
  ['pip3', { verbs: new Set(['install', 'download']), exclude: new Set(['list', 'show', 'freeze', 'cache', 'uninstall']) }],
  ['uv', { verbs: new Set(['pip', 'add', 'install', 'sync', 'tool']), exclude: new Set(['venv', 'run', 'clean', 'tree', 'cache']) }],
  ['poetry', { verbs: new Set(['add', 'install', 'update', 'lock']), exclude: new Set(['show', 'list', 'info', 'search', 'remove', 'env', 'run', 'build']) }],
  ['conda', { verbs: new Set(['install', 'create', 'update']), exclude: new Set(['list', 'info', 'search', 'env', 'remove', 'uninstall', 'run']) }],
  ['brew', { verbs: new Set(['install', 'upgrade', 'fetch']), exclude: new Set(['list', 'info', 'search', 'uninstall', 'update', 'services', 'tap']) }],
  ['cargo', { verbs: new Set(['install', 'add', 'fetch', 'update']), exclude: new Set(['build', 'run', 'test', 'check', 'tree', 'locate-project', 'metadata']) }],
  ['go', { verbs: new Set(['install', 'get', 'mod']), exclude: new Set(['run', 'build', 'test', 'vet', 'env', 'list', 'version']) }],
  ['dotnet', { verbs: new Set(['restore', 'tool']), exclude: new Set(['build', 'run', 'test', 'clean', 'list']) }],
  ['mix', { verbs: new Set(['deps']), exclude: new Set(['compile', 'test', 'run']) }],
  ['composer', { verbs: new Set(['install', 'require', 'update']), exclude: new Set(['dump-autoload', 'show', 'check']) }],
])

// 单一下载器：命令首词即意图，无需第二个动词。
// 后五个是 Windows 宿主实测形状：Bash 工具落 pwsh 时，模型常写
// `curl.exe -L -o …` 或 `Invoke-WebRequest -Uri …`，只认 POSIX 名的话整条漏识别。
const DOWNLOADERS = new Set(['curl', 'wget', 'aria2c', 'axel', 'rsync', 'scp', 'aws', 'gcs', 'rclone',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'start-bitstransfer'])

// 把 `act` 包装透传回内层工具（宿主侧 act 的入参形状就是 `{tool, input}`）。
// 只做一层，不递归展开嵌套 input：够用来避免「观察者把动作误记成 act」，不因此引入依赖。
function unwrapAct(name, argsRaw) {
  const n = String(name || '')
  if (n !== 'act' && n !== 'act-inner' && !n.startsWith('act-inner-')) return { name: n, argsRaw }
  let v = null
  try { v = JSON.parse(String(argsRaw || '{}')) } catch (_err) { return { name: n, argsRaw } }
  if (!isObject(v)) return { name: n, argsRaw }
  const inner = typeof v.tool === 'string' && v.tool ? v.tool : n
  let innerRaw = v.input === undefined ? (v.arguments === undefined ? '{}' : v.arguments) : v.input
  if (typeof innerRaw !== 'string') { try { innerRaw = JSON.stringify(innerRaw) } catch (_err) { innerRaw = '{}' } }
  return { name: inner, argsRaw: innerRaw }
}

// 命令切词：先按 shell 连接符断句，再取每段的「首词 + 词表」。
function commandSegments(command) {
  return String(command || '')
    .split(/[\n;&|]+/)
    .map((seg) => seg.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0)
}

// 跳过 env/时间/权限等前缀词，拿到真正的命令名。
const COMMAND_PREFIX_WORDS = new Set(['sudo', 'env', 'time', 'nohup', 'doas', 'command', 'nice', 'setsid', 'noglob', 'cross-env', 'xargs'])
// 真下载藏在引号体里时的外层壳：`pwsh -Command "curl.exe …"` / `sh -c 'wget …'` / `cmd /c "…"`。
const SHELL_WRAPPERS = /(?:^|[\s;&(])(?:pwsh|powershell|sh|bash|zsh|dash|cmd|wsl)(?:\.exe)?[\s]+(?:-{0,2}(?:command|c|file|login|noexit|nologo)[\s]*|\/c[\s]+)("[^"]*"|'[^']*'|`[^`]*`)/gi
/**
 * 首词归一（Windows 实测必修）：剥引号、取 basename、去 `.exe/.cmd/.bat/.ps1` 后缀。
 * 不这么做的话 `C:\Windows\System32\curl.exe`、`/mingw64/bin/git.exe` 全都认不出。
 */
function normalizeHead(word) {
  let w = String(word || '').toLowerCase().replace(/^['"`]+/, '').replace(/['"`;)]+$/, '')
  if (!w) return ''
  w = w.split(/[\\/]/).pop()
  return w.replace(/\.(?:exe|cmd|bat|ps1)$/, '')
}
function headWord(words) {
  for (const w of words) {
    const key = normalizeHead(w)
    if (!key) continue
    if (COMMAND_PREFIX_WORDS.has(key) || w.trim().startsWith('-')) continue
    return key
  }
  return ''
}

// 把 shell 包层的引号体再切成段（只拆一层，不递归解嵌套引号——够用来补 Windows 漏识别）。
function wrapperSegments(command) {
  const out = []
  SHELL_WRAPPERS.lastIndex = 0
  let m
  while ((m = SHELL_WRAPPERS.exec(String(command || '')))) out.push(...commandSegments(m[1]))
  return out
}

// 取第一个非 flag 词作为目标（包名 / 镜像 / URL）。
function firstOperand(words, from) {
  for (let i = from; i < words.length; i++) {
    const w = words[i]
    if (/^(?:-o|-O|--output|--target|-t|--?outfile|-out-file|--filepath|-file|-destination|--url)$/i.test(w)) {
      const nxt = words[i + 1]
      if (nxt && !nxt.startsWith('-')) return nxt
      continue
    }
    if (w.startsWith('-')) continue
    return w
  }
  return ''
}

function cleanTarget(raw) {
  let s = String(raw || '').replace(/^['"`]|['"`]$/g, '').replace(/[),;]$/, '').trim()
  if (!s) return ''
  if (/\/|:/.test(s)) s = s.split(/[\/]/).filter(Boolean).pop() || s // URL/路径取末段
  return s.slice(0, 90)
}

/**
 * 识别一次工具调用是否是「下载/安装」类动作。
 * @returns null | { kind: 'install'|'clone'|'pull'|'download', target: string, background: boolean, command: string }
 */
function classifyDownload(name, argsRaw) {
  const u = unwrapAct(name, argsRaw)
  const toolKey = String(u.name || '').toLowerCase()
  let obj = null
  try { const v = JSON.parse(String(u.argsRaw || '')); if (isObject(v)) obj = v } catch (_err) {}
  if (!obj && typeof u.argsRaw === 'string') obj = { command: u.argsRaw }

  const command = typeof obj?.command === 'string' ? obj.command : (typeof obj?.cmd === 'string' ? obj.cmd : '')
  let background = BACKGROUND_TOOL_NAMES.has(toolKey)
    || obj?.background === true || obj?.detached === true || obj?.run_in_background === true

  if (FETCH_TOOL_NAMES.has(toolKey) && !command) {
    const target = cleanTarget(obj?.url || obj?.path || '')
    return target ? { kind: 'download', target, background, command: '' } : null
  }
  // 后台执行器也是跑命令的通道，否则 `exec_background({command:'wget …'})` 会漏识别。
  const isShell = isShellToolName(toolKey)
  if (!isShell || !command) return null

  // 后台线索：独立的一个 &（两侧不是另一个 &，且自成一词）、nohup、--detach、> log &
  if (/(?:^|\s)&(?!&)(?:\s|$)/.test(command) || /\bnohup\b|--detach\b|\bdetached\b/i.test(command)) background = true

  for (const words of commandSegments(command).concat(wrapperSegments(command))) {
    // `--dry-run` 只试跑不拉取：逐段判，不让同一条命令里的另一段背锅。
    if (/--dry-?run\b/i.test(words.join(' '))) continue
    const head = headWord(words)
    if (!head) continue
    const headIdx = words.findIndex((w) => normalizeHead(w) === head)

    if (head === 'git') {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      if (sub === 'clone' || sub === 'fetch' || sub === 'pull' || sub === 'submodule') {
        const url = words.slice(headIdx + 2).find((w) => /[:\/]/.test(w) && !w.startsWith('-')) || words[headIdx + 2] || ''
        return { kind: 'clone', target: cleanTarget(url) || 'git ' + sub, background, command }
      }
      continue
    }
    if (head === 'docker' || head === 'podman' || head === 'nerdctl') {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      if (sub === 'pull' || sub === 'build') return { kind: 'pull', target: cleanTarget(firstOperand(words, headIdx + 2)) || sub, background, command }
      continue
    }
    if (head === 'npx' || head === 'dlx' || head === 'uvx' || head === 'pnpx') {
      return { kind: 'install', target: cleanTarget(firstOperand(words, headIdx + 1)) || head, background, command }
    }
    if (DOWNLOADERS.has(head)) {
      const out = cleanTarget(obj?.output || '') || cleanTarget(firstOperand(words, headIdx + 1))
      return { kind: 'download', target: out || head, background, command }
    }
    const inst = INSTALLERS.get(head)
    if (inst) {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      // uv/pipx 这类二级：`uv pip install x` 的动词在第二个位置
      const sub2 = String(words[headIdx + 2] || '').toLowerCase()
      const verb = inst.verbs.has(sub) ? sub : (inst.verbs.has(sub2) ? sub2 : '')
      if (!verb) continue
      if (inst.exclude.has(sub) || inst.exclude.has(sub2)) continue
      const verbIdx = words.findIndex((w, i) => i > headIdx && w.toLowerCase() === verb)
      const target = cleanTarget(firstOperand(words, verbIdx + 1)) || head
      return { kind: 'install', target, background, command }
    }
  }
  return null
}

// 体积单位 → 字节（SI 与二进制都收，按工具实际打印习惯）。
const BYTE_UNITS = new Map([
  ['b', 1], ['kb', 1e3], ['mb', 1e6], ['gb', 1e9], ['tb', 1e12],
  ['ki', 1024], ['kib', 1024], ['mi', 1048576], ['mib', 1048576], ['gi', 1073741824], ['gib', 1073741824],
  // curl/wget/pip 习惯把单位写成一个字母（`12.3M`、`45.2k`），不补上就抽不到字节对。
  ['k', 1e3], ['m', 1e6], ['g', 1e9], ['t', 1e12],
])
function bytesOf(numText, unitText) {
  const n = Number(numText)
  if (!Number.isFinite(n) || n < 0) return null
  const unit = String(unitText || '').toLowerCase()
  const mult = unit ? BYTE_UNITS.get(unit.replace(/[^a-z]/g, '')) : 1
  if (!mult) return null
  return Math.round(n * mult)
}

// 字节 → 人读串（只用于快照的 bytes 字段；拿不到数字就给空串，不写「未知」占位）。
function formatBytes(n) {
  if (n === null || n === undefined) return ''
  const v = Number(n)
  if (!Number.isFinite(v) || v < 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let x = v
  while (x >= 1000 && i < units.length - 1) { x /= 1000; i += 1 }
  return (i === 0 ? String(Math.round(x)) : String(Math.round(x * 10) / 10)) + units[i]
}

/**
 * 从工具输出文本里抽真实进度（curl/wget/pip/uv/git clone/npm pnpm 进度行）。
 * 只取**末次**命中（进度是递增打印的），无任何命中返回 null。
 * @returns null | { percent: number|null, bytesDone: number|null, bytesTotal: number|null }
 */
function parseProgress(_name, resultText) {
  const text = String(resultText || '')
  if (!text) return null
  let percent = null
  let bytesDone = null
  let bytesTotal = null

  // 1) 显式百分比（curl/wget/pip 的 ` 45.2%`、git 的 `Receiving objects: 62%`）；取末次命中。
  //    前置逆序断言：不把 `zip45%`、`-12%`、`1145%` 这类粘连/负值/越界当成进度。
  const perRe = /(?<![-\d.\w])(\d{1,3}(?:\.\d{1,2})?)\s*%/g
  let pm = null
  let pk
  while ((pk = perRe.exec(text))) pm = pk
  if (pm) {
    const v = Number(pm[1])
    if (Number.isFinite(v) && v >= 0 && v <= 100) percent = Math.round(v * 10) / 10
  }

  // 2a) 双单字节对（`12.3MB/27.8MB`、`45.2 kB of 1.2 MB`）——必须带单位，避免把
  //     `165/165` 这种计数当成字节。
  const pairRe = /(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\s*(?:\/|\bof\b)\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])/gi
  let bm
  while ((bm = pairRe.exec(text))) {
    const done = bytesOf(bm[1], bm[2])
    const total = bytesOf(bm[3], bm[4])
    if (done !== null && total !== null && total > 0) { bytesDone = done; bytesTotal = total }
  }

  // 2b) 单尾单位（pip/uv 的 `75.2/75.2 MB`、`1.2/5.6 GB`）：两侧共用末尾那个单位。
  if (bytesTotal === null) {
    const oneRe = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\b/gi
    let om
    while ((om = oneRe.exec(text))) {
      const done = bytesOf(om[1], om[3])
      const total = bytesOf(om[2], om[3])
      if (done !== null && total !== null && total > 0) { bytesDone = done; bytesTotal = total }
    }
  }

  // 2c) 括号里的单个体积：pip 的 `Downloading numpy (12.6 MB)`、wget 的
  //     `Length: 29150432 (27.8M)` —— 只当总量（不猜已下多少），且必须有下载语境。
  if (bytesTotal === null && /\b(?:downloading|installing|fetching|collecting|receiving)\b|^\s*Length:/i.test(text)) {
    const sizeRe = /\((\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\)/gi
    let gm
    while ((gm = sizeRe.exec(text))) {
      const total = bytesOf(gm[1], gm[2])
      if (total !== null && total > 0) bytesTotal = total
    }
  }

  // 3) 步数比（pnpm/npm 的 `[3/12] Installing …`）——仅在文案含下载/安装词时采信。
  if (percent === null && bytesTotal === null && /\b(?:installing|downloading|fetching|resolving|receiving)\b/i.test(text)) {
    const stepRe = /\[(\d{1,4})\/(\d{1,5})\]/g
    let sm
    while ((sm = stepRe.exec(text))) {
      const a = Number(sm[1]); const b = Number(sm[2])
      if (b > 0 && a <= b) percent = Math.round((a / b) * 1000) / 10
    }
  }

  // 字节对能推出百分比时补上（curl 的 `--:--:--` 行常无百分比）
  if (percent === null && bytesDone !== null && bytesTotal) {
    percent = Math.round((bytesDone / bytesTotal) * 1000) / 10
  }
  if (percent === null && bytesDone === null && bytesTotal === null) return null
  return { percent, bytesDone, bytesTotal }
}

// 板项是否带「下载/安装」语义：只认分组词与标题里的动词，不做语义推断。
// 用途是给子进度条找板项、给观察块判断「这条下载板上有没有挂」。
const DOWNLOAD_GROUP_WORDS = ['download', 'install', 'fetch', 'clone', 'pull']
const DOWNLOAD_TITLE_RE = /(?:^|[\s:：/|,(（【[])(download|install|clone|fetch|pull|wget|curl)(?:s|ing|ed)?\b/i
function isDownloadItem(item) {
  if (!isObject(item)) return false
  const group = String(item.group || '').trim().toLowerCase()
  if (group && DOWNLOAD_GROUP_WORDS.some((w) => group === w || group.includes(w))) return true
  return DOWNLOAD_TITLE_RE.test(String(item.title || ''))
}

// ── R5 工序可解释（层 1）：把一次工具调用翻成一句人话。纯规则表，不做语义推断。
// 与 classifyDownload 共用同一批词表（SHELL_TOOL_NAMES / INSTALLERS / DOWNLOADERS / git 子动词），
// 保证「认出这是下载」和「说出这步在干什么」不会各说各话。
// 纪律同 filePathOf：猜不出返回 ''，调用方逐字退回旧的 name×count——宁可不说，
// 也不写「处理中 / 执行命令」这种没有信息量的空话。
const GIT_SUB_GLOSS = new Map([
  ['clone', '克隆仓库'], ['fetch', '拉取远端'], ['pull', '拉取更新'], ['push', '推送远端'],
  ['commit', '提交改动'], ['add', '暂存改动'], ['restore', '撤销改动'], ['checkout', '切换分支'],
  ['switch', '切换分支'], ['branch', '看分支'], ['status', '看仓库状态'], ['diff', '看差异'],
  ['log', '看提交记录'], ['show', '看提交'], ['init', '初始化仓库'], ['rebase', '变基'],
  ['merge', '合并分支'], ['stash', '暂存工作区'], ['tag', '打标签'], ['submodule', '拉子模块'],
  ['worktree', '开工作树'], ['blame', '追改动来源'],
])
// 包管理器二级动词（head 命中 INSTALLERS 时二跳取它）。
const PKG_SUB_GLOSS = new Map([
  ['install', '装依赖'], ['i', '装依赖'], ['isntall', '装依赖'], ['add', '加依赖'], ['ci', '按锁文件装依赖'],
  ['update', '更新依赖'], ['upgrade', '更新依赖'], ['remove', '移除依赖'], ['rm', '移除依赖'],
  ['uninstall', '移除依赖'], ['run', '跑脚本'], ['test', '跑测试'], ['build', '构建'],
  ['start', '起服务'], ['dev', '起开发服务'], ['exec', '跑子命令'], ['pip', '装 Python 包'],
  ['sync', '同步锁文件'], ['lock', '生成锁文件'], ['deps', '拉项目依赖'], ['restore', '还原依赖'],
  ['tool', '装工具链'], ['fetch', '拉包缓存'], ['download', '下载包'], ['wheel', '构建 wheel'],
  ['require', '加依赖'], ['publish', '发包'], ['pack', '打包'], ['link', '软链包'], ['global', '全局装'],
])
const CONTAINER_SUB_GLOSS = new Map([
  ['pull', '拉镜像'], ['build', '构建镜像'], ['run', '起容器'], ['exec', '进容器执行'],
  ['compose', '编排容器'], ['logs', '看容器日志'], ['ps', '看容器列表'], ['push', '推镜像'],
])
// 命令首词 → 人话动词。表外的一律返回 ''（不编「执行 X」）。
const HEAD_GLOSS = new Map([
  ['ls', '列目录'], ['dir', '列目录'], ['cd', '切目录'], ['cat', '看文件'], ['head', '看文件头'],
  ['tail', '看文件尾'], ['less', '看文件'], ['more', '看文件'], ['sed', '按行改文本'],
  ['awk', '按列算文本'], ['sort', '排序输出'], ['uniq', '去重'], ['wc', '数行列'], ['cut', '切字段'],
  ['jq', '处理 JSON'], ['mkdir', '建目录'], ['rmdir', '删目录'], ['touch', '新建文件'],
  ['rm', '删文件'], ['del', '删文件'], ['mv', '移动文件'], ['cp', '复制文件'], ['ln', '建链接'],
  ['chmod', '改权限'], ['chown', '改归属'], ['find', '找文件'], ['fd', '找文件'], ['grep', '搜文本'],
  ['rg', '搜文本'], ['tar', '解打包'], ['zip', '打包'], ['unzip', '解压'], ['gzip', '压缩'],
  ['ps', '看进程'], ['kill', '杀进程'], ['pkill', '杀进程'], ['killall', '杀进程'], ['df', '看磁盘'],
  ['du', '算目录体积'], ['free', '看内存'], ['top', '看负载'], ['env', '看环境变量'],
  ['which', '找可执行文件'], ['whereis', '找可执行文件'], ['node', '跑 Node'], ['python', '跑 Python'],
  ['python3', '跑 Python'], ['pytest', '跑测试'], ['vitest', '跑测试'], ['jest', '跑测试'],
  ['make', '构建'], ['cmake', '构建'], ['docker', '操作容器'], ['podman', '操作容器'],
  ['kubectl', '操作集群'], ['curl', '发 HTTP 请求'], ['wget', '下载文件'], ['ssh', '连远端'],
  ['scp', '传文件'], ['rsync', '同步文件'], ['echo', '打印'], ['printf', '打印'],
  ['export', '设环境变量'], ['source', '载入脚本'], ['git', '跑 git'], ['gh', '操作 GitHub'],
  ['aws', '调 AWS'], ['brew', '装软件'], ['cargo', '跑 Rust 工程'], ['go', '跑 Go 工程'],
  ['dotnet', '跑 .NET'], ['mix', '跑 Elixir'], ['composer', '跑 PHP 依赖'],
  // Windows 宿主的 Bash 实落 pwsh，不补这几条就只能退回 `Bash×n`。
  ['invoke-webrequest', '下载文件'], ['iwr', '下载文件'], ['invoke-restmethod', '发 HTTP 请求'],
  ['irm', '发 HTTP 请求'], ['start-bitstransfer', '传输文件'], ['new-item', '建目录或文件'],
  ['set-variable', '设环境变量'], ['test-path', '查路径'],
])

function argText(o, keys) {
  for (const key of keys) {
    const v = o && o[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

// 路径只留末段：模型对 `src/a/b.ts` 与 `b.ts` 的判断力差别不大，token 省一半。
function baseName(raw) {
  const s = String(raw || '').replace(/[\\/]+$/, '')
  const seg = s.split(/[\\/]/).filter(Boolean)
  return seg.length ? seg[seg.length - 1] : s.slice(0, 40)
}

function hostOf(url) {
  const m = /^[a-z][\w+.:-]*:\/\/([^\/?#]+)/i.exec(String(url || ''))
  return m ? m[1] : ''
}

// apply_patch / unified diff 没有 path 参数，目标文件名只能从补丁头反推。
function patchFilesOf(text) {
  const out = []
  const re = /\*\*\*\s*(?:Update|Add|Delete)\s+File:\s*(\S+)|^\+\+\+\s+b\/(\S+)|^---\s+a\/(\S+)/gmi
  let m
  while ((m = re.exec(String(text || '')))) {
    const f = baseName(m[1] || m[2] || m[3])
    if (f && !out.includes(f)) out.push(f)
    if (out.length >= 3) break
  }
  return out
}

// 一条 shell 命令的人话：只看第一段（复合命令里首段才是本轮意图）。
function glossCommand(command) {
  const segs = commandSegments(command)
  if (!segs.length) return ''
  const words = segs[0]
  const head = headWord(words)
  if (!head) return ''
  const at = words.findIndex((w) => normalizeHead(w) === head)
  const sub = String(words[at + 1] || '').toLowerCase().replace(/^-+/, '')
  if (head === 'git') return GIT_SUB_GLOSS.get(sub) || ''
  if (head === 'docker' || head === 'podman' || head === 'nerdctl') return CONTAINER_SUB_GLOSS.get(sub) || ''
  if (head === 'npx' || head === 'pnpx' || head === 'dlx' || head === 'uvx') {
    const pkg = cleanTarget(firstOperand(words, at + 1)).replace(/@[^@]+$/, '')
    return pkg ? '临时跑 ' + pkg : ''
  }
  const inst = INSTALLERS.get(head)
  if (inst) {
    const sub2 = String(words[at + 2] || '').toLowerCase()
    const verb = inst.verbs.has(sub) ? sub : (inst.verbs.has(sub2) ? sub2 : sub)
    return PKG_SUB_GLOSS.get(verb) || ''
  }
  return HEAD_GLOSS.get(head) || ''
}

/**
 * v0.7.0 R5 层 1：一次工具调用 → 一句人话（≤maxLen 字）。猜不出返回 ''。
 * 只做名字/参数映射，不调 LLM、不拦截；与 tools.guard 无关。
 */
function describeToolStep(name, argsRaw, maxLen) {
  const u = unwrapAct(name, argsRaw)
  const key = String(u.name || '').toLowerCase()
  if (!key) return ''
  let o = null
  try { const v = JSON.parse(String(u.argsRaw || '')); if (isObject(v)) o = v } catch (_err) {}
  const cap = Math.max(8, Number(maxLen) || 46)
  let out = ''
  if (isShellToolName(key)) {
    const cmd = argText(o, ['command', 'cmd', 'input', 'text']) || (typeof u.argsRaw === 'string' ? u.argsRaw : '')
    out = glossCommand(cmd)
  } else if (FETCH_TOOL_NAMES.has(key)) {
    const tgt = baseName(argText(o, ['url', 'path', 'output', 'dest']))
    out = tgt ? '下载 ' + tgt : ''
  } else if (/^(?:read|read_file|open_file|view_file|list_dir)$/.test(key)) {
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename', 'file', 'dir_path']))
    out = f ? (key === 'list_dir' ? '列目录 ' + f : '读文件 ' + f) : ''
  } else if (/^(?:write|write_file|create_file|new_file|save_file)$/.test(key)) {
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename', 'file']))
    out = f ? '写文件 ' + f : ''
  } else if (/^(?:edit|edit_file|str_replace_editor|str_replace|multi_edit|multiline_edit|apply_patch|patch)$/i.test(key)) {
    const verb = String(o?.command || '').toLowerCase()
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename']))
      || patchFilesOf(argText(o, ['input', 'patch', 'content', 'new_text', 'text']))[0] || ''
    if (f) out = (verb === 'view' || verb === 'read') ? '读文件 ' + f : (verb === 'create' ? '写文件 ' + f : '改文件 ' + f)
  } else if (/^(?:grep|search|glob|find_files|code_search|ripgrep|list_files|files_search)$/i.test(key)) {
    const pat = argText(o, ['pattern', 'query', 'glob_pattern', 'glob', 'regex'])
    out = pat ? '搜 ' + pat.slice(0, 24) : ''
  } else if (/^(?:webfetch|web_fetch|fetch_url|browse|open_url|read_url)$/i.test(key)) {
    const host = hostOf(argText(o, ['url', 'href', 'link']))
    out = host ? '抓网页 ' + host : ''
  } else if (/^(?:websearch|web_search|search_web|tavily_search|exa_search)$/i.test(key)) {
    const q = argText(o, ['query', 'q', 'search_query'])
    out = q ? '搜网页 ' + q.slice(0, 24) : ''
  } else if (/^(?:subagent|spawn_teammate|task|delegate|agents)$/i.test(key)) {
    const role = baseName(argText(o, ['agent', 'agent_type', 'subagent_type', 'role', 'name']))
    out = role ? '派子代理 ' + role : '派子代理'
  } else if (/^(?:todo_write|todo|todos|write_todos|task_create)$/i.test(key)) {
    const list = o && (Array.isArray(o.todos) ? o.todos : (Array.isArray(o.items) ? o.items : null))
    out = list && list.length ? `更新官方清单 ×${list.length}` : '更新官方清单'
  } else if (/^(?:run_code|code_exec|python_exec|repl|script)$/i.test(key)) {
    // PTC 会话外层只有 run_code，内层真身在 `tools.xxx(` 里——能解出来就说内层。
    const code = argText(o, ['code', 'script', 'source'])
    const inner = [...String(code).matchAll(/tools\.([a-z_][\w]*)\s*\(/gi)].map((mm) => mm[1])
    out = inner.length ? 'PTC 内层 ' + inner.slice(0, 3).join('+') : (code ? '跑代码' : '')
  }
  if (!out && o) {
    // 猜不出时退回「第一个非空标量参数」：这是事实而非空话（plan：key=value 兜底）。
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && v.trim()) { out = `${k}=${v.trim().slice(0, 24)}`; break }
      if (typeof v === 'number' || typeof v === 'boolean') { out = `${k}=${v}`; break }
    }
  }
  return out.length > cap ? out.slice(0, cap - 1) + '…' : out
}

// 结果回显（层 2 的后半）：工具完成后把动作升级成「动作 → 结果：<摘要 ≤60 字>」。
function resultDigest(text, failed) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  if (!s) return failed ? '失败（无输出）' : ''
  return ((failed ? '失败：' : '结果：') + (s.length > 54 ? s.slice(0, 54) + '…' : s)).slice(0, 60)
}

// ============================================================================
// v0.7.0 R3：板格式校验（纯函数）+ LLM 任务操作的三个 system 常量
//   validateBoard 只吃数据、不碰状态：ops 路由拿到模型返回后先校验再落盘，
//   errors=必须拦（非法数据），warnings=只提示（可疑但可写）。
// ============================================================================

const OPS_MAX_ITEMS = 60
const OPS_MAX_TITLE = 180
const OPS_MAX_CHANGES = 8
const OPS_MAX_ATTEMPTS = 3
// 0.18.0 R3：板面按字符预算渲染（三层），另有 20 项相关命中上限。
const OPS_BOARD_MAX_CHARS = 8000
const OPS_BOARD_RELEVANT = 20
// v0.8.1：设置面路由链编辑器的链长上限（含主路由那一行）。客户端截断、
// 服务端只读回显，不拿它拒写（配置手写超上限时降级链照旧逐条试）。
const OPS_MAX_CHAIN = 6
// v0.9.0：ops 的计划原料上限（只读）。planBrief 是给观察者的 8 项摘要，
// 而「以 tasks.md 为纲再细化」需要未完成任务的原文与编号，所以单给一份宽的。
const OPS_PLAN_MAX_LINES = 40
const OPS_PLAN_MAX_CHARS = 6000

// 从指令文本里认计划目录名：只认 `.agents/plans/<slug>/` 形态，不把普通英文词当 slug。
function planSlugFromText(text) {
  const m = /\.agents[\\/]+plans[\\/]+([A-Za-z0-9._-]{2,80})(?![A-Za-z0-9._-])/.exec(String(text || ''))
  return m ? m[1] : ''
}
// 0.18.2：prune = 确定性「清理已完成」（本地算目标、零 LLM、可撤销）。
const OPS_KINDS = new Set(['refine', 'mutate', 'ask', 'validate', 'tidy', 'prune'])
const OPS_CHANGE_KINDS = new Set(['add', 'edit', 'remove'])
// edit 至少要动这一个字段，否则这条改动落下去什么都没变（模型爱犯的空转）。
const OPS_EDIT_FIELDS = ['title', 'status', 'percent', 'current', 'next', 'note', 'order']
// R4：只认这三类结构性变更（增/删/排序）——它们会让「板上第几项在做什么」整体位移。
const MAJOR_CHANGE_TAG = 'progress-major-change'
const STRUCTURAL_KINDS = new Set(['add', 'remove', 'order'])

/**
 * 校验一份板项集合：接受 `[{...}]` 或 `{items:[...]}`。
 * 硬错（errors）：非数组 / 项数超上限 / 项不是对象 / title 缺失或过长 /
 *   status 不在枚举 / percent 越界 / status=done 但 percent≠100。
 * 软提示（warnings）：空板 / title 重复 / order 重复 / 多个 doing。
 * 绝不抛错：返回 `{ok,count,errors,warnings}`，调用方自己决定拦不拦。
 */
function validateBoard(input) {
  const errors = []
  const warnings = []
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
  items.forEach((item, index) => {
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
    let status = 'todo'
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
async function directChatRequest({ baseUrl, apiKey, model, system, user, maxTokens, effort, signal } = {}) {
  const url = String(baseUrl || '').replace(/\/+$/, '') + '/chat/completions'
  const wantEffort = String(effort || '').trim()
  const cap = Number(maxTokens) > 0 ? Math.trunc(Number(maxTokens)) : (wantEffort ? 2000 : 600)
  const post = async (effortValue) => {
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
      const failure = new Error('HTTP ' + status)
      failure.httpStatus = status
      failure.httpBody = text
      throw failure
    }
    let body = null
    try {
      body = await response.json()
    } catch (err) {
      let text = ''
      try { text = await response.clone().text() } catch (_err) {}
      const bad = new Error('assistant-bad-json: ' + (err instanceof Error ? err.message : String(err)))
      bad.httpStatus = status
      bad.httpBody = text
      throw bad
    }
    return { body, httpStatus: status, httpBody: '' }
  }
  try {
    return await post(wantEffort)
  } catch (err) {
    const said = String((err && err.httpBody) || '')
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
function validateProposal(state, proposal, op, opts) {
  const errors = []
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
  const byId = new Map(items.map((item) => [item.id, item]))
  raw.slice(0, OPS_MAX_CHANGES).forEach((c, index) => {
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
    raw.slice(0, OPS_MAX_CHANGES).forEach((c, index) => {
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
function withOpsFeedback(prompt, errors) {
  if (!Array.isArray(errors) || errors.length === 0) return prompt
  return `${prompt}\n\n上一次输出不符合校验格式，逐条问题：\n${errors.map((line) => `- ${line}`).join('\n')}\n请重新只输出一个 JSON 对象（字段与格式同上），不要解释、不要代码围栏。`
}

// v0.8.0 介入范围限定：本地命名识别只用于排序与提示，**不参与裁决**。
// 裁决口径是白名单（ops.routeProvider/Model + ops.fallbacks），链外一律 403。
// 两条实际在用的本地路由都能命中：provider=local-35（LOCAL_NAME_RE）、
// model=qwen3.8-flash-iq2_xs（QUANT_RE）。
const LOCAL_NAME_RE = /(local|ollama|lm-?studio|llama\.cpp|vllm|gguf|npu|self[-_]?host|desktop)/i
const QUANT_RE = /(?:[:_-]|^)(?:iq[0-9][a-z0-9_]*|q[0-9](?:_[0-9])?(?:_[a-z0-9]+)?|awq|bnb|[48]bit)(?:[:_-]|$)/i

/**
 * 0.13.0：单条路由的超时预算（纯决策）。
 *   显式配置（>0）永远优先；未配时按 provider 名字分档：本地 90s / 远端 30s。
 *   下限 2000ms——再低等于必失败。callAssistant 与断言共用这一份口径。
 */
function assistantTimeoutPlan(a) {
  const src = a && typeof a === 'object' ? a : {}
  const explicit = Math.max(0, Number(src.timeoutMs) || 0)
  const route = isLocalRouteName(src.provider, src.model) ? ASSISTANT_TIMEOUT_LOCAL_MS : ASSISTANT_TIMEOUT_REMOTE_MS
  return Math.max(2000, explicit > 0 ? explicit : route)
}

/** 0.13.0：超时错误（带 code，链层据此做 timeout-skipped 降级而不是逐条重试）。 */
function assistantTimeoutError(timeoutMs) {
  const error = new Error(`assistant-timeout: ${timeoutMs}ms 内未完成`)
  error.code = 'assistant-timeout'
  error.timeoutMs = timeoutMs
  return error
}

/** 该 provider/model 看上去是不是本地档（名字判定，不作裁决）。 */
function isLocalRouteName(provider, model) {
  return LOCAL_NAME_RE.test(String(provider || '')) || QUANT_RE.test(String(model || ''))
}

/**
 * 组装 ops 允许介入的路由链（纯决策，照 prime-memory buildRouteChain 的防御姿态）：
 * 主路由在前、回退条目按配置顺序在后；provider/model 任一缺失的条目剔除；
 * 完全相同的 provider::model 只留第一条（注定失败的重复尝试不值得占位）。
 * preferLocal=true 且链上同时有本地与云端候选时，把本地排到前面（只重排、不删）。
 * 返回空链 = 未钉定，调用侧一律 403。
 */
function buildOpsChain(primary, fallbacks, preferLocal) {
  const routes = []
  const seen = new Set()
  const push = (rawProvider, rawModel) => {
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
function buildAssistantChain(a) {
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
  const routes = []
  const seen = new Set()
  const push = (rawProvider, rawModel) => {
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
const OPS_JSON_SHAPE = '{"thinking":"<一句话说明你为什么这样改，与板同语言，≤200 字>",'
  + '"changes":[{"kind":"add|edit|remove","id"?:string,"title"?:string,"status"?:"todo|doing|done|blocked","percent"?:0-100,"current"?:string,"next"?:string,"order"?:number}],'
  + '"answer":"<一行结论，同语言>"}'
const OPS_STRICT_NOTE = ' Your output is checked line by line before it touches the board: every id must exist in the list given to you, '
  + 'kind must be add|edit|remove, status must be one of todo|doing|done|blocked, percent must be 0-100. '
  + 'If anything fails you get the exact reasons back and must output the object again.'

// 0.18.0 R5（Phase 7）：删除规则硬化。「已完成/没跟上/进度不对」是纠错，不是删除。
const OPS_REMOVE_RULE = ' Removal rule: when the instruction says a task is done, finished, behind, out of date, or needs syncing/updating, '
  + 'that is a PROGRESS CORRECTION — use kind="edit" to change status/percent and NEVER kind="remove". '
  + 'Only remove when the instruction explicitly asks to delete/remove/drop AND names the item by id or title. '
  + 'When unsure, propose zero changes and say why in the answer.'

const OPS_REFINE_SYSTEM = 'You refine a user-facing task board so the work is easier to track. '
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

const OPS_MUTATE_SYSTEM = 'You apply one user instruction to a user-facing task board: add, edit, reorder or remove items. '
  + 'When a <plan> block is given, use its wording and task ids as the source of truth for what you add or edit. '
  + 'Rules: change only what the instruction asks for; at most ' + OPS_MAX_CHANGES + ' changes; use the ids given in the board for edit/remove; '
  + 'use "order" (0-based) to reorder; never invent completed work; if the instruction is not actionable on a task board, '
  + 'return zero changes and say why in the answer. '
  + OPS_REMOVE_RULE
  + 'Output strictly ONE JSON object: '
  + OPS_JSON_SHAPE + '.' + OPS_STRICT_NOTE
  + ' Respond with the JSON object only — no prose, no code fences.'

const OPS_ASK_SYSTEM = 'You answer ONE short question about a task board, using the board checklist and the <plan> block given to you. '
  + 'You must not change the board: always return an empty changes array. '
  + 'If neither the board nor the plan block contains the answer, say so plainly instead of guessing; never say you cannot open files. '
  + 'Answer in the same language as the board, in at most 600 characters. '
  + 'Output strictly ONE JSON object: {"thinking":"<你凭什么这么答，≤200 字>","changes":[],"answer":"<text>"}. '
  + 'Respond with the JSON object only — no prose, no code fences.'

// 纯解析函数导出（仅供 test/plan.test.mjs 单测；不在 dsh 契约面上，勿在插件间消费）。
export { directChatRequest, appendTidyBatch, parseChecklistMarkdown, parseSpecOutline, buildPlanDrift, normalizeStatus, planDirCandidates, pickPlanDir, boardTokens, planDirScore, classifyDownload, parseProgress, unwrapAct, isDownloadItem, describeToolStep, glossCommand, resultDigest, validateBoard, validateProposal, withOpsFeedback, isLocalRouteName, buildOpsChain, buildAssistantChain, planSlugFromText, assistantTimeoutPlan, DEFAULT_CONFIG }

const PROGRESS_POLICY = `## 进度板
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
const ASSISTANT_SYSTEM = OPS_REMOVE_RULE + ' ' + 'You are a progress assistant for a task board in a long-running goal session. ' +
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
const TODO_RECONCILE_SYSTEM = 'You reconcile a task board with an external official todo list. ' +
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

// ============================================================================
// 通用工具（board fork）
// ============================================================================

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function text(value, max) {
  if (typeof value !== 'string') return undefined
  return value.trim().slice(0, max)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function sessionKey(sessionId) {
  return Buffer.from(sessionId, 'utf8').toString('base64url')
}

// 0.18.0 R3：整理撤销环的批次数上限。再多就记不住「这一批到底改了什么」，撤销容易撤错。
const TIDY_LOG_MAX = 10

/**
 * 撤销环推进：只保留最近 max 批。抽成纯函数是为了让「12 批只剩 10 批」有独立断言，
 * 不必为了凑 12 批去构造 12 次真实写板。
 */
function appendTidyBatch(log, batch, max = TIDY_LOG_MAX) {
  const out = Array.isArray(log) ? log.slice() : []
  out.push(batch)
  const limit = Math.max(1, Math.trunc(Number(max) || TIDY_LOG_MAX))
  if (out.length > limit) out.splice(0, out.length - limit)
  return out
}

/**
 * 0.18.0 R4：撤销环统一。tidy 与 ops 共用一条环；旧记录写在 tidyLog 键下，
 * 读时兼容、首次规范化即搬进 undoLog（零迁移脚本）。
 */
function undoLogOf(state) {
  if (Array.isArray(state.undoLog)) return state.undoLog
  if (Array.isArray(state.tidyLog)) return state.tidyLog
  return []
}

function setUndoLog(state, log) {
  state.undoLog = Array.isArray(log) ? log : []
  if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog
}

function emptyState(sessionId) {
  const now = Date.now()
  return {
    version: 1,
    sessionId,
    revision: 0,
    userRevision: 0,
    agentSeenRevision: 0,
    enabled: false,
    createdAt: now,
    updatedAt: now,
    items: [],
    userChanges: [],
    todoMirror: null, // v0.3.0：自家镜像写入的 hash/at/count，回环识别用
    planSlug: '', // v0.5.0：显式绑定的 plan 目录名（空=按 mtime 自动选）
    goal: emptyGoal(),
    // v0.6.0：会话归档（版号 / 最近一次归档失败原因；只回显，不阻断板）
    archiveSeq: 0,
    archiveError: '',
    // 0.18.0 R4：统一撤销环（tidy 与 ops 共用；保留最近 TIDY_LOG_MAX 批，每批只记被动过的项的 before/after 快照）
    undoLog: [],
    // v0.6.2：冷启动从归档回灌的痕迹（null=自建板；读取处一律 isObject 判空，老记录零迁移）
    restoredFrom: null,
  }
}

function newGoalId() {
  return `goal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function emptyGoal() {
  return {
    id: newGoalId(),
    objective: '',
    phase: 'idle',
    maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
    roundsStarted: 0,
    blockedStreak: 0,
    blockedReason: null,
    activation: 'disarmed',
    currentRound: 0, // 正在派发的轮次（attempt），0 表示无
    // F5：暂停原因。没有它，「paused」无法区分真实用户抢占 / 插件回声误判 / 用户命令 /
    // 宿主取消，排查只能靠猜。空串=从未暂停或已恢复。
    pausedReason: '',
    pausedAt: 0,
    // 0.18.1 R2：抢占诊断（只记数，不进模型上下文）。非用户来源被挡下的次数与最后一次是什么。
    preemptIgnored: 0,
    lastIgnoredKind: '',
    lastIgnoredAt: 0,
    // 0.18.3 W0：G-INV 出口诊断。stallReason = 最近一次「不派发」的原因码；
    // nextKickAt = 已排定的点火定时器到期时刻（0=无定时器）；retryCount = 已用退避档位。
    stallReason: '',
    nextKickAt: 0,
    retryCount: 0,
  }
}

function newItemId() {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * v0.6.2：从归档 head 回灌板（纯函数，不碰 I/O）。
 * 触发条件：板为空，或归档 revision 比 KV 新——归档是 200ms 去抖写的，无条件覆盖会把板往回拽。
 * revision 取 max(state, archive)：版本号是用户可见的连续性指标，必须单调，绝不回到 0。
 */
export function mergeArchiveIntoState(state, archive, atMs = Date.now()) {
  if (!isObject(state) || !isArchive(archive)) return { adopted: false, reason: 'invalid' }
  const items = Array.isArray(archive.board && archive.board.items) ? archive.board.items : []
  if (items.length === 0) return { adopted: false, reason: 'empty-archive' }
  const archiveRev = Math.trunc(Number(archive.revision) || 0)
  const stateRev = Math.trunc(Number(state.revision) || 0)
  const emptyBoard = !Array.isArray(state.items) || state.items.length === 0
  if (!emptyBoard && archiveRev <= stateRev) return { adopted: false, reason: 'kv-newer' }
  const seqBase = Math.max(0, ...state.items.map((i) => Math.trunc(Number(i.order) || 0))) + 1
  state.items = items.map((item, index) => ({
    id: String(item.id || '') || newItemId(),
    title: String(item.title || '').slice(0, MAX_TITLE),
    status: STATUSES.has(item.status) ? item.status : 'todo',
    percent: Math.max(0, Math.min(100, Math.trunc(Number(item.percent) || 0))),
    current: String(item.current || '').slice(0, MAX_TEXT),
    next: String(item.next || '').slice(0, MAX_TEXT),
    approach: '',
    note: '',
    order: Number.isSafeInteger(item.order) ? item.order : seqBase + index,
    unit: typeof item.unit === 'string' ? item.unit : '',
    targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
    closedAt: Math.max(0, Math.trunc(Number(item.closedAt) || 0)),
    startedTurn: 0,
    updatedAt: Math.trunc(Number(archive.at) || atMs),
  }))
  // 归档只可能由「板已开」的会话写出（captureArchive 有 enabled 前置），所以接续时一并接续开关；
  // 否则冷启动后板有任务却静默（kickoff 被 isEnabled 挡住），用户仍要手动开板。
  if (archive.board && archive.board.enabled === true) state.enabled = true
  state.revision = Math.max(stateRev, archiveRev)
  state.userRevision = Math.max(Math.trunc(Number(state.userRevision) || 0), state.revision)
  state.agentSeenRevision = state.revision
  state.updatedAt = Math.trunc(Number(archive.at) || atMs)
  state.restoredFrom = {
    seq: Math.trunc(Number(archive.seq) || 0),
    revision: archiveRev,
    at: Math.trunc(Number(archive.at) || atMs),
    reason: String(archive.reason || ''),
    degraded: false,
    items: state.items.length,
  }
  return { adopted: true, reason: emptyBoard ? 'empty-board' : 'archive-newer', seq: state.restoredFrom.seq, revision: state.revision }
}

function summarize(items) {
  const total = items.length
  const counts = { done: 0, doing: 0, todo: 0, blocked: 0 }
  let sum = 0
  for (const item of items) {
    counts[item.status] += 1
    sum += item.percent
  }
  return {
    total,
    done: counts.done,
    doing: counts.doing,
    todo: counts.todo,
    blocked: counts.blocked,
    percent: total === 0 ? 0 : Math.round(sum / total),
  }
}

// ============================================================================
// v0.5.0：plan 文档解析（codeplan 的 tasks.md / checklist.md / spec.md）
//   纯函数、不读盘——读盘由 apply 闭包内的 scanPlan 负责，便于单测。
//   勾选态词表只有两种：[ ] 未完成、[x]/[X] 完成；其余标记（如 [~]）按未完成算，
//   但记 mark 原文交给上层，避免把模型自造标记当事实。
// ============================================================================

// 0.12.0 R5：真实 tasks.md 里 task id 的四种写法。顺序重要——先整行加粗，再裸 task，
// 再 `P0-1` 这种带连字符的短 id，最后才是 `t01`/`A3`。都要求 id 后面有分隔，
// 避免把 `taskforce` / `phase2` 这类正文词误当 id。
const TASK_ID_PATTERNS = [
  /^\*\*\s*(task(?:[._-]\d+)+)\s*\*\*\s*[:：]?\s*/i, // **task_0.1** 标题
  /^\*\*\s*(task(?:[._-]\d+)+)\s*(?:\s*[:：]\s*|\s+)/i, // **task_0.1 标题**
  /^(task(?:[._-]\d+)+)\s*(?:\s*[:：]\s*|\s+)/i, // task_0.1 标题 / task_1: 标题
  /^([A-Za-z]\d+-\d+)\s*(?:\s*[:：]\s*|\s+)/, // P0-1 标题
  /^([A-Za-z]{1,3}\d{1,3})\s*(?:\s*[:：]\s*|\s+)/, // t01 / T12 / A3
]

function normalizeTaskId(raw) {
  return String(raw || '').replace(/\*\*/g, '').trim().toLowerCase()
}

/**
 * 解析 tasks.md / checklist.md 的勾选结构。
 * 产出 { phases: [{ title, tasks: [{ id, key, kind, text, checked, mark, evidence, line }] }], counts }
 * 兼容：`## Phase 1: xxx` / `### 分组` / 无标题的裸列表（落到 phase=''）。
 *
 * 0.12.0 R5：task id 的识别面从「1–3 个字母 + 数字」扩到真实写法——
 *   `**task_0.1 标题**` / `task_0.1：标题` / `task_1: 标题` / `t01` / `T12` / `A3` / `P0-1`。
 * 没有 id 的行给稳定键 `L<行号>`（kind='loose'），让板↔task 的漂移至少能按行号报出来。
 * `id` 保持为空串，不污染既有摘要渲染；匹配用 `key`。
 */
function parseChecklistMarkdown(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const phases = []
  let current = { title: '', tasks: [] }
  phases.push(current)
  // `- [ ] t01 描述` 或 `* [x] 描述`；允许 0–3 层缩进
  const TASK_RE = /^(\s{0,6})[-*+]\s+\[([^\]]{0,3})\]\s*(.*)$/
  const HEAD_RE = /^(\s{0,3})(#{2,4})\s+(.+?)\s*$/
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const head = line.match(HEAD_RE)
    if (head) {
      const title = head[3].trim()
      if (title) {
        current = { title, tasks: [] }
        phases.push(current)
      }
      continue
    }
    const m = line.match(TASK_RE)
    if (!m) continue
    const mark = String(m[2] || '').trim()
    let body = String(m[3] || '').trim()
    if (!body) continue
    let id = ''
    // 顺序有讲究：先整行加粗的 `**task_0.1 标题**`，再裸 task，再短 id，最后 `P0-1`。
    // 全部要求 id 后面有分隔（空白/冒号/中文冒号）或行尾，避免把 `taskforce` 当 id。
    for (const re of TASK_ID_PATTERNS) {
      const hit = body.match(re)
      if (!hit) continue
      id = String(hit[1]).replace(/\*\*/g, '').trim()
      body = body.slice(hit[0].length).replace(/^\*\*\s*/, '').replace(/\s*\*\*$/, '').trim()
      break
    }
    id = normalizeTaskId(id)
    // 行尾证据：`✅（验证：…；2026-11-26）` / `✅ 证据…`
    let evidence = ''
    const evMatch = body.match(/\s*(?:✅|✓)\s*(?:（|\()?\s*(?:验证：)?\s*([^）)]*?)(?:）|\))?\s*$/)
    if (evMatch && evMatch[0].trim()) {
      // 只在勾选态成立时把尾巴当证据，避免把正文里的 ✅ 剥掉
      if (mark.toLowerCase() === 'x') {
        evidence = evMatch[1].trim().slice(0, 240)
        body = body.slice(0, evMatch.index).trim()
      }
    }
    current.tasks.push({
      id,
      key: id || `L${index + 1}`,
      kind: id ? 'task' : 'loose',
      text: body.slice(0, 400),
      checked: mark.toLowerCase() === 'x',
      mark,
      evidence,
      line: index + 1,
    })
  }
  const out = phases.filter((p) => p.title || p.tasks.length > 0)
  let total = 0
  let done = 0
  for (const p of out) {
    for (const t of p.tasks) {
      total += 1
      if (t.checked) done += 1
    }
  }
  return { phases: out, counts: { total, done, pending: total - done } }
}

/**
 * 板 ↔ tasks.md 的漂移（0.12.0 R5，纯函数）。
 * 关联优先级与 spec §3.2.3 一致：id 命中 → 标题全等 → 标题包含。
 *
 * 方向约定（避免 read 模式永久误报）：
 *  - `missing`：未勾 task 在板上找不到对应项（板漏了）；
 *  - `extra`：板项对不上任何 task（板多了）；
 *  - `doneMismatch`：文件已勾但板还没 done（文件领先于板；板 done 而文件未勾是
 *    planSync=read 的正常态，不算漂移，只有 sync 回勾才写文件）。
 */
function planNorm(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '')
}

/** 单条 task ↔ 单条板项的关联判定（id → 标题全等 → 足够长的标题包含）。 */
/** task id 的整 token 边界命中：`task_5` 不得命中 `task_50` / `task_5x`。 */
function idTokenHit(title, id) {
  const needle = planNorm(id)
  if (!needle || !title) return false
  let from = 0
  for (;;) {
    const at = title.indexOf(needle, from)
    if (at < 0) return false
    const after = title.charAt(at + needle.length)
    // id 由 [a-z0-9_.] 组成，下一字符仍属该集合即视为同号延伸（task_5 → task_50）。
    if (!after || !/[a-z0-9_.]/.test(after)) return true
    from = at + 1
  }
}

function taskMatchesItem(task, item) {
  if (!task || !item) return false
  const title = planNorm(item.title)
  if (!title) return false
  if (task.id && idTokenHit(title, task.id)) return true
  const body = planNorm(task.text)
  if (body && body === title) return true
  if (body.length < 4 || title.length < 4) return false
  return body.includes(title) || title.includes(body)
}

function buildPlanDrift(state, plan) {
  const items = Array.isArray(state && state.items) ? state.items : []
  const tasks = []
  for (const phase of (plan && plan.phases) || []) {
    for (const task of phase.tasks || []) tasks.push(task)
  }
  const used = new Set()
  const matched = new Map() // item.id → task
  const duplicated = [] // 同一 task 的第二条及以后板项（title）
  for (const item of items) {
    const title = planNorm(item.title)
    // ① id 命中优先：板项标题里带 task id（task_0.1 / t01 …）
    let hit = tasks.find((task) => !used.has(task.key) && task.id && idTokenHit(title, task.id))
    // ②/③ 标题全等 → 标题包含
    if (!hit) hit = tasks.find((task) => !used.has(task.key) && taskMatchesItem(task, item))
    // ④ 同号双份：宿主观察器按 tasks.md 补建的项与手建项措辞不同，会各配一条。
    //    第二条起指向同一个 task，记进 `duplicated` 而不是 `extra`——重复项是
    //    「板该合并」，不是「板多了个任务」；这样 `aligned` 不再被重复项打红。
    if (!hit) {
      const dup = tasks.find((task) => used.has(task.key) && taskMatchesItem(task, item))
      if (dup) {
        duplicated.push(String(item.title || ''))
        matched.set(item.id, dup)
        continue
      }
    }
    if (!hit) continue
    matched.set(item.id, hit)
    used.add(hit.key)
  }
  const missing = []
  for (const task of tasks) {
    if (task.checked || used.has(task.key)) continue
    missing.push(task.key)
  }
  const extra = items.filter((item) => !matched.has(item.id)).map((item) => String(item.title || ''))
  const doneMismatch = []
  for (const item of items) {
    const task = matched.get(item.id)
    if (!task) continue
    if (task.checked && item.status !== 'done') doneMismatch.push(task.key)
  }
  return {
    missing,
    extra,
    duplicated,
    doneMismatch,
    aligned: missing.length === 0 && extra.length === 0 && doneMismatch.length === 0,
    total: tasks.length,
    pending: tasks.filter((task) => !task.checked).length,
  }
}

/** spec.md 只取标题骨架（H1/H2 + 每节首行），避免整篇塞进助手输入。 */
function parseSpecOutline(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const sections = []
  let current = null
  for (const line of lines) {
    const head = line.match(/^(#{1,3})\s+(.+?)\s*$/)
    if (head) {
      current = { level: head[1].length, title: head[2].trim(), first: '' }
      sections.push(current)
      continue
    }
    if (current && !current.first) {
      const t = line.trim()
      if (t && !t.startsWith('|') && !t.startsWith('>') && !t.startsWith('```')) current.first = t.slice(0, 200)
    }
  }
  return sections.slice(0, 16)
}

/** 一份 plan 文档的稳定指纹：mtime + size（不含路径——Windows 盘符冒号会污染切分）。 */
function planFileStamp(file) {
  try {
    const st = fs.statSync(file)
    return { stamp: `${Math.round(st.mtimeMs)}:${st.size}`, mtime: Math.round(st.mtimeMs) }
  } catch (_err) {
    return null
  }
}

// —— cwd 三路兜底（实测：cwd 在 session 事件**顶层**，不是 header 里）——
// 原 markLineage / task.project 只读 session.header.cwd，实测恒空，等于一直没生效。
function sessionCwd(session) {
  try {
    if (!session) return ''
    const hd = session.header && typeof session.header === 'object' ? session.header : null
    const candidates = [hd && hd.cwd, session.cwd, hd && hd.workspace, session.workspace]
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch (_err) {}
  return ''
}

/** `<cwd>/.agents/plans` 下的候选计划目录（必须有勾选类文件才算）。 */
const PLAN_DIR_CACHE_TTL = 15000
const planDirCache = new Map() // cwd -> { at, list }
function planDirCandidates(cwd) {
  if (!cwd) return []
  // 大仓（>20 份计划）每请求 readdir+stat 一次太贵：短 TTL 记忆候选表。
  // 小目录（单测/单计划）不缓存，避免测试里刚建/删文件看不到。
  const cached = planDirCache.get(cwd)
  if (cached && cached.list.length > 20 && Date.now() - cached.at < PLAN_DIR_CACHE_TTL) return cached.list
  const root = path.join(cwd, PLAN_DIR)
  let names = []
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch (_err) {
    return []
  }
  const out = []
  for (const name of names) {
    const dir = path.join(root, name)
    // 只有 spec.md 的计划（还没拆任务）不能当候选：没有勾选表可喂，也没法回勾。
    const info = planCheckFileOf(dir)
    if (!info) continue
    out.push({ slug: name, dir, stamp: info.stamp, mtime: info.mtime, source: info.source, file: info.file })
  }
  const sorted = out.sort((a, b) => b.mtime - a.mtime)
  planDirCache.set(cwd, { at: Date.now(), list: sorted })
  return sorted
}
/** 计划目录的「任务事实源」：tasks.md 优先；没有 tasks.md 才 fallback 到 checklist.md。
 *  0.12.0 R5：这是单源化的唯一判定点——选计划、读任务、回勾都用它，不再各自 find。 */
function planCheckFileOf(dir) {
  for (const f of PLAN_CHECK_FILES) {
    const info = planFileStamp(path.join(dir, f))
    if (!info) continue
    return { file: f, source: f === 'tasks.md' ? 'tasks' : 'checklist', stamp: info.stamp, mtime: info.mtime }
  }
  return null
}

/** 计划正文（任务事实源文件；不含 spec.md——spec 是背景，不参与打分与计数）。 */
function planBodyOf(dir) {
  const check = planCheckFileOf(dir)
  if (!check) return ''
  try {
    return fs.readFileSync(path.join(dir, check.file), 'utf8')
  } catch (_err) {
    return ''
  }
}

/**
 * 选计划目录：显式 slug 优先（必须存在），否则按「板内任务标题 + 本轮用户原话」与
 * 计划任务表正文的**IDF 加权**词重叠挑最贴的一份。
 *
 * 0.12.0 R1：旧版逐字切中文 + 除以 token 总数，实测任何中文计划都拿 0.74–0.94，
 * 阈值形同虚设，最后退化成「mtime 最新」。新版：
 *  - token 用 2-gram/3-gram，不做单字（单字在任何中文计划里都命中）；
 *  - 每个 token 按 df 加权（log(1+N/df)），只在少数计划里出现的词才有分辨力；
 *  - 三态返回 hit / ambiguous / none，**歧义不回退 mtime**——宁可不喂也不喂错。
 */
function boardTokens(items, extraText) {
  const words = new Set()
  const add = (raw) => {
    const title = String(raw || '')
    if (!title) return
    const lower = title.toLowerCase()
    // ASCII 词：2+ 字母数字（slug 里的 - / _ 当分隔，不拼成一个大 token）
    for (const w of lower.match(/[a-z0-9]{2,}/g) || []) words.add(w)
    // 编号 token（task_0.1 / task-1.2 / t01 / p0）：板项与 task 表之间的强信号
    for (const w of lower.match(/(?:task|t|p|phase)[-_ ]?\d+(?:[._-]\d+)*/g) || []) words.add(w)
    // 版本/编号串（0.25.0-rc.1 / 1.15.5）：整体保留，拆散后没有分辨力
    for (const w of lower.match(/\d+(?:[._-][a-z0-9]+)+/g) || []) words.add(w)
    // CJK 连续段：2-gram + 3-gram。段短于 2 时整段保留（单字成段很罕见，如「图」）
    for (const seg of lower.match(/[\u4e00-\u9fff]+/g) || []) {
      if (seg.length < 2) {
        words.add(seg)
        continue
      }
      for (const n of [2, 3]) {
        for (let i = 0; i + n <= seg.length; i += 1) words.add(seg.slice(i, i + n))
      }
    }
  }
  for (const item of Array.isArray(items) ? items : []) add(item && item.title)
  add(extraText)
  return words
}

/** 单目录的等权命中率（导出给旧用例与排障用；pickPlanDir 内部走 IDF 版）。 */
function planDirScore(dir, tokens) {
  if (!tokens || !tokens.size) return 0
  const lower = planBodyOf(dir).toLowerCase()
  if (!lower) return 0
  let hit = 0
  for (const w of tokens) if (lower.includes(w)) hit += 1
  return hit / tokens.size
}

/** IDF 加权打分：score = Σ(w·hit)/Σw（只统计至少在一份计划里出现过的 token）。 */
function scorePlanCandidates(list, tokens) {
  const bodies = list.map((cand) => planBodyOf(cand.dir).toLowerCase())
  const n = list.length
  const df = new Map()
  for (const t of tokens || []) {
    let count = 0
    for (const body of bodies) if (body.includes(t)) count += 1
    if (count > 0) df.set(t, count)
  }
  let wsum = 0
  const weights = []
  for (const [t, d] of df) {
    const w = Math.log(1 + n / d)
    weights.push([t, w])
    wsum += w
  }
  return list.map((cand, i) => {
    if (wsum <= 0) return { cand, score: 0, hits: 0 }
    let score = 0
    let hits = 0
    for (const [t, w] of weights) {
      if (!bodies[i].includes(t)) continue
      score += w
      hits += 1
    }
    return { cand, score: score / wsum, hits }
  })
}

// R1 阈值：绝对分 + 领先次名的差值。改完先跑 fixture 看真实值再定（见 test/plan-pick-regression.test.mjs）。
const PLAN_PICK_MIN_SCORE = 0.45
const PLAN_PICK_MIN_LEAD = 0.15

function pickPlanDir(cwd, preferredSlug, boardItems, extraText) {
  const list = planDirCandidates(cwd)
  if (!list.length) return { kind: 'none', candidates: [] }
  const want = String(preferredSlug || '').trim()
  if (want) {
    const hit = list.find((x) => x.slug === want)
    // 显式绑了但目录没了：宁可不喂，也不悄悄换成别的计划
    return hit ? { kind: 'hit', hit, bound: true, candidates: [] } : { kind: 'none', bound: true, candidates: [] }
  }
  // 只有一个候选时不存在选错的可能：命中它，不为了打分把唯一计划也丢掉。
  if (list.length === 1) return { kind: 'hit', hit: list[0], candidates: [] }
  const tokens = boardTokens(boardItems, extraText)
  const scored = scorePlanCandidates(list, tokens).sort((a, b) => b.score - a.score)
  const top = scored[0]
  const runner = scored[1]
  const topScore = top ? top.score : 0
  const lead = topScore - (runner ? runner.score : 0)
  const candidates = scored
    .filter((x) => x.score > 0)
    .slice(0, 5)
    .map((x) => ({ slug: x.cand.slug, score: Math.round(x.score * 1000) / 1000 }))
  if (top && topScore >= PLAN_PICK_MIN_SCORE && lead >= PLAN_PICK_MIN_LEAD) {
    return { kind: 'hit', hit: top.cand, candidates }
  }
  return {
    kind: 'ambiguous',
    candidates: candidates.length ? candidates : list.slice(0, 5).map((x) => ({ slug: x.slug, score: 0 })),
  }
}

function readCapped(file, maxBytes) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size <= 0) return ''
    const cap = Math.max(4096, Number(maxBytes) || 48 * 1024)
    if (st.size <= cap) return readJsonText(file)
    // 超大文件只读前 cap 字节（勾选表头通常在前部；截断由上层标注）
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

// —— v0.3.0：板 → 官方 todo 的纯映射 ——
// 0.18.0 R2：委托 mirror.buildMirror——状态优先选片（doing 不再被条数预算挤出窗口）、
// 富 content（百分比/当前动作/阻塞）、仅首条 doing → in_progress、content 去重。
function boardToTodos(state, maxItems, opts) {
  return buildMirror(state, maxItems, { rich: Boolean(opts && opts.rich) }).todos
}

// 稳定内容哈希（顺序敏感）：同一批 todos 同值，顺序变化不同值。
function hashTodos(todos) {
  const stable = JSON.stringify((Array.isArray(todos) ? todos : []).map((t) => [String(t && t.content || ''), String(t && t.status || '')]))
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < stable.length; i += 1) {
    const c = stable.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0
    h2 = Math.imul(h2 + c + i, 2246822519) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

/**
 * 0.13.0-rc.4 R1：镜像预算纯函数。
 * limit = 调用方配置上限（0 = MIRROR_MAX_ITEMS），再与板项数取 min；
 * truncated=true 表示板项数超过 limit（多余项不进官方 todo，必须显式上报）。
 */
// 0.18.0 R2：写板收据用的板指纹（只看身份/标题/状态/百分比，含 order 排序）。
// 同一块板反复写同样内容 → 同值，方便调用方判断「这次写到底改变了什么」。
function boardDigest(items) {
  const stable = JSON.stringify((Array.isArray(items) ? items : [])
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .map((item) => [String(item.id || ''), String(item.key || ''), String(item.title || ''), String(item.status || ''), Math.trunc(Number(item.percent) || 0)]))
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < stable.length; i += 1) {
    const c = stable.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0
    h2 = Math.imul(h2 + c + i, 2246822519) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

function mirrorBudget(state, cfgRef) {
  const total = Array.isArray(state && state.items) ? state.items.length : 0
  const configured = Math.trunc(Number(cfgRef && cfgRef.todo && cfgRef.todo.maxMirrorItems) || 0)
  const ceiling = configured > 0 ? Math.min(configured, MIRROR_MAX_ITEMS) : MIRROR_MAX_ITEMS
  const limit = Math.min(total, ceiling)
  // 0.18.0 R2：预算必须自报被隐藏项的状态分布（调用方/面板据此区分「没有」与「被截断」）。
  const { hiddenByStatus } = selectMirrorItems(state, limit)
  return { limit, total, truncated: total > limit, hiddenByStatus }
}

// 0.18.0 R2：镜像回灌纯函数（模块级导出以便断言回环；调用方在 apply() 内）。
export function todoItemsToBoardChanges(state, todos, opts) {
  const byTitle = new Map()
  for (const item of state.items) {
    const title = normalizeIdentityTitle(item.title, MAX_TITLE)
    if (title && !byTitle.has(title)) byTitle.set(title, item)
  }
  const titleKeys = [...byTitle.keys()]
  // 镜像 content 上限 120 字，长标题会被截断；回灌时用「解析出的标题是板上标题的前缀」兜底命中，
  // 太短的标题不做前缀匹配（避免「B9」这类前缀吞掉多条）。
  const matchItem = (title) => {
    const exact = byTitle.get(title)
    if (exact) return exact
    if (title.length < 8) return undefined
    let hit
    for (const key of titleKeys) {
      if (!key.startsWith(title)) continue
      if (hit) return undefined
      hit = byTitle.get(key)
    }
    return hit
  }
  const changes = []
  const seen = new Set()
  for (const t of Array.isArray(todos) ? todos : []) {
    if (changes.length >= MAX_CHANGES) break
    if (!isObject(t)) continue
    // 0.18.0 R2：先解析富镜像串（title · % · 当前：… · 阻塞），再归一标题命中；
    // 解析失败（无标题）不猜，交既有 reconcile/漂移裁决。
    const parsed = parseMirrorContent(text(String(t.content ?? ''), MAX_TITLE + 48))
    const title = normalizeIdentityTitle(parsed.title, MAX_TITLE)
    if (!title || seen.has(title)) continue
    seen.add(title)
    const st = String(t.status || '')
    // 官方槽位只有 completed/in_progress/pending：doing 镜像带百分比、blocked 镜像带「阻塞」，
    // 回环时据此还原状态，避免把其余 doing 降级成 todo。
    const status = st === 'completed' ? 'done'
      : st === 'in_progress' ? 'doing'
        : parsed.blocked ? 'blocked'
          : parsed.percent !== undefined ? 'doing'
            : 'todo'
    const existing = matchItem(title)
    if (existing) {
      const change = { id: existing.id, status }
      if (status === 'doing' && parsed.percent !== undefined && parsed.percent !== existing.percent) change.percent = parsed.percent
      changes.push(change)
    } else {
      const change = { title, status }
      if (status === 'doing' && parsed.percent !== undefined) change.percent = parsed.percent
      changes.push(change)
    }
  }
  // R2：删除只在显式 prune 时发生，且跳过用户手改项。
  // 0.18.1 R3：镜像不完整（incoming 条数少于板项数）时一律不 prune——缺席项可能是被上限
  // 让位的 done，删掉就是「静默丢板」。这条判定挂在纯函数里，调用方漏判也不会误删。
  const mirrorCompleteInput = Array.isArray(todos) && todos.length >= state.items.length
  if (opts && opts.prune === true && mirrorCompleteInput) {
    for (const item of state.items) {
      if (changes.length >= MAX_CHANGES) break
      const itemTitle = normalizeIdentityTitle(item.title, MAX_TITLE)
      if (seen.has(itemTitle) || [...seen].some((t) => t.length >= 8 && itemTitle.startsWith(t))) continue
      if (item.updatedBy === 'user') continue
      changes.push({ id: item.id, remove: true })
    }
  }
  return changes.slice(0, MAX_CHANGES)
}

// 0.13.0-rc.4 R2：只有镜像完整覆盖板时，缺席项才等于被删。
function mirrorComplete(state, incoming) {
  const m = todoMirrorOf(state)
  if (!m || m.unsupported || m.truncated) return false
  return Array.isArray(incoming) && incoming.length >= (Array.isArray(state && state.items) ? state.items.length : 0)
}

function todoMirrorOf(state) {
  const m = state && state.todoMirror
  if (!isObject(m)) return null
  return {
    hash: typeof m.hash === 'string' ? m.hash : '',
    at: finiteNumber(m.at) ?? 0,
    count: finiteNumber(m.count) ?? 0,
    total: finiteNumber(m.total) ?? finiteNumber(m.count) ?? 0,
    truncated: m.truncated === true,
    unsupported: m.unsupported === true,
    error: typeof m.error === 'string' ? m.error : '',
    // 0.18.0 R2：镜像自证字段（旧存储缺省 0 / 全零，不影响旧客户端）。
    listed: finiteNumber(m.listed) ?? finiteNumber(m.count) ?? 0,
    hiddenByStatus: normalizeHiddenByStatus(m.hiddenByStatus),
    // 0.18.1 R3：让位（被上限挡掉的 done）——让模型读到「被隐藏」而不是「被删除」。
    evicted: Array.isArray(m.evicted)
      ? m.evicted.slice(0, 8).map((entry) => ({
        id: String((entry && entry.id) || ''),
        key: String((entry && entry.key) || ''),
        title: String((entry && entry.title) || ''),
      }))
      : [],
    evictedTotal: finiteNumber(m.evictedTotal) ?? (Array.isArray(m.evicted) ? m.evicted.length : 0),
  }
}

// 0.18.0 R1：key 是身份，title 只是显示字段。旧板一次性补算并保证唯一（冲突加 -2/-3 后缀），
// 按 (order,id) 的稳定顺序分配——同一份板反复读取得到同一组 key，改名不重算。
function ensureItemKeys(items) {
  const ordered = [...items].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id || '').localeCompare(String(b.id || '')))
  const used = new Set()
  for (const item of ordered) {
    let key = typeof item.key === 'string' ? item.key.trim() : ''
    if (!key) {
      key = deriveKey({ planTaskId: item.planTaskId, title: item.title })
      item.key = key
    }
    if (!used.has(key)) {
      used.add(key)
      continue
    }
    let suffix = 2
    while (used.has(`${key}-${suffix}`)) suffix += 1
    item.key = `${key}-${suffix}`
    used.add(item.key)
  }
}

function normalizeItems(items) {
  items.sort((a, b) => a.order - b.order || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))
  items.forEach((item, index) => {
    item.order = index
  })
  ensureItemKeys(items)
  // 0.18.0 R4（Phase 6）：legacy 项没有 percentChangedAt 时以 updatedAt 为准。
  // 只补缺省值、不回写来源时间：读旧储存不会把「多久没推进」判成「刚刚推进」。
  for (const item of items) {
    if (!(Number(item.percentChangedAt) > 0)) item.percentChangedAt = Number(item.updatedAt) || 0
  }
}

function codedError(code, message, details) {
  const error = new Error(message)
  error.code = code
  if (isObject(details)) error.details = details
  return error
}

// 0.18.0 R2：写板失败的结构化形态。约定「工具失败是返回值」——execute 捕获后回
// {ok:false, effectState:'failed', error:{code,message,details}}：模型读到 code 与候选
// 才能一次改对；裸 throw 只会被宿主压成一句 tool call failed。
// 附带 snapshot 摘要（revision/summary）——失败时也看得到板当前状态。
function boardFail(code, message, details, state) {
  const error = codedError(code, message, details)
  if (state && Array.isArray(state.items)) {
    error.snapshot = { revision: state.revision, summary: summarize(state.items.map(itemView)) }
  }
  return error
}

// 0.18.0 R2：把任意写板失败折成工具返回值（unknown 错误也兜住，套上 BAD_ARGUMENTS）。
function boardFailureOf(error) {
  const code = error && typeof error.code === 'string' && error.code ? error.code : 'BAD_ARGUMENTS'
  const message = error instanceof Error ? error.message : String(error)
  const result = { ok: false, effectState: 'failed', warnings: [], error: { code, message } }
  if (error && isObject(error.details)) result.error.details = error.details
  if (error && isObject(error.snapshot)) {
    result.revision = error.snapshot.revision
    result.summary = error.snapshot.summary
  }
  return result
}

function normalizedKey(value) {
  return String(value ?? '').trim().slice(0, 120)
}

// 新增时确定 key：调用方显式给的优先（同一件事在别处已有身份时沿用），否则派生一次后不再重算。
function adoptRequestedKey(change, title) {
  const wanted = normalizedKey(change.key)
  return wanted || deriveKey({ planTaskId: change.planTaskId, title })
}

// ID_NOT_FOUND 的可执行形态：带上 2–3 个近似候选（id + title），让调用方下一次就能改对。
function idNotFound(state, change, { remove = false } = {}) {
  const wantedId = typeof change.id === 'string' ? change.id.trim() : ''
  const wantedKey = normalizedKey(change.key)
  const wantedTitle = typeof change.title === 'string' ? change.title.trim() : ''
  const near = wantedTitle ? suggestSimilar(state.items, wantedTitle, 3) : []
  const wanted = wantedId || wantedKey || wantedTitle || '(未提供 id/title)'
  // 删除路径保留旧文案前缀「找不到要删除的任务」，外部诊断与既有断言依赖它。
  const base = remove
    ? `找不到要删除的任务：${wanted}`
    : wantedId
      ? `找不到 id 为「${wantedId}」的任务；若要新增请同时提供 title（新增时 id 可省略，或与 title 一起传以固定 id）`
      : wantedKey
        ? `找不到 key 为「${wantedKey}」的任务；请用 id 或 title 指定，或带 title 新增`
        : '新增任务必须提供 title；更新任务必须提供 id、key 或精确 title'
  const message = near.length ? `${base}。近似候选：${near.map((c) => `${c.id}「${c.title}」`).join('；')}` : base
  return codedError('ID_NOT_FOUND', message, { id: wantedId, key: wantedKey, title: wantedTitle, candidates: near })
}

function normalizeHiddenByStatus(raw) {
  const out = { doing: 0, blocked: 0, todo: 0, done: 0 }
  if (!isObject(raw)) return out
  for (const status of Object.keys(out)) out[status] = Math.max(0, Math.trunc(Number(raw[status]) || 0))
  return out
}

function itemView(item) {
  return {
    id: item.id,
    // 0.18.0 R1：身份随快照外露，模型下一轮可直接用 key 更新。
    key: typeof item.key === 'string' ? item.key : '',
    title: item.title,
    status: item.status,
    percent: item.percent,
    current: item.current,
    next: item.next,
    approach: item.approach || '',
    note: item.note,
    group: item.group,
    order: item.order,
    updatedAt: item.updatedAt,
    updatedBy: item.updatedBy,
    // 0.18.0 R4（Phase 6）：进度最后推进时间（legacy 项回退 updatedAt），面板/模型据此判落伍。
    percentChangedAt: Math.trunc(Number(item.percentChangedAt) || Number(item.updatedAt) || 0),
    // 0.13.0-rc.4 R5：goal 轮最后触碰轮次（旧存储缺省 0）。
    touchedRound: Math.trunc(Number(item.touchedRound) || 0),
    // v0.7.0 R2：只追加字段（锚点版本仍为 1），前端据此决定该条是否可挂子进度条。
    isDownload: isDownloadItem(item),
  }
}

function compactValue(value) {
  if (value === undefined) return null
  if (typeof value === 'string' && value.length > 240) return `${value.slice(0, 240)}…`
  return value
}

function fieldLabel(field) {
  return (
    {
      title: '标题',
      status: '状态',
      percent: '百分比',
      current: '当前动作',
      next: '下一步',
      approach: '思路与实现',
      note: '备注',
      group: '分组',
      order: '顺序',
    }[field] || field
  )
}

function describeChange(change) {
  if (change.kind === 'add') {
    const details = (change.fields || [])
      .filter((field) => field.field !== 'order')
      .map((field) => `${fieldLabel(field.field)}=${JSON.stringify(compactValue(field.to))}`)
      .join('，')
    return `- [${change.itemId}] 新增任务「${change.title}」${details ? `（${details}）` : ''}`
  }
  if (change.kind === 'remove') {
    return `- [${change.itemId}] 删除任务「${change.title}」`
  }
  const fields = (change.fields || [])
    .filter((field) => field.field !== 'order')
    .map(
      (field) =>
        `${fieldLabel(field.field)}：${JSON.stringify(compactValue(field.from))} → ${JSON.stringify(compactValue(field.to))}`,
    )
    .join('；')
  return `- [${change.itemId}] 「${change.title}」${fields ? `：${fields}` : ''}`
}

// ============================================================================
// 时间引擎工具（widget fork；仅 board 关闭的回落路径才用关键词猜测）
// ============================================================================

function readJsonText(file) {
  // 去 BOM：PowerShell 5.1 写出的 efbbbf 会让 JSON.parse 直接抛——表现为"文件明明在读不到"。
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
}

const lastGoodByKey = new Map()
let lastGoodAt = 0

function parseProgressFile(file, key) {
  try {
    const parsed = JSON.parse(readJsonText(file))
    if (parsed && typeof parsed === 'object' && typeof parsed.task === 'string' && Array.isArray(parsed.stages)) {
      // v0.5.0：可选 steps（步骤名数组，与 stages 同义但更贴近任务表）与 group 透传，
      // 供迷你条按步骤渲染；老上报没有这两个字段时保持原形状，零迁移成本。
      if (!Array.isArray(parsed.steps) && Array.isArray(parsed.stages)) parsed.steps = parsed.stages
      if (typeof parsed.group !== 'string') parsed.group = ''
      lastGoodByKey.set(key, parsed)
      lastGoodAt = Date.now()
      return parsed
    }
  } catch (err) {
    // 只在"文件存在但读坏了"时兜底；文件被删要立刻消失（与鲸程行为一致）
    if (err && err.code !== 'ENOENT') {
      const prev = lastGoodByKey.get(key)
      if (prev && Date.now() - lastGoodAt < BAD_READ_GRACE_MS) return prev
    }
    lastGoodByKey.delete(key)
  }
  return null
}

// 鲸程兼容层：读 $DSH_HOME/dsh-progress/<sid>.json 上报（板关闭时的增强层）。
// activeSids：调用方传入的活跃会话集合（本函数在模块级，不能直接引用 apply 闭包里的
// states/taskMap——那次越界引用会让 /dsh-progress/status 整条路由抛错）。
function readFileTasks(activeSids) {
  const out = []
  const active = activeSids instanceof Set ? activeSids : new Set()
  let names = []
  try {
    names = fs.readdirSync(PROGRESS_DIR).filter((n) => n.endsWith('.json'))
  } catch (_err) {
    names = []
  }
  for (const name of names) {
    const full = path.join(PROGRESS_DIR, name)
    const parsed = parseProgressFile(full, full)
    if (parsed) out.push({ ...parsed, reportId: parsed.session ? String(parsed.session) : name.replace(/\.json$/, ''), source: 'dir' })
  }
  // 24 小时未更新的分文件顺手清理（活跃会话个位数，逐次 stat 可忽略）
  // v0.5.0 修正：**不得删掉还在跑的会话的上报文件**。旧逻辑只看 mtime，把「常驻
  // 会话超过 24h 没更新进度文件」与「过期垃圾」混为一谈——那次清理会直接顶掉
  // 用户正看着的任务条。现在只有「文件里声明的 session 不在活跃集合里」才允许删。
  for (const name of names) {
    const full = path.join(PROGRESS_DIR, name)
    try {
      const st = fs.statSync(full)
      if (Date.now() - st.mtimeMs <= PROGRESS_DIR_KEEP_MS) continue
      const parsed = parseProgressFile(full, full)
      const declared = parsed && parsed.session ? String(parsed.session) : ''
      const stem = name.replace(/\.json$/, '')
      if ((declared && active.has(declared)) || active.has(stem)) continue
      fs.unlinkSync(full)
      lastGoodByKey.delete(full)
    } catch (_err) {}
  }
  const legacy = parseProgressFile(PROGRESS_FILE, PROGRESS_FILE)
  if (legacy) out.push({ ...legacy, reportId: legacy.session ? String(legacy.session) : 'legacy', source: 'legacy' })
  return out
}

function textOf(msg) {
  try {
    if (!msg) return ''
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join(' ')
        .trim()
    }
    if (typeof msg.content === 'string') return msg.content.trim()
    return ''
  } catch (_err) {
    return ''
  }
}

const TITLE_MAP = [
  [/修|bug|报错|错误|不行|失败|坏了|出问题|异常|打不开/, '问题修复'],
  [/开发|实现|做|写|加一个|新增|功能|插件|脚本|搭|改|修改|优化|完善/, '功能开发'],
  [/为什么|原因|分析|查|排查|看看|看一下/, '问题分析'],
  [/整理|分类|移动|清理|重命名|归档|归纳/, '文件整理'],
  [/安装|部署|配置|接入/, '安装部署'],
  [/测试|验证|检查|试用/, '测试验证'],
  [/总结|回顾|复盘/, '总结'],
  [/方案|建议|怎么办|怎么弄|如何|怎么处理|给点/, '方案咨询'],
  [/\b(fix|bug|error|broken|crash|fail(ed|ure)?)\b/i, '问题修复'],
  [/\b(implement|add|build|create|feature|write|refactor)\b/i, '功能开发'],
  [/\b(why|analy[sz]e|investigate|check|debug|look into|figure out)\b/i, '问题分析'],
  [/\b(clean|organi[sz]e|sort|move|rename|archive)\b/i, '文件整理'],
  [/\b(install|deploy|setup|configure|migrate)\b/i, '安装部署'],
  [/\b(test|verify|validate|smoke)\b/i, '测试验证'],
  [/\b(summary|summari[sz]e|retro|retrospective|review)\b/i, '总结'],
  [/\b(plan|proposal|approach|options|how (do|to))\b/i, '方案咨询'],
]

function summarizeTitle(text) {
  const raw = String(text || '').trim()
  if (!raw) return '新任务'
  for (const [re, label] of TITLE_MAP) {
    if (re.test(raw)) return label
  }
  let t = raw
  t = t.replace(/^(请你帮我|请你|帮我|麻烦你|麻烦|请|帮我一下|帮忙|能不能|可不可以|你给我|你帮我|你来|给我|你觉得|你怎么|你告诉我|那你|那你觉得|我想|我要)/, '')
  t = t.replace(/[。！!？?\s,，]+$/, '')
  t = t.trim()
  if (!t) return '新任务'
  const stop = t.search(/[。！!？?]/)
  if (stop > 0) t = t.slice(0, stop)
  if (t.length > 20) {
    if (/^[\x20-\x7E]*$/.test(t)) {
      const cut = t.slice(0, 20)
      const sp = cut.lastIndexOf(' ')
      t = (sp > 8 ? cut.slice(0, sp) : cut).trim() + '…'
    } else {
      t = t.slice(0, 20) + '…'
    }
  }
  return t
}

// 子智能体任务名不走 TITLE_MAP 归类（否则全叫"问题修复"分不清谁是谁），优先派发 label。
function summarizeSubTitle(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim()
  if (!raw) return '子任务'
  let t = raw.replace(/^(请你帮我|请你|帮我|麻烦你|麻烦|请|帮我一下|帮忙|能不能|可不可以|你给我|你帮我|你来|给我)/, '').trim()
  const stop = t.search(/[。！!？?\n]/)
  if (stop > 0) t = t.slice(0, stop)
  if (t.length > 24) t = t.slice(0, 24) + '…'
  return t || '子任务'
}

// 自动阶段模板：仅 board 关闭时兜底显示（标注"自动估计"），锚点不吃这条。
function guessStages(text) {
  const t = String(text || '')
  if (/修|bug|报错|错误|不行|失败|异常|打不开/.test(t)) return ['定位问题', '实施修复', '验证结果']
  if (/开发|实现|功能|插件|脚本|新增|搭建/.test(t)) return ['实现', '验证', '收尾']
  if (/为什么|原因|分析|排查|查|看看/.test(t)) return ['收集信息', '分析原因', '给出结论']
  if (/整理|分类|清理|移动|归档|归纳/.test(t)) return ['盘点现状', '分类处理', '校验交付']
  if (/方案|建议|怎么办|怎么弄|如何/.test(t)) return ['分析需求', '拟定方案', '交付方案']
  if (/安装|部署|配置|接入/.test(t)) return ['准备', '执行安装', '验证生效']
  return ['处理中', '收尾']
}

// 内置先验：1481 个真实 turn 实测，"跑到第 N 步时之后通常还要多久（秒）"。
const ETA_PRIOR = [
  [1, 2, 66, 234],
  [2, 3, 55, 240],
  [3, 5, 60, 300],
  [5, 10, 72, 294],
  [10, 16, 66, 306],
  [16, 26, 138, 618],
  [26, Infinity, 186, 618],
]

function priorFor(step) {
  const s = Math.max(1, Math.floor(Number(step) || 1))
  for (const r of ETA_PRIOR) if (s >= r[0] && s < r[1]) return { p50: r[2], p75: r[3] }
  return { p50: 180, p75: 900 }
}

let statsCache = null
let statsDirty = false
let statsLastWrite = 0

function loadStats() {
  if (statsCache) return statsCache
  try {
    const p = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'))
    statsCache = p && Array.isArray(p.samples)
      ? p.samples.filter((x) => x && isFinite(x.s) && isFinite(x.r)).slice(-STATS_MAX)
      : []
  } catch (_err) {
    statsCache = []
  }
  return statsCache
}

// 本机样本够 20 条/桶就用本机分位数，否则退回内置先验。
function learnedFor(step) {
  try {
    const s = Math.max(1, Math.floor(Number(step) || 1))
    const bucket = ETA_PRIOR.find((r) => s >= r[0] && s < r[1])
    if (!bucket) return null
    const arr = loadStats()
      .filter((x) => x.s >= bucket[0] && x.s < bucket[1])
      .map((x) => x.r)
      .sort((a, b) => a - b)
    if (arr.length < 20) return null
    return { p50: arr[Math.floor(arr.length * 0.5)], p75: arr[Math.floor(arr.length * 0.75)], n: arr.length }
  } catch (_err) {
    return null
  }
}

function recordSamples(rows) {
  if (!Array.isArray(rows) || !rows.length) return
  const all = loadStats()
  for (const r of rows) all.push(r)
  while (all.length > STATS_MAX) all.shift()
  statsCache = all
  statsDirty = true
}

function flushStats() {
  if (!statsDirty) return
  const now = Date.now()
  if (now - statsLastWrite < 15000) return
  statsLastWrite = now
  statsDirty = false
  try {
    const tmp = STATS_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: now, samples: statsCache }))
    fs.renameSync(tmp, STATS_FILE)
  } catch (_err) {}
}

// ============================================================================
// apply
// ============================================================================

const DEFAULT_CONFIG = {
  protocolHint: false, // 板关闭会话的文件上报协议注入开关（0.9.2 起默认关：没管理不注入）
  goalResumeOnLoad: true, // 重启/重新挂载会话时给 armed 目标补一次续轮点火
  pollMs: 1000,
  doneHoldMs: 30000,
  doneKeepMs: 120000,
  maxTasks: 64,
  // 观察者（给主工作模型看"最近输出+清单"，板滞后就及时补/催）
  // 0.13.0：停滞阈值（默认值与旧硬编码常量逐一等价）。
  staleMs: STALE_MS,
  idleEndMs: IDLE_END_MS,
  fileStaleMs: FILE_STALE_MS,
  observer: {
    enabled: true,
    detail: 'lean', // lean（默认）= 清单 + 权威 todo 一行 + 极简滞后提示；full = 0.10.x 完整块
    maxIdleSteps: 6, // 模型超过 N 步未写板 → 观察块升级为催办
    maxIdleMs: 3 * 60 * 1000, // 或超过 N 毫秒未写板
    autoSyncCurrent: true, // 观察者本人用事实性最近动作自动刷 doing 项的 current
    heartbeatMaxMs: 100 * 1000, // 0.14.0：板静默 ≥100s 必查一次（时间上限）
    heartbeatSteps: 3, // 0.14.0：距上次写板 ≥3 步必查一次（步数下限）
    autoSyncThrottleMs: 20 * 1000, // 0.14.0：两次自补的最小间隔，防快步骤连发刷屏（心跳边界见上）
    maxOutputs: 2,
    maxTools: 3,
    maxItems: 12,
    refreshMs: 100 * 1000, // 0.10.0：90s→100s，观察块文本防抖窗口（板 rev 与同步档位不变时窗口内零快照新增）
    emitSalience: 0.8, // 0.10.0：显著性门阈值（0..1）；0=关闭门退回每窗重渲染
    escalateMismatchCount: 3, // 0.13.0：大幅不符升级阈值（0=关闭升级）
  },
  // v0.3.0：板 → 官方 todo 镜像与冲突裁决。默认 reconcile；不想要行为变更可在设置页关。
  todoSync: 'reconcile', // off | mirror | reconcile
  todo: { maxReconcileIntervalMs: 60_000, mirrorThrottleMs: 200, maxMirrorItems: 0 },
  // v0.5.0：plan 文档（codeplan 的 spec/tasks/checklist）喂给任务管理 LLM。
  //   off  = 完全不读盘
  //   read = 读 + 解析 + 喂助手 + 观察块摘要（默认；只读，不动用户文件）
  //   sync = read + 板项完成时回勾 tasks.md（会写用户文件，需用户显式开启）
  planSync: 'read', // off | read | sync
  plan: {
    maxFiles: 3,
    maxBytes: 48 * 1024,
    maxTasks: 40,
    rescanMs: 5000,
    echoBack: true,
    // 0.12.0 R1/R5
    autoBind: true,
    boardProject: 'suggest', // off | suggest | auto
    taskGate: true,
    titleAdopt: true,
  },
  // 0.12.0 R3/R4：超长回合 goal 建议 / 段预算 / 收段整理 / 失败诊断日志
  goalAuto: 'suggest', // off | suggest | arm
  // 0.18.3 W0：用户插话让路（yield，默认）/ 显式停下（block）；G-INV 兜底周期（0=关）。
  goalPreempt: 'yield', // yield | block（旧值 'pause' 运行期按 block 处理）
  goalWatchdogMs: 60_000,
  goalAutoSteps: 40,
  goalAutoMinItems: 3,
  segmentSteps: 30,
  goalCheckpointSteps: 30,
  goalCheckpointMode: 'suggest', // off | suggest | require
  goalCheckpointHistoryGate: true,
  wrapUpCompact: 'auto', // off | auto | on
  diagLog: 'on',
  // v0.6.0：会话归档。archiveRoot / archivePruneMs 是测试与运维 seam（不进设置卡）。
  archiveEnabled: true,
  archiveKeepVersions: 10,
  archiveKeepDays: 7,
  archiveHandoffTurns: 3,
  archiveInjectOnResume: true,
  archiveMaxBytes: 32 * 1024,
  archiveRoot: '',
  archivePruneMs: 24 * 60 * 60 * 1000,
  // v0.7.0 R1/R2：下载类感知（软：只识别 + 催办，绝不拦截工具）与子进度条。
  //   ttlMs = 一次下载认为「还在跑」的窗口（默认 8 分钟，超时只当已结，不假扮进度）。
  //   showSubBar = 快照里是否给前端下发 download 字段；markBackground = 后台线索是否打徽标。
  download: {
    enabled: true,
    ttlMs: 8 * 60 * 1000,
    showSubBar: true,
    markBackground: true,
  },
  // v0.7.0 R5：工序可解释（规则推导表 + 可选静态软引导），不注册 act、不挂 tools.guard。
  //   softNarrate = 观察块末尾追加一行「▸ 动作 → 本步目的」的叙述纪律（只提示不拦截）。
  toolGloss: {
    enabled: true,
    softNarrate: true,
    maxLen: 46,
  },
  // v0.7.0 R4：任务板结构性变更（add/remove/order）提醒落输入队列；关掉则完全不插队。
  notifyMajorChanges: true,
  // v0.7.0 R3：侧边栏 LLM 任务操作块。enabled=false 时 providers 面报 disabled、
  //   POST /ops 直接 403，客户端整块收起（不依赖 assistant 是否已配）。
  ops: { enabled: true, routeProvider: '', routeModel: '', preferLocal: true, fallbacks: [], thinkingEffort: '', boardCharBudget: OPS_BOARD_MAX_CHARS, tidy: { auto: false, everyMs: 120000 } },
  // 辅助 LLM（审查/监视 + 槽位管理 + 轮次草案）：
  //   mode: 'registered' 走宿主 llm.stream（选已注册 llm-pi-ai provider/model）；
  //         'direct' 走自建 OpenAI 兼容端点（baseUrl/apiKey/model）；'' 关。
  //   authority: 'slots' 可增删改槽位 | 'rounds' 产轮次草案 | 'both'（默认）。
  assistant: {
    mode: '', // '' 关 | 'registered' | 'direct'
    provider: '', // registered：llm-pi-ai 里的 provider 名
    model: '', // registered/direct 共用的模型 id
    baseUrl: '', // direct
    apiKey: '', // direct
    authority: 'both', // slots | rounds | both
    timeoutMs: 0, // 0 = 按 provider 分档（本地 90s / 远端 30s）；显式配置优先
    minIntervalMs: 90_000,
    maxCallsPerTurn: 1,
    maxSlotChanges: 8, // 助手单次可改槽位数上限（护栏）
    autoApply: true,
    allowRemove: false, // 0.18.0 R4：自动改板默认禁删（要删必须显式打开）
    // registered 模式的有序回退链（主路由之后的降级行）；direct/'' 不参与。
    fallbacks: [],
  },
}

// .volatile() 字段在 0.1.7+ 宿主以 live ref（带 .get()）传入，旧宿主为普通值。
function unwrapLive(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const snap = value.get()
    return snap === undefined ? undefined : snap
  }
  return value === undefined || value === null ? undefined : value
}

function readVolatile(value, fallback) {
  const v = unwrapLive(value)
  return v === undefined ? fallback : v
}

export async function apply(ctx, config) {
  const cfg = Object.assign({}, DEFAULT_CONFIG, config && typeof config === 'object' ? config : {})
  // plan 节是嵌套对象：宿主/设置页给的是整节，但单测与 cordis.patch 常常只给一两个
  // 叶子。深一层的合并避免「只配 boardProject 就把 maxBytes 等默认值抹掉」。
  if (isObject(cfg.plan)) cfg.plan = { ...DEFAULT_CONFIG.plan, ...cfg.plan }
  // observer 的每个叶子都是 volatile（设置页可改）：统一每次读取时解包。
  const observerRaw = config && typeof config === 'object' ? config.observer : undefined
  function observerNow() {
    const base = DEFAULT_CONFIG.observer
    const raw = unwrapLive(observerRaw)
    if (!isObject(raw)) return { ...base }
    const out = { ...base }
    for (const key of Object.keys(base)) {
      const v = unwrapLive(raw[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  // 用 getter 而不是快照：所有 `cfg.observer.x` 读点无需逐个改，设置页改完即生效。
  Object.defineProperty(cfg, 'observer', { get: observerNow, configurable: true, enumerable: true })
  const protocolHintRaw = config && typeof config === 'object' ? config.protocolHint : undefined
  Object.defineProperty(cfg, 'protocolHint', {
    get: () => readVolatile(protocolHintRaw, DEFAULT_CONFIG.protocolHint),
    configurable: true,
    enumerable: true,
  })
  // assistant 的每个字段都是 volatile：保留原始 ref（整对象或逐叶子皆可），
  // 每次读取时解包，设置页改完下一次审查即生效，无需重启。
  const goalResumeRaw = config && typeof config === 'object' ? config.goalResumeOnLoad : undefined
  Object.defineProperty(cfg, 'goalResumeOnLoad', {
    get: () => readVolatile(goalResumeRaw, DEFAULT_CONFIG.goalResumeOnLoad),
    configurable: true,
    enumerable: true,
  })
  // 0.18.3 W0：goalPreempt / goalWatchdogMs 逐叶子解包（设置页改完即生效）。
  for (const key of ['goalPreempt', 'goalWatchdogMs']) {
    const raw = config && typeof config === 'object' ? config[key] : undefined
    Object.defineProperty(cfg, key, {
      get: () => readVolatile(raw, DEFAULT_CONFIG[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const assistantRaw = config && typeof config === 'object' ? config.assistant : undefined
  function assistantNow() {
    const base = DEFAULT_CONFIG.assistant
    const raw = unwrapLive(assistantRaw)
    if (!isObject(raw)) return { ...base }
    const out = { ...base }
    for (const key of Object.keys(base)) {
      const v = unwrapLive(raw[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  cfg.assistant = assistantNow()
  // todoSync / todo 叶子同样逐次解包：设置页改完立即生效。
  const todoSyncRaw = config && typeof config === 'object' ? config.todoSync : undefined
  Object.defineProperty(cfg, 'todoSync', {
    get: () => readVolatile(todoSyncRaw, DEFAULT_CONFIG.todoSync),
    configurable: true, enumerable: true,
  })
  const todoRaw = config && typeof config === 'object' ? config.todo : undefined
  function todoNow() {
    const base = DEFAULT_CONFIG.todo
    const raw = unwrapLive(todoRaw)
    if (!isObject(raw)) return { ...base }
    const out = { ...base }
    for (const key of Object.keys(base)) {
      const v = unwrapLive(raw[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  Object.defineProperty(cfg, 'todo', { get: todoNow, configurable: true, enumerable: true })

  // v0.5.0：planSync / plan.* 同样逐叶子解包（设置页改完立即生效）。
  const planSyncRaw = config && typeof config === 'object' ? config.planSync : undefined
  Object.defineProperty(cfg, 'planSync', {
    get: () => readVolatile(planSyncRaw, DEFAULT_CONFIG.planSync),
    configurable: true, enumerable: true,
  })
  const planRaw = config && typeof config === 'object' ? config.plan : undefined
  function planNow() {
    const base = DEFAULT_CONFIG.plan
    const raw = unwrapLive(planRaw)
    if (!isObject(raw)) return { ...base }
    const out = { ...base }
    for (const key of Object.keys(base)) {
      const v = unwrapLive(raw[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  Object.defineProperty(cfg, 'plan', { get: planNow, configurable: true, enumerable: true })
  // v0.6.0：归档六键逐叶子解包（设置页改完立即生效）；archiveRoot/archivePruneMs 是
  // 测试与运维 seam，只在 config 里读普通值，不进设置卡。
  for (const key of ['archiveEnabled', 'archiveKeepVersions', 'archiveKeepDays', 'archiveHandoffTurns', 'archiveInjectOnResume', 'archiveMaxBytes']) {
    const raw = config && typeof config === 'object' ? config[key] : undefined
    Object.defineProperty(cfg, key, {
      get: () => readVolatile(raw, DEFAULT_CONFIG[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const now = () => Date.now()

  // v0.7.0：download.* / toolGloss.* 逐叶子解包，notifyMajorChanges 标量解包。
  function flatSection(rawKey, base) {
    const raw = config && typeof config === 'object' ? config[rawKey] : undefined
    return function read() {
      const inner = unwrapLive(raw)
      if (!isObject(inner)) return { ...base }
      const out = { ...base }
      for (const key of Object.keys(base)) {
        const v = unwrapLive(inner[key])
        if (v !== undefined) out[key] = v
      }
      return out
    }
  }
  Object.defineProperty(cfg, 'download', { get: flatSection('download', DEFAULT_CONFIG.download), configurable: true, enumerable: true })
  Object.defineProperty(cfg, 'toolGloss', { get: flatSection('toolGloss', DEFAULT_CONFIG.toolGloss), configurable: true, enumerable: true })
  Object.defineProperty(cfg, 'ops', { get: flatSection('ops', DEFAULT_CONFIG.ops), configurable: true, enumerable: true })
  // 0.18.0 R3：ops.tidy 是嵌套节，flatSection 只解一层；这里按叶子解包，设置页改完即时生效。
  function opsTidyNow() {
    const base = DEFAULT_CONFIG.ops.tidy
    const raw = config && typeof config === 'object' ? config.ops : undefined
    const inner = unwrapLive(raw)
    const tidy = isObject(inner) ? unwrapLive(inner.tidy) : undefined
    if (!isObject(tidy)) return { ...base }
    const everyRaw = unwrapLive(tidy.everyMs)
    return {
      auto: unwrapLive(tidy.auto) === true,
      everyMs: everyRaw === undefined ? base.everyMs : Math.max(0, Number(everyRaw) || 0),
    }
  }
  // 0.13.0：停滞阈值逐叶子解包（设置页改完立即生效）。
  for (const key of ['staleMs', 'idleEndMs', 'fileStaleMs']) {
    const raw = config && typeof config === 'object' ? config[key] : undefined
    Object.defineProperty(cfg, key, {
      get: () => readVolatile(raw, DEFAULT_CONFIG[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const majorRaw = config && typeof config === 'object' ? config.notifyMajorChanges : undefined
  Object.defineProperty(cfg, 'notifyMajorChanges', {
    get: () => readVolatile(majorRaw, DEFAULT_CONFIG.notifyMajorChanges),
    configurable: true, enumerable: true,
  })

  // —— 状态容器 ——
  const states = new Map() // sessionId -> board state（槽位真相源）
  const lastKickoffAt = new Map()
  const taskMap = new Map() // sessionId -> 时间引擎派生态
  const userTextMap = new Map()
  // 0.12.0 R1：最近一条用户原话（不随 turn/start 清空）——计划打分要拿它当信号。
  const lastPromptBySession = new Map()
  let doneList = []
  const live = { status: 'idle', steps: 0, startAt: 0, lastActivityAt: 0 }
  let unit
  let storageError = ''
  let writeChain = Promise.resolve()

  const storage = ctx.get('storage')
  const webServer = ctx.get('webServer')
  const systemPrompt = ctx.get('systemPrompt')
  const tools = ctx.get('tools')
  const agents = ctx.get('agents')
  const commands = ctx.get('commands')
  const llm = ctx.get('llm')
  const settings = ctx.get('settings')
  if (!systemPrompt || !tools) throw new Error('dsh-progress-union 需要 systemPrompt 与 tools 服务')

  // settings 命名空间（面板可编辑的辅助 LLM 配置），composition config 作默认值。
  const ASSISTANT_NS = 'progress-union'
  function readAssistantSection() {
    if (!settings) return undefined
    try {
      let descriptor
      if (typeof settings.describe === 'function') {
        const raw = settings.describe()
        const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.namespaces) ? raw.namespaces : undefined)
        descriptor = list && list.find((row) => row && row.ns === ASSISTANT_NS)
        if (descriptor && descriptor.value !== undefined) return { value: descriptor.value, revision: descriptor.revision }
      }
      if (typeof settings.get === 'function') {
        const value = settings.get(ASSISTANT_NS)
        if (value !== undefined) return { value, revision: undefined }
      }
    } catch (_err) {}
    return undefined
  }
  // 运行时配置：设置页（volatile live ref）优先，settings 命名空间作补充覆盖。
  function liveAssistant() {
    const current = assistantNow()
    const section = readAssistantSection()
    const fromSettings = section && isObject(section.value) && isObject(section.value.assistant) ? section.value.assistant : undefined
    return fromSettings ? { ...current, ...fromSettings } : current
  }

  // ==========================================================================
  // A. board 核心（fork 语义原样：revision / 409 / 全成全败 / ack / userChanges）
  // ==========================================================================

  function isEnabled(sessionId) {
    return states.get(sessionId)?.enabled === true
  }

  function setEnabled(sessionId, enabled) {
    const state = ensureState(sessionId)
    if (state.enabled === enabled) return
    state.enabled = enabled
    void persist(sessionId)
  }

  if (storage) {
    try {
      const backendName = storage.backend.names().find((name) => {
        try {
          return Boolean(storage.backend.get(name).kv)
        } catch (_error) {
          return false
        }
      })
      if (backendName) {
        unit = await storage.backend.get(backendName).kv.open({
          name: UNIT_NAME,
          version: 1,
          tables: ['sessions'],
          hasGlobal: false,
          layout: 'per-record',
        })
        const all = await unit.loadAll()
        for (const stored of Object.values(all.tables.sessions || {})) {
          const record = isObject(stored) && isObject(stored.record) ? stored.record : stored
          if (!isObject(record) || typeof record.sessionId !== 'string' || !Array.isArray(record.items)) continue
          states.set(record.sessionId, record)
        }
      } else {
        storageError = '没有可用的 KV 存储后端，进度只保存在内存中。'
      }
    } catch (error) {
      storageError = `进度存储初始化失败，进度只保存在内存中：${error instanceof Error ? error.message : String(error)}`
    }
  } else {
    storageError = 'storage 服务不可用，进度只保存在内存中。'
  }

  function ensureState(sessionId) {
    let state = states.get(sessionId)
    if (!state) {
      state = emptyState(sessionId)
      states.set(sessionId, state)
    }
    for (const item of state.items) {
      if (typeof item.approach !== 'string') item.approach = ''
      // v0.6.0：归档侧元数据（不影响板公开快照；老数据零迁移）。
      if (typeof item.unit !== 'string') item.unit = ''
      if (!Number.isSafeInteger(item.targetTurns) || item.targetTurns < 1) item.targetTurns = 2
      if (!Number.isFinite(item.closedAt) || item.closedAt < 0) item.closedAt = 0
      if (!Number.isSafeInteger(item.startedTurn) || item.startedTurn < 0) item.startedTurn = 0
    }
    if (!Number.isSafeInteger(state.archiveSeq) || state.archiveSeq < 0) state.archiveSeq = 0
    if (typeof state.archiveError !== 'string') state.archiveError = ''
    if (typeof state.enabled !== 'boolean') state.enabled = false
    if (!isObject(state.restoredFrom)) state.restoredFrom = null
    if (state.todoMirror !== null && !isObject(state.todoMirror)) state.todoMirror = null
    // 0.18.0 R4：撤销环统一为 undoLog；旧板写在 tidyLog 下，读到即搬（兼容一版，不写迁移脚本）。
    if (!Array.isArray(state.undoLog)) state.undoLog = Array.isArray(state.tidyLog) ? state.tidyLog : []
    if (Object.prototype.hasOwnProperty.call(state, 'tidyLog')) delete state.tidyLog
    if (!isObject(state.goal)) state.goal = emptyGoal()
    else {
      const g = state.goal
      if (!GOAL_PHASES.has(g.phase)) g.phase = 'idle'
      if (!Number.isSafeInteger(g.maxRounds) || g.maxRounds < 1) g.maxRounds = GOAL_DEFAULT_MAX_ROUNDS
      if (!Number.isSafeInteger(g.roundsStarted) || g.roundsStarted < 0) g.roundsStarted = 0
      if (!Number.isSafeInteger(g.blockedStreak) || g.blockedStreak < 0) g.blockedStreak = 0
      if (g.activation !== 'armed' && g.activation !== 'disarmed') g.activation = 'disarmed'
      if (!Number.isSafeInteger(g.currentRound) || g.currentRound < 0) g.currentRound = 0
      if (typeof g.objective !== 'string') g.objective = ''
      if (typeof g.id !== 'string' || !g.id) g.id = newGoalId()
      if (typeof g.pausedReason !== 'string') g.pausedReason = ''
      if (!Number.isFinite(g.pausedAt) || g.pausedAt < 0) g.pausedAt = 0
      // 0.18.1 R2：老 state 没有这三个诊断字段，读到即补默认（ANCHOR_VERSION 保持 1，只追加）。
      if (!Number.isSafeInteger(g.preemptIgnored) || g.preemptIgnored < 0) g.preemptIgnored = 0
      if (typeof g.lastIgnoredKind !== 'string') g.lastIgnoredKind = ''
      if (!Number.isFinite(g.lastIgnoredAt) || g.lastIgnoredAt < 0) g.lastIgnoredAt = 0
      // 0.18.3 W0：G-INV 三字段，老 state 读到即补默认（ANCHOR_VERSION 不变，只追加）。
      if (typeof g.stallReason !== 'string') g.stallReason = ''
      if (!Number.isFinite(g.nextKickAt) || g.nextKickAt < 0) g.nextKickAt = 0
      if (!Number.isSafeInteger(g.retryCount) || g.retryCount < 0) g.retryCount = 0
    }
    // 0.18.0 R1：旧板首次读取即补 key（无独立迁移脚本）；改标题不改变身份。
    ensureItemKeys(state.items)
    hydrateOnce(sessionId)
    return state
  }

  function persist(sessionId) {
    const current = states.get(sessionId)
    // 0.12.0 R2：所有写板路径都从这里落地，目标完成不变量挂在这一处才不会漏面。
    if (current) {
      try { enforceGoalComplete(current) } catch (_err) {}
    }
    if (!unit) return writeChain
    const snapshot = clone(states.get(sessionId))
    writeChain = writeChain
      .then(async () => {
        await unit.putRecord('sessions', sessionKey(sessionId), snapshot)
        if (storageError.startsWith('进度保存失败')) storageError = ''
      })
      .catch((error) => {
        storageError = `进度保存失败，改动可能只在内存中：${error instanceof Error ? error.message : String(error)}`
      })
    return writeChain
  }

  // —— v0.6.2：冷启动从会话归档回灌板 ——
  // ensureState() 是全部读/写路径的唯一建态入口，在这里接线一次就覆盖快照/锚点/HTTP 路由。
  // hydrated 保证每会话每进程只读一次盘（快照轮询很密，回灌不能当热点）。
  const hydrated = new Set() // sessionId -> 已尝试过归档回灌（含「没有归档」）
  const restoredNudged = new Set() // sessionId -> 本进程已就恢复态催办过（同进程只催一次）

  function hydrateOnce(sessionId) {
    if (hydrated.has(sessionId)) return
    hydrated.add(sessionId)
    if (cfg.archiveEnabled === false) return
    const state = states.get(sessionId)
    if (!state) return
    try {
      const loaded = loadLatestArchive(sessionId) // head → head-1，已有 degraded 语义
      if (!loaded || !loaded.archive) return
      const res = mergeArchiveIntoState(state, loaded.archive, now())
      if (!res.adopted) return
      if (loaded.degraded === true) state.restoredFrom.degraded = true
      state.archiveSeq = Math.max(Math.trunc(Number(state.archiveSeq) || 0), state.restoredFrom.seq)
      void persist(sessionId) // 回灌必须立刻落盘，否则下次重启又走一遍
      // 归档视图缓存同步，避免面板/锚点读到空
      archiveHeadCache.set(sessionId, {
        seq: state.restoredFrom.seq,
        revision: state.restoredFrom.revision,
        at: state.restoredFrom.at,
        reason: state.restoredFrom.reason,
        handoff: loaded.archive.handoff,
        degraded: loaded.degraded === true,
      })
    } catch (_err) {}
  }

  // —— v0.3.0：官方 todo 镜像 + 冲突裁决（全在 apply 闭包内，共享 states/cfg）——
  const agentOfSession = new Map() // sessionId → agent（installAgentHook 时写入，disposed 清理）
  const todoMirrorTimers = new Map()
  const lastReconcileAt = new Map()
  const reconcileCallsThisTurn = new Map()

  async function writeTodoMirror(sessionId, at) {
    const state = states.get(sessionId)
    if (!state || !state.enabled) return false
    const budget = mirrorBudget(state, cfg)
    const mirrorData = buildMirror(state, budget.limit)
    const todos = mirrorData.todos
    const hash = hashTodos(todos)
    const mirror = (unsupported, error) => {
      state.todoMirror = {
        hash: unsupported ? '' : hash, at, count: todos.length,
        total: budget.total, truncated: budget.truncated, unsupported, error,
        // 0.18.0 R2：可自证清单——listed/hiddenByStatus 之和恒等于 total - listed。
        listed: mirrorData.listed, hiddenByStatus: mirrorData.hiddenByStatus,
        // 0.18.1 R3：被 cap 挡掉的 done 逐条留痕（让位 = 隐藏，不是删板）。
        evicted: mirrorData.evicted, evictedTotal: mirrorData.evictedTotal,
      }
      void persist(sessionId)
      return !unsupported
    }
    const agent = agentOfSession.get(sessionId)
    if (!agent || !agent.session || typeof agent.session.append !== 'function') return mirror(true, 'no-append')
    try {
      const result = agent.session.append('todo/write', { todos })
      if (result && typeof result.then === 'function') await result
    } catch (err) {
      // 0.13.0-rc.4 R3：同步抛错与 rejected promise 都必须如实记原因。
      return mirror(true, err instanceof Error ? err.message : String(err))
    }
    return mirror(false, '')
  }

  function scheduleTodoMirror(sessionId) {
    if (String(cfg.todoSync || 'off') === 'off') return
    const state = states.get(sessionId)
    if (!state || !state.enabled) return
    const delay = Math.max(0, Number(cfg.todo.mirrorThrottleMs) || 0)
    const prev = todoMirrorTimers.get(sessionId)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      todoMirrorTimers.delete(sessionId)
      void writeTodoMirror(sessionId, now()).catch(() => {})
    }, delay)
    todoMirrorTimers.set(sessionId, timer)
  }

  function parseReconcile(raw) {
    const value = parseProposal(raw)
    if (!value) return null
    const resolution = String(value.resolution || '')
    if (!['adopt-todo', 'keep-board', 'merge'].includes(resolution)) return null
    const board = isObject(value.board) ? value.board : {}
    const changes = Array.isArray(board.changes) ? board.changes : []
    const todo = isObject(value.todo) ? value.todo : {}
    return {
      resolution,
      board: { changes },
      todo: Array.isArray(todo.todos) ? { todos: todo.todos } : undefined,
      note: String(value.note || '').slice(0, 200),
    }
  }


  async function maybeReconcileTodo(sid, incomingTodos, incomingHash) {
    if (String(cfg.todoSync || '') !== 'reconcile') return
    if (!assistantReady() || !isEnabled(sid)) return
    const mirror = todoMirrorOf(states.get(sid))
    if (mirror && !mirror.unsupported && incomingHash === mirror.hash) return
    const at = now()
    if (at - (lastReconcileAt.get(sid) || 0) < Math.max(0, Number(cfg.todo.maxReconcileIntervalMs) || 0)) return
    if ((reconcileCallsThisTurn.get(sid) || 0) >= 1) return
    reconcileCallsThisTurn.set(sid, (reconcileCallsThisTurn.get(sid) || 0) + 1)
    lastReconcileAt.set(sid, at)
    const a = liveAssistant()
    const state = states.get(sid)
    const o = obsOf(sid)
    let truncatedNote = false
    const todoLines = incomingTodos.slice(0, cfg.observer.maxItems)
      .map((t, i) => `${i + 1}. [${String(t && t.status || '')}] ${String(t && t.content || '')}`)
    const lastOutput = o.outputs[o.outputs.length - 1]
    const lines = [
      '进度板（真相源）：',
      ...renderChecklist(state, cfg.observer.maxItems),
      '官方 todo（外部改动）：',
      ...todoLines,
      lastOutput ? `最近输出：${lastOutput.text}` : '最近输出：—',
      o.tools.length ? `最近动作：${o.tools.slice(-cfg.observer.maxTools).map(toolLabel).join(' → ')}` : '最近动作：—',
    ]
    try {
      const { raw } = await callAssistantChain({ system: TODO_RECONCILE_SYSTEM, user: lines.join('\n'), a, sessionId: sid, phase: 'todo-reconcile' })
      const decision = parseReconcile(raw)
      if (!decision) throw new Error('reconcile-unparsable')
      if (decision.resolution === 'adopt-todo') {
        const prune = mirrorComplete(state, incomingTodos)
        await applyChanges({ sessionId: sid, changes: todoItemsToBoardChanges(state, incomingTodos, { prune }), origin: 'assistant' })
        if (!prune) truncatedNote = true
      } else if (decision.resolution === 'merge') {
        const g = applyAssistantSlotChanges(state, sid, decision, a)
        if (g.count > 0) await applyChanges({ sessionId: sid, changes: g.changes, origin: 'assistant', ackUserRevision: g.ackUserRevision })
        if (g.droppedRemoves && g.droppedRemoves.length > 0) {
          o.assistantNote = (o.assistantNote ? o.assistantNote + ' · ' : '') + 'dropped-removes:' + g.droppedRemoves.length
        }
      }
      // keep-board 不改板；三支都重写镜像（落地后 todo 与板一致）。
      await writeTodoMirror(sid, now())
      o.assistantNote = `todo 裁决：${decision.resolution}${decision.note ? ' · ' + decision.note : ''}${truncatedNote ? ' · adopt-truncated' : ''}`
      o.assistantError = ''
    } catch (err) {
      // 失败/超时/坏 JSON：两侧均不改，只记错误；观察块给漂移行。
      o.assistantError = err instanceof Error && err.code === 'all-unregistered'
        ? 'provider-not-registered'
        : (err instanceof Error ? err.message : String(err))
    }
  }

  // 通用助手传输：registered 走 llm.stream，direct 走 fetch；两条链路共用。
  // 0.12.1：任何失败（超时/abort/空响应/finish 非 stop/HTTP 错/解析抛错）都落一条
  // 诊断日志——没有这层，调用方只能看到「调用失败（assistant-empty）」。
  /**
   * 0.18.0 R5（Phase 7）：详细版模型调用。
   * registered：透传 reasoningEffort / maxTokens，并累 reasoning-delta.text；
   * direct：追加 reasoning_effort（thinking 时 max_tokens 抬到 2000），读 message.reasoning_content；
   *   服务端不认推理字段时去掉字段重试一次（只一次，见 directChatRequest）。
   * 返回 { raw, reasoning, effort, maxTokens }；callAssistant 仍是薄包装，老调用不用改签名。
   */
  async function callAssistantDetailed({ system, user, a, sessionId, phase, reasoningEffort, maxTokens }) {
    const effort = String(reasoningEffort || '').trim()
    const cap = Number(maxTokens) > 0 ? Math.trunc(Number(maxTokens)) : (effort ? 2000 : 600)
    const startedAt = now()
    // 0.13.0：超时按 provider 分档。本地 35B 一次 review 远超 20s，写死 20000 等于
    // 「注定超时」；显式配置（>0）永远优先，未配时才按 isLocalRouteName 分档。
    // 本地路由默认 90s、远端 30s——**必须**配套链层的 timeout-skipped 降级，
    // 否则只是把 20s 空耗换成 90s 空耗。
    const timeoutMs = assistantTimeoutPlan(a)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let raw = ''
    let reasoning = ''
    let finishReason = ''
    let httpStatus = 0
    let httpBody = ''
    try {
      if (a.mode === 'registered') {
        // system 必须走 options.system；content 必须是 ContentBlock[]（0.1.7 契约回归）。
        const stream = llm.stream({
          provider: String(a.provider),
          model: String(a.model),
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
          signal: controller.signal,
          ...(effort ? { reasoningEffort: effort } : {}),
          ...(cap > 0 && Number(maxTokens) > 0 ? { maxTokens: cap } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
        for await (const chunk of stream) {
          if (controller.signal.aborted) break
          if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
          else if (chunk && chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') reasoning += chunk.text
          else if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind) {
            finishReason = String(chunk.reason.kind)
            if (finishReason !== 'stop' && finishReason !== 'max-tokens') {
              throw new Error(`assistant finish: ${finishReason}`)
            }
          }
        }
        // 超时先到：abort 会把 stream 打断，别把「没收到内容」误报成空响应。
        if (controller.signal.aborted) throw assistantTimeoutError(timeoutMs)
        if (raw.trim() === '') throw new Error('assistant-empty')
        return { raw, reasoning, effort, maxTokens: cap }
      }
      const base = String(a.baseUrl || '').replace(/\/+$/, '')
      const post = await directChatRequest({
        baseUrl: base,
        apiKey: String(a.apiKey || ''),
        model: a.model,
        system,
        user,
        maxTokens: cap,
        effort,
        signal: controller.signal,
      })
      httpStatus = post.httpStatus
      httpBody = post.httpBody
      raw = String(post.body?.choices?.[0]?.message?.content ?? '')
      reasoning = String(post.body?.choices?.[0]?.message?.reasoning_content ?? post.body?.choices?.[0]?.message?.reasoning ?? '')
      if (raw.trim() === '') throw new Error('assistant-empty')
      return { raw, reasoning, effort, maxTokens: cap }
    } catch (err) {
      // 超时统一打码：AbortController 触发的 fetch abort 是 AbortError，必须一并识别，
      // 否则 direct 链会把「注定超时」当普通传输失败逐条重试。
      const timedOut = controller.signal.aborted || (err instanceof Error && err.code === 'assistant-timeout')
      if (timedOut && err instanceof Error && err.code !== 'assistant-timeout') {
        err.code = 'assistant-timeout'
        err.message = `assistant-timeout: ${timeoutMs}ms 内未完成`
      }
      writeDiag('assistant', {
        phase: String(phase || 'assistant'),
        sessionId: String(sessionId || ''),
        route: diagRoute(a),
        elapsedMs: Math.max(0, now() - startedAt),
        aborted: controller.signal.aborted,
        error: diagError(err),
        httpStatus,
        finishReason,
        request: {
          systemChars: String(system || '').length,
          userChars: String(user || '').length,
          userHead: diagClip(user, 800),
        },
        response: {
          chars: raw.length,
          head: diagClip(raw, 1200),
          httpBody: diagClip(httpBody, 1200),
        },
      })
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  /** 既有调用面：只要 raw 文本（签名不变，老调用不用动）。 */
  async function callAssistant({ system, user, a, sessionId, phase }) {
    const detail = await callAssistantDetailed({ system, user, a, sessionId, phase })
    return detail.raw
  }

  /**
   * 0.12.0：按链逐条尝试（每条各享全额 assistant.timeoutMs —— 超时计时器在
   * callAssistant 内部，链层不再套第二个 deadline）。
   * 目录可读时跳过未注册路由（省掉一次注定失败的等待）；全链都解析不到 →
   * code='all-unregistered'，调用侧沿用既有的 'provider-not-registered' 文案。
   * 全链传输失败 → code='chain-exhausted'，并落一条 assistant-chain 诊断。
   * **格式解析失败不在这里切路由**：解析在调用侧，坏 JSON 照旧记 assistantError。
   */
  async function callAssistantChain({ system, user, a, sessionId, phase }) {
    const chain = buildAssistantChain(a)
    if (chain.length === 0) {
      const error = new Error('assistant-unconfigured')
      error.code = 'chain-empty'
      throw error
    }
    const failures = []
    const attempts = []
    let skipped = 0
    for (let i = 0; i < chain.length; i += 1) {
      const route = chain[i]
      const registration = route.direct === true
        ? 'known'
        : await assistantRegistration({ ...a, mode: 'registered', provider: route.provider, model: route.model })
      if (registration === 'unknown') {
        skipped += 1
        failures.push(`${route.provider}/${route.model}：未在 Settings → 模型 注册（已跳过）`)
        attempts.push({ index: i, provider: route.provider, model: route.model, skipped: true })
        continue
      }
      const args = route.direct === true
        ? { ...a, mode: 'direct', provider: '', model: route.model, baseUrl: route.baseUrl, apiKey: route.apiKey }
        : { ...a, mode: 'registered', provider: route.provider, model: route.model }
      try {
        const raw = await callAssistant({ system, user, a: args, sessionId, phase })
        return { raw, route, index: i, attempts }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        failures.push(`${route.provider || '(direct)'}/${route.model}：${message}`)
        attempts.push({ index: i, provider: route.provider, model: route.model, transport: message })
        // 0.13.0：超时是本轮「跳过」而不是「传输失败」——对注定超时的路由逐条重试
        // 只会把 minIntervalMs 的等待期整段耗光。立即停止本轮剩余路由，交回调用侧
        // 记一次指标，等下一个 minIntervalMs 窗口再试。
        if (err instanceof Error && err.code === 'assistant-timeout') {
          writeDiag('assistant-chain', {
            phase: String(phase || 'assistant'),
            sessionId: String(sessionId || ''),
            skipped: 'timeout-skipped',
            timedOutAt: i,
            chain: chain.map((r) => ({ provider: r.provider, model: r.model })),
            attempts: attempts.slice(0, 12),
            request: { systemChars: String(system || '').length, userChars: String(user || '').length },
          })
          const error = new Error(`assistant 本轮跳过（超时）：${failures.join(' ｜ ')}`)
          error.code = 'timeout-skipped'
          error.failures = failures
          throw error
        }
      }
    }
    if (skipped === chain.length) {
      const error = new Error(`assistant 路由链上没有一条已注册：${failures.join(' ｜ ')}`)
      error.code = 'all-unregistered'
      error.failures = failures
      throw error
    }
    const diagFile = writeDiag('assistant-chain', {
      phase: String(phase || 'assistant'),
      sessionId: String(sessionId || ''),
      chain: chain.map((r) => ({ provider: r.provider, model: r.model })),
      attempts: attempts.slice(0, 12),
      failures: failures.slice(0, 12),
      request: {
        systemChars: String(system || '').length,
        userChars: String(user || '').length,
      },
    })
    const where = diagFile ? `（诊断已写入 ${diagFile}）` : ''
    const error = new Error(`assistant 路由链上没有一条给出响应：${failures.join(' ｜ ')}${where}`)
    error.code = 'chain-exhausted'
    error.failures = failures
    throw error
  }

  function publicSnapshot(state) {
    const items = state.items.slice().sort((a, b) => a.order - b.order).map(itemView)
    return {
      ok: true,
      sessionId: state.sessionId,
      revision: state.revision,
      userRevision: state.userRevision,
      agentSeenRevision: state.agentSeenRevision,
      enabled: state.enabled === true,
      pendingUserChanges: state.userChanges.filter((change) => change.revision > state.agentSeenRevision).length,
      updatedAt: state.updatedAt,
      persistent: Boolean(unit) && !storageError.includes('失败'),
      storageError: storageError || null,
      // v0.6.2：恢复来源（null=自建板）；面板据此区分「接续板」与「新板」
      restoredFrom: isObject(state.restoredFrom) ? { ...state.restoredFrom } : null,
      items,
      summary: summarize(items),
      // v0.3.0：官方 todo 同步状态回声
      todo: (() => {
        const m = todoMirrorOf(state)
        return {
          sync: String(cfg.todoSync || 'off'),
          mirroredAt: m ? m.at : 0,
          count: m ? m.count : 0,
          total: m ? m.total : 0,
          truncated: m ? m.truncated : false,
          unsupported: m ? m.unsupported : false,
          error: m ? m.error : '',
          // 0.18.0 R2：镜像自证（listed/hidden/hiddenByStatus），面板与 /snapshot 共用一份口径。
          mirrorReport: {
            listed: m ? m.listed : 0,
            hidden: m ? Math.max(0, m.total - m.listed) : 0,
            hiddenByStatus: m ? m.hiddenByStatus : { doing: 0, blocked: 0, todo: 0, done: 0 },
            // 0.18.1 R3：被让位的 done 明细（≤8 条）与总数；面板/观察块据此说「板内保留」。
            evicted: m && Array.isArray(m.evicted) ? m.evicted : [],
            evictedTotal: m ? Math.max(0, Math.trunc(Number(m.evictedTotal) || 0)) : 0,
          },
        }
      })(),
      // 0.18.0 R3：整理建议回声（pending 时面板给「整理 N 项」按钮；applied 后由 tidyLog 支撑撤销）
      tidy: (() => {
        const pending = isObject(state.pendingTidy) ? state.pendingTidy : null
        const log = undoLogOf(state)
        const last = log.length ? log[log.length - 1] : null
        return {
          auto: opsTidyNow().auto === true,
          pending: Boolean(pending),
          pendingCount: pending && Array.isArray(pending.ops) ? pending.ops.length : 0,
          pendingAt: pending ? Math.trunc(Number(pending.at) || 0) : 0,
          lastBatchId: last ? String(last.batchId || '') : '',
          undoable: log.length,
        }
      })(),
      // /progress-goal 迷你目标域回声
      goal: state.goal ? goalView(state.sessionId) : null,
      // 辅助 LLM 的配置回声：只回非机密字段，apiKey 只回布尔
      assistant: (() => {
        const a = liveAssistant()
        return {
          enabled: assistantReady(),
          mode: a.mode || '',
          provider: String(a.provider || ''),
          baseUrl: String(a.baseUrl || ''),
          model: String(a.model || ''),
          hasApiKey: String(a.apiKey || '') !== '',
          // 0.12.0 R6：目录可读时解析不到 provider/model → 'provider-not-registered'。
          error: obsErrorOfLive() || null,
          authority: a.authority || 'both',
          minIntervalMs: Number(a.minIntervalMs) || 0,
          autoApply: a.autoApply !== false,
          // 0.12.0：回退链条数（只追加；旧客户端忽略）。0 表示只有主路由。
          fallbacks: (Array.isArray(a.fallbacks) ? a.fallbacks : []).length,
          // 0.13.0：超时跳过 / 漂移升级次数（只追加只读字段，旧客户端忽略）。
          timeoutMs: assistantTimeoutPlan(a),
          skips: (() => { const o = observers.get(state.sessionId); return o ? Math.trunc(Number(o.assistantSkips) || 0) : 0 })(),
          escalations: (() => { const o = observers.get(state.sessionId); return o ? Math.trunc(Number(o.assistantEscalations) || 0) : 0 })(),
        }
      })(),
      serverTime: now(),
      // v0.6.0：归档回声（seq 用于对账；失败只回显原因，不阻断板）
      archive: { seq: Math.trunc(Number(state.archiveSeq) || 0), error: String(state.archiveError || '') || null },
      // v0.7.0 R2：下载子进度真值（锚点版本仍 1，只追加字段；关开关即不产出）
      download: downloadView(state, now()),
      // 0.10.0：观察者显著性门回声（lastScore 供取证/反推调参；只追加只读字段，不动锚点契约/不新建 observer 条目）
      observer: (() => {
        const o = observers.get(state.sessionId)
        return {
          enabled: cfg.observer.enabled === true,
          detail: cfg.observer.detail === 'full' ? 'full' : 'lean',
          refreshMs: Number(cfg.observer.refreshMs) || 0,
          emitSalience: Number(cfg.observer.emitSalience) || 0,
          // 0.14.0：心跳双边界回声（只追加只读字段，锚点契约不变）
          heartbeatMaxMs: Number(cfg.observer.heartbeatMaxMs) || 0,
          heartbeatSteps: Math.max(1, Number(cfg.observer.heartbeatSteps) || 1),
          autoSyncThrottleMs: Number(cfg.observer.autoSyncThrottleMs) || 0,
          lastScore: o ? Number(o.lastScore) || 0 : 0,
        }
      })(),
    }
  }

  function findItem(state, change) {
    // 0.18.0 R1：id → key → 归一标题。id 给了但板上没有时继续用 key/title 兜底——
    // 模型常在新增时自编语义 id，下一步又拿它更新（原兜底动机保留）。
    // 多义返回 { item: null, candidates }：绝不静默取第一个（旧实现按原始 title 精确比对，
    // 空白/截断差异会漏命中，同一条被反复新增）。
    return findItemCandidates(state.items, {
      id: typeof change.id === 'string' ? change.id.trim() : '',
      key: normalizedKey(change.key),
      title: typeof change.title === 'string' ? change.title : '',
    })
  }

  /**
   * 新增时把调用方自带的 id 收下（清洗后使用），这样"下一步用同一个 id 更新"能命中。
   * 不做占用检查：findItem 按 id 命中就走编辑分支，重复 id 根本到不了这里。
   */
  function adoptRequestedId(change) {
    if (typeof change.id !== 'string' || !change.id.trim()) return newItemId()
    return change.id.trim().slice(0, 120) || newItemId()
  }

  function applyOneChange(state, change, origin, at, records, warnings) {
    if (!isObject(change)) throw codedError('BAD_CHANGE', 'changes 的每一项必须是对象', { kind: typeof change })
    // 0.18.0 R2：删除有两种方言。schema 早就写着「kind:remove 与 remove:true 等价」，
    // 实现却只认 remove:true——传 kind:'remove' 会掉进编辑分支，字段全空 → 静默 noop。
    const remove = change.remove === true || (typeof change.kind === 'string' && change.kind.trim() === 'remove')
    const found = findItem(state, change)
    if (found.item === null) {
      const wanted = normalizeIdentityTitle(change.title || change.key || change.id)
      throw codedError('AMBIGUOUS_TITLE', `标题「${wanted}」对应多个任务，请用 id 或 key 指定`, {
        candidates: found.candidates.slice(0, 5),
      })
    }
    const existing = found.item

    if (remove) {
      if (!existing) throw idNotFound(state, change, { remove: true })
      state.items = state.items.filter((item) => item.id !== existing.id)
      records.push({ kind: 'remove', itemId: existing.id, title: existing.title, fields: [] })
      return
    }

    const hasTitle = typeof change.title === 'string' && change.title.trim()
    if (!existing && !hasTitle) {
      throw idNotFound(state, change)
    }

    if (!existing) {
      if (state.items.length >= MAX_ITEMS) throw new Error(`任务数量已达到上限 ${MAX_ITEMS}`)
      const title = text(change.title, MAX_TITLE)
      if (!title) throw new Error('任务标题不能为空')
      // 新增分支同样吃别名（PTC 词表 pending/in_progress/completed）；无法识别时
      // 落默认 todo 并回 warning——与编辑分支的宽容策略保持一致。
      const statusRaw = normalizeStatus(change.status)
      if (typeof change.status === 'string' && statusRaw === undefined) {
        warnings.push(`status "${change.status}" 无法识别（已按 todo 处理，合法值 todo|doing|done|blocked）`)
      }
      const status = statusRaw ?? 'todo'
      const percent = status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(finiteNumber(change.percent) ?? 0)))
      const item = {
        id: adoptRequestedId(change),
        // 0.18.0 R1：身份写在新增时，之后编辑一律不重算（改名不改身份）。
        key: adoptRequestedKey(change, title),
        title,
        status,
        percent,
        current: text(change.current, MAX_TEXT) || '',
        next: text(change.next, MAX_TEXT) || '',
        approach: text(change.approach, MAX_APPROACH) || '',
        note: text(change.note, MAX_NOTE) || '',
        group: text(change.group, MAX_GROUP) || '',
        order: state.items.length,
        updatedAt: at,
        updatedBy: origin,
        // 0.18.0 R4：新增项此刻就是「进度刚推进」。
        percentChangedAt: at,
        // v0.6.0：归档侧元数据（closedAt 用于 done 倒序；startedTurn 用 turn 数判未闭合单元）
        closedAt: 0,
        unit: '',
        targetTurns: 2,
        startedTurn: archiveMemoOf(state.sessionId).turn,
        // 0.13.0-rc.4 R5：goal 轮内记录最后触碰轮次；旧存储缺省 0（不算陈旧）。
        touchedRound: state.goal && state.goal.phase === 'active' ? Math.trunc(Number(state.goal.currentRound) || 0) : 0,
      }
      state.items.push(item)
      records.push({
        kind: 'add',
        itemId: item.id,
        title: item.title,
        fields: [
          { field: 'status', from: null, to: item.status },
          { field: 'percent', from: null, to: item.percent },
        ],
      })
      return
    }

    const fields = []
    function record(field, from, to) {
      if (Object.is(from, to)) return
      fields.push({ field, from, to })
    }

    if (typeof change.title === 'string') {
      const nextTitle = text(change.title, MAX_TITLE)
      if (!nextTitle) throw new Error('任务标题不能为空')
      record('title', existing.title, nextTitle)
      existing.title = nextTitle
    }

    if (typeof change.status === 'string') {
      // PTC 通道（run_code 内 tools.progress_update）绕过工具 JSON Schema，模型会按
      // 官方 todo 词表传 pending/in_progress/completed。词表归一；归一失败只跳过该
      // 字段并记 warning——不为了一个词表错就让整批 changes 全灭（会话 1969 实测）。
      // 注意：这里**只对 status 宽容**。remove 找不到目标、新增缺 title、percent 非
      // 数字仍抛错——那些是真 bug，静默会掩盖。
      const normalized = normalizeStatus(change.status)
      if (normalized === undefined) {
        warnings.push(`status "${change.status}" 无法识别（已忽略，合法值 todo|doing|done|blocked）`)
      } else {
        record('status', existing.status, normalized)
        existing.status = normalized
        if (normalized === 'done') {
          record('percent', existing.percent, 100)
          existing.percent = 100
          if (!existing.closedAt) existing.closedAt = at
        } else {
          existing.closedAt = 0
          if (normalized === 'doing') existing.startedTurn = archiveMemoOf(state.sessionId).turn
        }
        if (state.goal && state.goal.phase === 'active') existing.touchedRound = Math.trunc(Number(state.goal.currentRound) || 0)
      }
    }

    if (change.percent !== undefined) {
      const value = finiteNumber(change.percent)
      if (value === undefined) throw new Error('percent 必须是 0–100 的数字')
      const nextPercent = Math.max(0, Math.min(100, Math.round(value)))
      record('percent', existing.percent, nextPercent)
      existing.percent = nextPercent
    }

    if (existing.status === 'done' && existing.percent !== 100) {
      record('percent', existing.percent, 100)
      existing.percent = 100
    }

    for (const [field, max] of [
      ['current', MAX_TEXT],
      ['next', MAX_TEXT],
      ['approach', MAX_APPROACH],
      ['note', MAX_NOTE],
      ['group', MAX_GROUP],
    ]) {
      if (typeof change[field] === 'string') {
        const nextValue = text(change[field], max) || ''
        record(field, existing[field], nextValue)
        existing[field] = nextValue
      }
    }

    if (change.order !== undefined) {
      const nextOrder = finiteNumber(change.order)
      if (nextOrder === undefined) throw new Error('order 必须是数字')
      record('order', existing.order, nextOrder)
      existing.order = nextOrder
    }

    if (fields.length > 0) {
      existing.updatedAt = at
      existing.updatedBy = origin
      // 0.18.0 R4（Phase 6）：只有 percent/status 实质变化才推进 percentChangedAt；
      // 只改 current/note 不算「有进展」，否则停摆项永远判不出来。
      if (fields.some((entry) => entry.field === 'percent' || entry.field === 'status')) {
        existing.percentChangedAt = at
      }
      records.push({ kind: 'edit', itemId: existing.id, title: existing.title, fields })
    }
  }

  async function applyChanges({ sessionId, changes, origin, expectedRevision, ackUserRevision, limit }) {
    const applyStartedAt = now()
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
      throw boardFail('INVALID_SESSION', '无效的 sessionId', { sessionId: String(sessionId ?? '').slice(0, 60) })
    }
    if (!Array.isArray(changes)) throw boardFail('INVALID_CHANGES', 'changes 必须是数组', { kind: typeof changes })
    // 0.18.2：limit 只给本地确定性动作（prune）用——集合语义不该被模型面的 50 条上限挡住；
    // 模型工具面 / ops 提案仍走 MAX_CHANGES。
    const changeLimit = Math.max(1, Math.trunc(finiteNumber(limit) === undefined ? MAX_CHANGES : Math.min(MAX_PRUNE_OPS, finiteNumber(limit))))
    if (changes.length > changeLimit) throw boardFail('TOO_MANY_CHANGES', `一次最多提交 ${changeLimit} 项改动`, { max: changeLimit, got: changes.length })
    if (expectedRevision !== undefined && finiteNumber(expectedRevision) === undefined) {
      throw boardFail('INVALID_EXPECTED_REVISION', 'expectedRevision 必须是数字', { expectedRevision: String(expectedRevision).slice(0, 40) })
    }

    const state = ensureState(sessionId)
    if (expectedRevision !== undefined && expectedRevision !== state.revision) {
      // 0.18.0 R2：冲突回「你看到的版本 / 板上版本 / 板指纹」——刷新后能确认没漏写。
      const error = boardFail('REVISION_CONFLICT', '进度板已被更新，请先刷新再提交', {
        expectedRevision: Math.round(finiteNumber(expectedRevision)),
        revision: state.revision,
        boardDigest: boardDigest(state.items),
      }, state)
      error.statusCode = 409
      error.snapshot = publicSnapshot(state)
      throw error
    }

    // 0.18.0 R3（Phase 5）：整理是可撤销的——动手之前先留全字段快照（只留被这一批动过的项）。
    const beforeById = (origin === 'tidy' || origin === 'ops' || origin === 'prune') ? new Map(state.items.map((item) => [item.id, JSON.parse(JSON.stringify(item))])) : null
    // 批量改动在一次性克隆上验证并应用：半途失败会经由 HTTP 重试与 409 重放
    // 变成重复或半应用任务（board 原教训，原样保留）。
    const working = clone(state)
    const records = []
    const warnings = []
    const at = now()
    for (const change of changes) {
      try {
        applyOneChange(working, change, origin, at, records, warnings)
      } catch (error) {
        // 0.18.0 R2：整批回退（working 是克隆，state 未动）。失败也带上板现状摘要，
        // 调用方不用为了「现在几版」再查一次快照。
        if (error && !error.snapshot) error.snapshot = { revision: state.revision, summary: summarize(state.items.map(itemView)) }
        throw error
      }
    }

    // 0.18.0 R2：零改动不能静默成功。典型事故：把删除写成 remove:false / kind 拼错 /
    // 只传 id 不传字段——模型以为写进去了，板一个字没动，下一步继续按旧状态推理。
    // changes=[] 是「确认已看板」，不算零改动，不给这条 warning。
    const effectState = records.length > 0 ? 'applied' : 'noop'
    if (changes.length > 0 && records.length === 0) {
      warnings.push('没有字段变化；删除请传 remove:true（或 kind:"remove"）')
    }
    const verified = { added: 0, edited: 0, removed: 0 }
    for (const record of records) {
      if (record.kind === 'add') verified.added += 1
      else if (record.kind === 'edit') verified.edited += 1
      else if (record.kind === 'remove') verified.removed += 1
    }

    // 0.18.0 R3（Phase 5）：origin='tidy' 的整批改动写进撤销环。after 快照用于 undoTidy 判断
    // 「批后是否又被改过」——改过的条目不覆盖，回 undo-partial 明细（绝不静默吞掉）。
    let undoBatchId = ''
    const wantsUndoBatch = (origin === 'tidy' && records.length > 0) ||
      (origin === 'prune' && records.length > 0) ||
      (origin === 'ops' && records.some((record) => record.kind === 'remove'))
    if (wantsUndoBatch) {
      const afterById = new Map(working.items.map((item) => [item.id, item]))
      const log = undoLogOf(working)
      const batch = {
        batchId: newItemId(),
        at,
        revision: working.revision + 1,
        origin: origin === 'ops' ? 'ops' : (origin === 'prune' ? 'prune' : 'tidy'),
        records: records.map((record) => ({
          kind: record.kind,
          itemId: record.itemId,
          title: record.title,
          before: record.kind === 'add' ? null : (beforeById.get(record.itemId) || null),
          after: record.kind === 'remove' ? null : (afterById.get(record.itemId) ? JSON.parse(JSON.stringify(afterById.get(record.itemId))) : null),
        })),
      }
      setUndoLog(working, appendTidyBatch(log, batch, TIDY_LOG_MAX))
      if (origin === 'tidy') pendingArchiveHint.set(sessionId, { reason: 'tidy', batchId: batch.batchId })
      if (origin === 'prune') pendingArchiveHint.set(sessionId, { reason: 'prune', batchId: batch.batchId })
      undoBatchId = batch.batchId
    }

    let revisionChanged = false
    let notice = 'none'
    if (records.length > 0) {
      working.revision += 1
      working.updatedAt = at
      normalizeItems(working.items)
      for (const record of records) {
        if (record.kind !== 'edit') continue
        const orderField = record.fields.find((field) => field.field === 'order')
        if (orderField) {
          const after = working.items.find((item) => item.id === record.itemId)
          if (after) orderField.to = after.order
        }
      }
      if (origin === 'user') {
        working.userRevision = working.revision
        for (const record of records) working.userChanges.push({ revision: working.revision, at, ...record })
        if (working.userChanges.length > MAX_USER_CHANGES) {
          working.userChanges.splice(0, working.userChanges.length - MAX_USER_CHANGES)
        }
      }
      revisionChanged = true
    }

    if (origin === 'agent' && ackUserRevision !== undefined) {
      const ack = finiteNumber(ackUserRevision)
      if (ack !== undefined) {
        working.agentSeenRevision = Math.max(working.agentSeenRevision, Math.min(working.userRevision, Math.round(ack)))
      }
    }

    const wasGoalComplete = Boolean(working.goal && working.goal.phase === 'complete')
    let goalReopened = false
    if (revisionChanged || (origin === 'agent' && ackUserRevision !== undefined)) {
      // 0.18.0 R2：排障埋点——只在存储记录里，不进 publicSnapshot（不占模型上下文）。
      working.timing = {
        lastApplyMs: Math.max(0, Math.round(now() - applyStartedAt)),
        lastAt: now(),
        lastRecords: records.length,
      }
      states.set(sessionId, working)
      await persist(sessionId)
      // 0.12.0 R2：persist 里的 enforceGoalComplete 可能把 complete 回退成 active。
      goalReopened = wasGoalComplete && Boolean(working.goal && working.goal.phase === 'active' && working.goal.reopenReason)
      // 锚点订阅：持久化后按 revision 去重推送（同一 revision 不重复）。
      if (revisionChanged) notifyAnchor(sessionId, working.revision)
      // 唯一写板入口：持久化之后调度 todo 镜像（200ms 去抖，off 时直接返回）。
      if (revisionChanged) scheduleTodoMirror(sessionId)
      // v0.6.0：同 revision 归并成一版归档（200ms 去抖，同 revision 已归档则跳过）。
      if (revisionChanged) scheduleArchive(sessionId)
      // v0.5.0：sync 模式下把已完成的项回勾到 tasks.md（默认 read 时内部直接返回 0）。
      if (revisionChanged) {
        try { maybeEchoBack(sessionId) } catch (_err) {}
      }
      // v0.7.0 R4：用户或侧边栏 LLM 操作把板改出了结构性变化 → 落输入队列提醒。
      // 主模型自己写板（origin='agent'）不提醒——它知道刚写了什么；观察者自动同步也不提醒。
      if ((origin === 'user' || origin === 'ops') && records.length > 0) {
        try { notice = maybeNotifyMajorChange(sessionId, records, working.revision) } catch (_err) {}
      }
    }
    // 任何 agent 调用（含 changes=[] 确认）都算一次"模型已看板"：重置催办计时；
    // 观察者自己的 autoSync（origin='observer'）只刷新板新鲜度，不抵消模型催办。
    if (origin === 'agent' || revisionChanged) noteBoardWrite(sessionId, origin, at)

    const changed = records.map((record) => {
      if (record.kind === 'remove') return { id: record.itemId, title: record.title, removed: true }
      return {
        id: record.itemId,
        title: record.title,
        change: record.kind,
        fields: record.fields.map((field) => field.field),
      }
    })
    return {
      snapshot: publicSnapshot(working),
      changed: changed.filter(Boolean),
      warnings,
      notified: notice === 'sent',
      noticeMerged: notice === 'merged',
      goalReopened,
      // 0.18.0 R2：写板收据。effectState 区分「真的写了」与「什么都没变」，
      // verified 是计数 + 板指纹，调用方不必自己 diff 快照就能自证结果。
      effectState,
      verified: { ...verified, boardDigest: boardDigest(working.items) },
      // 0.18.0 R4：撤销批次号（tidy/ops 共用环）。tidyBatchId 保留给旧调用方，新调用方读 undoBatchId。
      tidyBatchId: origin === 'tidy' ? undoBatchId : '',
      undoBatchId,
    }
  }

  /**
   * 0.18.0 R3（Phase 5）：按 batchId 逐字还原一批整理。批后被改过的条目记 undo-partial
   * 并列出——撤销不许覆盖人或模型在整理之后做的正确改动。
   */
  async function undoBatch(sessionId, batchId) {
    if (typeof sessionId !== 'string' || !sessionId) throw boardFail('INVALID_SESSION', '无效的 sessionId', {})
    const state = ensureState(sessionId)
    const id = String(batchId || '').trim()
    if (!id) throw boardFail('INVALID_BATCH', '缺少 batchId', {})
    const log = undoLogOf(state)
    const batch = log.find((entry) => isObject(entry) && String(entry.batchId || '') === id)
    if (!batch) {
      throw boardFail('BATCH_NOT_FOUND', '找不到该整理批次（可能已被后续批次挤出撤销环）', { batchId: id, batches: log.map((entry) => String(entry.batchId || '')).slice(-TIDY_LOG_MAX) }, state)
    }
    const working = clone(state)
    const restored = []
    const partial = []
    const records = Array.isArray(batch.records) ? batch.records.slice().reverse() : []
    for (const record of records) {
      const itemId = String(record.itemId || '')
      const current = working.items.find((item) => item.id === itemId)
      const afterKey = record.after ? JSON.stringify(record.after) : ''
      if (record.kind === 'add') {
        if (!current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'missing' }); continue }
        if (afterKey !== JSON.stringify(current)) { partial.push({ id: itemId, title: current.title, reason: 'changed-after-tidy' }); continue }
        working.items = working.items.filter((item) => item.id !== itemId)
        restored.push(itemId)
        continue
      }
      if (record.kind === 'remove') {
        if (current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'already-present' }); continue }
        if (!isObject(record.before)) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'no-snapshot' }); continue }
        working.items.push(clone(record.before))
        restored.push(itemId)
        continue
      }
      if (!current) { partial.push({ id: itemId, title: String(record.title || ''), reason: 'missing' }); continue }
      if (afterKey !== JSON.stringify(current)) { partial.push({ id: itemId, title: current.title, reason: 'changed-after-tidy' }); continue }
      if (!isObject(record.before)) { partial.push({ id: itemId, title: current.title, reason: 'no-snapshot' }); continue }
      Object.assign(current, clone(record.before))
      restored.push(itemId)
    }
    if (restored.length === 0) {
      return { ok: true, undone: 0, partial, batchId: id, revision: state.revision, snapshot: publicSnapshot(state) }
    }
    working.revision += 1
    working.updatedAt = now()
    setUndoLog(working, log.filter((entry) => String(entry.batchId || '') !== id))
    normalizeItems(working.items)
    states.set(sessionId, working)
    await persist(sessionId)
    notifyAnchor(sessionId, working.revision)
    scheduleTodoMirror(sessionId)
    scheduleArchive(sessionId)
    return { ok: true, undone: restored.length, partial, batchId: id, revision: working.revision, snapshot: publicSnapshot(working) }
  }

  // ==========================================================================
  // A2. /progress-goal 迷你目标域（预算 / 检查 / 重试 三件套）
  //     自建、不走官方 goals 域：避免 /goal 的 pre-step 身份校验被本插件注入污染。
  // ==========================================================================

  function goalView(sessionId) {
    const state = ensureState(sessionId)
    const g = state.goal
    const summary = summarize(state.items.slice().sort((a, b) => a.order - b.order).map(itemView))
    return {
      objective: g.objective,
      phase: g.phase,
      maxRounds: g.maxRounds,
      roundsStarted: g.roundsStarted,
      blockedStreak: g.blockedStreak,
      blockedReason: g.blockedReason,
      activation: g.activation,
      currentRound: g.currentRound,
      pausedReason: g.pausedReason || '',
      pausedAt: g.pausedAt || 0,
      // 0.18.1 R2：抢占诊断（被挡下的非用户消息），供 snapshot/面板排查「谁想暂停我」。
      preemptIgnored: Number.isSafeInteger(g.preemptIgnored) ? g.preemptIgnored : 0,
      lastIgnoredKind: typeof g.lastIgnoredKind === 'string' ? g.lastIgnoredKind : '',
      lastIgnoredAt: Number.isFinite(g.lastIgnoredAt) ? g.lastIgnoredAt : 0,
      // 0.18.3 W0：G-INV 出口诊断（面板诊断行 + 排障用；不进模型上下文）。
      stallReason: typeof g.stallReason === 'string' ? g.stallReason : '',
      nextKickAt: Number.isFinite(g.nextKickAt) ? g.nextKickAt : 0,
      retryCount: Number.isSafeInteger(g.retryCount) ? g.retryCount : 0,
      board: summary,
    }
  }

  function goalPhaseLabel(phase) {
    return GOAL_PHASES.has(phase) ? phase : 'idle'
  }

  // 板是否全部完成（>0 项且全 done）——"检查"的真相源，避免猜消息身份。
  // 0.12.0 R5：plan.taskGate（默认 on）——仅当本会话已绑定计划时，还要求 tasks.md
  // 的未勾项为 0；不允许用「板全 done」掩盖 tasks 里的余项。未勾项若在板上是
  // blocked 且 note 非空（明确放弃）也放行。spec.md 不参与判定。
  // 0.18.0 R2：完成门的结构化判定（单一真相源，goalBoardComplete 只是它的布尔投影）。
  // 拒绝时 details 直接给可照抄的 blockers / unchecked（含 file:line）与 suggestions，
  // 调用方不必再自己扫一遍板与 tasks.md，也不会把「板没做完」和「tasks 有余项」混为一谈。
  function evaluateBoardGate(state) {
    const gateOn = cfg.plan.taskGate !== false && Boolean(state.planSlug)
    // 板级终态：done；开了 task 门且有计划时，blocked + note 视为「明确放弃」也算终态
    // （否则「余项全部 blocked 且有理由 → 放行」这条路永远走不通：blocked 会让板不全 done）。
    const terminal = (item) => item.status === 'done' ||
      (gateOn && item.status === 'blocked' && String(item.note || '').trim() !== '')
    const blockers = state.items.filter((item) => !terminal(item)).map((item) => ({
      id: item.id,
      key: item.key || '',
      title: item.title,
      status: item.status,
      percent: Math.trunc(Number(item.percent) || 0),
      current: String(item.current || '').slice(0, 120),
      // 卡在哪、下一步怎么走——blocked 缺理由是最常见的假终态。
      hint: item.status === 'blocked'
        ? 'blocked 但 note 为空：补一句放弃理由，或改回 todo/doing 继续做'
        : '做完就标 done；明确放弃则标 blocked 并写 note',
    }))
    if (state.items.length === 0) {
      return {
        ok: false,
        code: 'GATE_BOARD',
        message: 'complete 被拒：进度板还是空的（先建可交付项再报完成）',
        details: { blockers: [], empty: true, suggestions: [] },
      }
    }
    if (blockers.length > 0) {
      const suggestions = blockers.slice(0, 5).map((blocker) => (blocker.status === 'blocked'
        ? { id: blocker.id, note: '（补一句为什么放弃；或把 status 改回 doing 继续做）' }
        : { id: blocker.id, status: 'done', percent: 100, note: '（填一句验证证据再提交）' }))
      return {
        ok: false,
        code: 'GATE_BOARD',
        message: `complete 被拒：进度板还有 ${blockers.length} 项未完成（明细见 details.blockers）`,
        details: { blockers, suggestions },
      }
    }
    if (!gateOn) return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    const plan = scanPlan(String(state.sessionId || ''))
    if (!plan || !plan.counts || plan.counts.total === 0) {
      return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    }
    const unchecked = []
    for (const phase of plan.phases) {
      for (const task of phase.tasks) {
        if (task.checked) continue
        // 板上 blocked + note 且与本条 task 对得上 → 明确放弃，不算未勾余项。
        const waived = state.items.some((item) => item.status === 'blocked' && String(item.note || '').trim() !== '' && taskMatchesItem(task, item))
        if (waived) continue
        unchecked.push({ key: task.key, text: task.text, file: plan.file || '', line: task.line })
      }
    }
    if (unchecked.length === 0) return { ok: true, code: '', message: '', details: { blockers: [], unchecked: [], suggestions: [] } }
    const suggestions = unchecked.slice(0, 5).map((task) => ({
      title: task.text,
      status: 'blocked',
      note: `移到下一段：${task.file || 'tasks.md'}:${task.line}（明确放弃后本门放行）`,
    }))
    return {
      ok: false,
      code: 'GATE_PLAN',
      message: `complete 被拒：tasks.md 还有 ${unchecked.length} 项未勾（明细见 details.unchecked）`,
      details: { blockers: [], unchecked, suggestions },
    }
  }

  function goalBoardComplete(state) {
    return evaluateBoardGate(state).ok
  }

  /**
   * 0.12.0 R2：目标完成不变量。goal=complete 之后板又被改出未完成项时，把目标回退
   * 到 active/disarmed（不再自动续轮，但要能让用户看到「目标被板重新打开」）。
   * 在唯一板持久化入口 persist() 里调用，覆盖 progress_update / HTTP / 侧边栏三面。
   */
  function enforceGoalComplete(state) {
    if (!state || !isObject(state.goal)) return false
    const g = state.goal
    if (g.phase !== 'complete') return false
    if (goalBoardComplete(state)) return false
    g.phase = 'active'
    g.activation = 'disarmed'
    g.currentRound = 0
    g.reopenReason = `board-reopened-at-${Math.trunc(Number(state.revision) || 0)}`
    g.reopenedAt = now()
    return true
  }

  async function saveGoal(sessionId) {
    const state = ensureState(sessionId)
    state.updatedAt = now()
    await persist(sessionId)
    return state.goal
  }

  async function createGoal(sessionId, objective) {
    const state = ensureState(sessionId)
    const phase = state.goal.phase
    if (phase === 'active' || phase === 'paused' || phase === 'blocked') {
      // active 不是死路：重启/崩溃后目标还活着但驱动器没跑，正是最常见的「回不去」现场。
      // 同目标一律按「重新武装 + 点火」处理，而不是逼用户 clear 掉重来。
      const clean = text(objective, 600)
      if (clean && clean !== state.goal.objective) {
        const err = new Error(`目标当前为 ${goalPhaseLabel(phase)}；要换目标用 /progress-goal edit <新目标>，要继续用 /progress-goal resume。`)
        err.reason = 'goal-exists'
        throw err
      }
      return resumeGoal(sessionId)
    }
    const clean = text(objective, 600)
    if (!clean) throw new Error('目标内容不能为空')
    state.goal = {
      ...emptyGoal(),
      objective: clean,
      phase: 'active',
      activation: 'armed',
    }
    await saveGoal(sessionId)
    await kickGoalDrive(liveAgentOf(sessionId))
    // 0.19.0 R3：/progress-goal 开局也是命名触发点（幂等，重复开目标不会重复改名）。
    if (state.planSlug) void maybeAdoptPlanTitle(sessionId, state.planSlug, 'create-goal')
    return goalView(sessionId)
  }

  async function editGoal(sessionId, objective) {
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有可编辑的目标')
    const clean = text(objective, 600)
    if (!clean) throw new Error('目标内容不能为空')
    state.goal.objective = clean
    if (state.goal.phase === 'complete') {
      state.goal.phase = 'active'
      state.goal.activation = 'armed'
      state.goal.roundsStarted = 0
      state.goal.blockedStreak = 0
      state.goal.blockedReason = null
    }
    await saveGoal(sessionId)
    await kickGoalDrive(liveAgentOf(sessionId))
    return goalView(sessionId)
  }

  async function setGoalBudget(sessionId, value) {
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有目标可设置预算')
    const n = finiteNumber(value)
    if (n === undefined || !Number.isSafeInteger(n) || n < 1) throw new Error('预算必须是 ≥1 的整数')
    state.goal.maxRounds = Math.min(n, 100000)
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  async function pauseGoal(sessionId, reason) {
    // 0.18.1 R2：暂停原因收口——只有控制面与命令两条真实入口；抢占走独立分支，不经过这里。
    if (!PAUSE_REASONS.has(reason)) {
      throw new Error(`pauseGoal: 非法暂停来源 ${JSON.stringify(reason)}（只允许 control-plane | command）`)
    }
    const state = ensureState(sessionId)
    if (state.goal.phase === 'idle') throw new Error('没有可暂停的目标')
    if (state.goal.phase !== 'active') throw new Error(`只有 active 目标可暂停（当前 ${goalPhaseLabel(state.goal.phase)}）`)
    state.goal.phase = 'paused'
    state.goal.activation = 'disarmed'
    state.goal.currentRound = 0
    // F5：暂停必须留痕，否则事后无法区分是谁按的暂停。
    state.goal.pausedReason = text(reason, 200) || 'unspecified'
    state.goal.pausedAt = now()
    await saveGoal(sessionId)
    // 暂停时撤掉内存 attempt：否则恢复后同一轮会被栅栏判 stale 而平白丢一轮。
    try {
      const agent = liveAgentOf(sessionId)
      const ds = agent ? driveStateFor(agent) : undefined
      if (ds) {
        const attempt = ds.attempt
        ds.attempt = undefined
        if (attempt && agent.inbox && typeof agent.inbox.remove === 'function') agent.inbox.remove(attempt.messageId)
      }
    } catch (_err) {}
    return goalView(sessionId)
  }

  async function resumeGoal(sessionId) {
    const state = ensureState(sessionId)
    const phase = state.goal.phase
    if (phase !== 'paused' && phase !== 'blocked' && phase !== 'active') {
      throw new Error(`只有 active/paused/blocked 目标可恢复（当前 ${goalPhaseLabel(phase)}）`)
    }
    if (state.goal.roundsStarted >= state.goal.maxRounds) {
      state.goal.roundsStarted = 0 // 预算已耗尽时恢复 = 新的一轮预算
    }
    state.goal.phase = 'active'
    state.goal.activation = 'armed'
    state.goal.blockedStreak = 0
    state.goal.blockedReason = null
    // 恢复即清痕：pausedReason 只描述「当前这次暂停」。
    state.goal.pausedReason = ''
    state.goal.pausedAt = 0
    await saveGoal(sessionId)
    // 恢复不只是改状态：顺手点火，否则「恢复成功」但没回合边沿仍然不动。
    // 等点火落地再返回 —— 浮窗点「继续」后刷新到的必须已经是「下一轮已排队」的状态。
    await kickGoalDrive(liveAgentOf(sessionId))
    return goalView(sessionId)
  }

  async function clearGoal(sessionId) {
    const state = ensureState(sessionId)
    state.goal = emptyGoal()
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  // 模型每轮末调用 progress_goal_report 报状态；助手草案只作建议、不自动调这里。
  async function applyGoalReport(sessionId, report) {
    const state = ensureState(sessionId)
    const g = state.goal
    if (g.phase !== 'active') {
      // F4 兜底：被插件副作用误判为抢占而 paused 时，本目标的轮末上报仍应被接受，
      // 否则「先 sync 板再 report」的稳定顺序会让收尾每次都失败。仅对 continue/wrapUp
      // 且未开始新一轮（currentRound===0）的收尾放行；complete/blocked 是状态决策，仍须 active。
      const stopping = report && (report.status === 'continue' || report.wrapUp === true)
      // 0.18.3 R16/R17：被显式 block（含 preempt:user）打断的那一轮，收尾上报同样放行——
      // 否则「先 sync 板再 report」的稳定顺序会让插话打断的那一轮每次都抛错。
      if (!((g.phase === 'paused' || g.phase === 'blocked') && stopping && Number(g.currentRound) === 0)) {
        // F5：把暂停/阻塞原因一并报出——否则模型只会看到 phase，无从判断是否被误伤。
        const why = g.phase === 'paused' && g.pausedReason
          ? `（暂停原因：${g.pausedReason}）`
          : (g.phase === 'blocked' && g.blockedReason ? `（阻塞原因：${g.blockedReason}）` : '')
        throw new Error(`目标当前为 ${goalPhaseLabel(g.phase)}${why}，只有 active 目标可上报`)
      }
    }
    if (!isObject(report)) throw new Error('上报必须是对象')
    const status = String(report.status || '')
    if (!['continue', 'complete', 'blocked'].includes(status)) throw new Error('status 必须是 continue/complete/blocked')

    if (status === 'complete') {
      const evidence = Array.isArray(report.evidence) ? report.evidence.filter((e) => typeof e === 'string' && e.trim()) : []
      if (evidence.length === 0) throw new Error('complete 必须提供至少一条证据 evidence')
      const gate = evaluateBoardGate(state)
      if (!gate.ok) {
        // 0.18.0 R2：拒绝理由结构化——GATE_BOARD.details.blockers / GATE_PLAN.details.unchecked
        // （含 file:line）+ 可照抄的 suggestions，模型下一步知道该改哪一项。
        throw boardFail(gate.code || 'GATE_BOARD', gate.message, gate.details, state)
      }
      g.phase = 'complete'
      g.activation = 'disarmed'
      g.currentRound = 0
      g.blockedStreak = 0
      g.blockedReason = null
      await saveGoal(sessionId)
      return goalView(sessionId)
    }

    if (status === 'blocked') {
      const reason = text(report.blocker, 400) || '未提供阻塞原因'
      if (g.blockedReason === reason) g.blockedStreak += 1
      else { g.blockedReason = reason; g.blockedStreak = 1 }
      if (g.blockedStreak >= GOAL_BLOCK_STREAK) {
        g.phase = 'blocked'
        g.activation = 'disarmed'
        g.currentRound = 0
      }
      await saveGoal(sessionId)
      return goalView(sessionId)
    }

    // continue：确认有实质进展，清 blocked 累积，轮次计数不在这里（由驱动器派发时计）
    g.blockedStreak = 0
    g.blockedReason = null
    await saveGoal(sessionId)
    return goalView(sessionId)
  }

  /**
   * 0.12.0 R4：收段动作。顺序固定：
   *   ① 落一版 reason='segment' 的归档（handoff 带 segmentSummary + segment 段序）；
   *   ② wrapUpCompact=on/auto 时调宿主 compaction.compactNow —— CCI 挂载时由它装配 digest，
   *      未挂载/未暴露只记 'unavailable'，绝不阻塞（收段成功与否不取决于记忆整理）。
   */
  async function performWrapUp(sessionId, agent, segmentSummary) {
    const o = obsOf(sessionId)
    //  收段即本轮的检查点已兑现——同一轮不再重复催总结。
    const goal = (states.get(sessionId) || {}).goal
    if (goal) {
      o.checkpointRound = Math.trunc(Number(goal.currentRound) || 0)
      o.checkpointLevel = 0
      o.budgetLatch = 0
    }
    const summary = text(segmentSummary, 800) || ''
    let archive = null
    try {
      archive = captureArchive(sessionId, 'segment', { segmentSummary: summary, ops: Number(o.turnCalls) || 0 })
    } catch (_err) {}
    let compaction = 'off'
    const compactMode = String(cfg.wrapUpCompact || 'off')
    const wantCompact = compactMode === 'on' || (compactMode === 'auto' && goal && goal.phase === 'active' && goal.activation === 'armed')
    if (wantCompact) {
      compaction = 'unavailable'
      try {
        const svc = ctx.get('compaction')
        if (svc && typeof svc.compactNow === 'function') {
          const signal = typeof AbortController === 'function' ? new AbortController().signal : undefined
          await svc.compactNow(agent, signal)
          compaction = 'ok'
        }
      } catch (err) {
        compaction = `error: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    return { archiveSeq: archive ? Math.trunc(Number(archive.seq) || 0) : 0, compaction, segmentSummary: summary }
  }

  function renderGoalViewText(view) {
    const parts = [
      `Objective: ${JSON.stringify(view.objective)}`,
      `Status: ${goalPhaseLabel(view.phase)}`,
      `Rounds: ${view.roundsStarted}/${view.maxRounds}`,
      `Activation: ${view.activation}`,
      `Board: ${view.board.done}/${view.board.total} done · ${view.board.percent}%`,
    ]
    if (view.blockedReason) parts.push(`Blocker: ${view.blockedReason} (streak ${view.blockedStreak}/${GOAL_BLOCK_STREAK})`)
    // F5：paused 必须能回答「谁暂停的」，否则只剩猜。
    if (view.phase === 'paused' && view.pausedReason) parts.push(`Paused by: ${view.pausedReason}`)
    return parts.join('\n')
  }

  // —— 续轮驱动器（重试）：idle → followup 带自有 source 的 <progress_goal_round> ——
  // 每 agent 一个 attempt 状态：queued/claimed/cancelled + 串行 FIFO；官方 driver 的轻量版。
  const goalDrives = new WeakMap() // agent -> {attempt, requested, run, stopping}

  function driveStateFor(agent) {
    let s = goalDrives.get(agent)
    if (!s) {
      // agent 必须存在 live state 上：driveGoal(state) 从这里取 agent（对齐官方 DriverState）。
      s = { agent, attempt: undefined, requested: false, run: undefined, stopping: false }
      goalDrives.set(agent, s)
    }
    return s
  }

  function sameGoalSource(message, attempt) {
    if (!attempt || !message || !message.source) return false
    const src = message.source
    return src.kind === GOAL_SOURCE_KIND && src.goalId === attempt.goalId && src.revision === attempt.revision && src.round === attempt.round
  }

  function isGoalRoundMessage(message) {
    return Boolean(message && message.source && message.source.kind === GOAL_SOURCE_KIND && message.source.round > 0)
  }

  // 0.13.0-rc.4 R5：goal 轮焦点快照。doing/blocked 全列 + 第一个非 done 起最多 5 个
  // todo + 本回合刚完成的 done 最多 3 个；其余折叠成一行（不进明细、不可误删）。
  function renderGoalFocusSnapshot(state, round) {
    const items = (state && Array.isArray(state.items) ? state.items : [])
      .slice().sort((a, b) => a.order - b.order)
    if (items.length === 0) return ['(空板)']
    const marks = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const row = (item) => {
      const age = round > 0 && Number(item.touchedRound) > 0 ? round - Number(item.touchedRound) : 0
      const stale = age >= 3 ? `[陈旧 ${age} 轮]` : ''
      const bits = [`${marks[item.status] || '[ ]'} ${item.id} ${item.title}（${item.percent}%）${stale}`]
      if ((item.status === 'doing' || item.status === 'blocked') && item.current) bits.push(`当前：${item.current}`)
      if (item.status === 'doing' && item.next) bits.push(`下一步：${item.next}`)
      if (item.status === 'blocked') bits.push(`阻塞：${item.note || '等待中'}`)
      // 元任务（板关于板的项）单独标注，不占焦点区。
      const meta = /审计|板漂移|todolist|进度板/.test(String(item.title || ''))
      return '- ' + bits.join(' · ') + (meta ? ' · [元任务：仅标注，本轮不处理]' : '')
    }
    const lines = []
    const focused = new Set()
    for (const item of items) {
      if (item.status === 'doing' || item.status === 'blocked') { lines.push(row(item)); focused.add(item.id) }
    }
    const firstOpen = items.findIndex((it) => it.status !== 'done')
    if (firstOpen >= 0) {
      let taken = 0
      for (const item of items.slice(firstOpen)) {
        if (taken >= 5) break
        if (item.status !== 'todo' || focused.has(item.id)) continue
        lines.push(row(item)); focused.add(item.id); taken += 1
      }
    }
    let closed = 0
    const roundAt = obsOf(state.sessionId).goalRoundStart && obsOf(state.sessionId).goalRoundStart.at
    for (const item of items.slice().reverse()) {
      if (closed >= 3) break
      if (item.status !== 'done' || focused.has(item.id)) continue
      if (roundAt && Number(item.closedAt) < Number(roundAt)) continue
      lines.push(row(item)); focused.add(item.id); closed += 1
    }
    const rest = items.filter((it) => !focused.has(it.id))
    if (rest.length > 0) {
      const orders = rest.map((it) => Number(it.order) || 0)
      const oldest = Math.min(...rest.map((it) => round > 0 && Number(it.touchedRound) > 0 ? round - Number(it.touchedRound) : 0))
      lines.push(`…另有 ${rest.length} 项不在本轮焦点（order ${Math.min(...orders)}–${Math.max(...orders)}，最早 ${oldest} 轮未动）：本轮不处理，也不得因此删除；确认无关请标 blocked 并写一句理由。`)
    }
    return lines
  }

  // 构造 followup 消息的 content，把板清单与助手轮次草案（若有）拼进去。
  function renderGoalRoundContent(sessionId, round, view) {
    const state = states.get(sessionId)
    const checklist = state ? renderGoalFocusSnapshot(state, Math.trunc(Number(round) || 0)).join('\n') : '(空板)'
    const parts = [
      `${GOAL_TAG}`,
      `Objective: ${JSON.stringify(view.objective)}`,
      `Round: ${round}/${view.maxRounds}`,
      '',
      '<progress-board-snapshot>',
      checklist,
      '</progress-board-snapshot>',
    ]
    if (oRoundDraftOf(sessionId)) parts.push('', `助手建议：${oRoundDraftOf(sessionId)}`)
    // 0.12.0 R3：开轮先清段 + 段预算。两条都是硬规则，写在「继续推进」之前——
    // 旧提示只要求「继续 + 全完成才 complete」，没有收口出口，长目标会无限堆任务。
    // 【开轮先清段】列出具体陈旧项 id + 可执行的 progress_update 形态。
    if (state && Array.isArray(state.items)) {
      const stale = state.items.filter((it) => round > 0 && Number(it.touchedRound) > 0 && round - Number(it.touchedRound) >= 3)
      if (stale.length > 0) {
        const ids = stale.slice(0, 8).map((it) => it.id + '（' + String(it.title || '').slice(0, 24) + '）').join('、')
        parts.push('', `【开轮先清段】以下项已连续 ≥3 轮未动：${ids}。确认与 objective 无关就执行 progress_update({changes:[{id:'<项id>',remove:true,note:'连续3轮未动且无关，移到下一段'}]})；仍相关则标 blocked 并写理由。不许把上一段的旧任务带进新轮。`)
      } else parts.push('', '【开轮先清段】与 objective 无关、或连续 3 轮未更新、或已完成但未验证的板项，先标 blocked（current 写「移到下一段」）或移除；不许把上一段的旧任务带进新轮。')
    } else parts.push('', '【开轮先清段】与 objective 无关、或连续 3 轮未更新、或已完成但未验证的板项，先标 blocked（current 写「移到下一段」）或移除；不许把上一段的旧任务带进新轮。')
    const segmentSteps = Math.trunc(Number(cfg.segmentSteps) || 0)
    if (segmentSteps > 0) {
      parts.push(`【段预算】本回合步数达到 ${segmentSteps} 步（一步 = 一次模型步，不是工具调用数）就停止开新方向：把已推进项标 done 并写证据，写 3 行段摘要，然后调用 progress_goal_report({status:'continue', wrapUp:true, summary:'…'}) 收段。`)
    }
    parts.push(
      '',
      '继续在**同一会话**朝目标推进：以当前工作区、工具结果与持久化状态为准，先核对进度板再行动；做出实质进展并验证。',
      '若要收尾，先确保进度板全部完成，再调用 progress_goal_report 报 status=complete 并给出 evidence。若受阻，报 status=blocked 并写清 blocker。否则报 status=continue，本目标会自动进入下一轮。',
      '每轮至少用 progress_update 同步一次进度板（无变化传 changes=[]）。',
      `${GOAL_TAG}`,
    )
    return [{ type: 'text', text: parts.join('\n') }]
  }

  // 助手轮次草案：存在 observers 上，由 Phase3 的辅助 LLM 写入；这里只读。
  function oRoundDraftOf(sid) {
    const o = observers.get(sid)
    return o && typeof o.roundDraft === 'string' && o.roundDraft ? o.roundDraft.slice(0, 400) : ''
  }

  async function driveGoal(state) {
    const { agent } = state
    const sessionId = String(agent.session?.id ?? agent.id)
    const current = ensureState(sessionId)
    const g = current.goal
    // 让路：官方目标 active 时不排队。0.18.3 R20：不再裸 return——有界退避，耗尽转显式 blocked。
    try {
      const official = ctx.get('goals')?.get?.(agent)
      if (official && official.phase === 'active' && official.activation === 'armed') {
        retryGoalDrive(sessionId, 'official-goal')
        return
      }
    } catch (_err) {}
    // 非本域驱动（idle/paused/blocked/未武装）：不是「不派发」的出口，无需退避也不该改状态。
    if (g.phase !== 'active' || g.activation !== 'armed') return
    if (g.roundsStarted >= g.maxRounds) {
      g.phase = 'blocked'
      g.activation = 'disarmed'
      g.blockedReason = `达到预算上限 ${g.maxRounds} 轮（roundsStarted=${g.roundsStarted}）`
      g.blockedStreak = 1
      g.currentRound = 0
      g.nextKickAt = 0
      g.retryCount = 0
      g.stallReason = ''
      await saveGoal(sessionId)
      return
    }
    // 已有一轮还在 inbox 里排队：要么是本进程刚排的（等它跑，别连排两轮），
    // 要么是上一次进程留下的孤儿（宿主 resume 时不会唤醒 durable inbox，
    // 它既不会被执行、又会挡住新轮 → 清掉它，按当前进度重排一轮）。
    try {
      const inbox = agent.inbox
      const lists = inbox ? [inbox.nextTurn, inbox.nextStep] : []
      const pending = []
      for (const list of lists) {
        if (!Array.isArray(list)) continue
        for (const m of list) if (isGoalRoundMessage(m)) pending.push(m)
      }
      if (pending.length > 0) {
        const attempt = state.attempt
        const ours = Boolean(attempt && pending.some((m) => m.id === attempt.messageId))
        const age = ours ? now() - Number(attempt && attempt.at) : Number.POSITIVE_INFINITY
        // 0.18.3 R20：自己的轮 <5min 视为正常在跑 → 退避重查（等它自己的 idle 边沿），不连排。
        if (ours && Number.isFinite(age) && age >= 0 && age < GOAL_ATTEMPT_STALE_MS) {
          retryGoalDrive(sessionId, 'pending-ours')
          return
        }
        // 孤儿轮次：它不会被唤醒，留着就是死锁 → 清掉后**继续往下派发**（绕路）。
        if (typeof inbox.remove !== 'function') {
          blockGoal(sessionId, 'no-remove')
          return
        }
        let cleared = true
        for (const m of pending) {
          if (!inbox.remove(m.id)) { cleared = false; break }
        }
        if (!cleared) {
          blockGoal(sessionId, 'no-remove')
          return
        }
      }
    } catch (_err) {}
    // 正常派发路径：清掉退避/停滞痕（watchdog 与面板靠它们判断「有没有可达路径」）。
    clearGoalRetry(sessionId)
    g.stallReason = ''
    g.nextKickAt = 0
    g.retryCount = 0
    const round = g.roundsStarted + 1
    const revision = current.revision
    //  记下本轮起点（板完成数 / 计划勾选快照），检查点只认「本轮新增完成」。
    const checkpointObs = obsOf(sessionId)
    checkpointObs.goalRoundStart = {
      round,
      started: false,
      done: current.items.filter((item) => item.status === 'done').length,
      plan: planCheckedStats(sessionId),
      // 工作集指纹：检查点的历史有用度门靠它判「这 30 步是不是还在啃同一批料」。
      workSet: workSetOf(current.items),
    }
    checkpointObs.checkpointRound = 0
    checkpointObs.checkpointLevel = 0
    checkpointObs.budgetLatch = 0
    checkpointObs.checkpointText = ''
    const content = renderGoalRoundContent(sessionId, round, goalView(sessionId))
    const message = {
      id: `pg-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'user',
      content,
      source: { kind: GOAL_SOURCE_KIND, goalId: g.id, revision, round },
    }
    // 声称本轮：写 currentRound + roundsStarted，避免重复派发
    g.currentRound = round
    g.roundsStarted = round
    await saveGoal(sessionId)
    state.attempt = { goalId: g.id, revision, round, messageId: message.id, phase: 'queued', stale: false, at: now() }
    try {
      if (typeof agent.followup !== 'function') throw new Error('agent.followup unavailable')
      agent.followup(message)
    } catch (err) {
      state.attempt = undefined
      g.phase = 'blocked'
      g.activation = 'disarmed'
      g.blockedReason = `续轮派发失败：${err instanceof Error ? err.message : String(err)}`
      g.currentRound = 0
      g.nextKickAt = 0
      g.retryCount = 0
      g.stallReason = ''
      await saveGoal(sessionId)
    }
  }

  function requestGoalDrive(agent) {
    const state = driveStateFor(agent)
    if (state.stopping) return state.run
    state.requested = true
    if (state.run !== undefined) return state.run
    let run
    try {
      run = (async () => {
        while (state.requested && !state.stopping) {
          state.requested = false
          try {
            await driveGoal(state)
          } catch (err) {
            // 单轮失败不阻断后续，但必须留痕：静默吞掉会让「设了目标却不续轮」无从排查。
            try {
              ctx.logger?.warn?.(`progress-union: goal round drive failed: ${err instanceof Error ? err.stack || err.message : String(err)}`)
            } catch (_logErr) {}
          }
        }
      })()
    } catch (_err) {
      state.run = undefined
      return undefined
    }
    state.run = run
    const retire = () => {
      state.run = undefined
      if (state.requested && !state.stopping) requestGoalDrive(agent)
    }
    run.then(retire, retire)
    return run
  }

  // —— 点火（重启自愈）：驱动器只挂在 running→idle 边沿上，而宿主重启后 agent
  //    由构造器以 idle 起家、不再产生该边沿；崩溃时已排队的一轮又只在内存 attempt
  //    里有效。于是「目标 active+armed」和「驱动器在跑」之间没有任何桥。
  //    这里给会话重新挂载/目标刚建好的场景补一次派发，桥接起来。
  const GOAL_KICK_DELAY_MS = 2500
  // 0.18.3 R18/R22：退避表、「在途轮次」判据（>5min 视为内存残影）、让路态重查间隔。
  const GOAL_KICK_RETRY_MS = [5000, 15000, 60000]
  const GOAL_ATTEMPT_STALE_MS = 5 * 60 * 1000
  const GOAL_EDGE_WAIT_MS = 15000
  const goalKickTimers = new Map() // agent -> timer（同 agent 只留一个，避免连排两轮）
  const goalRetryTimers = new Map() // sessionId -> 已排定的点火定时器（G-INV 第 2 条的唯一凭据）

  function goalDrivable(sessionId) {
    const goal = states.get(sessionId)?.goal
    return Boolean(goal && goal.phase === 'active' && goal.activation === 'armed')
  }

  function clearGoalRetry(sessionId) {
    const timer = goalRetryTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      goalRetryTimers.delete(sessionId)
    }
  }

  function resetGoalStall(g) {
    if (!g) return
    g.stallReason = ''
    g.nextKickAt = 0
    g.retryCount = 0
  }

  /**
   * 0.18.3 R22 出口一：可自愈的「先不派发」。
   * 排定时器 + 写 nextKickAt（G-INV 第 2 条），按退避表推进；耗尽升级 blockGoal。
   * opts.waitForIdle = 让路态：固定间隔重查，不因「回合还在跑」而升级 block。
   */
  function retryGoalDrive(sessionId, reason, delayMs, opts = {}) {
    const sid = String(sessionId || '')
    if (!sid) return undefined
    const g = ensureState(sid).goal
    if (!g || g.phase !== 'active' || g.activation !== 'armed') return undefined
    const waitForIdle = opts.waitForIdle === true
    const used = Number.isSafeInteger(g.retryCount) && g.retryCount > 0 ? g.retryCount : 0
    let delay
    if (Number.isFinite(delayMs) && delayMs > 0) delay = Math.trunc(delayMs)
    else if (waitForIdle) delay = GOAL_EDGE_WAIT_MS
    else delay = GOAL_KICK_RETRY_MS[used]
    if (delay === undefined) {
      // 退避耗尽：不再无限让路。在途轮次仍满足 G-INV 第 1 条，只记原因不 block。
      if (Number(g.currentRound) > 0) {
        g.stallReason = text(reason, 200) || 'unspecified'
        return undefined
      }
      return blockGoal(sid, reason)
    }
    clearGoalRetry(sid)
    g.stallReason = text(reason, 200) || 'unspecified'
    g.retryCount = used + 1
    g.nextKickAt = now() + delay
    void saveGoal(sid)
    const fire = () => {
      goalRetryTimers.delete(sid)
      const live = states.get(sid)?.goal
      if (!live || live.phase !== 'active' || live.activation !== 'armed') return
      live.nextKickAt = 0
      const agent = liveAgentOf(sid)
      // 在途 attempt（<5min）已满足 G-INV 第 1 条：等它自己的 idle 边沿，不再排。
      const ds = agent ? driveStateFor(agent) : undefined
      const attempt = ds && ds.attempt
      const fresh = Boolean(attempt) && now() - Number(attempt.at || 0) < GOAL_ATTEMPT_STALE_MS
      if (fresh) return
      if (!agent || (agent.status && agent.status !== 'idle')) {
        // 回合非空载、idle 边沿还没来：让路态继续等；退避态按表推进（耗尽即 block）。
        retryGoalDrive(sid, reason, 0, waitForIdle ? { waitForIdle: true } : {})
        return
      }
      // 轮次残影（有 currentRound 无 attempt）先清掉，否则下一轮会被栅栏判 stale 白烧预算。
      if (Number(live.currentRound) > 0) {
        live.currentRound = 0
        void saveGoal(sid)
      }
      void requestGoalDrive(agent)
    }
    const timer = setTimeout(fire, delay)
    if (typeof timer?.unref === 'function') timer.unref()
    goalRetryTimers.set(sid, timer)
    return undefined
  }

  /**
   * 0.18.3 R22 出口二：不可自愈的「不派发」。
   * 显式 blocked + 原因（面板可见、一键继续），绝不留「状态说在跑、驱动器没在跑」的半死。
   */
  function blockGoal(sessionId, reason) {
    const sid = String(sessionId || '')
    if (!sid) return undefined
    const state = ensureState(sid)
    const g = state.goal
    if (!g || g.phase !== 'active' || g.activation !== 'armed') return g
    clearGoalRetry(sid)
    g.phase = 'blocked'
    g.activation = 'disarmed'
    g.blockedReason = text(reason, 200) || 'unspecified'
    g.blockedStreak = (Number.isSafeInteger(g.blockedStreak) ? g.blockedStreak : 0) + 1
    g.currentRound = 0
    resetGoalStall(g)
    void saveGoal(sid)
    return g
  }

  // 0.18.3 R17：用户插话语义。旧值 'pause' 运行期按 'block' 处理并只记一次诊断
  // （不改用户配置文件、不报错）；非法值一律回落 yield。
  let preemptMigratedNoticed = false
  function goalPreemptMode() {
    const raw = String(cfg.goalPreempt || 'yield')
    if (raw === 'pause') {
      if (!preemptMigratedNoticed) {
        preemptMigratedNoticed = true
        try { ctx.logger?.warn?.('progress-union: goalPreempt 旧值 "pause" 已按 "block" 处理（请改成 yield 或 block）') } catch (_err) {}
      }
      return 'block'
    }
    return raw === 'block' ? 'block' : 'yield'
  }

  function kickGoalDrive(agent, delayMs = 0) {
    if (!agent || !agent.id) return undefined
    const pending = goalKickTimers.get(agent)
    if (pending) clearTimeout(pending)
    const fire = () => {
      goalKickTimers.delete(agent)
      try {
        if (!cfg.goalResumeOnLoad) return undefined
        const sid = String(agent.session?.id ?? agent.id)
        if (!goalDrivable(sid)) return undefined
        // 0.18.3 R18：回合正在跑不再「一次性放弃」。边沿可能被错过，必须退避重排；
        // 连续 4 次仍等不到空闲回合 → blockGoal('no-edge')（可见且可继续）。
        if (agent.status && agent.status !== 'idle') {
          return retryGoalDrive(sid, 'no-edge')
        }
        const liveAgent = ctx.get('agents')?.get?.(agent.id)
        if (liveAgent && liveAgent !== agent) return requestGoalDrive(liveAgent)
        return requestGoalDrive(agent)
      } catch (_err) {
        return undefined
      }
    }
    if (delayMs > 0) {
      // 多个会话同时挂载时错开点火，别在启动瞬间同时开十几个回合。
      const queueDelay = delayMs + Math.min(goalKickTimers.size, 20) * 400
      const timer = setTimeout(fire, queueDelay)
      if (typeof timer?.unref === 'function') timer.unref()
      goalKickTimers.set(agent, timer)
      return undefined
    }
    return fire()
  }

  // 会话 → 活着的 agent。agentOfSession 只在 hook 时装一次；插件热装/重启后可能缺项，
  // 所以兜底扫一遍 agents.list()，找不到就返回 undefined（不硬猜）。
  function liveAgentOf(sessionId) {
    if (!sessionId) return undefined
    try {
      const known = agentOfSession.get(sessionId)
      if (known && (!known.session || String(known.session.id ?? known.id) === sessionId)) {
        const live = agents?.list?.() ?? []
        if (live.length === 0 || live.includes(known)) return known
      }
      for (const agent of agents?.list?.() ?? []) {
        if (sessionOfAgent(agent) === sessionId) {
          agentOfSession.set(sessionId, agent)
          return agent
        }
      }
    } catch (_err) {}
    return undefined
  }

  // ==========================================================================
  // 0.19.0 W1：计划会话命名（R1–R8）。
  //   绑定 plan 时把会话标题改成计划名，不再留宿主的「未命名」兜底。
  //   三道闸必须在**写之前**判完：标题写入是 durable 事件且会被 pin 成 user 源，
  //   写错了没法区分「用户手写」与「插件写的」，也就没法安全回退。
  //   全函数 try/catch：改名失败绝不影响绑定/开局主流程（R6）。
  // ==========================================================================
  function maybeAdoptPlanTitle(sessionId, slug, trigger = '') {
    try {
      if (!sessionId || !slug) return false
      // R7：开关（默认 true）。关掉即逐字退回旧行为。
      if (cfg.plan.titleAdopt === false) return false
      const key = `${sessionId}\u0000${slug}`
      // R5：同会话同 slug 只写一次（scanPlan 每回合多次调用）。
      if (adoptedPlanTitles.has(key)) return false
      const agent = liveAgentOf(sessionId)
      const session = agent && agent.session
      if (!session) return false
      // 子会话不参与：命名是「人看的会话」的属性。
      const depth = Number(session.delegationDepth)
      if (Number.isFinite(depth) && depth > 0) return false
      // cwd 链：顶层的 cwd 优先（见 sessionCwd 注释），拿不到就跳过，不猜 process.cwd()。
      const cwd = sessionCwd(session)
      if (!cwd) return false
      const resolved = planTitleOf(path.join(cwd, PLAN_DIR, String(slug)), String(slug))
      const target = String(resolved.title || '').trim()
      if (!target) return false
      // R4/R5：现有标题已 pin 成用户源 → 不动；已等于目标 → 记幂等键后零调用。
      const titles = ctx.get('sessionTitle')
      let current
      try {
        current = titles && typeof titles.get === 'function' ? titles.get(session) : undefined
      } catch (_err) {
        current = undefined
      }
      const currentTitle = current && typeof current.title === 'string' ? current.title : ''
      const currentKind = current && current.source && typeof current.source.kind === 'string' ? current.source.kind : ''
      if (currentKind === 'user' && !planTitledSessions.has(sessionId)) {
        adoptedPlanTitles.add(key)
        writeDiag('title', { event: 'title-pinned', sessionId, slug, trigger, current: currentTitle })
        return false
      }
      if (currentTitle === target) {
        adoptedPlanTitles.add(key)
        return false
      }
      let renamed = false
      let via = ''
      if (titles && typeof titles.rename === 'function') {
        titles.rename(session, target)
        renamed = true
        via = 'sessionTitle'
      } else {
        // 降级：sessionController 只要 sessionId，覆盖 sessionTitle 缺席的部署。
        const controller = ctx.get('sessionController')
        const rename = controller && controller.session && controller.session.rename
        if (typeof rename === 'function') {
          const out = rename({ sessionId, title: target })
          if (out && typeof out.then === 'function') void out.catch(() => {})
          renamed = true
          via = 'sessionController'
        }
      }
      if (!renamed) {
        writeDiag('title', { event: 'title-unavailable', sessionId, slug, trigger, target })
        return false
      }
      adoptedPlanTitles.add(key)
      planTitledSessions.add(sessionId)
      writeDiag('title', {
        event: 'title-adopted',
        sessionId,
        slug,
        trigger,
        target,
        fromSpec: resolved.fromSpec,
        truncated: resolved.truncated,
        via,
      })
      return true
    } catch (err) {
      // R6：只记诊断，绝不 rethrow（绑定主流程优先）。
      try {
        writeDiag('title', { event: 'title-error', sessionId, slug, trigger, error: String(err && err.message || err) })
      } catch (_err) {}
      return false
    }
  }
  // —— 浮窗/面板的暂停·继续（HTTP 控制面）——
  // pause：落 paused 并撤回本轮（排队中的续轮一起撤掉，不让它暂停后偷偷再跑一轮）；
  //        回合正在跑时中断它——「暂停」就该立刻停手，而不是等这一轮自己跑完。
  // resume：重新武装 + 立刻点火（不等用户再发一条消息来制造 idle 边沿）。
  async function controlGoal(sessionId, action) {
    if (action === 'status') return goalView(sessionId)
    if (action === 'pause') {
      const view = await pauseGoal(sessionId, 'control-plane')
      const agent = liveAgentOf(sessionId)
      if (agent) {
        try {
          const ds = driveStateFor(agent)
          const attempt = ds.attempt
          ds.attempt = undefined
          if (attempt && agent.inbox && typeof agent.inbox.remove === 'function') {
            agent.inbox.remove(attempt.messageId)
          }
        } catch (_err) {}
        try {
          if (agent.status === 'running' && typeof agent.cancel === 'function') {
            agent.cancel({ kind: 'user' }, { keepInbox: true })
          }
        } catch (_err) {}
      }
      return view
    }
    if (action === 'resume') return resumeGoal(sessionId)
    throw new Error(`未知的目标控制动作：${action}`)
  }

  // ==========================================================================
  // B. 注入面（board 三块照板 + 鲸程文件上报协议收敛）
  // ==========================================================================

  function pendingContext(sessionId) {
    if (!isEnabled(sessionId)) return ''
    const state = states.get(sessionId)
    if (!state || state.userRevision <= state.agentSeenRevision) return ''
    const changes = state.userChanges.filter((change) => change.revision > state.agentSeenRevision).slice(-20)
    if (changes.length === 0) return ''
    const lines = changes.map(describeChange)
    return `<progress-board-user-edits revision="${state.userRevision}">
用户在进度板上做了以下改动。只依据这些改动调整方向，不要重读整份计划；用户改动优先于你原来的计划。
${lines.join('\n')}
处理完后调用 progress_update，传 ackUserRevision=${state.userRevision}。如果这些改动不要求修改任务，也可以传 changes=[] 仅确认收到。
</progress-board-user-edits>`
  }

  /**
   * 0.12.0 R5：plan.boardProject='auto' 时按未勾 task 直接建板（确定性投影）。
   * 只在「命中计划 + 板为空」时动手；建完仍由 progress_update 增量维护。
   * 返回 { created, total, truncated } 或 null。
   */
  function projectPlanBoard(sessionId, plan) {
    const state = states.get(sessionId)
    if (!state || state.items.length > 0 || !plan) return null
    const pending = []
    for (const phase of plan.phases || []) {
      for (const task of phase.tasks || []) if (!task.checked) pending.push(task)
    }
    if (!pending.length) return null
    const picked = pending.slice(0, MAX_CHANGES)
    const changes = picked.map((task, index) => ({
      title: `${task.id || task.key} ${task.text}`.trim().slice(0, MAX_TITLE),
      status: index === 0 ? 'doing' : 'todo',
      current: index === 0 ? '按 tasks.md 逐条展开，正在做第一项' : '',
    }))
    // applyChanges 在第一个 await 之前就把 states 写好了，所以这里不 await 也能保证
    // 本次请求的 kickoff 文案与下一次看板一致；失败静默（下回合还有机会）。
    void applyChanges({ sessionId, changes, origin: 'plan' }).catch(() => {})
    return { created: changes.length, total: pending.length, truncated: pending.length > changes.length }
  }

  function kickoffContext(sessionId) {
    // 走 ensureState 而不是 states.get：模型请求可能早于面板轮询，冷启动回灌必须在这里也能发生，
    // 否则重启后第一轮模型看到的是「板为空」——正是 0.6.2 要修的那个假象。
    const state = ensureState(sessionId)
    if (state.enabled !== true) return ''
    const o = obsOf(sessionId)
    // 0.12.0 R3：超长回合的一次性 goal 建议（计数触发，注入后清掉，不重复）。
    if (o.goalSuggest) {
      const suggest = o.goalSuggest
      o.goalSuggest = null
      return `<progress-board-kickoff>
⚠ 本回合已 ${suggest.steps} 步（≥${cfg.goalAutoSteps} 步阈值，一步 = 一次模型步），板上有 ${suggest.items} 项在推。建议用 /progress-goal <objective> 改成目标驱动续轮：先把当前段收口（已推进项标 done + 证据，无关项标 blocked），再开下一轮。若任务本来就快结束，忽略本条即可。
</progress-board-kickoff>`
    }
    // v0.6.2：接续板优先于「当前为空」——冷启动回灌过的板必须先对账，绝不从 0 重建。
    const restored = state && isObject(state.restoredFrom) ? state.restoredFrom : null
    if (restored && state.items.length > 0 && !restoredNudged.has(sessionId)) {
      restoredNudged.add(sessionId)
      const at = new Date(Number(restored.at) || now())
      const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0')
      return `<progress-board-kickoff>
进度板已从上一版会话归档接续（归档 v${restored.seq} · rev ${restored.revision} · ${hhmm}，共 ${state.items.length} 项），版本号从 rev ${restored.revision} 继续，**不要从 0 重建计划**。本回合第一个工具调用仍是 progress_update：先按板上现状对账（完成的标 done、在做的改 current、已作废的移除），再动手；不是新任务就传 changes=[] 确认。
</progress-board-kickoff>`
    }
    if (!state || state.items.length === 0) {
      // 0.12.0 R1/R5：空板的三路文案——命中计划就要求「读 tasks.md 逐条搬家」，
      // 歧义就给候选并要求显式绑定，都没有才退回旧的「2–5 条扁平任务」。
      const plan = scanPlan(sessionId)
      const hint = planHintOf(sessionId)
      if (plan && plan.counts.pending > 0 && cfg.plan.boardProject !== 'off') {
        const drifted = cfg.plan.boardProject !== 'off'
        if (drifted && cfg.plan.boardProject === 'auto') {
          const projected = projectPlanBoard(sessionId, plan)
          if (projected) {
            return `<progress-board-kickoff>
进度板为空，已按 .agents/plans/${plan.slug}/tasks.md 的未勾 task 预建 ${projected.created} 项（共 ${projected.total} 项未完${projected.truncated ? `，超出单次上限只建前 ${projected.created} 项` : ''}，标题保留 task 编号，首项 doing）。先读一次板面快照确认，再增量维护；不要从 0 重建、不要改写 task 标题，spec.md 只作背景。
</progress-board-kickoff>`
          }
        }
        return `<progress-board-kickoff>
进度板当前为空。本回合第一个工具调用仍是 progress_update，但内容必须来自 .agents/plans/${plan.slug}/tasks.md：逐个未勾 task 原样搬成板项（标题保留 task 编号，按 Phase 顺序，共 ${plan.counts.pending} 项），不新增、不合并、不改写；spec.md 只作背景。
</progress-board-kickoff>`
      }
      const candidates = hint && hint.kind === 'ambiguous' && hint.candidates.length
        ? `检测到 ${hint.candidates.length} 份候选计划（${hint.candidates.slice(0, 5).map((x) => x.slug).join('、')}），但从本条消息分辨不出属于哪份——先不要按计划展开；需要时用 /progress plan <slug> 显式绑定。`
        : ''
      return `<progress-board-kickoff>
进度板已启用但当前为空。本回合的第一个工具调用必须是 progress_update：先建立 2–5 个扁平任务（第一项设为 doing，current 写正在做什么），然后再调用其他工具或开始实现。${candidates ? '\n' + candidates : ''}
</progress-board-kickoff>`
    }
    // 0.12.0 R2：非 goal 会话的收尾核对——上一回合 completed 但板还有余项时，
    // 下一回合请求先要一次裁决（blocked + 理由 / 先标 done），每回合至多一次。
    const end = o.lastTurnEnd
    if (end && state.goal.phase === 'idle' && end.pending > 0 && end.nudgedTurn !== end.turn) {
      end.nudgedTurn = end.turn
      const doing = Array.isArray(end.doingTitles) && end.doingTitles.length ? `（doing：${end.doingTitles.join('、')}）` : ''
      return `<progress-board-kickoff>
上一回合结束时板还有 ${end.pending} 项未完成${doing}。若已放弃请标 blocked 并写理由；若已完成请先标 done 再结束。
</progress-board-kickoff>`
    }
    // 0.12.0 R5：非空板的漂移提示（每 60s 至多一次；off 时不提示）。
    if (cfg.plan.boardProject !== 'off') {
      const drift = planDriftOf(sessionId)
      if (drift && !drift.aligned) {
        const at = now()
        const last = lastKickoffAt.get(sessionId) ?? 0
        if (at - last >= KICKOFF_COOLDOWN_MS) {
          lastKickoffAt.set(sessionId, at)
          const bits = []
          if (drift.missing.length) bits.push(`缺 ${drift.missing.length} 项（${drift.missing.slice(0, 5).join('、')}）`)
          if (drift.extra.length) bits.push(`多 ${drift.extra.length} 项`)
          if (drift.doneMismatch.length) bits.push(`完成态不符 ${drift.doneMismatch.length} 项（${drift.doneMismatch.slice(0, 5).join('、')}）`)
          return `<progress-board-kickoff>
板与 tasks.md 未对齐：${bits.join('、')}。先补齐/移除再继续；不要用新任务掩盖缺口。
</progress-board-kickoff>`
        }
      }
    }
    // 板走完计划是更新静默停下的地方：空板之外，全完成或超 10 分钟没更新都再推一次。
    const allDone = state.items.every((item) => item.status === 'done')
    const idleMs = now() - (finiteNumber(state.updatedAt) ?? 0)
    if (!allDone && idleMs < Number(cfg.staleMs)) return ''
    // 投影每次 model request 重建而非每回合一次：一回合至多推一次，避免每步都邀请 changes=[]。
    const at = now()
    const lastNudge = lastKickoffAt.get(sessionId) ?? 0
    if (at - lastNudge < KICKOFF_COOLDOWN_MS) return ''
    lastKickoffAt.set(sessionId, at)
    const reason = allDone
      ? '进度板上的任务已全部完成'
      : `进度板已有 ${Math.round(idleMs / 60000)} 分钟没有更新`
    return `<progress-board-kickoff>
${reason}。本回合开始前先用 progress_update 处理进度板：用户这条消息是新任务就先增补任务（第一项设为 doing，current 写正在做什么）再动手；不是新任务就传 changes=[] 确认。不要重发整份旧计划。
</progress-board-kickoff>`
  }

  // ==========================================================================
  // B2. 观察者（辅助主模型观察最近输出/清单；板滞后先自动补事实性 current，再催办）
  //     依据：assistant/message（最近输出）、tool/call（最近动作）、
  //     step/start（距上一次写板的步数）——都是会话事件里的事实，不做语义猜测。
  // ==========================================================================

  const observers = new Map()

  function obsOf(sid) {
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
  function noteBoardWrite(sid, origin, at) {
    const o = obsOf(sid)
    o.lastBoardAt = at
    o.stepsSinceBoard = 0
    if (origin !== 'observer' && origin !== 'assistant' && origin !== 'ops') {
      o.lastModelAt = at
      o.stepsSinceModel = 0
    }
  }

  function briefArgs(raw) {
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
  function toolLabel(x) {
    const head = x && x.count > 1 ? `${x.name}×${x.count}` : String(x && x.name || '')
    if (!cfg.toolGloss.enabled) return head
    const gloss = String(x.gloss || '')
    const tail = x.result ? ' → ' + String(x.result) : ''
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
  function maybeSuggestGoal(sid, o) {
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
      const seed = state.items.find((item) => item.status === 'doing') || state.items[0]
      const objective = String((seed && seed.title) || state.taskTitle || '').slice(0, 600) || '推进当前任务'
      void createGoal(sid, objective).catch(() => {})
      return
    }
    o.goalSuggest = { steps: o.turnSteps, calls: o.turnCalls, items: state.items.length, at: now() }
  }

  function recordTool(sid, data) {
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
      o.files = (o.files || []).filter((x) => x.path !== file)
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
  function attachToolResult(o, at, callId, digest) {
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
  function recordToolResult(sid, data) {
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
  function downloadView(state, at) {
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
      .filter((item) => item.status === 'doing' && isDownloadItem(item))
      .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))[0]
    if (onBoard) {
      const pct = Number(onBoard.percent)
      if (Number.isFinite(pct) && pct > 0 && pct < 100) {
        return { active: true, basis: 'board', kind: String(ld.kind || ''), target: String(onBoard.title || target).slice(0, 90), percent: Math.round(pct * 10) / 10, bytes: '', background, elapsedSec }
      }
    }
    return { active: true, basis: 'elapsed', kind: String(ld.kind || ''), target, percent: null, bytes: '', background, elapsedSec }
  }

  // 只认路径类参数（覆盖主流 fs 工具命名），拿不到就不记——不猜。
  function filePathOf(raw) {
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

  function shortPath(p) {
    const s = String(p || '')
    return s.length > 64 ? '…' + s.slice(-64) : s
  }

  function recordOutput(sid, data) {
    const msg = data && data.message ? data.message : data
    const t = textOf(msg).replace(/\s+/g, ' ').trim()
    if (!t) return
    const o = obsOf(sid)
    o.outputs.push({ at: now(), text: t.length > 160 ? t.slice(0, 160) + '…' : t })
    if (o.outputs.length > 4) o.outputs.splice(0, o.outputs.length - 4)
  }

  // 板上还有活干才算"需要催"：全完成/空板不打扰。
  function boardHasWork(sid) {
    const s = states.get(sid)
    return Boolean(s && s.enabled && s.items.some((item) => item.status !== 'done'))
  }

  function modelIsLate(sid, at) {
    const o = obsOf(sid)
    return o.stepsSinceModel >= cfg.observer.maxIdleSteps || at - o.lastModelAt >= cfg.observer.maxIdleMs
  }

  // 观察者自动补 current：只用事实（最近一次工具调用），不动 status/percent。
  // 0.14.0 心跳：时间上限 heartbeatMaxMs（默认 100s）或步数下限 heartbeatSteps（默认 3 步），
  // 任一命中即检查；autoSyncThrottleMs 只做两次写入之间的最小间隔（默认 20s）。
  function maybeAutoSync(sid, at) {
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
    const doing = state.items.find((item) => item.status === 'doing')
    if (!doing) return
    const line = `自动同步：${lastTool.name}${lastTool.brief ? ' · ' + lastTool.brief : ''}`.slice(0, MAX_TEXT)
    if (doing.current === line) return
    o.lastAutoSyncAt = at
    void applyChanges({ sessionId: sid, changes: [{ id: doing.id, current: line }], origin: 'observer' }).catch(() => {})
  }

  // —— 辅助 LLM：registered（宿主 llm.stream） / direct（自建端点），默认关 ——
  function assistantReady() {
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
  async function assistantRegistration(a) {
    if (!a || a.mode !== 'registered') return 'skipped'
    const provider = String(a.provider || '').trim()
    const model = String(a.model || '').trim()
    if (!provider || !model) return 'skipped'
    if (!llm || typeof llm.listProviders !== 'function') return 'unknown-dir'
    let providers = []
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
  function obsErrorOfLive() {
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
  function parseProposal(raw) {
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
  function applyAssistantSlotChanges(state, sid, proposal, a) {
    const board = isObject(proposal.board) ? proposal.board : {}
    const rawChanges = Array.isArray(board.changes) ? board.changes : []
    if (rawChanges.length === 0) return { count: 0, ackUserRevision: undefined }
    const byId = new Map(state.items.map((item) => [item.id, item]))
    const changes = []
    // 用户未确认的改动优先：本次先 ack，助手不得覆盖它们。
    const ackUserRevision = state.userRevision > state.agentSeenRevision ? state.userRevision : undefined
    for (const candidate of rawChanges.slice(0, Math.max(1, Number(a.maxSlotChanges) || 8))) {
      if (!isObject(candidate)) continue
      const kind = String(candidate.kind || (candidate.id ? 'edit' : 'add'))
      if (kind === 'add') {
        const title = text(candidate.title, MAX_TITLE)
        if (!title) continue
        const patch = { title }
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
        const patch = { id: target.id }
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
    let droppedRemoves = []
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

  function applyAssistantRoundDraft(sid, proposal, a) {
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

  async function maybeAskAssistant(sid, at) {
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
        `缺项 ${drift.missing.length}：${drift.missing.slice(0, 10).join('、') || '—'}`,
        `完成态不符 ${drift.doneMismatch.length}：${drift.doneMismatch.slice(0, 10).join('、') || '—'}`,
        `多余项 ${drift.extra.length}：${drift.extra.slice(0, 10).join('、') || '—'}`,
      ].join('\n'))
    }
    // plan 文档是**助手细化板的主原料**：用户明确要求让任务管理 LLM 读 spec/tasks/checklist。
    if (planText) lines.push(planText)
    try {
      const { raw } = await callAssistantChain({ system: ASSISTANT_SYSTEM, user: lines.join('\n'), a, sessionId: sid, phase: 'assistant-review' })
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
      if (err instanceof Error && err.code === 'timeout-skipped') {
        // 超时不是失败而是「本轮跳过」：只记一次指标，等 minIntervalMs 窗口再试。
        o.assistantSkips += 1
        o.assistantError = 'timeout-skipped'
        return
      }
      o.assistantError = err instanceof Error && err.code === 'all-unregistered'
        ? 'provider-not-registered'
        : (err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 0.13.0：助手输入的瘦身窗口——只给「未关闭项 + 自上次检查以来变化过的项」。
   * 与 renderChecklist 的差别：done 项只在刚变化时出现一次，之后不再重复占字节。
   * 顺序沿用板的 order，保证同一状态两次渲染字节稳定（缓存/回归断言都靠这个）。
   */
  function renderAssistantWindow(state, sinceAt, maxItems) {
    const limit = Math.max(1, Number(maxItems) || 12)
    const items = state.items.slice().sort((a, b) => a.order - b.order)
    const changed = []
    const open = []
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
    const marks = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const rows = picked.slice(0, limit).map((item) => {
      const bits = [`${marks[item.status] || '[ ]'} ${item.title}（${item.percent}%）`]
      if (item.status === 'doing' && item.current) bits.push(`当前：${item.current}`)
      if (item.status === 'doing' && item.next) bits.push(`下一步：${item.next}`)
      if (item.status === 'blocked') bits.push(`阻塞：${item.note || '等待中'}`)
      return '- ' + bits.join(' · ')
    })
    if (picked.length > limit) rows.push(`- …另有 ${picked.length - limit} 项未列出`)
    return rows
  }

  function renderChecklist(state, maxItems, windowed = false) {
    const items = state.items.slice().sort((a, b) => a.order - b.order)
    const marks = { done: '[x]', doing: '[~]', blocked: '[!]', todo: '[ ]' }
    const row = (item) => {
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
      let focus = items.findIndex((it) => it.status === 'doing')
      if (focus < 0) focus = items.findIndex((it) => it.status !== 'done')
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
    let focus = items.findIndex((it) => it.status === 'doing')
    if (focus < 0) focus = items.findIndex((it) => it.status !== 'done')
    if (focus < 0) focus = 0
    const start = Math.max(0, Math.min(focus - PAD, items.length - limit))
    const end = Math.min(items.length, start + limit)
    const lines = items.slice(start, end).map(row)
    if (start > 0) lines[0] = `- …${lines[0].slice(2)}`
    if (end < items.length) lines[lines.length - 1] += ' …'
    return lines
  }

  // ==========================================================================
  // B2b. v0.7.0 R4：重大（结构性）变更 → 输入队列
  //      running → agent.steer（本回合 next-step，黄档可见可编辑）；
  //      idle    → agent.followup（下一回合排队）。消息 source.kind='user'，
  //      这样 dsh-input-traffic 的 isHumanSteer（kind===undefined||kind==='user'）
  //      会把它当成人话留在黄档；正文裹 <progress-major-change rev="N"> 供幂等与溯源。
  //      本插件不拦截、不强制：发完就返回，失败只记日志。
  // ==========================================================================

  function structuralOf(records) {
    return (records || []).filter((r) => r && (r.kind === 'add' || r.kind === 'remove'
      || (r.kind === 'edit' && (r.fields || []).some((f) => f && f.field === 'order'))))
  }

  function renderMajorChange(rev, structural, state) {
    const lines = structural.map((r) => {
      if (r.kind === 'remove') return `- 删除：${r.title || r.itemId}`
      if (r.kind === 'add') return `+ 新增：${r.title || r.itemId}`
      const f = (r.fields || []).find((x) => x && x.field === 'order')
      return `↕ 排序：${r.title || r.itemId}${f ? `（${f.from} → ${f.to}）` : ''}`
    })
    const open = `<${MAJOR_CHANGE_TAG} rev="${rev}">`
    const close = `</${MAJOR_CHANGE_TAG}>`
    return [
      open,
      '进度板发生了结构性变更（用户在面板直接改板，或经侧边栏的 LLM 操作）：',
      ...lines,
      '',
      '当前清单（以此为准）：',
      ...renderChecklist(state, cfg.observer.maxItems),
      '',
      '不要按旧顺序推进；动手前先用 progress_update 对账（无变化传 changes=[]，并带 ackUserRevision）。',
      close,
    ].join('\n')
  }

  /**
   * 三态返回（绝不抛）：`'sent'` 确实往队列里丢了一条；`'merged'` 本回合/同 rev 已经
   * 提醒过了，这一次被有意合并（客户端不该再另发 wake）；`'none'` 压根没递（非结构性
   * / 关板 / 无活 agent / 派发失败）——客户端保留 0.6.x 的 wake 行为。
   */
  function maybeNotifyMajorChange(sid, records, rev) {
    if (!cfg.notifyMajorChanges) return 'none'
    if (!isEnabled(sid)) return 'none'
    const structural = structuralOf(records)
    if (structural.length === 0) return 'none'
    const revN = Math.trunc(Number(rev) || 0)
    if (revN <= 0) return 'none'
    const o = obsOf(sid)
    // 幂等两层：同 rev 不重投（HTTP 重试/重放）；同回合只提一次（多改几次合成一条）。
    if (o.noticeRev === revN) return 'merged'
    if (o.noticeTurn === o.turnSeq) return 'merged'
    const agent = liveAgentOf(sid)
    if (!agent) return 'none'
    const message = {
      id: `pmc-${revN.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'user',
      content: [{ type: 'text', text: renderMajorChange(revN, structural, ensureState(sid)) }],
      source: { kind: 'user', producer: 'dsh-progress-union', rev: revN },
    }
    const running = agent.status === 'running' && typeof agent.steer === 'function'
    if (!running && typeof agent.followup !== 'function') return 'none'
    try {
      if (running) agent.steer(message)
      else agent.followup(message)
    } catch (err) {
      try {
        ctx.logger?.warn?.(`progress-union: major-change notice failed: ${err instanceof Error ? err.message : String(err)}`)
      } catch (_logErr) {}
      return 'none'
    }
    o.noticeRev = revN
    o.noticeTurn = o.turnSeq
    o.lastNoticeAt = now()
    o.noticeTier = running ? 'next-step' : 'next-turn'
    return 'sent'
  }

  // ==========================================================================
  // B2c. v0.7.0 R3：侧边栏 LLM 任务操作（拆分 / 问询 / 增删改排序 / 校验）
  //      只复用既有辅助通道 callAssistant；不新开顶级标签、零新增依赖。
  // ==========================================================================

  // 介入范围（v0.8.0）：候选**只来自配置白名单** —— ops.routeProvider/routeModel 为
  // 主路由，ops.fallbacks 为有序降级链。不再打宿主 llm.listProviders() 全量枚举：
  // 「任何注册模型都能动板」既烧钱又不可审计（prime-memory 同口径：部署上限与
  // 运行时选择分开，这里上限就是白名单本身）。providers 字段按 provider 聚合链上
  // 条目，形状与旧客户端兼容；链为空即 unconfigured。
  function opsChainOf() {
    return buildOpsChain(
      { provider: cfg.ops.routeProvider, model: cfg.ops.routeModel },
      cfg.ops.fallbacks,
      cfg.ops.preferLocal,
    )
  }

  async function opsProviders() {
    const a0 = liveAssistant()
    // ops.enabled=false：整块开关关掉，直接报 disabled，客户端据此把操作块整体收起。
    if (cfg.ops.enabled !== true) {
      return {
        ok: true,
        disabled: true,
        unconfigured: false,
        routes: [],
        providers: [],
        default: { provider: '', model: '' },
        host: { provider: String(a0.provider || ''), model: String(a0.model || '') },
        configured: { mode: String(a0.mode || ''), provider: String(a0.provider || ''), model: String(a0.model || '') },
      }
    }
    const chain = opsChainOf()
    const byProvider = new Map()
    for (const route of chain) {
      if (!byProvider.has(route.provider)) {
        byProvider.set(route.provider, { id: route.provider, label: route.provider, models: [], local: true })
      }
      const bucket = byProvider.get(route.provider)
      bucket.models.push({ id: route.model, label: route.model, local: route.local })
      // 同一 provider 下混了云端条目时不能整家标本地（命名只到 provider 粒度不够准）。
      if (route.local !== true) bucket.local = false
    }
    const head = chain.length > 0 ? chain[0] : null
    return {
      ok: true,
      disabled: false,
      // 链空 = 未钉定：客户端据此禁用按钮并给引导文案，而不是给一堆禁用下拉。
      unconfigured: chain.length === 0,
      routes: chain,
      providers: Array.from(byProvider.values()),
      default: head ? { provider: head.provider, model: head.model } : { provider: '', model: '' },
      // host 只作展示：面板要能说清「宿主主模型是 X，但 ops 不拿它动板」。
      host: { provider: String(a0.provider || ''), model: String(a0.model || '') },
      configured: {
        mode: chain.length > 0 ? 'registered' : String(a0.mode || ''),
        provider: head ? head.provider : '',
        model: head ? head.model : '',
      },
    }
  }

  // v0.8.1：设置面路由链编辑器的数据源。与 opsProviders() 分工不同——那个回的是
  // 「链上真值」（裁决与面板候选用），这个回的是「可选目录」（宿主全量注册渠道 +
  // 逐 provider 模型清单）。模型清单走 llm.listModels(provider)（prime-memory 同径：
  // 内置适配器读本地快照不触网，但仍加限时兜底）；宿主无该方法、报错或超时即回
  // 空表，客户端据此把该行降级为手输模型 id（不能只给下拉，否则第三方适配器
  // 不供列表时整个编辑器就填不了）。
  const CATALOG_TTL_MS = 60000
  const CATALOG_QUERY_MS = 4000
  const catalogCache = new Map() // providerId -> { at, models, available }

  async function catalogModels(providerId) {
    const hit = catalogCache.get(providerId)
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit
    if (!llm || typeof llm.listModels !== 'function') return { at: 0, models: [], available: false }
    let timer = null
    try {
      const listed = await Promise.race([
        Promise.resolve(llm.listModels(providerId)),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('model-list-timeout')), CATALOG_QUERY_MS)
        }),
      ])
      const models = (Array.isArray(listed) ? listed : []).slice(0, 64)
        .map((m) => ({
          id: text(String(m && m.id ? m.id : ''), 160),
          label: text(String((m && (m.name || m.id)) || ''), 160),
        }))
        .filter((m) => m.id !== '')
      const entry = { at: Date.now(), models, available: true }
      catalogCache.set(providerId, entry)
      return entry
    } catch (_error) {
      // 失败不进缓存：下次开卡重试，不把一次超时长挂一分钟
      catalogCache.delete(providerId)
      return { at: 0, models: [], available: false }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function catalogProviders() {
    if (!llm || typeof llm.listProviders !== 'function') return []
    try {
      // 宿主侧 listProviders() 是同步的（prime-memory 不 await），但单测桩与某些
      // 第三方适配器可能回 Promise——两态都吃，不然这里静默退成空目录。
      const listed = await Promise.resolve(llm.listProviders())
      return (Array.isArray(listed) ? listed : []).slice(0, 64)
        .map((p) => ({
          id: text(String(p && p.id ? p.id : ''), 160),
          label: text(String((p && (p.name || p.id)) || ''), 160),
        }))
        .filter((p) => p.id !== '')
    } catch (_error) {
      return []
    }
  }

  async function opsCatalog() {
    const a0 = liveAssistant()
    const providers = await catalogProviders()
    const listed = await Promise.all(providers.map(async (p) => {
      const entry = await catalogModels(p.id)
      return { id: p.id, label: p.label || p.id, models: entry.models, modelsAvailable: entry.available }
    }))
    // 回显已存配置原串（不是 buildOpsChain 之后的链）：编辑器要能看见并修好那些
    // 被链构建剔除的半成品行，否则用户只会看到「写了但行里没多一条」。
    const saved = (Array.isArray(cfg.ops.fallbacks) ? cfg.ops.fallbacks : []).map((e) => ({
      provider: text(String(e && e.provider ? e.provider : ''), 160),
      model: text(String(e && e.model ? e.model : ''), 160),
    }))
    return {
      ok: true,
      enabled: cfg.ops.enabled === true,
      maxChain: OPS_MAX_CHAIN,
      providers: listed,
      chain: {
        routeProvider: text(String(cfg.ops.routeProvider || ''), 160),
        routeModel: text(String(cfg.ops.routeModel || ''), 160),
        fallbacks: saved,
        preferLocal: cfg.ops.preferLocal !== false,
      },
      // 生效链（带 local 标注）：只读预览行拿它说话，与动板时的裁决同一口径。
      routes: opsChainOf(),
      host: { provider: text(String(a0.provider || ''), 160), model: text(String(a0.model || ''), 160) },
    }
  }

  // 0.18.0 R5：思考强度软校验。只认 off/low/medium/high，其它值回落「不带推理字段」并给提示。
  function opsEffortOf() {
    const raw = String(cfg.ops.thinkingEffort || '').trim().toLowerCase()
    if (raw === '' || raw === 'off') return { effort: '', warning: '' }
    if (raw === 'low' || raw === 'medium' || raw === 'high') return { effort: raw, warning: '' }
    return { effort: '', warning: `ops.thinkingEffort=${raw} 不合法（只认 off/low/medium/high），已回落为不带推理字段` }
  }

  // 选定这次动作用哪条路由（v0.8.0）：面板给了 provider/model 就必须命中链上条目
  // （链外一律 403）；没给就取链首。恒走宿主 registered —— ops 不再沿用 assistant
  // 的 mode，也不再用 direct 端点：白名单里的 provider 必须是宿主已注册渠道。
  function opsRouteChoice(body) {
    const chain = opsChainOf()
    if (chain.length === 0) return { chain, index: -1, route: null, args: null, error: 'unconfigured' }
    const reqProvider = String(body && body.provider ? body.provider : '').trim()
    const reqModel = String(body && body.model ? body.model : '').trim()
    let index = 0
    if (reqProvider !== '' || reqModel !== '') {
      index = chain.findIndex((route) => (reqProvider === '' || route.provider === reqProvider)
        && (reqModel === '' || route.model === reqModel))
      if (index < 0) return { chain, index: -1, route: null, args: null, error: 'off-chain' }
    }
    if (!llm || typeof llm.stream !== 'function') {
      return { chain, index, route: chain[index], args: null, error: 'no-llm' }
    }
    const route = chain[index]
    const effortPlan = opsEffortOf()
    return {
      chain,
      index,
      route,
      effort: effortPlan.effort,
      effortWarning: effortPlan.warning,
      args: { ...liveAssistant(), mode: 'registered', provider: route.provider, model: route.model, maxSlotChanges: OPS_MAX_CHANGES, ...(effortPlan.effort ? { reasoningEffort: effortPlan.effort } : {}) },
    }
  }

  // 0.18.0 R3：喂给模型的板必须带 id，否则它无法指认“edit/remove 哪一项”。
  // 三层渲染：① 与问题相关的前 20 项先占位（问 B9 必见 B9）；② 剩余字符额度按 order
  // 继续填；③ 未入选项折成一行列出 id，模型仍能指认，不必等整板照抄。
  function opsBoardItemLine(item, staleIds) {
    // 0.18.0 R4（Phase 6）：落伍项在板面上直接标 ⏳，模型不用自己对照另一段算时间。
    const mark = staleIds && staleIds.has(item.id) ? '⏳ ' : ''
    const bits = [`${mark}${item.id} | ${item.status} ${item.percent}% | ${item.title}`]
    if (item.current) bits.push(`当前：${item.current}`)
    if (item.next) bits.push(`下一步：${item.next}`)
    if (item.note) bits.push(`备注：${item.note.slice(0, 160)}`)
    return bits.join(' · ')
  }

  function opsRelevantItems(items, tokens, limit) {
    if (!tokens || !tokens.size) return []
    const scored = []
    for (const item of items) {
      const lower = String(item.title || '').toLowerCase()
      let hit = 0
      for (const w of tokens) if (w && lower.includes(w)) hit += 1
      if (hit > 0) scored.push({ item, hit })
    }
    scored.sort((a, b) => b.hit - a.hit || a.item.order - b.item.order)
    return scored.slice(0, Math.max(1, limit)).map((row) => row.item)
  }

  function renderOpsBoard(state, opts) {
    const options = isObject(opts) ? opts : { maxChars: opts }
    // 0.18.0 R4：字符预算可由 ops.boardCharBudget 覆盖（默认 8000，下限 1200）。
    const budget = Math.max(1200, Number(options.maxChars) || Number(cfg.ops.boardCharBudget) || OPS_BOARD_MAX_CHARS)
    const items = state.items.slice().sort((a, b) => a.order - b.order)
    const staleIds = new Set(staleItems(state, now()).map((entry) => entry.id))
    const lengths = new Map(items.map((item) => [item.id, opsBoardItemLine(item, staleIds).length + 1]))
    const picked = new Set()
    // 第一层：相关命中先占额度（可能撑满预算，但最多 20 项，不致于挤掉整板）。
    let used = 0
    for (const item of opsRelevantItems(items, options.tokens, OPS_BOARD_RELEVANT)) {
      const len = lengths.get(item.id) || 0
      if (used + len > budget) continue
      picked.add(item.id)
      used += len
    }
    // 第二层：剩余额度按 order 从前往后填（不跳过，填到放不下为止）。
    for (const item of items) {
      if (picked.has(item.id)) continue
      const len = lengths.get(item.id) || 0
      if (used + len > budget) break
      picked.add(item.id)
      used += len
    }
    const lines = items.filter((item) => picked.has(item.id)).map((item) => opsBoardItemLine(item, staleIds))
    const omitted = items.filter((item) => !picked.has(item.id))
    // 第三层：省略项必须能被指认——列 id（有 key 时附 key），否则模型会臆造 id。
    if (omitted.length) {
      const refs = omitted.map((item) => (item.key && item.key !== item.id ? `${item.id}(${item.key})` : item.id))
      lines.push(`…省略 ${omitted.length} 项：${refs.join(', ')}`)
    }
    return { lines, total: items.length, listed: picked.size, omitted: omitted.length }
  }

  // 模型返的 changes → applyChanges 能吃的形状（≤ 8 条、只认板上已有 id、
  // 数值全部钉到合法区间）。非法条目直接丢，不为了让某条过就臆造 id。
  function opsChanges(state, proposal) {
    const raw = Array.isArray(proposal.changes)
      ? proposal.changes
      : (isObject(proposal.board) && Array.isArray(proposal.board.changes) ? proposal.board.changes : [])
    const byId = new Map(state.items.map((item) => [item.id, item]))
    const out = []
    for (const c of raw.slice(0, OPS_MAX_CHANGES)) {
      if (!isObject(c)) continue
      const kind = String(c.kind || (c.id ? 'edit' : 'add')).toLowerCase()
      if (kind === 'add') {
        const title = text(c.title, MAX_TITLE)
        if (!title) continue
        const patch = { title }
        const st = normalizeStatus(c.status)
        if (st) patch.status = st
        if (Number.isFinite(Number(c.percent))) patch.percent = Math.max(0, Math.min(100, Math.round(Number(c.percent))))
        for (const field of ['current', 'next']) {
          if (typeof c[field] === 'string' && c[field].trim()) patch[field] = text(c[field], MAX_TEXT)
        }
        if (typeof c.note === 'string' && c.note.trim()) patch.note = text(c.note, MAX_NOTE)
        if (Number.isFinite(Number(c.order))) patch.order = Math.max(0, Math.trunc(Number(c.order)))
        out.push(patch)
      } else if (kind === 'remove') {
        const target = byId.get(String(c.id || ''))
          || (typeof c.title === 'string' ? state.items.find((item) => item.title === String(c.title).trim()) : undefined)
        if (target) out.push({ id: target.id, remove: true })
      } else {
        const target = byId.get(String(c.id || ''))
        if (!target) continue
        const patch = { id: target.id }
        const st = normalizeStatus(c.status)
        if (st) patch.status = st
        if (Number.isFinite(Number(c.percent))) patch.percent = Math.max(0, Math.min(100, Math.round(Number(c.percent))))
        if (typeof c.title === 'string' && c.title.trim()) patch.title = text(c.title, MAX_TITLE)
        for (const field of ['current', 'next']) {
          if (typeof c[field] === 'string' && c[field].trim()) patch[field] = text(c[field], MAX_TEXT)
        }
        if (typeof c.note === 'string' && c.note.trim()) patch.note = text(c.note, MAX_NOTE)
        if (Number.isFinite(Number(c.order))) patch.order = Math.max(0, Math.trunc(Number(c.order)))
        if (Object.keys(patch).length > 1) out.push(patch)
      }
    }
    return out
  }

  function badRequest(message) {
    const error = new Error(message)
    error.statusCode = 400
    throw error
  }

  function forbidden(message) {
    const error = new Error(message)
    error.statusCode = 403
    throw error
  }

  /** tidy / prune 共用：计划文档里的 task 行（未完成的才是「计划还没勾」）。 */
  function planTaskRows(sid) {
    const plan = scanPlan(sid)
    const rows = []
    if (plan) for (const phase of plan.phases) for (const task of (phase.tasks || [])) rows.push(task)
    return rows
  }

  async function runOps(body) {
    const sessionId = String(body && body.sessionId ? body.sessionId : '')
    if (!sessionId || sessionId.length > 240) badRequest('缺少有效的 sessionId')
    const op = String(body && body.op ? body.op : '').toLowerCase()
    if (!OPS_KINDS.has(op)) badRequest(`未知操作：${op || '(空)'}（可用 refine|mutate|ask|validate|tidy）`)
    // ops.enabled=false 只封花 token 的 LLM 动作；validate 是纯本地零 token 的板面体检，tidy 是
    // 确定性、带护栏、可撤销的本地整理——两者都不进 LLM，照常可用。
    // 0.18.2：集合语义的 mutate（清理已完成）由本地 prune 承接，同样不花 token——
    // ops.enabled=false 也放行；其余 LLM 动作照旧 403。
    const bulkDoneLocal = op === 'mutate' && classifyOpsInstruction(text(body && body.question, 1200) || '').bulkDone
    if (op !== 'validate' && op !== 'tidy' && op !== 'prune' && !bulkDoneLocal && cfg.ops.enabled !== true) forbidden('LLM 任务操作已在设置页关闭（ops.enabled=false）')
    const state = ensureState(sessionId)
    const question = text(body && body.question, 1200) || ''
    const targetId = String(body && body.targetId ? body.targetId : '')

    // 校验是纯本地活：不进 LLM、不花 token。面板从 v0.7.9 起不再把它做成按钮
    // （体检随每次回答自动跑），但路由保留：外部消费者与单测仍能直接要一份体检结论。
    if (op === 'validate') {
      const v = validateBoard(state.items)
      return {
        ok: true,
        op,
        applied: false,
        changes: [],
        warnings: v.errors.concat(v.warnings),
        answer: v.ok
          ? `格式校验通过（${v.count} 项${v.warnings.length ? `，${v.warnings.length} 条提醒` : ''}）`
          : `格式校验发现 ${v.errors.length} 处硬错`,
        validation: v,
      }
    }
    if (op === 'mutate' && !question) badRequest('增删改操作需要一句指令')
    if (op === 'ask' && !question) badRequest('问询需要一个问题')

    // 0.18.2 R1：「清理已完成」= 确定性集合动作。用户不需要背 id，也不受模型面单次 8 条限制：
    // 目标由板自己算（status=done，按 order 升序），单批原子提交，可撤销，逐条回报。
    async function runPrune({ keep = 0, olderThanDays = 0, dryRun = false } = {}) {
      const planned = planPrune(state.items, { keep, olderThanDays, planTasks: planTaskRows(sessionId) })
      const check = validatePrune(planned.ops, state.items, { maxOps: MAX_PRUNE_OPS })
      const base = { stats: planned.stats, skipped: planned.skipped.slice(0, 40) }
      if (!check.ok) return { ok: false, ...base, applied: false, changes: [], warnings: check.errors }
      if (planned.ops.length === 0) {
        const why = planned.stats.done === 0
          ? '板上没有已完成项，无需清理'
          : `没有可清理的已完成项（保留 ${planned.stats.kept} · 计划未勾 ${planned.stats.planOpen} · 未到期 ${planned.stats.recent}）`
        return { ok: true, ...base, applied: false, changes: [], warnings: [], answer: why }
      }
      if (dryRun) {
        return {
          ok: true,
          ...base,
          applied: false,
          changes: planned.ops.map((entry) => ({ id: entry.id, title: entry.title, removed: true })),
          undoBatchId: '',
          answer: `将清理 ${planned.ops.length} 项已完成（dryRun，未落盘）`,
        }
      }
      const result = await applyChanges({
        sessionId,
        changes: planned.ops.map((entry) => ({ id: entry.id, remove: true })),
        origin: 'prune',
        limit: MAX_PRUNE_OPS,
      })
      return {
        ok: true,
        ...base,
        applied: true,
        changes: result.changed,
        warnings: result.warnings || [],
        undoBatchId: result.undoBatchId || '',
        board: { total: result.snapshot.items.length, listed: 0, omitted: 0 },
        snapshot: result.snapshot,
        answer: `已清理 ${result.changed.length} 项已完成` + (result.undoBatchId ? `；撤销请用 batchId=${result.undoBatchId}` : ''),
      }
    }

    // 0.18.0 R3（Phase 5）：整理是确定性本地动作（planTidy 规则 + validateTidy 护栏），
    // 不进 LLM、不花 token；一批 ≤12 条且整批可撤销（batchId 见回执）。
    if (op === 'tidy') {
      const plan = scanPlan(sessionId)
      const planTasks = []
      if (plan) for (const phase of plan.phases) for (const task of (phase.tasks || [])) planTasks.push(task)
      const planned = planTidy(state.items, { planTasks, maxOps: MAX_TIDY_OPS })
      const check = validateTidy(planned.ops, state.items, { maxOps: MAX_TIDY_OPS })
      const base = {
        op,
        ops: planned.ops.length,
        stats: planned.stats,
        skipped: planned.skipped.slice(0, 20),
      }
      if (!check.ok) {
        // 护栏不放行 = 整批不落盘（宁可不动，也不动错）。
        return { ok: false, ...base, applied: false, changes: [], warnings: check.errors }
      }
      if (planned.ops.length === 0) {
        return { ok: true, ...base, applied: false, changes: [], warnings: [], board: { total: state.items.length, listed: 0, omitted: 0 }, answer: '没有可整理项' }
      }
      const changes = planned.ops.map((entry) => {
        if (entry.kind === 'add') return { title: String(entry.title || ''), key: String(entry.key || ''), status: 'todo' }
        if (entry.kind === 'remove') return { id: String(entry.id || ''), remove: true }
        return { id: String(entry.id || ''), status: 'done', percent: 100 }
      })
      const result = await applyChanges({ sessionId, changes, origin: 'tidy' })
      return {
        ok: true,
        ...base,
        applied: true,
        changes: result.changed,
        warnings: result.warnings || [],
        undoBatchId: result.tidyBatchId || '',
        board: { total: result.snapshot.items.length, listed: 0, omitted: 0 },
        snapshot: result.snapshot,
        answer: `已整理 ${result.changed.length} 项` + (result.tidyBatchId ? `；撤销请用 batchId=${result.tidyBatchId}` : ''),
      }
    }

    // 0.18.2 R1：显式 prune 动作（面板「清理已完成 (N)」按钮）。零 LLM、零 token。
    if (op === 'prune') {
      const keep = Math.max(0, Math.trunc(Number(body && body.keep) || 0))
      const olderThanDays = Math.max(0, Number(body && body.olderThanDays) || 0)
      const out = await runPrune({ keep, olderThanDays, dryRun: body && body.dryRun === true })
      return { op, ...out }
    }

    // 0.18.2 R1：mutation 指令是集合语义（清理已完成 / 清空 done / 归档旧完成）时，
    // 本地直接 prune——不再进 LLM，也就不会因为「没点名 id / 超过 8 条」拒答。
    if (op === 'mutate' && classifyOpsInstruction(question).bulkDone) {
      const out = await runPrune({ keep: Math.max(0, Math.trunc(Number(body && body.keep) || 0)), olderThanDays: Math.max(0, Number(body && body.olderThanDays) || 0), dryRun: body && body.dryRun === true })
      return {
        op,
        via: 'prune',
        ...out,
        answer: out.answer && out.answer.startsWith('已清理')
          ? `按集合语义（清理已完成）本地执行，未调用模型：${out.answer}`
          : out.answer,
      }
    }

    const choice = opsRouteChoice(body)
    if (choice.error === 'unconfigured') {
      forbidden('ops 未钉定模型路由：请在「设置 → 进度板 → LLM 操作与队列提醒」的模型路由链里添加主路由与回退行（或在 cordis.patch.yml 配 ops.routeProvider / ops.routeModel 与 ops.fallbacks）')
    }
    if (choice.error === 'off-chain') {
      forbidden(`所选模型不在 ops 允许范围内：${String(body && body.provider ? body.provider : '')}/${String(body && body.model ? body.model : '')}（链上只有 ${choice.chain.map((r) => `${r.provider}/${r.model}`).join('、')}）`)
    }
    if (choice.error === 'no-llm') badRequest('宿主未暴露 llm.stream，ops 无法调用模型')

    // 0.18.0 R3：按字符预算渲染，不再按条数硬截断（24 项下限会把长板切掉）。
    const boardRender = renderOpsBoard(state, { tokens: boardTokens([], `${question} ${targetId}`) })
    const boardReport = { total: boardRender.total, listed: boardRender.listed, omitted: boardRender.omitted }
    const lines = [
      `操作：${op}`,
      `板 rev=${state.revision} · 共 ${state.items.length} 项 · 列出 ${boardRender.listed} 项${boardRender.omitted ? `，省略 ${boardRender.omitted} 项（id 见省略行）` : ''}`,
      '',
      '<progress-board ids="true">',
      ...boardRender.lines,
      '</progress-board>',
      '',
    ]
    // v0.9.0：把计划文档当原料喂进来。用户说「以 .agents/plans/<slug>/tasks.md 为纲再细化」
    // 时，旧版只把板子给模型，模型只能答“这是咨询、不执行”——它真的没拿到文件。
    const plan = opsPlanBrief(sessionId, question)
    if (plan.block) {
      lines.push('')
      lines.push(plan.block)
      lines.push('')
    }
    if (op === 'refine') {
      const target = targetId ? state.items.find((item) => item.id === targetId) : null
      lines.push(target
        ? `聚焦项：${target.id} — ${target.title}（只拆分这一项，其余不动）`
        : '聚焦项：未指定，整板粗粒度项都可以细化。')
      if (question) lines.push(`用户补充：${question}`)
    } else {
      lines.push(`指令：${question}`)
    }
    const system = op === 'refine' ? OPS_REFINE_SYSTEM : (op === 'mutate' ? OPS_MUTATE_SYSTEM : OPS_ASK_SYSTEM)
    // 两层重试（v0.8.0）：内层是 0.7.9 的格式打回（同一条路由最多 OPS_MAX_ATTEMPTS 次，
    // 不合规就把逐条原因喂回去重新要）；外层是路由降级 —— 一条路由传输失败即判死，
    // 切链上下一条（每条各享全额 timeoutMs，prime-memory ADR-0004 同语义）；格式打回
    // 耗尽也切下一条。全链失败才 502，并把每条路由的失败原因汇总回去——
    // 「哪条路由为什么不行」是用户唯一能据此改配置的信号。
    const basePrompt = lines.join('\n')
    const opsStartedAt = now()
    // 0.18.0 R5：删除护栏丢弃项与思考强度回落的提示都从这里汇入回执，绝不静默。
    const opWarnings = []
    const droppedRemoves = []
    let guardOnly = null
    let reasoning = ''
    if (choice.effortWarning) opWarnings.push(choice.effortWarning)
    let proposal = null
    let served = null
    const failures = []
    const attemptsLog = []
    for (let i = choice.index; i < choice.chain.length; i += 1) {
      const route = choice.chain[i]
      const a = { ...choice.args, provider: route.provider, model: route.model }
      let reject = null
      let attempts = 0
      let transport = ''
      while (attempts < OPS_MAX_ATTEMPTS) {
        attempts += 1
        let raw
        try {
          const detail = await callAssistantDetailed({ system, user: withOpsFeedback(basePrompt, reject), a, sessionId, phase: `ops-${op}`, reasoningEffort: choice.effort, maxTokens: choice.effort ? 2000 : 0 })
          raw = detail.raw
          reasoning = detail.reasoning || ''
        } catch (err) {
          transport = err instanceof Error ? err.message : String(err)
          break
        }
        const parsed = parseProposal(raw)
        const check = validateProposal(state, parsed, op, { instruction: question })
        if (check.ok) {
          proposal = parsed
          reject = null
          served = { route, index: i, attempts }
          break
        }
        reject = check.errors
        // 只剩「remove 未获授权」：留着这份提案，打回耗尽时交 guardRemovals 丢弃删除。
        if (check.errors.length > 0 && check.errors.every((line) => line.includes('kind=remove 未获授权'))) {
          guardOnly = { proposal: parsed, route, index: i, attempts }
        }
      }
      if (proposal) break
      failures.push(`${route.provider}/${route.model}：${transport ? `调用失败（${transport}）` : (reject || []).join('；')}`)
      attemptsLog.push({
        index: i,
        provider: route.provider,
        model: route.model,
        attempts,
        transport: transport || '',
        reject: Array.isArray(reject) ? reject.slice(0, 6) : [],
      })
    }
    // 0.18.0 R5：整轮打回只因「remove 未获授权」时不把用户堵在 502 上——收下这份
    // 提案，让 guardRemovals 把删除丢掉、其余改动照常落盘，并在回执里说清。
    if (!proposal && guardOnly) {
      proposal = guardOnly.proposal
      served = { route: guardOnly.route, index: guardOnly.index, attempts: guardOnly.attempts }
    }
    if (!proposal) {
      // 0.12.1：整条链全挂时把「哪条路由、第几次、什么错、原始请求」一次写清，
      // 单条 callAssistant 的 assistant-*.jsonl 只有传输层现场，这里是链级现场。
      const diagFile = writeDiag('ops-chain', {
        sessionId,
        op,
        elapsedMs: Math.max(0, now() - opsStartedAt),
        chain: choice.chain.map((r) => ({ provider: r.provider, model: r.model })),
        fromIndex: choice.index,
        attempts: attemptsLog,
        failures: failures.slice(0, 12),
        request: {
          systemChars: String(system || '').length,
          userChars: String(basePrompt || '').length,
          userHead: diagClip(basePrompt, 1200),
        },
      })
      // 错误文案直接带上日志路径：用户下次贴「调用失败」时就能把现场一起带回来。
      const where = diagFile ? `（诊断已写入 ${diagFile}）` : ''
      const error = new Error(`ops 路由链上没有一条给出可用输出：${failures.join(' ｜ ')}${where}`)
      error.statusCode = 502
      throw error
    }
    const thinking = text(String(proposal.thinking || proposal.reason || ''), 600)
    const answer = text(String(proposal.answer || proposal.note || ''), 1200)
    if (op === 'ask') {
      // 问询只回文本：即使模型硬塞了 changes 也不落盘。
      // 0.18.0 R3：问询必须自报只读，否则用户以为「说了就会落板」。
      const readOnly = '本次为只读问询，未改板；要落板请用「按指令改板」。'
      const wantsWrite = /(改|设为|标记|删|移除|去掉|清理|完成掉)/.test(question) ? '\n（这句话要落板：请改用 mutate /「按指令改板」。）' : ''
      return { ok: true, op, applied: false, changes: [], warnings: opWarnings.slice(), thinking, reasoning: text(reasoning, 4000), effort: choice.effort || '', droppedRemoves, attempts: served.attempts, route: served.route, routeIndex: served.index, plan: plan.meta, board: boardReport, answer: `${readOnly}\n${answer || '（模型未给出回答）'}${wantsWrite}` }
    }
    const mappedAll = opsChanges(state, proposal)
    // 0.18.0 R5：第二道锁——校验放行了也再拦一次（自动/模型自造删除一律丢弃并说明）。
    const guarded = guardRemovals({ op, instruction: question, changes: mappedAll, items: state.items })
    const mapped = guarded.changes
    for (const drop of guarded.dropped) droppedRemoves.push({ id: drop.id, title: drop.title, reason: drop.reason })
    if (droppedRemoves.length > 0) opWarnings.push(`已丢弃 ${droppedRemoves.length} 条删除：${guarded.reask || '删除未获授权'}`)
    if (mapped.length === 0) {
      return { ok: true, op, applied: false, changes: [], warnings: [...(answer ? [] : ['模型未提出可用改动']), ...opWarnings], thinking, reasoning: text(reasoning, 4000), effort: choice.effort || '', droppedRemoves, attempts: served.attempts, route: served.route, routeIndex: served.index, plan: plan.meta, board: boardReport, answer: answer || '无需改动' }
    }
    const result = await applyChanges({ sessionId, changes: mapped, origin: 'ops' })
    const post = validateBoard(result.snapshot.items)
    return {
      ok: true,
      op,
      applied: true,
      board: boardReport,
      changes: result.changed,
      // 0.18.0 R4：ops 批次号（只有含 remove 时才有）——面板拿它撤销一次误删。
      undoBatchId: result.undoBatchId || '',
      warnings: [...(result.warnings || []), ...opWarnings],
      thinking,
      reasoning: text(reasoning, 4000),
      effort: choice.effort || '',
      droppedRemoves,
      attempts: served.attempts,
      route: served.route,
      routeIndex: served.index,
      plan: plan.meta,
      // 落盘后的板面体检结论：不再占一个按钮，随每次回答自动跑。
      // 客户端只在「不 ok 或有提醒」时才把它显示出来，顺利通过时不占输出区。
      validation: { ok: post.ok, count: post.count, errors: post.errors, warnings: post.warnings },
      answer: answer || `已应用 ${result.changed.length} 条改动`,
      notified: result.notified === true,
      noticeMerged: result.noticeMerged === true,
      snapshot: result.snapshot,
    }
  }

  // ==========================================================================
  // B3. plan 文档（codeplan 的 spec/tasks/checklist）→ 助手的任务细化原料
  //     实测要点（findings.md §4）：cwd 在 session **顶层**；宿主 todo 只认
  //     content+status 两个字段；设置页不会自动渲染新叶子。
  // ==========================================================================

  const planCache = new Map() // sessionId → { stamp, slug, at, data }
  // 0.12.0 R1：计划选择的三态结果（hit/ambiguous/none）。歧义时 kickoff / 观察块
  // 要能说出「候选是哪几份」，所以命中与未命中都记一笔（单值，不随事件增长）。
  const planHintBySession = new Map() // sessionId → { at, kind, slug, candidates }
  // session/event 里拿到的 cwd 缓存：事件流的 session 对象一定带顶层 cwd，比
  // agent.session 可靠（后者在测试基座/旧宿主上可能没有 cwd，甚至拿不到 agent）。
  const cwdBySession = new Map()

  function planHintOf(sid) {
    return planHintBySession.get(sid) || null
  }

  /** 扫描并缓存当前会话的 plan 文档。cwd 拿不到时返回 null（不猜 process.cwd()）。 */
  function scanPlan(sid, preferredOverride) {
    if (String(cfg.planSync || 'off') === 'off') return null
    let cwd = cwdBySession.get(sid) || ''
    if (!cwd) {
      const agent = agentOfSession.get(sid)
      cwd = sessionCwd(agent && agent.session)
      if (cwd) cwdBySession.set(sid, cwd)
    }
    if (!cwd) return null
    const state = states.get(sid)
    const preferred = String(preferredOverride || '') || (state ? String(state.planSlug || '') : '')
    // 用户原话也是「这板属于哪份计划」的强信号（findings §2.3：会话简直是计划名的原文）。
    const picked = pickPlanDir(cwd, preferred, state ? state.items : null, lastPromptBySession.get(sid) || '')
    if (picked.kind !== 'hit') {
      planCache.delete(sid)
      planHintBySession.set(sid, { at: now(), kind: picked.kind, slug: '', candidates: picked.candidates || [] })
      return null
    }
    const hit = picked.hit
    planHintBySession.set(sid, { at: now(), kind: 'hit', slug: hit.slug, candidates: picked.candidates || [] })
    // 自动绑定：命中且板为空、且此前没有显式绑定 → 写一次 planSlug，后续回合走 preferred。
    if (!preferred && state && cfg.plan.autoBind !== false && !state.planSlug && state.items.length === 0) {
      state.planSlug = hit.slug
      void persist(sid)
      // 0.19.0 R3：自动绑定也是一个命名触发点。scanPlan 是同步函数，
      // 所以 fire-and-forget + 幂等键（不能为了改名把签名改成 async）。
      void maybeAdoptPlanTitle(sid, hit.slug, 'auto-bind')
    }
    const at = now()
    const cached = planCache.get(sid)
    const rescanMs = Math.max(1000, Number(cfg.plan.rescanMs) || 5000)
    if (cached && cached.stamp === hit.stamp && cached.slug === hit.slug && at - cached.at < rescanMs) return cached.data

    const maxBytes = Math.max(4096, Number(cfg.plan.maxBytes) || 48 * 1024)
    // 单源：tasks.md 存在就只读它；checklist.md 只在没有 tasks.md 时兜底。
    const check = planCheckFileOf(hit.dir)
    const markdown = check ? readCapped(path.join(hit.dir, check.file), maxBytes) : ''
    const parsed = parseChecklistMarkdown(markdown)
    const specRaw = readCapped(path.join(hit.dir, 'spec.md'), maxBytes)
    const data = {
      slug: hit.slug,
      dir: hit.dir,
      file: check ? check.file : '',
      source: check ? check.source : '',
      truncated: Boolean(check) && markdown.length >= maxBytes,
      phases: parsed.phases.filter((p) => p.title || p.tasks.length),
      counts: parsed.counts,
      spec: parseSpecOutline(specRaw),
    }
    planCache.set(sid, { stamp: hit.stamp, slug: hit.slug, at, data })
    return data
  }

  /** 板 ↔ tasks.md 漂移（planSync≠off 且计划已命中时才算；否则 null）。 */
  function planDriftOf(sid) {
    const state = states.get(sid)
    const plan = scanPlan(sid)
    if (!state || !plan || plan.counts.total === 0) return null
    return buildPlanDrift(state, plan)
  }

  /** 助手输入里的 <plan> 段：勾选计数 + 各 Phase 进度 + 未完项 + spec 大纲。 */
  function planBrief(sid) {
    const p = scanPlan(sid)
    if (!p || p.counts.total === 0) {
      // 0.12.0：歧义时如实说「没喂」和候选，助手不会误以为「没有计划」。
      const hint = planHintOf(sid)
      if (hint && hint.kind === 'ambiguous' && hint.candidates.length) {
        return `<plan source="ambiguous">未喂计划：有 ${hint.candidates.length} 份候选但任务表述分辨不出（${hint.candidates.map((x) => x.slug).join(' / ')}）。用 /progress plan <slug> 显式绑定。</plan>`
      }
      return ''
    }
    const drift = buildPlanDrift(states.get(sid), p)
    const lines = [`<plan slug="${p.slug}" file="${p.file}" source="${p.source || 'plan'}">`]
    lines.push(`勾选：${p.counts.done}/${p.counts.total}（${p.counts.pending} 未完成）${p.truncated ? '（文件已截断，仅前 48KB）' : ''}`)
    if (!drift.aligned) lines.push(`板漂移：缺 ${drift.missing.length} / 多 ${drift.extra.length} / 完成态不符 ${drift.doneMismatch.length}`)
    if (drift.duplicated && drift.duplicated.length) lines.push(`同号重复 ${drift.duplicated.length} 项（合并即可，不要新加）：${drift.duplicated.slice(0, 3).join('、')}`)
    for (const phase of p.phases.slice(0, 8)) {
      if (!phase.title) continue
      const total = phase.tasks.length
      if (!total) continue
      const done = phase.tasks.filter((t) => t.checked).length
      lines.push(`${phase.title} ${done}/${total}`)
    }
    const pending = []
    for (const phase of p.phases) {
      for (const t of phase.tasks) {
        if (t.checked) continue
        pending.push(`${t.id ? t.id + ' ' : ''}${t.text.slice(0, 80)}`)
        if (pending.length >= 8) break
      }
      if (pending.length >= 8) break
    }
    if (pending.length) lines.push(`未完：${pending.join(' · ')}`)
    if (p.spec.length) lines.push(`spec 大纲：${p.spec.slice(0, 8).map((s) => s.title).join(' / ')}`)
    lines.push('</plan>')
    return lines.join('\n')
  }

  /** 观察块的一行摘要（给主模型看，不占助手配额）。 */
  function planLine(sid) {
    const p = scanPlan(sid)
    if (!p || p.counts.total === 0) {
      // 歧义不是静默：把候选压成一行，避免模型以为「这仓没有计划」。
      const hint = planHintOf(sid)
      if (hint && hint.kind === 'ambiguous' && hint.candidates.length) {
        return `[plan] 未绑定：${hint.candidates.slice(0, 3).map((x) => x.slug).join(' / ')}（候选过多，未猜）`
      }
      return ''
    }
    const doing = p.phases.find((ph) => ph.tasks.some((t) => !t.checked))
    const phase = doing && doing.title ? `，当前 ${doing.title}` : ''
    const drift = buildPlanDrift(states.get(sid), p)
    const driftText = drift.aligned ? '' : ` · 缺${drift.missing.length}/多${drift.extra.length}`
    return `[plan] ${p.slug}：勾选 ${p.counts.done}/${p.counts.total}${phase}${driftText}${p.truncated ? '（已截断）' : ''}`
  }

  /**
   * ops 专用的计划原料（v0.9.0）。与 planBrief 的差别：这里要的是**未完成任务的
   * 原文与编号**（细化要拿它当纲），不是八行摘要。三条约束：
   * ① 指令点名 `.agents/plans/<slug>/` 时优先用它；点名落空则回退到绑定/自动选，
   *    并在 meta 里如实报告 asked —— 不静默换成别的计划；
   * ② 只读，上限 OPS_PLAN_MAX_LINES 行 / OPS_PLAN_MAX_CHARS 字，截断情况写进 meta；
   * ③ 拿不到就回空 block，动作照常跑（计划面是加强，不是前置条件）。
   */
  function opsPlanBrief(sid, instruction) {
    const asked = planSlugFromText(instruction)
    let data = asked ? scanPlan(sid, asked) : scanPlan(sid)
    if (!data && asked) data = scanPlan(sid)
    if (!data || !data.counts || data.counts.total === 0) {
      // 原因分开报：计划面被关掉与点名落空是两件不同的事，文案不能混为一谈。
      const gated = String(cfg.planSync || 'off') === 'off'
      const hint = planHintOf(sid)
      const ambiguous = Boolean(hint && hint.kind === 'ambiguous')
      return {
        block: '',
        // 没有点名、也没有歧义时保持旧行为（meta=null），别给客户端加无意义的对象。
        meta: asked || ambiguous
          ? {
            asked,
            ok: false,
            reason: gated ? 'disabled' : (ambiguous ? 'ambiguous' : 'not-found'),
            ambiguous,
            candidates: hint && Array.isArray(hint.candidates) ? hint.candidates.slice(0, 5) : [],
          }
          : null,
      }
    }
    const lines = [`<plan slug="${data.slug}" file="${data.file}">`]
    lines.push(`勾选：${data.counts.done}/${data.counts.total}（${data.counts.pending} 项未完成）${data.truncated ? '（原文超限已截断）' : ''}`)
    let emitted = 0
    let chars = 0
    let budgetOut = false
    for (const phase of data.phases) {
      const pending = phase.tasks.filter((t) => !t.checked)
      if (!pending.length) continue
      lines.push(`【${phase.title || '未分组'}】`)
      for (const t of pending) {
        if (emitted >= OPS_PLAN_MAX_LINES || chars >= OPS_PLAN_MAX_CHARS) { budgetOut = true; break }
        const line = `${t.id ? t.id + ' ' : ''}${t.text.slice(0, 160)}`
        lines.push(line)
        emitted += 1
        chars += line.length
      }
      if (budgetOut) break
    }
    if (budgetOut || emitted < data.counts.pending) lines.push(`（只列前 ${emitted} 项，共 ${data.counts.pending} 项未完）`)
    if (data.spec && data.spec.length) lines.push(`spec 大纲：${data.spec.slice(0, 12).map((s) => s.title).join(' / ')}`)
    lines.push('</plan>')
    return {
      block: lines.join('\n'),
      meta: {
        asked,
        ok: true,
        slug: data.slug,
        file: data.file,
        source: data.source || '',
        done: data.counts.done,
        total: data.counts.total,
        pending: data.counts.pending,
        listed: emitted,
        truncated: Boolean(data.truncated) || budgetOut,
      },
    }
  }

  // ==========================================================================
  // B4. 回勾（planSync='sync' 才启用）：板项 done → tasks.md 的 `- [ ]` → `- [x]`
  //     写用户文件是高风险动作，护栏三层：
  //       ① 默认 planSync='read'，sync 必须用户显式开；
  //       ② 只改「当前仍未被勾选」且正文匹配的行；用户改过就不动；
  //       ③ 只改勾选态 + 追加 ✅ 证据，绝不改任务本体（codeplan 铁律）。
  // ==========================================================================

  const echoedKeys = new Map() // `${sid}:${slug}:${line}:${title}` → at，防重复回勾

  /** 把板里已 done 且能命中 plan 未勾项的任务，回勾到文件。返回改动条数。 */
  function maybeEchoBack(sid) {
    if (String(cfg.planSync || '') !== 'sync') return 0
    const p = scanPlan(sid)
    if (!p || !p.file || p.counts.pending === 0) return 0
    const state = states.get(sid)
    if (!state) return 0
    const doneItems = state.items.filter((item) => item.status === 'done')
    if (!doneItems.length) return 0
    let text = ''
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
        planCache.delete(sid) // 文件已变，下次重扫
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
  function maybeAutoTidy(sid) {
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
    const planned = planTidy(state.items, { planTasks, maxOps: MAX_TIDY_OPS })
    const check = validateTidy(planned.ops, state.items, { maxOps: MAX_TIDY_OPS })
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
    const changes = planned.ops.map((entry) => {
      if (entry.kind === 'add') return { title: String(entry.title || ''), key: String(entry.key || ''), status: 'todo' }
      if (entry.kind === 'remove') return { id: String(entry.id || ''), remove: true }
      return { id: String(entry.id || ''), status: 'done', percent: 100 }
    })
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

  function observerContext(sid) {
    if (!cfg.observer.enabled || !isEnabled(sid) || !boardHasWork(sid)) return ''
    const state = states.get(sid)
    // 0.18.0 R3（Phase 5）：后台确定性整理（节流，零 LLM）。auto 时直接落盘；否则只存建议。
    maybeAutoTidy(sid)
    const o = obsOf(sid)
    const at = now()
    const late = modelIsLate(sid, at)
    const synced = late ? '滞后' : o.stepsSinceModel > 0 ? '近期' : '本回合'
    const lean = cfg.observer.detail !== 'full'
    // lean：synced 不进缓存键——档位翻转只影响催办小块，不动清单大块。
    const cacheSynced = lean ? 'lean' : synced
    const cache = o.obsCache
    if (cache && cache.rev === state.revision && cache.synced === cacheSynced && at - cache.at < cfg.observer.refreshMs) return cache.text
    // 0.10.0 显著性门：rev+档位都没变（硬触发已让上面那条 return 放行）但已超 refreshMs 窗口时，
    // 不再无条件重渲染，而是先算确定性显著分：仅当 score ≥ emitSalience 或静默触达兜底上限才发。
    // emitSalience=0 时 score≥0 恒真 → 退回 0.9.2「超窗即重渲染」；硬触发（rev 变 / 档位变）永不进此门。
    if (cache && cache.rev === state.revision && cache.synced === cacheSynced) {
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
      const boardDone = state.items.filter((item) => item.status === 'done').length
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
          const names = mirror.evicted.map((entry) => entry.title || entry.key).filter(Boolean)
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
        const hooked = state.items.some((item) => (item.status === 'doing' || item.status === 'blocked') && isDownloadItem(item))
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
    const out = `<progress-observer revision="${state.revision}" synced="${synced}">\n${lines.join('\n')}\n</progress-observer>`
    o.obsCache = { at, rev: state.revision, synced: cacheSynced, text: out, facts: obsFacts(o, downloadView(state, at)) }
    return out
  }

  // 0.11.0 lean：把「滞后催办」拆成独立的小 context section。synced 档位翻转时
  // 只有这一行（几十字）变成新快照，清单大块保持不变；full 模式不注册，催办仍在
  // 大块里（原样），避免同一句话出现两次。以 lastNudge 记 rev+tier 幂等，减少抖动。
  function observerNudgeContext(sid) {
    if (!cfg.observer.enabled || cfg.observer.detail === 'full' || !isEnabled(sid) || !boardHasWork(sid)) return ''
    const state = states.get(sid)
    const o = obsOf(sid)
    const at = now()
    const late = modelIsLate(sid, at)
    const tier = late ? 'late' : 'ok'
    if (o.lastNudgeTier === tier && o.lastNudgeRev === state.revision) return o.lastNudgeText || ''
    const text = late
      ? `<progress-nudge>⚠ 进度已滞后（≥${cfg.observer.maxIdleSteps} 步未同步）：先用 progress_update 同步（无变化传 changes=[]）再继续。</progress-nudge>`
      : ''
    o.lastNudgeTier = tier
    o.lastNudgeRev = state.revision
    o.lastNudgeText = text
    return text
  }

  // 计划勾选快照：goal 轮检查点用「完成了几个 task / 整个 phase」作完成信号。
  // 只读已绑定计划（planSlug）；未绑定时返回 null，由板项 done 增量单独判定。
  function planCheckedStats(sid) {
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
      const done = tasks.filter((task) => task && task.checked).length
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
  function workSetOf(items) {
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
  function goalCheckpointContext(sid) {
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
    const done = state.items.filter((item) => item.status === 'done').length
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
  function protocolText(sid) {
    const who = String(sid || '')
    return '执行任务时维护**你自己的**进度文件 $DSH_HOME/dsh-progress/<你的会话id>.json（目录不存在就建；文件名就用会话 id，例如 $DSH_HOME/dsh-progress/' + (who || 'session-xxx') + '.json）。⚠️**千万不要写 $DSH_HOME/dsh-progress.json 那个单文件**——那里是所有会话共用的旧位置，谁写谁覆盖，会把别人的任务条顶掉。开工第一步写 {"task":"总结性任务名","session":"' + who + '","stages":["阶段1",...],"current":0,"pct":10,"action":"正在…","etaMin":N,"status":"running","startedAt":毫秒,"updatedAt":毫秒}；session 必须原样填当前会话 id（插件据此把你这条上报合并到本会话的任务上，避免同一任务显示两条）。' +
      '⚠️**每完成一个可交付的小步就更新** current/pct/action/etaMin/updatedAt，不要只在阶段边界更新；**任何单步预计超过 60 秒的，先在 action 里写清"正在做什么（第 N/M 个）"再去做**，做完立刻更新一次。action 要写具体动作（如"渲染第 7/24 张"），不要写"处理中/排队中"这类空话。' +
      '⚠️遇到报错、等待用户确认、卡住不动时，立刻写 {"status":"blocked","issue":"一句话说清卡在哪","updatedAt":毫秒}，恢复后改回 status:"running"；插件会把 blocked 显示成橙色并展示 issue，用户就不会以为还在跑。' +
      '任务真正结束才标 {"status":"done","pct":100,"endedAt":毫秒}。ETA 按阶段数×复杂度推算并在回复中说明依据，简单任务≤3分钟。'
  }

  const hookedAgents = new WeakSet()
  function installAgentHook(agent) {
    if (!agent || !agent.id || !agent.ctx) return
    if (hookedAgents.has(agent)) return
    hookedAgents.add(agent)
    agentOfSession.set(sessionOfAgent(agent), agent)
    try {
      agent.ctx.on('agent/pre-step', async (payload, next) => {
        const sid = String(agent.session?.id ?? agent.id)
        const stepMessages = ((payload && payload.messages) || [])

        // /progress-goal 身份栅栏：目标续轮消息必须精确匹配 attempt，否则拒绝本步。
        // 但拒绝要精确到「这一条」：整步 reject 会把同一步里用户真正说的话一起丢掉。
        const goalRound = stepMessages.find((m) => isGoalRoundMessage(m))
        let orphanRound = false
        if (goalRound) {
          const ds = driveStateFor(agent)
          const attempt = ds.attempt
          const src = goalRound.source
          const current = states.get(sid)
          const g = current && current.goal
          // 与目标本体的一致性：同一目标 + 仍 active/armed + 轮次正好等于已派发计数。
          const goalCurrent = Boolean(
            g && g.id === src.goalId && g.phase === 'active' && g.activation === 'armed' &&
            src.round === g.roundsStarted
          )
          const valid = Boolean(attempt && sameGoalSource(goalRound, attempt) && !attempt.stale && goalCurrent)
          if (valid) attempt.phase = 'claimed'
          else if (goalCurrent && !attempt) {
            // 重启自愈：宿主重启后内存 attempt 丢了，但这一轮在持久化 inbox 里还在，
            // 且来源绑定本目标、轮次对齐 → 收养它（重建 attempt），别把排队中的一轮静默吞掉。
            ds.attempt = {
              goalId: src.goalId,
              revision: src.revision,
              round: src.round,
              messageId: goalRound.id,
              phase: 'claimed',
              stale: false,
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
          const kept = decision.messages.filter((m) => !isGoalRoundMessage(m))
          if (kept.length === 0) return { kind: 'reject' }
          return { ...decision, messages: kept }
        }
        try {
          if (!cfg.protocolHint) return decision
          // /progress-goal 续轮消息绝不注入协议消息：避免重蹈 /goal 身份污染覆辙。
          if (stepMessages.some((m) => isGoalRoundMessage(m))) return decision
          // 单协议收敛：本会话板已启用 → 不再注入文件上报协议。
          if (isEnabled(sid)) return decision
          if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
          const freshUser = stepMessages.find((m) => m && m.source && m.source.kind === 'user')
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

  // ==========================================================================
  // C. 时间引擎（widget fork；派生态与 board states 按 sessionId 并联）
  // ==========================================================================

  function sessionOfAgent(agent) {
    return String(agent.session?.id ?? agent.id ?? 'default')
  }

  // 子智能体识别：delegationDepth>0 即子会话；parentSession 存在才采用，拿不到不硬猜。
  // 注意：这些字段在现行宿主上位于 session **顶层**（实测见 findings.md §4 t01），
  // header 只是兼容兜底——旧代码只读 header，导致 isSub/parentId 一直没生效。
  function markLineage(task, session) {
    try {
      if (!session || !task) return
      const hd = session.header && typeof session.header === 'object' ? session.header : {}
      const depth = typeof session.delegationDepth === 'number' ? session.delegationDepth : hd.delegationDepth
      if (typeof depth === 'number' && depth > 0) task.isSub = true
      const parent = session.parentSession || hd.parentSession
      if (task.isSub && parent) task.parentId = String(parent)
    } catch (_err) {}
  }

  function subTitleOf(task, text) {
    if (task && task.subLabel) return task.subLabel
    return summarizeSubTitle(text)
  }

  function taskOf(sid) {
    let t = taskMap.get(sid)
    if (!t) {
      t = {
        active: false, open: false, title: '', project: '', startedAt: 0, steps: 0,
        lastActivityAt: 0, sid, isSub: false, parentId: '', subLabel: '', subTitled: false,
        _stepTimes: [], todoDone: 0, todoTotal: 0, etaSmooth: 0,
      }
      taskMap.set(sid, t)
      enforceCapacity(sid)
    }
    return t
  }

  function endTask(sid) {
    const t = taskMap.get(sid)
    if (!t || !t.active) return
    t.active = false
    const ended = now()
    // 学一条真实样本：某 step 发生时刻离任务结束还有多久（本机自校正 ETA 的原料）。
    try {
      if (Array.isArray(t._stepTimes) && t._stepTimes.length) {
        const rows = []
        t._stepTimes.forEach((at, i) => {
          const remainSec = (ended - at) / 1000
          if (remainSec > 0 && remainSec < 7200) rows.push({ s: i + 1, r: Math.round(remainSec) })
        })
        recordSamples(rows)
        flushStats()
      }
    } catch (_err) {}
    t._stepTimes = []
    doneList.push({ title: t.title, project: t.project, startedAt: t.startedAt, endedAt: ended, at: ended })
    doneList = doneList.filter((d) => ended - d.at < cfg.doneKeepMs)
    enforceCapacity(sid)
  }

  // 淘汰"最久没有活动"的会话（不能删最早插入的，长会话会被误删）。
  function enforceCapacity(skipSid) {
    if (taskMap.size <= cfg.maxTasks) return
    let victim = null
    let oldestAt = Infinity
    for (const [otherSid, other] of taskMap) {
      if (otherSid === skipSid) continue
      const at = Number(other.lastActivityAt) || 0
      if (at < oldestAt) {
        oldestAt = at
        victim = otherSid
      }
    }
    if (victim) taskMap.delete(victim)
  }

  /**
   * ETA 计算（board 档优先）。纯函数按 (task, items, now) 求值；
   * `smoothing=true` 只走展示通道（会原地推进 etaSmooth），锚点读接口用
   * `smoothing=false`——保证同 (revision, steps, now) 同字节。
   */
  function computeEta(t, boardItems, atMs, smoothing) {
    const startedAt = t && Number(t.startedAt) ? Number(t.startedAt) : 0
    const elapsedSec = startedAt > 0 ? Math.max(0, (atMs - startedAt) / 1000) : 0
    let prior = null
    let etaSrc = 'prior'

    const boardActive = Array.isArray(boardItems) && boardItems.length >= 2
    let boardDone = 0
    let boardLeft = 0
    if (boardActive) {
      for (const item of boardItems) {
        if (item.status === 'done') boardDone += 1
        else if (item.status !== 'blocked') boardLeft += 1 // blocked 不计剩余：它在等人，不是等时间
      }
    }
    const todoTotal = t ? Number(t.todoTotal) || 0 : 0
    const todoDone = t ? Number(t.todoDone) || 0 : 0

    if (boardActive && boardDone >= 1 && elapsedSec > 0) {
      const perItemSec = elapsedSec / boardDone
      prior = { p50: Math.max(10, perItemSec * boardLeft), p75: Math.max(30, perItemSec * boardLeft * 2.2) }
      etaSrc = 'board'
    } else if (todoTotal >= 2 && todoDone >= 1 && elapsedSec > 0) {
      const perItemSec = elapsedSec / todoDone
      prior = { p50: Math.max(10, perItemSec * (todoTotal - todoDone)), p75: Math.max(30, perItemSec * (todoTotal - todoDone) * 2.2) }
      etaSrc = 'todo'
    } else {
      const steps = t ? Number(t.steps) || 0 : 0
      const learned = learnedFor(steps)
      prior = learned || priorFor(steps)
      etaSrc = learned ? 'local' : 'prior'
    }

    const overLimit = Math.min(prior.p75, Math.max(prior.p50 * 1.8, prior.p50 + 60))
    const overSec = elapsedSec - overLimit
    let remainMin
    if (overSec > 30) {
      // 超过这类任务 P75 → 报负数"已超预估"，不假装还剩几秒。
      remainMin = -Math.max(1, Math.round(overSec / 60))
    } else {
      remainMin = Math.max(5, prior.p50 - elapsedSec * 0.6) / 60
    }
    if (smoothing && t) {
      const prev = Number(t.etaSmooth)
      t.etaSmooth = isFinite(prev) && prev !== 0 ? prev + (remainMin - prev) * 0.35 : remainMin
      if (Math.abs(t.etaSmooth - remainMin) < 0.03) t.etaSmooth = remainMin
      remainMin = t.etaSmooth
    }
    return {
      elapsedSec: Math.round(elapsedSec),
      etaMin: Math.max(0, Math.round(remainMin)),
      etaBasis: etaSrc,
      etaP75Min: Math.round(prior.p75 / 60),
      overMin: overSec > 30 ? Math.max(1, Math.round(overSec / 60)) : 0,
    }
  }

  function staleOf(sessionId, atMs) {
    // stale 判定：板在场以 board.updatedAt 为主，否则以自动层 lastActivityAt 为备。
    const state = states.get(sessionId)
    const t = taskMap.get(sessionId)
    let ref = 0
    if (state && state.enabled && state.items.length > 0) ref = Number(state.updatedAt) || 0
    else if (t && t.active) ref = Number(t.lastActivityAt) || 0
    if (!ref) return 0
    const gap = atMs - ref
    return gap > Number(cfg.fileStaleMs) ? Math.max(1, Math.round(gap / 60000)) : 0
  }

  // 自动层单任务展示载荷：board 开且有 items 时阶段/百分比取板事实，关板退回鲸程旧行为。
  function autoTaskPayload(t, atMs) {
    const state = states.get(t.sid)
    const boardItems = state && state.enabled && state.items.length > 0
      ? state.items.slice().sort((a, b) => a.order - b.order)
      : null
    const eta = computeEta(t, boardItems, atMs, true)
    let stages
    let current = 0
    let pct = 0
    let action = ''
    let autoStage = true
    if (boardItems) {
      stages = boardItems.map((item) => item.title)
      const doingIndex = boardItems.findIndex((item) => item.status === 'doing')
      const firstOpen = boardItems.findIndex((item) => item.status !== 'done')
      current = doingIndex >= 0 ? doingIndex : firstOpen >= 0 ? firstOpen : Math.max(0, stages.length - 1)
      pct = summarize(boardItems).percent
      const doingItem = doingIndex >= 0 ? boardItems[doingIndex] : null
      action = doingItem ? doingItem.current || '' : ''
      autoStage = false
    } else {
      stages = guessStages(t.title)
      const total = Math.max(1, stages.length)
      current = Math.min(total - 1, Math.floor(t.steps / 3))
      pct = Math.min(100, Math.round(((t.steps % 3) / 3) * 100))
    }
    return {
      id: t.sid || '',
      isSub: !!t.isSub,
      parentId: t.parentId || '',
      task: t.title,
      project: t.project,
      stages,
      current,
      pct,
      action,
      etaMin: eta.etaMin,
      status: 'running',
      steps: t.steps,
      auto: true,
      autoStage,
      boardDriven: !autoStage,
      startedAt: t.startedAt,
      updatedAt: t.lastActivityAt,
      etaBasis: eta.etaBasis,
      etaP75Min: eta.etaP75Min,
      overMin: eta.overMin,
      todoDone: t.todoDone || 0,
      todoTotal: t.todoTotal || 0,
      staleMin: staleOf(t.sid, atMs),
      elapsedSec: eta.elapsedSec,
    }
  }

  function latestActiveTask() {
    let latest = null
    for (const [, t] of taskMap) {
      if (!t.active) continue
      if (!latest || t.lastActivityAt >= latest.lastActivityAt) latest = t
    }
    return latest
  }

  function activeCount() {
    let n = 0
    for (const [, t] of taskMap) if (t.active) n += 1
    return n
  }

  function listActiveTasks() {
    const atMs = now()
    const out = []
    for (const [, t] of taskMap) {
      if (!t.active) continue
      const p = autoTaskPayload(t, atMs)
      p.id = p.id || String(t.sid)
      p.activeCount = activeCount()
      out.push(p)
    }
    // 鲸程兼容层：board 关闭的会话若有文件上报任务，合并/独立成条（blocked 也要显示）。
    const reportsByKey = new Map()
    for (const rep of readFileTasks(new Set([...states.keys(), ...taskMap.keys()]))) {
      const key = String(rep.reportId || 'legacy')
      const prev = reportsByKey.get(key)
      if (!prev || (Number(rep.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) reportsByKey.set(key, rep)
    }
    for (const fileTask of reportsByKey.values()) {
      const fileStatus = String(fileTask.status || '')
      if (fileStatus !== 'running' && fileStatus !== 'blocked') continue
      const owner = out.find((x) => x.id === String(fileTask.session || ''))
      if (owner && !isEnabled(owner.id)) {
        out[out.indexOf(owner)] = {
          ...owner,
          task: fileTask.task || owner.task,
          stages: Array.isArray(fileTask.stages) && fileTask.stages.length ? fileTask.stages : owner.stages,
          current: Number(fileTask.current) || 0,
          pct: Number(fileTask.pct) || 0,
          action: fileTask.action || '',
          etaMin: Math.max(0, Number(fileTask.etaMin) || 0),
          status: fileStatus,
          issue: fileStatus === 'blocked' ? String(fileTask.issue || '') : '',
          auto: false,
          autoStage: false,
          updatedAt: Math.max(Number(owner.updatedAt) || 0, Number(fileTask.updatedAt) || 0),
        }
      } else if (!owner) {
        out.push({
          ...fileTask,
          id: 'file:' + String(fileTask.reportId || 'legacy'),
          fileSource: fileTask.source || 'legacy',
          auto: false,
          steps: 0,
          activeCount: activeCount(),
          status: fileStatus,
          issue: fileStatus === 'blocked' ? String(fileTask.issue || '') : '',
          startedAt: Number(fileTask.startedAt) || atMs,
        })
      }
    }
    out.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    return out
  }

  function buildTask() {
    const list = listActiveTasks()
    const reported = list.find((t) => t.auto === false && t.isSub !== true) || list.find((t) => t.auto === false)
    if (reported) return { ...reported, activeCount: activeCount() }
    const mainTask = list.find((t) => t.isSub !== true)
    if (mainTask) return { ...mainTask, activeCount: activeCount() }
    if (list.length) return { ...list[0], activeCount: activeCount() }
    if (doneList.length) {
      const d = doneList[doneList.length - 1]
      if (now() - d.at < cfg.doneKeepMs) {
        return {
          task: d.title, project: d.project, stages: [], current: 0, pct: 100,
          action: '', etaMin: 0, status: 'done', steps: 0, auto: true,
          startedAt: d.startedAt, endedAt: d.endedAt, updatedAt: d.endedAt, activeCount: 0,
        }
      }
    }
    return null
  }

  const disposers = []
  try {
    disposers.push(ctx.on('agent/created', ({ agent }) => installAgentHook(agent)))
  } catch (_err) {}
  for (const agent of agents?.list?.() ?? []) installAgentHook(agent)

  // /progress-goal：任何非本域的新消息进入 inbox 视为用户抢占 → 标记 attempt stale 并暂停目标。
  try {
    disposers.push(ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!agent) return
      const ds = driveStateFor(agent)
      const attempt = ds.attempt
      if (!attempt) return
      if (sameGoalSource(message, attempt)) return // 自己派发的轮次不算竞争
      const src = message && message.source
      if (src && src.kind === GOAL_SOURCE_KIND) return
      // F4：插件自身副作用消息（progress_update/observe 回声）不算用户抢占，否则每轮末
      // 「sync 一次进度板」会稳定把正在跑的目标打成 paused。真实用户消息仍走下面的抢占。
      if (src && src.producer === 'dsh-progress-union') return
      // 0.18.1 R2：抢占白名单。只有用户消息可以暂停目标；后台任务完成（tool-jobs）、
      // 指令注入（agent-instructions）、无 source 的未知消息一律只记诊断，不动 attempt / phase
      // ——宁可少暂停，也不误伤正在长跑的目标。
      const preemptKind = String((src && src.kind) || 'unknown')
      const preemptProducer = String((src && src.producer) || '')
      try {
        const sid0 = String(agent.session?.id ?? agent.id)
        if (!PREEMPT_SOURCE_KINDS.has(preemptKind)) {
          const g0 = ensureState(sid0).goal
          g0.preemptIgnored = (Number.isSafeInteger(g0.preemptIgnored) ? g0.preemptIgnored : 0) + 1
          g0.lastIgnoredKind = preemptKind
          g0.lastIgnoredAt = now()
          void saveGoal(sid0)
          return
        }
      } catch (_err) {
        return // 状态读不到时宁可不动：暂停是有副作用的，诊断失败不该升级成抢占
      }
      // 0.18.3 R16/R17：用户插话 = 让路（yield，默认）或显式停下（block），绝不隐式 paused。
      attempt.stale = true
      ds.attempt = undefined
      try {
        const sid = String(agent.session?.id ?? agent.id)
        const g = ensureState(sid).goal
        if (g.phase === 'active') {
          if (goalPreemptMode() === 'block') {
            blockGoal(sid, 'preempt:user')
          } else {
            // 只让出当前轮，不动 phase；排「等 idle 边沿」的定时器 —— 让路不是半死，
            // G-INV 第 2 条必须有定时器兜着，等用户这条消息的回合收尾再续轮。
            g.currentRound = 0
            retryGoalDrive(sid, 'preempt:user', 0, { waitForIdle: true })
          }
        }
      } catch (_err) {}
    }))
    disposers.push(ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      if (!agent) return
      const attempt = driveStateFor(agent).attempt
      if (attempt && sameGoalSource(message, attempt)) attempt.phase = 'claimed'
    }))
    disposers.push(ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      if (!agent) return
      const attempt = driveStateFor(agent).attempt
      if (attempt && sameGoalSource(message, attempt)) {
        attempt.stale = true
        driveStateFor(agent).attempt = undefined
      }
    }))
    disposers.push(ctx.on('agent/disposed', ({ agent }) => {
      const ds = goalDrives.get(agent)
      if (ds) ds.stopping = true
    }))
  } catch (_err) {}

  try {
    disposers.push(ctx.on('session/disposed', (session) => {
      // v0.6.0：会话销毁兜底——同步写一版 reason:'dispose'（覆盖 DSH 正常退出）。
      const sid = String((session && session.id) || (session && session.session && session.session.id) || '')
      if (!sid) return
      const timer = archiveTimers.get(sid)
      if (timer) {
        clearTimeout(timer)
        archiveTimers.delete(sid)
      }
      try { captureArchive(sid, 'dispose') } catch (_err) {}
    }))
  } catch (_err) {}

  disposers.push(ctx.on('session/event', (session, event) => {
    try {
      if (!event) return
      const sid = session && session.id ? String(session.id) : 'default'
      const type = event.type
      // v0.6.0：归档原料（事件环 + turn 计数 + 工具路径）+ 回合收尾落一版。
      // 延后一个 microtask：宿主 commit() 在 try/finally 里 appending=true，
      // 观察者内做写操作有被拒风险（CCI 0.17 manifest-failed 教训）。
      recordArchiveEvent(sid, type, event.data)
      if (type === 'turn/end') {
        queueMicrotask(() => {
          try { captureArchive(sid, 'turn') } catch (_err) {}
        })
      }
      // plan 扫描的 cwd 来源：会话事件流里的 session 对象（顶层带 cwd）。只记一次。
      if (!cwdBySession.has(sid)) {
        const c = sessionCwd(session)
        if (c) cwdBySession.set(sid, c)
      }
      // 观察者原料：最近输出（assistant/message）与最近动作（tool/call）都是会话事实
      if (type === 'tool/call') {
        recordTool(sid, event.data)
        return
      }
      // PTC（run_code 内 tools.*）的内层调用落在 ptc-dispatch：外层 tool/call 只有
      // run_code。不接这里，观察者的「最近动作」在 PTC 会话里恒为 run_code，
      // 助手拿不到原料——这是「todolist 步骤弱化」的机械原因（实测 153 条）。
      if (type === 'tool/ptc-dispatch') {
        const dd = event.data || {}
        // 只记完成的 dispatch（有 isError 字段才代表终态）；dispatch-start 是起始事件，
        // 同一条会在终态再记一次，重复记会把窗口挤满。
        if (Object.prototype.hasOwnProperty.call(dd, 'isError')) {
          recordTool(sid, dd)
          if (dd.isError) {
            const o = obsOf(sid)
            o.lastToolError = { name: String(dd.name || ''), at: now() }
            o.lastToolError.message = String(
              (Array.isArray(dd.content) ? (dd.content.find((b) => b && b.type === 'text') || {}).text : '') || '',
            ).slice(0, 160)
          }
        }
        return
      }
      if (type === 'assistant/message') {
        recordOutput(sid, event.data)
        return
      }
      // v0.7.0 R2：工具结果是下载真值的唯一来源（宿主在 tool/result 里带完整输出，
      // 形状见 session/src/types.ts:390）。不进归档事件环，只喂观察者。
      if (type === 'tool/result') {
        recordToolResult(sid, event.data)
        return
      }
      if (type === 'subagent/descriptor') {
        const dd = event.data || {}
        const label = dd && typeof dd.label === 'string' ? dd.label.trim() : ''
        if (label) {
          const sub = taskOf(sid)
          sub.subLabel = label
          sub.isSub = true
          markLineage(sub, session)
          if (sub.active) {
            sub.title = label
            sub.lastActivityAt = now()
          }
        }
        return
      }
      if (type === 'todo/write' || type === 'todo/update') {
        const td = event.data || {}
        const todos = Array.isArray(td.todos) ? td.todos : []
        if (todos.length) {
          const tk = taskOf(sid)
          let done = 0
          for (const it of todos) {
            const st = it && it.status ? String(it.status) : ''
            if (st === 'completed') done += 1
          }
          tk.todoDone = done
          tk.todoTotal = todos.length
          tk.todoItems = todos
            .filter((it) => it && String(it.status || '') !== 'completed')
            .map((it) => String(it.content || ''))
            .filter(Boolean)
            .slice(0, 8)
          tk.lastActivityAt = now()
          // 0.12.0：镜像在途判定的时间戳（观察块的 [todo 漂移] 15s 窗口用）
          tk.todoAt = now()
          // 回环识别：自家镜像写入（hash 命中）只更新 ETA 原料，不触发裁决。
          const mirror = todoMirrorOf(states.get(sid))
          const incomingHash = hashTodos(todos)
          if (!mirror || mirror.unsupported || incomingHash !== mirror.hash) {
            void maybeReconcileTodo(sid, todos, incomingHash)
          }
        }
        return
      }
      if (type === 'user/message') {
        const d = event.data
        const src = d && d.source
        if (src && src.kind === 'user') {
          const t = textOf(d)
          if (t) {
            userTextMap.set(sid, t)
            lastPromptBySession.set(sid, t.slice(0, 600))
            const task = taskMap.get(sid)
            if (task && task.active) {
              markLineage(task, session)
              if (task.isSub) {
                // 子任务只在第一条任务描述时命名，后续追问不改名。
                if (!task.subTitled) {
                  task.title = subTitleOf(task, t)
                  task.subTitled = true
                }
              } else {
                task.title = summarizeTitle(t)
              }
              task.lastActivityAt = now()
            }
          }
        }
        return
      }
      if (type === 'turn/start') {
        reconcileCallsThisTurn.set(sid, 0)
        // 0.12.0 R3：新回合从 0 计工具调用（上一回合的值留在 lastTurnCalls）。
        obsOf(sid).turnCalls = 0
        obsOf(sid).turnSteps = 0
        //  goal 轮检查点从本轮 turn 真正打开才开始计步——派发与 turn/start
        // 之间的间隙里 turnCalls 还停在上个回合，算进来会让新轮一开局就「满步」。
        {
          const gs = obsOf(sid).goalRoundStart
          const gc = (states.get(sid) || {}).goal
          if (gs && gs.started !== true && gc && Number(gc.currentRound) === Number(gs.round)) gs.started = true
        }
        const task = taskOf(sid)
        markLineage(task, session)
        const pendingText = userTextMap.get(sid) || ''
        task.open = true
        // 辅助 LLM 的每回合配额：开新回合重置（轮次草案不跨回合复用）
        obsOf(sid).assistantCalls = 0
        obsOf(sid).roundDraft = ''
        // R4：新回合 = 新的提醒窗口（上一回合提醒过不挡住本回合的结构性变更）
        obsOf(sid).turnSeq += 1
        if (!task.active) {
          task.active = true
          task.startedAt = now()
          task.steps = 0
          task._stepTimes = []
          task.todoDone = 0
          task.todoTotal = 0
          task.etaSmooth = 0
          task.lastActivityAt = now()
          task.title = pendingText ? (task.isSub ? subTitleOf(task, pendingText) : summarizeTitle(pendingText)) : '处理中'
          if (task.isSub && pendingText) task.subTitled = true
          task.project = ''
          try {
            // 实测：cwd 在 session 事件**顶层**（见 findings.md §4 t01）；旧代码只读
            // session.header.cwd，在现行宿主上恒空 → 项目名一直是空串。
            const cwd = sessionCwd(session)
            if (cwd) task.project = path.basename(cwd)
          } catch (_err) {}
        } else {
          task.lastActivityAt = now()
        }
        if (pendingText) userTextMap.delete(sid)
        if (live.status === 'idle') live.status = 'running'
        if (!live.startAt) live.startAt = now()
        live.lastActivityAt = now()
        return
      }
      if (type === 'step/start') {
        // 观察者：距上次写板的步数与周期自动补（无板/全完成时内部直接返回）
        const o = obsOf(sid)
        o.stepsSinceBoard += 1
        o.stepsSinceModel += 1
        // goal 轮检查点的真实单位是 step（模型步），不是工具调用数：PTC 一步可能派发
        // 几十条工具，按调用数计会把「30 步」压成「10 步」（实测 ops/step≈3.1）。
        o.turnSteps = (Number(o.turnSteps) || 0) + 1
        maybeSuggestGoal(sid, o)
        maybeAutoSync(sid, now())
        void maybeAskAssistant(sid, now())
        const task = taskMap.get(sid)
        if (task && task.active) {
          task.steps += 1
          if (!Array.isArray(task._stepTimes)) task._stepTimes = []
          task._stepTimes.push(now())
          task.lastActivityAt = now()
        }
        live.steps += 1
        live.lastActivityAt = now()
        if (!live.startAt) live.startAt = now()
        if (live.status === 'idle') live.status = 'running'
        return
      }
      if (type === 'turn/end') {
        // 0.12.0 R2/R3：收尾事实（未完成项 / doing 标题 / 本回合调用数）留给下一次
        // 模型请求做一次可见核对——宿主有 turn 阻断缝，本插件故意不用；注入是唯一不越权的面。
        try {
          const st = states.get(sid)
          if (st) {
            const ob = obsOf(sid)
            const pendingItems = st.items.filter((item) => item.status !== 'done')
            ob.lastTurnCalls = Number(ob.turnCalls) || 0
            ob.lastTurnEnd = {
              turn: Number(ob.turnSeq) || 0,
              calls: ob.lastTurnCalls,
              done: st.items.length - pendingItems.length,
              pending: pendingItems.length,
              doingTitles: pendingItems.filter((item) => item.status === 'doing').map((item) => String(item.title || '')).slice(0, 3),
              nudgedTurn: ob.lastTurnEnd ? Number(ob.lastTurnEnd.nudgedTurn) : -1,
            }
          }
        } catch (_err) {}
        const task = taskOf(sid)
        if (task.active) {
          task.open = false
          task.lastActivityAt = now()
          endTask(sid)
        }
        return
      }
    } catch (_err) {}
  }))

  try {
    disposers.push(ctx.on('agent/status', ({ agent, status }) => {
      const st = String(status || 'idle')
      live.status = st
      live.lastActivityAt = now()
      if (st === 'running' && !live.startAt) live.startAt = now()
      if (agent && agent.id && st === 'running') {
        const task = taskMap.get(String(agent.id))
        if (task && task.active) task.lastActivityAt = now()
      }
      // /progress-goal 续轮：agent 空载时自动派发下一轮（用户主动消息会抢占 attempt 而停）。
      if (agent && st === 'idle') {
        requestGoalDrive(agent)
      }
      // idle 不直接结束任务：maintenance 阶段也报 idle，会误杀进行中任务；结束统一走 sweep。
    }))
  } catch (_err) {}

  // 周期兜底：turn 打开但 10 分钟无活动 → 视为卡死结束。
  // v0.6.0：同一 tick 兼做归档保留策略（默认 24h 一次）。
  let archivePrunedAt = 0
  const sweepTimer = setInterval(() => {
    try {
      const atMs = now()
      for (const [sid, t] of taskMap) {
        if (t.active && t.open === true && atMs - t.lastActivityAt > Number(cfg.idleEndMs)) endTask(sid)
      }
      // v0.6.0：归档保留策略，默认每 24h 扫一遍（archivePruneMs 可调，测试用 0）。
      const rawInterval = Number(cfg.archivePruneMs)
      const interval = Number.isFinite(rawInterval) && rawInterval >= 0 ? rawInterval : 24 * 60 * 60 * 1000
      if (interval === 0 || !archivePrunedAt || atMs - archivePrunedAt >= interval) {
        archivePrunedAt = atMs
        pruneAllArchives()
      }
    } catch (_err) {}
  }, SWEEP_MS)
  if (typeof sweepTimer?.unref === 'function') sweepTimer.unref()

  // ==========================================================================
  // 0.18.3 R19：goalWatchdog —— G-INV 兜底。
  //   每周期两件事：① 补点火（running→idle 边沿可能早丢了）；② 巡检不变式：
  //   连续两周期既无在途轮次、又无排定定时器、又补不上火 → 显式 blocked('stall:watchdog')。
  //   这样即使将来再写出裸 return，最坏也是两个周期后变成**可见的 blocked**。
  // ==========================================================================
  const goalStallStreak = new Map() // sessionId -> 连续不满足 G-INV 的周期数
  let goalWatchdogTimer
  function goalWatchdogInterval() {
    const raw = Number(cfg.goalWatchdogMs)
    if (!Number.isFinite(raw)) return DEFAULT_CONFIG.goalWatchdogMs
    return Math.max(0, Math.trunc(raw))
  }
  function goalWatchdogTick() {
    const at = now()
    for (const [sid, state] of states) {
      const g = state && state.goal
      if (!g || g.phase !== 'active' || g.activation !== 'armed') {
        goalStallStreak.delete(sid)
        continue
      }
      // G-INV 第 1 条：有在途轮次（attempt）。
      if (Number(g.currentRound) > 0) {
        goalStallStreak.delete(sid)
        continue
      }
      // G-INV 第 2 条：已排定点火定时器（retryGoalDrive 写的 nextKickAt）。
      if (Number(g.nextKickAt) > at) {
        goalStallStreak.delete(sid)
        continue
      }
      const agent = liveAgentOf(sid)
      if (agent && (!agent.status || agent.status === 'idle')) {
        // ① 补点火：驱动器只挂在 idle 边沿上，边沿丢了就在这里再挂一次。
        goalStallStreak.delete(sid)
        g.stallReason = 'watchdog-kick'
        void requestGoalDrive(agent)
        continue
      }
      // ② G-INV 巡检：连续两个周期都补不上火 → 不再假装在跑，显式停下等人。
      const streak = (goalStallStreak.get(sid) || 0) + 1
      if (streak >= 2) {
        goalStallStreak.delete(sid)
        blockGoal(sid, 'stall:watchdog')
      } else {
        goalStallStreak.set(sid, streak)
      }
    }
  }
  function scheduleGoalWatchdog() {
    const interval = goalWatchdogInterval()
    if (interval <= 0) {
      goalWatchdogTimer = undefined
      return
    }
    goalWatchdogTimer = setTimeout(() => {
      try { goalWatchdogTick() } catch (_err) {}
      scheduleGoalWatchdog()
    }, interval)
    if (typeof goalWatchdogTimer?.unref === 'function') goalWatchdogTimer.unref()
  }
  scheduleGoalWatchdog()

  // ==========================================================================
  // C2. v0.6.0：会话归档（版本链 + handoff 规则抽取 + 重启注入一次）
  //     写入面：turn/end（microtask 延后，避开宿主 commit 的 appending 窗口）/
  //             applyChanges 成功后 200ms 去抖 revision / 退出兜底同步 dispose。
  //     R9：任何失败只写 state.archiveError 回显，绝不阻断板写入、绝不抛到宿主。
  // ==========================================================================

  const archiveTimers = new Map()
  // 0.18.0 R3（Phase 5）：下一次归档要带的原因/批次号（整理批次 → reason:tidy + batchId）。
  // 放 map 不放 state：这是排障提示，不是板状态，不该被 persist 进会话记录。
  const pendingArchiveHint = new Map() // sessionId -> revision 去抖 timer
  const archiveMemoMap = new Map() // sessionId -> { turn, lastSeq, filesTouched, turnSummaries }
  const archiveEventsMap = new Map() // sessionId -> 最近事件环（handoff 原料）
  const resumeInjected = new Set() // 本进程已注入过归档的会话（一次性）
  const archiveHeadCache = new Map() // sessionId -> 归档头视图 | null（锚点面内存头）
  const ARCHIVE_EVENT_RING = 240

  // 测试进程默认不落盘（避免污染真实 $DSH_HOME）；落盘用例显式传 config.archiveRoot。
  function archiveRootOverride() {
    const raw = config && typeof config === 'object' ? config.archiveRoot : undefined
    return typeof raw === 'string' && raw.trim() ? raw.trim() : ''
  }
  function archiveHomeDir() {
    const override = archiveRootOverride()
    if (override) return override
    if (process.env.NODE_TEST_CONTEXT) return null
    return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  }
  function archiveDirOf(sessionId) {
    const home = archiveHomeDir()
    return home ? archiveDir(home, String(sessionId || '')) : null
  }

  // ==========================================================================
  // C1b. 0.12.1：辅助/ops LLM 失败诊断日志（JSONL，按天分文件 + 4MB 轮转）
  //   用户实测：ops 路由链全挂时只剩一句「调用失败（This operation was aborted）｜
  //   （assistant-empty）」，没有日志就不知道是超时、空响应、还是适配器崩了。
  //   记录面：路由（provider/model/host，不含 key）、耗时、abort、HTTP 状态、
  //   finish reason、请求摘要、原始响应头尾（空响应时最关键）。
  //   测试进程默认不落盘（不污染真实 $DSH_HOME）；用例显式传 config.diagRoot。
  // ==========================================================================
  const DIAG_MAX_BYTES = 4 * 1024 * 1024
  const DIAG_KEEP_FILES = 3

  function diagRootDir() {
    const raw = config && typeof config === 'object' ? config.diagRoot : undefined
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
    if (process.env.NODE_TEST_CONTEXT) return null
    return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  }

  function diagDirOf() {
    const home = diagRootDir()
    return home ? path.join(home, 'progress-union-diag') : null
  }

  function rotateDiagFile(file) {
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
  function diagClip(value, max) {
    const raw = typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value))
    if (raw.length <= max) return raw
    const head = Math.max(1, Math.floor(max * 0.6))
    const tail = Math.max(1, max - head)
    return `${raw.slice(0, head)}…(+${raw.length - max})…${raw.slice(-tail)}`
  }

  function diagError(err) {
    if (err instanceof Error) {
      return { name: err.name, message: err.message, stack: String(err.stack || '').split('\n').slice(0, 5).join('\n') }
    }
    return { name: 'Error', message: String(err), stack: '' }
  }

  /** 路由摘要：**绝不写 apiKey**，baseUrl 只留 host（路径/密钥查询在旁路）。 */
  function diagRoute(a) {
    let host = ''
    try {
      if (a && a.baseUrl) host = new URL(String(a.baseUrl)).host
    } catch (_err) {}
    return {
      mode: String((a && a.mode) || ''),
      provider: String((a && a.provider) || ''),
      model: String((a && a.model) || ''),
      baseUrlHost: host,
      timeoutMs: Number((a && a.timeoutMs) || 0) || 0,
      hasApiKey: Boolean(a && String(a.apiKey || '') !== ''),
    }
  }

  /** 写一条诊断记录。失败静默（日志本身绝不影响主流程）。返回落盘路径。 */
  function writeDiag(kind, record) {
    if (cfg.diagLog === 'off') return ''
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
  function readDiagRecent(limit = 10) {
    const dir = diagDirOf()
    if (!dir) return { dir: '', entries: [] }
    let names = []
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort().reverse()
    } catch (_err) {
      return { dir, entries: [] }
    }
    const entries = []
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

  function archiveMemoOf(sessionId) {
    const sid = String(sessionId || '')
    let m = archiveMemoMap.get(sid)
    if (!m) {
      m = { turn: 0, lastSeq: 0, filesTouched: [], turnSummaries: [] }
      archiveMemoMap.set(sid, m)
    }
    return m
  }

  function eventsOf(sessionId) {
    const list = archiveEventsMap.get(String(sessionId || ''))
    return Array.isArray(list) ? list : []
  }

  function pushArchiveFile(sessionId, value) {
    const p = String(value || '').trim()
    if (!p || p.length > 300 || !/[\\/.]/.test(p)) return
    const m = archiveMemoOf(sessionId)
    if (m.filesTouched.includes(p)) return
    m.filesTouched.push(p)
    if (m.filesTouched.length > 40) m.filesTouched.splice(0, m.filesTouched.length - 40)
  }

  function collectArchiveFiles(sessionId, payload) {
    let args = payload && payload.arguments
    if (typeof args === 'string') {
      const raw = args
      try { args = JSON.parse(raw) } catch (_err) { args = null }
      if (!args) {
        // shell 命令行：只抽以盘符/斜杠开头的绝对路径，避免误伤 URL 与普通词。
        const re = /(?:^|[\s"'=])((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/)[^\s"'|;&>)]+)/g
        let match
        while ((match = re.exec(raw)) !== null) pushArchiveFile(sessionId, match[1])
        return
      }
    }
    if (!isObject(args)) return
    for (const key of ['file_path', 'path', 'filePath', 'notebook_path', 'target', 'output_path']) {
      if (typeof args[key] === 'string') pushArchiveFile(sessionId, args[key])
    }
    for (const key of ['paths', 'files']) {
      if (Array.isArray(args[key])) for (const item of args[key]) if (typeof item === 'string') pushArchiveFile(sessionId, item)
    }
  }

  // 事件环只收 handoff 用得上的类型（tool 调用 / assistant 输出 / turn 边界 / 用户消息），
  // 其余事件不落环——避免把大 payload（工具结果）常驻内存。
  function recordArchiveEvent(sessionId, type, data) {
    const sid = String(sessionId || '')
    if (!sid) return
    const t = String(type || '')
    const m = archiveMemoOf(sid)
    if (t === 'turn/end') m.turn += 1
    const interesting = t === 'tool/call' || t === 'tool/ptc-dispatch' || t === 'assistant/message' || t === 'turn/end' || t === 'turn/start' || t === 'user/message'
    if (!interesting) return
    let list = archiveEventsMap.get(sid)
    if (!list) {
      list = []
      archiveEventsMap.set(sid, list)
    }
    let payload = null
    if (t === 'assistant/message') {
      const msg = data && data.message ? data.message : data
      payload = { text: String(textOf(msg) || '').replace(/\s+/g, ' ').slice(0, 400) }
    } else if (t === 'tool/call' || t === 'tool/ptc-dispatch') {
      const d = data || {}
      let argsText = ''
      if (typeof d.arguments === 'string') argsText = d.arguments.slice(0, 800)
      else if (d.arguments && typeof d.arguments === 'object') {
        try { argsText = JSON.stringify(d.arguments).slice(0, 800) } catch (_err) {}
      }
      payload = { name: String(d.name || ''), arguments: argsText, isError: d.isError === true }
    } else if (t === 'user/message') {
      payload = { text: String(textOf(data) || '').replace(/\s+/g, ' ').slice(0, 400) }
    }
    list.push({ type: t, at: now(), data: payload })
    if (list.length > ARCHIVE_EVENT_RING) list.splice(0, list.length - ARCHIVE_EVENT_RING)
    if (t === 'tool/call' || t === 'tool/ptc-dispatch') collectArchiveFiles(sid, payload)
    if (t === 'assistant/message' && payload && payload.text) {
      m.turnSummaries.push(payload.text)
      if (m.turnSummaries.length > 6) m.turnSummaries.shift()
    }
  }

  // —— handoff：纯规则抽取（不调模型；零延迟、零失败点）——
  function recentTurnEvents(sessionId) {
    const events = eventsOf(sessionId)
    const turns = Math.max(0, Math.trunc(Number(cfg.archiveHandoffTurns) || 0))
    if (turns <= 0 || events.length === 0) return []
    let seen = 0
    let start = 0
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].type !== 'turn/end') continue
      seen += 1
      if (seen >= turns) {
        start = i
        break
      }
    }
    return events.slice(start)
  }

  function buildHandoff(state, sessionId) {
    const items = Array.isArray(state.items) ? state.items : []
    const m = archiveMemoOf(sessionId)
    const events = recentTurnEvents(sessionId)
    const titleOf = (item) => String(item.title || '').trim() || '(未命名)'
    const goalText = text(state.goal && state.goal.objective, 600)
    const objective = goalText || String(state.taskTitle || '').trim() || (items[0] ? titleOf(items[0]) : '') || '未命名任务'
    const done = items
      .filter((item) => item.status === 'done')
      .sort((a, b) => (Number(b.closedAt) || Number(b.updatedAt) || 0) - (Number(a.closedAt) || Number(a.updatedAt) || 0))
    const doneSoFar = done.slice(0, 5).map(titleOf)
    const writeLines = []
    for (const ev of events) {
      if (ev.type !== 'tool/call' && ev.type !== 'tool/ptc-dispatch') continue
      const d = ev.data || {}
      if (!/^(shell|bash|write|edit|apply_patch|run_code|str_replace_editor|create_file)$/i.test(String(d.name || ''))) continue
      const brief = briefArgs(d.arguments)
      if (brief) writeLines.push(String(d.name) + ': ' + brief)
    }
    for (const line of writeLines.slice(-3)) if (!doneSoFar.includes(line)) doneSoFar.push(line)
    const inFlight = items
      .filter((item) => item.status === 'doing' || item.status === 'blocked')
      .slice(0, 6)
      .map((item) => ({ title: titleOf(item), current: String(item.current || ''), next: String(item.next || '') }))
    const nextItems = items.filter((item) => item.status === 'todo').slice(0, 3).map(titleOf)
    const filesTouched = m.filesTouched.slice(-12)
    const openUnits = items
      .filter((item) => item.status !== 'done')
      .map((item) => ({
        id: String(item.id || ''),
        title: titleOf(item),
        unit: String(item.unit || ''),
        overTurns: Math.max(0, (Number(m.turn) || 0) - (Math.trunc(Number(item.startedTurn) || 0))),
        targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
      }))
      .filter((unit) => unit.overTurns > unit.targetTurns)
      .map((unit) => ({ id: unit.id, title: unit.title, unit: unit.unit, overTurns: unit.overTurns }))
      .slice(0, 5)
    let lastText = ''
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].type !== 'assistant/message') continue
      const t = events[i].data && events[i].data.text
      if (t) { lastText = String(t); break }
    }
    const lastTurn = {
      turn: Number(m.turn) || 0,
      startSeq: 0,
      endSeq: 0,
      summary: lastText ? lastText.slice(0, 200) : (m.turnSummaries.length ? String(m.turnSummaries[m.turnSummaries.length - 1]).slice(0, 200) : ''),
    }
    const boardOnly = events.length === 0
    return {
      objective,
      doneSoFar,
      inFlight,
      nextItems,
      filesTouched,
      openUnits,
      lastTurn,
      generatedBy: boardOnly ? 'rules-board-only' : 'rules',
    }
  }

  function buildArchiveEntry(sessionId, state, reason, extra) {
    const items = state.items.slice().sort((a, b) => a.order - b.order)
    const handoff = buildHandoff(state, sessionId)
    // 0.12.0 R4：收段归档把段摘要与段序写进 handoff（CCI forward view 直接可读）。
    const add = isObject(extra) ? extra : {}
    if (typeof add.segmentSummary === 'string' && add.segmentSummary.trim()) {
      handoff.segmentSummary = add.segmentSummary.trim().slice(0, 800)
    }
    handoff.segment = {
      index: Math.trunc(Number((state.goal && state.goal.roundsStarted) || 0)),
      ops: Math.trunc(Number(add.ops) || 0),
      objective: String((state.goal && state.goal.objective) || '').slice(0, 300),
      at: now(),
    }
    const goal = isObject(state.goal) ? state.goal : {}
    const entry = {
      version: ARCHIVE_VERSION,
      sessionId: String(sessionId),
      seq: 0, // 由 writeArchiveVersion 分配（索引 head + 1，撞号顺延）
      revision: Math.trunc(Number(state.revision) || 0),
      at: now(),
      reason: String(reason || 'turn'),
      task: {
        title: String(handoff.objective || '未命名任务').slice(0, 120),
        goal: {
          objective: String(goal.objective || ''),
          phase: GOAL_PHASES.has(goal.phase) ? goal.phase : 'idle',
          roundsStarted: Math.trunc(Number(goal.roundsStarted) || 0),
        },
      },
      board: {
        enabled: state.enabled === true,
        summary: summarize(items),
        items: items.map((item) => ({
          id: String(item.id || ''),
          title: String(item.title || ''),
          status: String(item.status || 'todo'),
          percent: Math.trunc(Number(item.percent) || 0),
          current: String(item.current || ''),
          next: String(item.next || ''),
          order: Math.trunc(Number(item.order) || 0),
          unit: String(item.unit || ''),
          targetTurns: Math.max(1, Math.trunc(Number(item.targetTurns) || 2)),
          closedAt: Math.trunc(Number(item.closedAt) || 0),
        })),
      },
      handoff,
      truncated: false,
    }
    const maxBytes = Math.trunc(Number(cfg.archiveMaxBytes) || 0) || ARCHIVE_MAX_BYTES
    return truncateArchive(entry, maxBytes)
  }

  /** 归档一版。失败只写 state.archiveError 回显（R9：绝不阻断板、绝不抛到宿主）。 */
  function captureArchive(sessionId, reason, extra) {
    if (cfg.archiveEnabled === false) return null
    const sid = String(sessionId || '')
    if (!sid) return null
    try {
      const state = states.get(sid)
      if (!state || state.enabled !== true) return null
      const dir = archiveDirOf(sid)
      if (!dir) return null
      const entry = buildArchiveEntry(sid, state, reason, extra)
      // 0.18.0 R4：批次在归档里留可回放的撤销摘要——事后能对上「这一版是哪次整理/误删写出来的」。
      // 只追加字段（batchId/origin/前 20 条变更的 kind+itemId+title），版本握手 ARCHIVE_VERSION 不变。
      if (isObject(extra) && extra.batchId) {
        const log = Array.isArray(state.undoLog) ? state.undoLog : []
        const batch = log.find((entry) => isObject(entry) && String(entry.batchId || '') === String(extra.batchId))
        entry.undo = {
          batchId: String(extra.batchId).slice(0, 60),
          origin: String((batch && batch.origin) || 'tidy').slice(0, 12),
          changes: (batch && Array.isArray(batch.records) ? batch.records : []).slice(0, 20).map((record) => ({
            kind: String(record.kind || ''),
            itemId: String(record.itemId || ''),
            title: String(record.title || '').slice(0, 80),
          })),
        }
        if (entry.undo.origin === 'tidy') entry.tidy = { batchId: entry.undo.batchId, origin: 'tidy' }
      }
      const result = writeArchiveVersion(dir, entry)
      state.archiveSeq = result.seq
      state.archiveError = ''
      // v0.6.2：归档序号属于板状态的一部分；不落盘重启后就会和 index.headSeq 对不上。
      void persist(sid)
      archiveMemoOf(sid).lastSeq = result.seq
      archiveHeadCache.set(sid, { seq: result.seq, revision: entry.revision, at: entry.at, reason: entry.reason, handoff: entry.handoff, degraded: false })
      return result
    } catch (error) {
      try {
        const state = states.get(sid)
        if (state) state.archiveError = '归档失败：' + (error instanceof Error ? error.message : String(error))
      } catch (_err) {}
      return null
    }
  }

  /** revision 去抖（200ms，照 scheduleTodoMirror 形状）：同 revision 已归档则跳过。 */
  function scheduleArchive(sessionId) {
    if (cfg.archiveEnabled === false) return
    const sid = String(sessionId || '')
    const state = states.get(sid)
    if (!state || state.enabled !== true) return
    const prev = archiveTimers.get(sid)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      archiveTimers.delete(sid)
      try {
        const cur = states.get(sid)
        if (!cur || cur.enabled !== true) return
        const head = archiveHeadCache.get(sid)
        if (head && Number(head.revision) === Number(cur.revision)) return
        const hint = pendingArchiveHint.get(sid) || null
        pendingArchiveHint.delete(sid)
        captureArchive(sid, hint && hint.reason ? hint.reason : 'revision', hint && hint.batchId ? { batchId: hint.batchId, origin: 'tidy' } : undefined)
      } catch (_err) {}
    }, 200)
    if (typeof timer?.unref === 'function') timer.unref()
    archiveTimers.set(sid, timer)
  }

  /** 恢复链：head → head-1 → null；checksum 坏版自动降级，绝不把「读不到」当「从零」。 */
  function loadLatestArchive(sessionId) {
    const sid = String(sessionId || '')
    if (!sid) return { archive: null, degraded: false, reason: 'no-session' }
    const dir = archiveDirOf(sid)
    if (!dir) return { archive: null, degraded: false, reason: 'disabled' }
    const index = readIndex(dir)
    if (!index) return { archive: null, degraded: false, reason: 'missing' }
    const present = (seq) => {
      const entry = readArchiveVersion(dir, seq)
      return Boolean(entry && verifyChecksum(entry))
    }
    const target = pickRestoreTarget(index, present)
    if (!target) return { archive: null, degraded: true, reason: 'unreadable' }
    const archive = readArchiveVersion(dir, target)
    if (!archive) return { archive: null, degraded: true, reason: 'unreadable' }
    const headSeq = Math.trunc(Number(index.headSeq) || 0)
    return { archive, degraded: target !== headSeq, reason: target === headSeq ? 'head' : 'fallback', seq: target }
  }

  function archiveViewOf(sessionId) {
    const sid = String(sessionId || '')
    if (!sid) return null
    if (archiveHeadCache.has(sid)) return archiveHeadCache.get(sid)
    const loaded = loadLatestArchive(sid)
    if (!loaded.archive) {
      archiveHeadCache.set(sid, null)
      return null
    }
    const view = {
      seq: loaded.archive.seq,
      revision: loaded.archive.revision,
      at: loaded.archive.at,
      reason: loaded.archive.reason,
      handoff: loaded.archive.handoff,
      degraded: loaded.degraded === true,
    }
    archiveHeadCache.set(sid, view)
    return view
  }

  /** <progress_resume> 注入块（模型侧一次性；/progress-resume 命令复用同一渲染）。 */
  function renderResumeBlock(loaded, state) {
    const archive = loaded && loaded.archive
    if (!archive) return ''
    const h = isObject(archive.handoff) ? archive.handoff : {}
    const s = isObject(archive.board && archive.board.summary) ? archive.board.summary : {}
    const lines = []
    lines.push('<progress_resume seq="' + String(archive.seq) + '" revision="' + String(archive.revision) + '" reason="' + String(archive.reason || '') + '" at="' + new Date(Number(archive.at) || Date.now()).toISOString() + '">')
    if (loaded.degraded === true) lines.push('注意：以下来自上一版归档（head 版损坏或缺失），可能落后于最新板；先按当前板对账再动手。')
    lines.push('任务目标：' + String(h.objective || '(未记录)'))
    lines.push('板：' + (Number(s.percent) || 0) + '% ' + (Number(s.done) || 0) + '/' + (Number(s.total) || 0) + '（doing ' + (Number(s.doing) || 0) + '，todo ' + (Number(s.todo) || 0) + '，blocked ' + (Number(s.blocked) || 0) + '）')
    const flight = Array.isArray(h.inFlight) ? h.inFlight : []
    if (flight.length) {
      lines.push('正在做：' + flight.slice(0, 3).map((f) => String(f.title || '') + (f.current ? ' — current: ' + String(f.current) : '') + (f.next ? ' / next: ' + String(f.next) : '')).join('；'))
    }
    if (Array.isArray(h.nextItems) && h.nextItems.length) lines.push('接下来：' + h.nextItems.slice(0, 3).join('；'))
    if (Array.isArray(h.doneSoFar) && h.doneSoFar.length) lines.push('已确认/已完成：' + h.doneSoFar.slice(0, 5).join('；'))
    if (Array.isArray(h.filesTouched) && h.filesTouched.length) lines.push('涉及文件：' + h.filesTouched.slice(0, 8).join('、'))
    if (Array.isArray(h.openUnits) && h.openUnits.length) lines.push('未闭合单元：' + h.openUnits.slice(0, 5).map((u) => String(u.title || '') + '（' + (Number(u.overTurns) || 0) + ' turn 未闭合）').join('；'))
    const restored = isObject(state && state.restoredFrom) ? state.restoredFrom : null
    if (restored) lines.push('板已按本归档回灌（rev ' + String(restored.revision) + ' · ' + String(restored.items || 0) + ' 项），直接沿用，勿从 0 重建。')
    lines.push('恢复说明：以上来自会话归档（非从零重建）；需要完整原文时用 /progress-resume <seq>。')
    lines.push('</progress_resume>')
    return lines.join('\n')
  }

  /** 一次性注入：本进程每会话只注入一次（首个模型请求；无归档则静默）。 */
  function resumeContext(sessionId) {
    if (cfg.archiveInjectOnResume === false) return ''
    const sid = String(sessionId || '')
    if (!sid || resumeInjected.has(sid)) return ''
    // 0.9.2：没管理不注入——板当前未启用的会话即便留有历史归档，也不往会话里塞恢复块
    //（不先标记 resumeInjected：用户一旦重新开板，本进程首个请求仍可注入）。归档回灌本身照旧。
    if (!isEnabled(sid)) return ''
    resumeInjected.add(sid)
    try {
      return renderResumeBlock(loadLatestArchive(sid), states.get(sid))
    } catch (_err) {
      return ''
    }
  }

  /** 保留策略：扫归档根下每个会话目录（含已闲置会话），head/head-1 永不删。 */
  function pruneAllArchives() {
    const home = archiveHomeDir()
    if (!home) return
    let names = []
    try {
      names = fs.readdirSync(archiveRoot(home), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch (_err) {
      return
    }
    const keep = Math.trunc(Number(cfg.archiveKeepVersions) || 0) || ARCHIVE_KEEP_VERSIONS
    const daysValue = Number(cfg.archiveKeepDays)
    const days = Number.isFinite(daysValue) ? daysValue : ARCHIVE_KEEP_DAYS
    for (const name of names) {
      try { pruneArchives(path.join(archiveRoot(home), name), keep, days, now()) } catch (_err) {}
    }
  }

  // ==========================================================================
  // D. progressAnchor 只读锚点面（service + HTTP 双平面，同一 builder）
  //    消费契约（保护区必嵌 / userEdits 硬约束 / rev 对账 / staleMin 标注）见 README。
  // ==========================================================================

  function buildAnchor(sessionId, atMs = now()) {
    const state = states.get(sessionId)
    const t = taskMap.get(sessionId)
    const items = state ? state.items.slice().sort((a, b) => a.order - b.order) : []
    const summary = summarize(items)
    const inFlight = items
      .filter((item) => item.status === 'doing' || item.status === 'blocked')
      .map((item) => ({
        id: item.id,
        title: item.title,
        status: item.status,
        percent: item.percent,
        current: item.current || '',
        next: item.next || '',
      }))
    const pendingChanges = state ? state.userChanges.filter((c) => c.revision > state.agentSeenRevision) : []
    const userEdits = pendingChanges.slice(-20).map((c) => ({
      revision: c.revision,
      at: c.at,
      kind: c.kind,
      itemId: c.itemId,
      title: c.title,
      fields: (c.fields || [])
        .filter((f) => f.field !== 'order')
        .map((f) => ({ field: f.field, from: compactValue(f.from), to: compactValue(f.to) })),
    }))
    // 无在场任务（含 turn/end 后）时时间层给零值 + etaBasis='none'（不给伪 ETA，
    // steps 保留供"上一回合跑了多久"参考）；在场时走纯函数 computeEta
    // (smoothing=false)——同 (revision, steps, now) 必同字节。
    const onAir = Boolean(t && t.startedAt && t.active)
    let time
    if (!onAir) {
      time = {
        startedAt: 0, elapsedSec: 0, steps: t ? Number(t.steps) || 0 : 0, etaMin: 0,
        etaBasis: 'none', etaP75Min: 0, overMin: 0, staleMin: staleOf(sessionId, atMs),
        todoDone: t ? Number(t.todoDone) || 0 : 0, todoTotal: t ? Number(t.todoTotal) || 0 : 0,
      }
    } else {
      const eta = computeEta(t, state && state.enabled && items.length ? items : null, atMs, false)
      time = {
        startedAt: Number(t.startedAt) || 0,
        elapsedSec: eta.elapsedSec,
        steps: Number(t.steps) || 0,
        etaMin: eta.etaMin,
        etaBasis: eta.etaBasis,
        etaP75Min: eta.etaP75Min,
        overMin: eta.overMin,
        staleMin: staleOf(sessionId, atMs),
        todoDone: Number(t.todoDone) || 0,
        todoTotal: Number(t.todoTotal) || 0,
      }
    }
    return {
      version: ANCHOR_VERSION,
      sessionId: String(sessionId || ''),
      revision: state ? state.revision : 0,
      updatedAt: state ? Number(state.updatedAt) || 0 : 0,
      // 0.17.1：显式绑定的计划目录名（空串=未绑定）。只追加字段，ANCHOR_VERSION 保持 1。
      planSlug: String((state && state.planSlug) || ''),
      board: {
        enabled: Boolean(state && state.enabled),
        summary,
        inFlight,
        pendingUserChanges: pendingChanges.length,
        // 0.12.0 R4：段信息（只追加字段）。CCI 的 forward view 直接读 handoff/board，
        // 老 consumer 忽略未知键即可——ANCHOR_VERSION 保持 1。
        segment: {
          index: state && state.goal ? Math.trunc(Number(state.goal.roundsStarted) || 0) : 0,
          ops: Number((observers.get(String(sessionId || '')) || {}).turnCalls) || 0,
          // 0.13.0：步数（模型步）——阈值全部按步计，消费方应优先读这个；ops 保留给
          // 老 consumer（它是工具调用数，PTC 会话里比步数大好几倍，不可当阈值单位）。
          steps: Number((observers.get(String(sessionId || '')) || {}).turnSteps) || 0,
          objective: String((state && state.goal && state.goal.objective) || '').slice(0, 300),
          at: state ? Math.trunc(Number(state.updatedAt) || 0) : 0,
          // 0.13.0-rc.4 R4：CCI 在 handoff 缺失时只读 anchor——段摘要走零 I/O 通道。
          summary: (() => { const av = archiveViewOf(sessionId); return av && av.handoff && av.handoff.segmentSummary ? String(av.handoff.segmentSummary) : '' })(),
          archiveSeq: state ? Math.trunc(Number(state.archiveSeq) || 0) : 0,
        },
      },
      time,
      userEdits,
      persistent: Boolean(unit) && !storageError.includes('失败'),
      // 预留位：prime-memory 关闭槽位尾迹扇出（定性方案见 docs/，本轮恒 null）。
      slotTrail: null,
      // v0.6.0：会话归档头（只追加字段；ANCHOR_VERSION 保持 1，老 consumer 忽略即可）。
      archive: archiveViewOf(sessionId),
    }
  }

  // —— service 平面（同进程零 I/O；宿主无 provide 面时静默只留 HTTP）——
  const anchorListeners = new Map() // sessionId -> Set<listener>
  const lastAnchorRevision = new Map() // sessionId -> 已推送的 revision
  const anchorApi = {
    version: ANCHOR_VERSION,
    get(sessionId, atMs) {
      return buildAnchor(String(sessionId || ''), finiteNumber(atMs) ?? now())
    },
    list(atMs) {
      const ids = new Set([...states.keys(), ...taskMap.keys()])
      return [...ids].map((sid) => buildAnchor(sid, finiteNumber(atMs) ?? now()))
    },
    // v0.6.0：会话归档读面（CCI 等 consumer 拿 handoff 当「工作预期」）。
    archive(sessionId) {
      return archiveViewOf(String(sessionId || ''))
    },
    handoff(sessionId) {
      const view = archiveViewOf(String(sessionId || ''))
      return view ? view.handoff : null
    },
    subscribe(listener, sessionId) {
      if (typeof listener !== 'function') return () => {}
      if (sessionId === undefined) {
        const offs = [...states.keys(), ...taskMap.keys()].map((sid) => anchorApi.subscribe(listener, sid))
        return () => offs.forEach((off) => off())
      }
      const sid = String(sessionId)
      let set = anchorListeners.get(sid)
      if (!set) { set = new Set(); anchorListeners.set(sid, set) }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) anchorListeners.delete(sid)
      }
    },
  }
  function notifyAnchor(sessionId, revision) {
    const set = anchorListeners.get(sessionId)
    if (!set || set.size === 0) return
    if (lastAnchorRevision.get(sessionId) === revision) return
    lastAnchorRevision.set(sessionId, revision)
    for (const listener of [...set]) {
      try { listener({ sessionId, revision }) } catch (_err) {}
    }
  }
  if (typeof ctx.provide === 'function') {
    try {
      const off = ctx.provide('progressAnchor', anchorApi)
      if (typeof off === 'function') disposers.push(off)
    } catch (_err) {
      // 宿主 provide 面形状不符：service 平面缺席，HTTP 平面照旧（锚点主出口）。
    }
  }

  // —— sessionProjection 平面：全局多会话聚合（rev 稳定字段；时间字段走 HTTP/service）——
  function aggregateVersion() {
    let v = 0
    for (const s of states.values()) v += s.revision * 2 + (s.enabled === true ? 1 : 0)
    for (const t of taskMap.values()) v += (Number(t.steps) || 0) + (t.active ? 1 : 0)
    return v
  }

  function buildProjectionState() {
    const sessions = []
    for (const [sid, s] of states) {
      const t = taskMap.get(sid)
      const items = s.items.slice().sort((a, b) => a.order - b.order)
      sessions.push({
        sessionId: sid,
        enabled: s.enabled === true,
        revision: s.revision,
        summary: summarize(items),
        pendingUserChanges: s.userChanges.filter((c) => c.revision > s.agentSeenRevision).length,
        steps: t ? Number(t.steps) || 0 : 0,
        startedAt: t ? Number(t.startedAt) || 0 : 0,
        boardUpdatedAt: Number(s.updatedAt) || 0,
      })
    }
    sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
    return { version: ANCHOR_VERSION, agg: aggregateVersion(), sessions }
  }

  const projectionParse = (value, what) => {
    if (!isObject(value)) throw new Error(`${what}: 期望普通对象`)
    if (typeof value.version !== 'number' || typeof value.agg !== 'number' || !Array.isArray(value.sessions)) {
      throw new Error(`${what}: version/agg/sessions 形状不符`)
    }
    return value
  }

  ctx.inject(['sessionProjections'], (injected) => {
    const registry = injected && injected.sessionProjections
    if (!registry || typeof registry.register !== 'function') return
    try {
      const definition = {
        key: 'progressAnchor',
        stateSchema: { parse: (v) => projectionParse(v, 'progressAnchor.state') },
        init: () => buildProjectionState(),
        apply: (state) => (aggregateVersion() === state.agg ? state : buildProjectionState()),
        wire: {
          viewSchema: { parse: (v) => projectionParse(v, 'progressAnchor.view') },
          view: (state) => state,
        },
        schema: { parse: (v) => projectionParse(v, 'progressAnchor.view') },
        view: (state) => state,
        stateVersion: 0,
      }
      const off = registry.register(definition)
      if (typeof off === 'function') disposers.push(off)
    } catch (_err) {
      // 投影平面缺席/形状不符：消费方按 capability absence 降级，不影响板与锚点主出口。
    }
  })

  // ==========================================================================
  // E. HTTP 路由（union 主前缀 + board 旧前缀别名一版）
  // ==========================================================================

  const routeDisposers = []

  function sendJson(res, status, body) {
    const textBody = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(textBody),
    })
    res.end(textBody)
  }

  async function readJson(req) {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        const error = new Error('请求体过大')
        error.statusCode = 413
        throw error
      }
      chunks.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch (_error) {
      const error = new Error('请求体不是有效 JSON')
      error.statusCode = 400
      throw error
    }
  }

  function readSessionId(req) {
    const url = new URL(req.url || '/', 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') || ''
    return sessionId && sessionId.length <= 240 ? sessionId : ''
  }

  if (webServer) {
    // 锚点读接口（压缩插件主用；GET 纯只读，零副作用）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/anchor`,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          const sessionId = readSessionId(req)
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
            return
          }
          const url = new URL(req.url || '/', 'http://localhost')
          const atMs = finiteNumber(Number(url.searchParams.get('now'))) ?? now()
          sendJson(res, 200, { ok: true, anchor: buildAnchor(sessionId, atMs) })
        },
      }),
    )

    // v0.6.0：会话归档三路由（只读；consumer 按 capability absence 降级读）。
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: ARCHIVE_ROUTES.latest,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          const sessionId = readSessionId(req)
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
            return
          }
          try {
            const loaded = loadLatestArchive(sessionId)
            if (!loaded.archive) {
              sendJson(res, 200, { ok: false, degraded: loaded.degraded === true, reason: loaded.reason })
              return
            }
            sendJson(res, 200, { ok: true, degraded: loaded.degraded === true, archive: loaded.archive })
          } catch (error) {
            sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )

    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: ARCHIVE_ROUTES.versions,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          const sessionId = readSessionId(req)
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
            return
          }
          try {
            const dir = archiveDirOf(sessionId)
            const index = dir ? readIndex(dir) : null
            if (!index) {
              sendJson(res, 200, { ok: false, degraded: false, reason: 'missing', versions: [] })
              return
            }
            const url = new URL(req.url || '/', 'http://localhost')
            const limitRaw = Math.trunc(Number(url.searchParams.get('limit')))
            const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 20
            const versions = index.versions.slice().sort((a, b) => b.seq - a.seq).slice(0, limit)
            sendJson(res, 200, { ok: true, headSeq: index.headSeq, versions })
          } catch (error) {
            sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )

    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: ARCHIVE_ROUTES.version,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          const sessionId = readSessionId(req)
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
            return
          }
          const url = new URL(req.url || '/', 'http://localhost')
          const seqValue = Math.trunc(Number(url.searchParams.get('seq')))
          if (!Number.isFinite(seqValue) || seqValue < 1) {
            sendJson(res, 400, { ok: false, error: 'seq 必须是正整数' })
            return
          }
          try {
            const dir = archiveDirOf(sessionId)
            const archive = dir ? readArchiveVersion(dir, seqValue) : null
            if (!archive) {
              sendJson(res, 200, { ok: false, degraded: false, reason: 'missing' })
              return
            }
            sendJson(res, 200, { ok: true, degraded: !verifyChecksum(archive), archive })
          } catch (error) {
            sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )

    // 鲸程兼容状态面（悬浮条轮询）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: WIDGET_STATUS_ROUTE,
        handler: (req, res) => {
          try {
            sendJson(res, 200, {
              ok: true,
              task: buildTask(),
              tasks: listActiveTasks(),
              live,
              activeCount: activeCount(),
              config: { pollMs: cfg.pollMs, doneHoldMs: cfg.doneHoldMs },
            })
          } catch (_err) {
            sendJson(res, 200, { ok: false, task: null, live, activeCount: 0 })
          }
        },
      }),
    )

    // v0.7.0 R3：侧边栏 LLM 任务操作（只挂 union 主前缀，不进 /progress-board 别名）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops/providers`,
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            sendJson(res, 200, await opsProviders())
          } catch (error) {
            sendJson(res, 200, { ok: false, providers: [], default: { provider: '', model: '' }, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops/catalog`,
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            sendJson(res, 200, await opsCatalog())
          } catch (error) {
            // 目录读失败不能把设置卡抛成白屏：回空目录 + error，客户端退化为手输。
            sendJson(res, 200, { ok: false, providers: [], maxChain: OPS_MAX_CHAIN, chain: { routeProvider: '', routeModel: '', fallbacks: [], preferLocal: true }, routes: [], error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops`,
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
            sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
            return
          }
          try {
            const body = await readJson(req)
            sendJson(res, 200, await runOps(body))
          } catch (error) {
            const status = error && error.statusCode ? error.statusCode : 400
            sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )

    // 0.18.0 R4：撤销入口。tidy 与 ops 共用一条撤销环（state.undoLog），两条路由只是入口不同。
    // batchId 来自 /ops 回执：op:tidy 的 undoBatchId，或误删批次的 undoBatchId。
    const handleUndo = async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
        return
      }
      try {
        const body = await readJson(req)
        const result = await undoBatch(body.sessionId, body.batchId)
        sendJson(res, 200, {
          ok: true,
          undone: result.undone,
          partial: result.partial,
          batchId: result.batchId,
          ...result.snapshot,
        })
      } catch (error) {
        const status = error && error.statusCode ? error.statusCode : 400
        sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error), code: (error && error.code) || '' })
      }
    }
    for (const undoPath of ['/tidy/undo', '/ops/undo']) {
      routeDisposers.push(webServer.register({ kind: 'exact', path: `${ROUTE_BASE}${undoPath}`, handler: handleUndo }))
    }
    // 板路由：union 主前缀 + /progress-board 旧前缀别名（同 handler，保留一版）
    for (const base of [ROUTE_BASE, LEGACY_BASE]) {
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/snapshot`,
          handler: (req, res) => {
            if (req.method !== 'GET') {
              res.writeHead(405, { allow: 'GET' })
              res.end()
              return
            }
            const sessionId = readSessionId(req)
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
              return
            }
            sendJson(res, 200, publicSnapshot(ensureState(sessionId)))
          },
        }),
      )
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/action`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const result = await applyChanges({
                sessionId: body.sessionId,
                changes: body.changes,
                origin: 'user',
                expectedRevision: body.expectedRevision,
                ackUserRevision: undefined,
              })
              sendJson(res, 200, {
                ok: true,
                ...result.snapshot,
                changed: result.changed,
                // 0.18.0 R2：写板收据（侧栏/HTTP 调用方同样能自证这次写没写进东西）。
                effectState: result.effectState,
                verified: result.verified,
                notified: result.notified === true,
                noticeMerged: result.noticeMerged === true,
              })
            } catch (error) {
              const status = error && error.statusCode ? error.statusCode : 400
              sendJson(res, status, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
                ...(error && error.snapshot ? { snapshot: error.snapshot } : {}),
              })
            }
          },
        }),
      )
      // 目标控制面（浮窗暂停/继续按钮）：{sessionId, action:'pause'|'resume'|'status'}
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/goal`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const sessionId = body.sessionId
              if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
                sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
                return
              }
              const action = String(body.action || '').toLowerCase()
              if (!['pause', 'resume', 'status'].includes(action)) {
                sendJson(res, 400, { ok: false, error: 'action 必须是 pause/resume/status' })
                return
              }
              const goal = await controlGoal(sessionId, action)
              sendJson(res, 200, { ok: true, goal })
            } catch (error) {
              sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
            }
          },
        }),
      )
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/active`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const sessionId = body.sessionId
              if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
                sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
                return
              }
              if (typeof body.active !== 'boolean') {
                sendJson(res, 400, { ok: false, error: 'active 必须是布尔值' })
                return
              }
              const source = body.source === 'command' || body.source === 'user' ? body.source : 'panel'
              if (body.active) {
                setEnabled(sessionId, true)
              } else if (source !== 'panel') {
                // 面板卸载不是用户决定：收起侧栏/切换视图不得静默关掉 agent 工具。
                setEnabled(sessionId, false)
              }
              sendJson(res, 200, { ok: true, enabled: isEnabled(sessionId), source })
            } catch (error) {
              const status = error && error.statusCode ? error.statusCode : 400
              sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
            }
          },
        }),
      )
    }
  }

  ctx.effect(() => () => {
    for (const dispose of routeDisposers.splice(0)) dispose()
    if (unit) unit.close().catch(() => {})
  }, 'progress-union: http routes and storage')

  // ==========================================================================
  // F. 工具 / 命令 / 注入绑定（board 照板，命名空间改 union）
  // ==========================================================================

  ctx.effect(
    () =>
      tools.register({
        name: 'progress_update',
        description:
          '维护用户可见进度板。每个用户回合开始时若板为空，先调用本工具建立任务，再执行其他操作。只在子目标完成、状态/百分比实质变化、用户新任务或用户改动时增量更新；只发变化项，不重发整份计划。用户改动处理后传 ackUserRevision；仅确认传 changes=[]。身份约定：更新优先传 id，其次传 key，最后才用 title；**标题是显示字段**，可以改写/截断，改名不会改变身份（key 不变）。title 命中多义会报 AMBIGUOUS_TITLE（附候选 id/key），请改用 id/key；找不到项报 ID_NOT_FOUND 并附近似候选。删除传 remove:true（或 kind:"remove"）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            changes: {
              type: 'array',
              maxItems: MAX_CHANGES,
              description: '增量补丁；新增给 title（id 可省，也可自带以固定后续引用），更新传 id 或精确 title。',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  // 0.18.0 R1：身份字段。更新优先 id，其次 key，最后才用 title；
                  // 新增可自带 key 以固定身份（省略时按 plan 任务号/标题任务号/标题指纹派生）。
                  key: { type: 'string', description: '任务身份（如 tag:b9 / plan:task_1 / t:1a2b3c4d）；标题可改，key 不变。' },
                  kind: { type: 'string', enum: ['add', 'edit', 'remove'], description: '改动类型；remove 与 remove:true 等价。' },
                  title: { type: 'string', description: '显示标题；可改写、可截断，改名不改变身份（key 不变）。' },
                  status: { type: 'string', enum: ['todo', 'doing', 'done', 'blocked'] },
                  percent: { type: 'number', minimum: 0, maximum: 100 },
                  current: { type: 'string' },
                  next: { type: 'string' },
                  approach: { type: 'string' },
                  note: { type: 'string' },
                  remove: { type: 'boolean' },
                },
              },
            },
            ackUserRevision: { type: 'integer', minimum: 0 },
            // 0.18.0 R1：乐观并发。与板上 revision 不符时返回 REVISION_CONFLICT（不写板）。
            expectedRevision: { type: 'integer', minimum: 0 },
          },
          required: ['changes'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              ok: { type: 'boolean' },
              revision: { type: 'number' },
              summary: { type: 'object', additionalProperties: true },
              changed: { type: 'array', items: { type: 'object', additionalProperties: true } },
              warnings: { type: 'array', items: { type: 'string' } },
              // 0.18.0 R2：写板收据（applied|noop + {added,edited,removed,boardDigest}）。
              effectState: { type: 'string' },
              verified: { type: 'object', additionalProperties: true },
              // 0.18.0 R4：落伍项（id/key/status/ageMin/evidence），最多 5 条。
              stale: { type: 'array', items: { type: 'object', additionalProperties: true } },
              // 0.12.0：完成度自检与 goal 回退回声（均可缺省）。
              completion: { type: 'object', additionalProperties: true },
              goalReopened: { type: 'boolean' },
            },
          },
          render(_args, value) {
            return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
          },
        },
        async execute(args, exec) {
          // 0.18.0 R2：失败一律走返回值（error.code/details + 板摘要），不抛给宿主。
          try {
          const agent = exec.agent
          if (!agent) throw boardFail('NO_AGENT_SESSION', 'progress_update 只能在 Agent 会话中调用')
          if (!isObject(args)) throw boardFail('BAD_ARGUMENTS', '参数必须是对象', { kind: typeof args })
          if (!Array.isArray(args.changes)) throw boardFail('INVALID_CHANGES', 'changes 必须是数组', { kind: typeof args.changes })
          const result = await applyChanges({
            sessionId: agent.session.id,
            changes: args.changes,
            origin: 'agent',
            expectedRevision: args.expectedRevision,
            ackUserRevision: args.ackUserRevision,
          })
          // 拉通道：把"观察"塞进模型本来就必调的那一次调用——inFlight 明细 + 时间面
          const anchor = buildAnchor(agent.session.id, now())
          // 0.12.0 R2/R5：每次写板都能自检完成度与板↔tasks 漂移（字段可缺省，旧客户端不受影响）。
          const sid = String(agent.session.id)
          const snap = result.snapshot
          const boardDone = snap.items.filter((item) => item.status === 'done').length
          const planData = scanPlan(sid)
          const drift = planData ? buildPlanDrift(states.get(sid), planData) : null
          const hint = planHintOf(sid)
          return {
            ok: true,
            revision: result.snapshot.revision,
            userRevision: result.snapshot.userRevision,
            agentSeenRevision: result.snapshot.agentSeenRevision,
            summary: result.snapshot.summary,
            changed: result.changed,
            // 0.18.0 R2：写板收据——零改动会被点出来，模型不用靠快照 diff 猜。
            effectState: result.effectState,
            verified: result.verified,
            // 0.18.0 R4（Phase 6）：落伍项回声（<=5）——id + 可直接执行的 payload，模型不用自己算时间。
            stale: staleItems({ items: snap.items }, now()).slice(0, 5),
            // PTC 通道绕过 schema，坏词表/坏字段在这里回声，模型下一轮能自己修。
            warnings: result.warnings,
            // P0：必须恒为布尔。`x === true || undefined` 在 false 分支产出
            // `goalReopened: undefined`，键仍被 Reflect.ownKeys 收集，宿主
            // snapshotToolValue→walkJsonValue 整树判死（value is not lossless JSON），
            // 模型会因工具持续报错而不敢再调用。
            goalReopened: result.goalReopened === true,
            completion: {
              boardDone,
              boardTotal: snap.items.length,
              pending: snap.items.length - boardDone,
              goalPhase: snap.goal ? snap.goal.phase : 'idle',
              plan: planData
                ? {
                  hit: true,
                  slug: planData.slug,
                  source: planData.source,
                  bound: Boolean((states.get(sid) || {}).planSlug),
                  missing: drift.missing.length,
                  extra: drift.extra.length,
                  doneMismatch: drift.doneMismatch.length,
                }
                : (hint && hint.kind === 'ambiguous'
                  ? { hit: false, ambiguous: true, candidates: hint.candidates.slice(0, 5).map((x) => x.slug) }
                  : null),
            },
            inFlight: anchor.board.inFlight.slice(0, 6),
            time: {
              steps: anchor.time.steps,
              elapsedSec: anchor.time.elapsedSec,
              etaMin: anchor.time.etaMin,
              etaBasis: anchor.time.etaBasis,
              staleMin: anchor.time.staleMin,
            },
          }
          } catch (error) {
            return boardFailureOf(error)
          }
        },
      }, { when: ({ agent }) => isEnabled(sessionOfAgent(agent)) }),
    'progress-union: agent tool',
  )

  if (commands) {
    ctx.effect(
      () =>
        commands.register({
          name: 'progress',
          description: '启用/关闭进度板工具；`plan <slug>` 绑定 plan 文档，`plan off` 解绑；`diag [n]` 看最近 n 条失败诊断',
          input: { hint: '[on|off|plan <slug>|plan off|diag [n]]' },
          handler: ({ agent, rawInput }) => {
            const sessionId = sessionOfAgent(agent)
            const raw = String(rawInput || '').trim()
            const mode = raw.toLowerCase()
            // /progress diag [n] —— 辅助/ops LLM 失败诊断记录（0.12.1）
            if (mode === 'diag' || mode.startsWith('diag ')) {
              const want = Math.trunc(Number(raw.slice(4).trim())) || 5
              const limit = Math.max(1, Math.min(20, want))
              const recent = readDiagRecent(limit)
              if (!recent.dir) {
                return { kind: 'error', text: '诊断日志未启用（设置里 diagLog=off，或测试进程不落盘）。' }
              }
              if (recent.entries.length === 0) {
                return { kind: 'success', text: `诊断目录：${recent.dir}\n暂无失败记录。` }
              }
              const lines = recent.entries.map((e) => {
                const route = e.route ? `${e.route.provider}/${e.route.model}` : (Array.isArray(e.chain) ? e.chain.map((r) => `${r.provider}/${r.model}`).join(' → ') : '')
                const err = e.error ? `${e.error.name}: ${e.error.message}` : (Array.isArray(e.failures) ? e.failures[0] : '')
                return `${String(e.at || '').slice(11, 19)} ${String(e.phase || '') || 'ops-chain'} ${route} ${e.elapsedMs || 0}ms${e.aborted ? ' [aborted]' : ''} · ${String(err || '').slice(0, 160)}`
              })
              return { kind: 'success', text: `诊断目录：${recent.dir}\n${lines.join('\n')}` }
            }
            // /progress plan <slug> | /progress plan off —— plan 文档显式绑定
            if (mode === 'plan' || mode.startsWith('plan ')) {
              const state = ensureState(sessionId)
              const arg = raw.slice(4).trim()
              if (!arg || arg.toLowerCase() === 'off') {
                state.planSlug = ''
                void persist(sessionId)
                planCache.delete(sessionId)
                return { kind: 'success', text: 'plan 文档已解绑；恢复按板标题与用户原话自动选计划目录（歧义时不喂，可用 /progress plan <slug> 显式绑定）。' }
              }
              const cwd = sessionCwd(agent && agent.session)
              if (!cwd) {
                return { kind: 'error', text: '拿不到本会话 cwd，无法校验 plan 目录（宿主版本可能未暴露 session.cwd）。' }
              }
              const list = planDirCandidates(cwd).map((x) => x.slug)
              if (!list.includes(arg)) {
                return {
                  kind: 'error',
                  text: `找不到计划 "${arg}"（需含 tasks.md 或 checklist.md）。可用：${list.slice(0, 5).join('、') || '(无)'}`,
                }
              }
              state.planSlug = arg
              void persist(sessionId)
              planCache.delete(sessionId)
              // 0.19.0 R3：显式绑定是主触发点。只在真的写入了标题时才追加后缀文案，
              // 否则用户会以为已经改名（R4/R5 短路时其实一个字都没动）。
              const renamed = maybeAdoptPlanTitle(sessionId, arg, 'command')
              return {
                kind: 'success',
                text: `plan 文档已绑定到 "${arg}"；观察块与助手输入将读取它的 tasks/checklist/spec。${renamed ? '（会话标题已按计划命名）' : ''}`,
              }
            }
            if (mode === 'off') {
              setEnabled(sessionId, false)
              return { kind: 'success', text: '进度板已关闭；Agent 不再加载进度工具，文件上报协议恢复，手动编辑仍会保存。' }
            }
            setEnabled(sessionId, true)
            return {
              kind: 'success',
              text: '进度板已启用；之后在主界面发消息时 Agent 会自动更新，收起侧栏也不会关闭。输入 /progress off 可关闭；/progress plan <slug> 可绑定计划目录。',
            }
          },
        }),
      'progress-union: /progress command',
    )
  }

  if (commands) {
    ctx.effect(
      () =>
        commands.register({
          name: 'progress-resume',
          description: '打印本会话最新（或指定 seq）归档的 handoff，纯文本不写板',
          input: { hint: '[seq]' },
          handler: ({ agent, rawInput }) => {
            try {
              const sid = sessionOfAgent(agent)
              const dir = archiveDirOf(sid)
              const raw = String(rawInput || '').trim()
              if (/^\d+$/.test(raw)) {
                const seq = Math.trunc(Number(raw))
                const archive = dir ? readArchiveVersion(dir, seq) : null
                if (!archive) return { kind: 'error', text: '找不到 seq=' + String(seq) + ' 的归档' }
                return { kind: 'success', text: renderResumeBlock({ archive, degraded: !verifyChecksum(archive) }, states.get(sid)) }
              }
              const loaded = loadLatestArchive(sid)
              if (!loaded.archive) {
                return {
                  kind: 'error',
                  text: loaded.degraded
                    ? '归档不可读（head 与 head-1 都坏了），不敢当作从零开始；用 /progress 开板后跑一回合重建。'
                    : '本会话还没有归档（板启用后跑一回合即生成）。',
                }
              }
              return { kind: 'success', text: renderResumeBlock(loaded, states.get(sid)) }
            } catch (err) {
              return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
            }
          },
        }),
      'progress-union: /progress-resume command',
    )
  }

  // —— 模型侧 progress_goal_report 工具（报告轮次状态；助手草案不自动调这里）——
  ctx.effect(
    () =>
      tools.register({
        name: 'progress_goal_report',
        description:
          '在 /progress-goal 续轮里报告本轮状态。complete 需 evidence 且进度板已全部完成；blocked 需 blocker（连续 3 轮同因才落 blocked）；continue 表示仍在推进。wrapUp=true 时先收段：落一版 segment 归档（segmentSummary 写 3 行段摘要），wrapUpCompact=on/auto 时再触发一次宿主上下文整理。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', enum: ['continue', 'complete', 'blocked'] },
            summary: { type: 'string' },
            evidence: { type: 'array', items: { type: 'string' } },
            nextSteps: { type: 'array', items: { type: 'string' } },
            blocker: { type: 'string' },
            // 0.12.0 R4：收段。
            wrapUp: { type: 'boolean' },
            segmentSummary: { type: 'string' },
          },
          required: ['status'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              ok: { type: 'boolean' },
              goal: { type: 'object', additionalProperties: true },
              wrappedUp: { type: 'boolean' },
              archiveSeq: { type: 'number' },
              compaction: { type: 'string' },
            },
          },
          render(_args, value) {
            return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
          },
        },
        async execute(args, exec) {
          const agent = exec.agent
          if (!agent) throw new Error('progress_goal_report 只能在 Agent 会话中调用')
          if (!isObject(args)) throw new Error('参数必须是对象')
          const sessionId = String(agent.session?.id ?? agent.id)
          const view = await applyGoalReport(sessionId, args)
          if (args.wrapUp !== true) return { ok: true, goal: view }
          const wrapped = await performWrapUp(sessionId, agent, args.segmentSummary || args.summary || '')
          return { ok: true, goal: view, wrappedUp: true, archiveSeq: wrapped.archiveSeq, compaction: wrapped.compaction, segmentSummary: wrapped.segmentSummary }
        },
      }, { when: ({ agent }) => isEnabled(sessionOfAgent(agent)) }),
    'progress-union: progress_goal_report tool',
  )

  if (commands) {
    ctx.effect(
      () =>
        commands.register({
          name: 'progress-goal',
          description: '设置一个长程目标，自动续轮推进（预算/检查/重试），替代 /goal',
          input: { hint: '[<objective>|status|budget <n>|edit <objective>|pause|resume|clear]' },
          handler: async ({ agent, rawInput }) => {
            const sessionId = sessionOfAgent(agent)
            const raw = String(rawInput || '').trim()
            const lower = raw.toLowerCase()
            try {
              if (lower === 'status' || raw === '') {
                const view = goalView(sessionId)
                return { kind: 'success', text: view.phase === 'idle' ? '没有目标。用法：/progress-goal <objective>' : renderGoalViewText(view) }
              }
              if (lower === 'clear') {
                const current = goalView(sessionId)
                if (current.phase === 'idle') return { kind: 'success', text: '没有目标可清除。' }
                await clearGoal(sessionId)
                return { kind: 'success', text: '目标已清除。' }
              }
              if (lower === 'pause') {
                const view = await pauseGoal(sessionId, 'command')
                return { kind: 'success', text: `目标已暂停\n${renderGoalViewText(view)}` }
              }
              if (lower === 'resume') {
                const view = await resumeGoal(sessionId)
                return { kind: 'success', text: `目标已恢复\n${renderGoalViewText(view)}` }
              }
              if (/^budget(?=\s)/i.test(raw)) {
                const value = raw.slice(6).trim()
                const view = await setGoalBudget(sessionId, Number(value))
                return { kind: 'success', text: `预算已更新\n${renderGoalViewText(view)}` }
              }
              if (/^edit(?=\s)/i.test(raw)) {
                const view = await editGoal(sessionId, raw.slice(4).trim())
                return { kind: 'success', text: `目标已更新\n${renderGoalViewText(view)}` }
              }
              // 其余一律当作新目标 objective
              const view = await createGoal(sessionId, raw)
              return { kind: 'success', text: `目标已创建\n${renderGoalViewText(view)}` }
            } catch (err) {
              return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
            }
          },
        }),
      'progress-union: /progress-goal command',
    )
  }

  const agentDisposers = new Map()
  function bindAgentContext(agent) {
    const sessionId = sessionOfAgent(agent)
    if (agentDisposers.has(sessionId)) return
    const dispose = agent.ctx.effect(
      () => {
        const offPolicy = agent.ctx.systemPrompt.section({
          name: 'progress-union-policy',
          order: 520,
          text: () => (isEnabled(sessionId) ? PROGRESS_POLICY : ''),
        })
        const offContext = agent.ctx.systemPrompt.context({
          name: 'progress-union-user-edits',
          order: 60,
          text: () => pendingContext(sessionId),
        })
        const offKickoff = agent.ctx.systemPrompt.context({
          name: 'progress-union-kickoff',
          order: 61,
          text: () => kickoffContext(sessionId),
        })
        // v0.6.0：重启恢复块——每进程每会话只注入一次（首个模型请求）。
        const offResume = agent.ctx.systemPrompt.context({
          name: 'progress-union-resume',
          order: 59,
          text: () => resumeContext(sessionId),
        })
        // 观察块：清单 + 官方 todo + 滞后催办（full）；lean 下只留清单 + 官方 todo
        const offObserver = agent.ctx.systemPrompt.context({
          name: 'progress-union-observer',
          order: 62,
          text: () => observerContext(sessionId),
        })
        // 0.11.0 lean：滞后催办独立小块，档位翻转时只重发这一行，不动清单大块。
        const offNudge = agent.ctx.systemPrompt.context({
          name: 'progress-union-nudge',
          order: 63,
          text: () => observerNudgeContext(sessionId),
        })
        //  goal 轮检查点——长回合出现完成信号时提示先收段总结。
        const offGoalCheckpoint = agent.ctx.systemPrompt.context({
          name: 'progress-union-goal-checkpoint',
          order: 64,
          text: () => goalCheckpointContext(sessionId),
        })
        return () => {
          offPolicy()
          offContext()
          offKickoff()
          offResume()
          offObserver()
          offNudge()
          offGoalCheckpoint()
        }
      },
      'progress-union: prompt policy, user edits and empty-board kickoff',
    )
    agentDisposers.set(sessionId, dispose)
  }

  ctx.effect(() => {
    // 存量 agent 不回放 agent/created：显式绑定，让中途启用的插件也能收到用户改动 diff。
    for (const agent of agents?.list?.() ?? []) bindAgentContext(agent)
    const offCreated = ctx.on('agent/created', ({ agent }) => bindAgentContext(agent))
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      agentOfSession.delete(sessionOfAgent(agent))
      const dispose = agentDisposers.get(sessionOfAgent(agent))
      if (dispose) {
        dispose()
        agentDisposers.delete(sessionOfAgent(agent))
      }
    })
    return () => {
      offCreated()
      offDisposed()
      for (const dispose of agentDisposers.values()) dispose()
      agentDisposers.clear()
    }
  }, 'progress-union: agent contexts')

  ctx.effect(() => () => {
    // v0.6.0：插件卸载兜底——所有启板会话同步写一版 reason:'dispose'（不依赖异步 flush）。
    try {
      for (const [sid, state] of states) {
        if (!state || state.enabled !== true) continue
        const head = archiveHeadCache.get(sid)
        if (head && Number(head.revision) === Number(state.revision)) continue
        captureArchive(sid, 'dispose')
      }
    } catch (_err) {}
    for (const timer of archiveTimers.values()) clearTimeout(timer)
    archiveTimers.clear()
    clearInterval(sweepTimer)
    if (goalWatchdogTimer) clearTimeout(goalWatchdogTimer)
    goalStallStreak.clear()
    for (const timer of goalRetryTimers.values()) clearTimeout(timer)
    goalRetryTimers.clear()
    for (const timer of goalKickTimers.values()) clearTimeout(timer)
    goalKickTimers.clear()
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch (_err) {}
    }
  }, 'progress-union: timers and listeners')

  // 注意：apply 不要 return 任何内省面。cordis 会把 apply 的 resolved value 当 effect
  // 收集，非函数非空即抛 TypeError("Invalid effect")，整条 entry 不激活（宿主只打一行
  // "warning: 1 entry did not activate"，插件页显示异常）。对外面由 progressAnchor
  // service 与 /progress-union/* 路由承担。
}
