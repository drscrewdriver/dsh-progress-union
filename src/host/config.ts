/**
 * 配置解包与默认值（0.26.0 Phase 14 从 src/index.ts 的模块级 DEFAULT_CONFIG 与
 * apply() 开头抽出）。
 *
 * DEFAULT_CONFIG 是纯数据（与 cordis.patch.yml 的默认值一一对应，测试按深等断言）；
 * buildConfig() 负责把 composition config + 设置页 volatile live ref 解成运行期 cfg：
 * 每个 volatile 叶子单独 defineProperty getter（设置页改完下一次读取即生效），
 * 嵌套节（plan / observer / assistant / todo / download / toolGloss / ops.tidy）
 * 逐叶子合并。解包顺序与合并语义逐字保留。
 */

import { isObject } from './util.js'
import { STALE_MS, IDLE_END_MS, FILE_STALE_MS } from './runtime-pure.js'
import { OPS_BOARD_MAX_CHARS } from './ops-llm.js'


export const DEFAULT_CONFIG = {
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
  // Total goal round budget default and cap (1..100, hot-reloaded). One goal at a time;
  // switching goals recalculates from this value. Lowering clamps the current goal;
  // raising affects new goals and later /progress-goal budget <n> only.
  goalMaxRounds: 25,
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
function unwrapLive(value: any) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const snap = value.get()
    return snap === undefined ? undefined : snap
  }
  return value === undefined || value === null ? undefined : value
}

function readVolatile(value: any, fallback: any) {
  const v = unwrapLive(value)
  return v === undefined ? fallback : v
}

/** buildConfig 的对外面。 */
export interface RuntimeConfig {
  cfg: Record<string, any>
  now: () => number
  liveAssistant: () => Record<string, any>
  opsTidyNow: () => { auto: boolean; everyMs: number }
}

export function buildConfig(config: Record<string, any> | undefined, settings: any): RuntimeConfig {
  // settings 命名空间（面板可编辑的辅助 LLM 配置），composition config 作默认值。
    const ASSISTANT_NS = 'progress-union'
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
    const out: any = { ...base }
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
      get: () => readVolatile(raw, (DEFAULT_CONFIG as any)[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const assistantRaw = config && typeof config === 'object' ? config.assistant : undefined
  function assistantNow() {
    const base = DEFAULT_CONFIG.assistant
    const raw = unwrapLive(assistantRaw)
    if (!isObject(raw)) return { ...base }
    const out: any = { ...base }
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
    const out: any = { ...base }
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
    const out: any = { ...base }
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
      get: () => readVolatile(raw, (DEFAULT_CONFIG as any)[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const now = () => Date.now()

  // v0.7.0：download.* / toolGloss.* 逐叶子解包，notifyMajorChanges 标量解包。
  function flatSection(rawKey: any, base: any) {
    const raw = config && typeof config === 'object' ? config[rawKey] : undefined
    return function read() {
      const inner = unwrapLive(raw)
      if (!isObject(inner)) return { ...base }
      const out: any = { ...base }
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
  // 0.13.0：停滞阈值逐叶子解包（设置页改完立即生效）；goalMaxRounds 同样热生效。
  for (const key of ['staleMs', 'idleEndMs', 'fileStaleMs', 'goalMaxRounds']) {
    const raw = config && typeof config === 'object' ? config[key] : undefined
    Object.defineProperty(cfg, key, {
      get: () => readVolatile(raw, (DEFAULT_CONFIG as any)[key]),
      configurable: true,
      enumerable: true,
    })
  }
  const majorRaw = config && typeof config === 'object' ? config.notifyMajorChanges : undefined
  Object.defineProperty(cfg, 'notifyMajorChanges', {
    get: () => readVolatile(majorRaw, DEFAULT_CONFIG.notifyMajorChanges),
    configurable: true, enumerable: true,
  })

  // settings 命名空间（面板可编辑的辅助 LLM 配置），composition config 作默认值。
  function readAssistantSection() {
    if (!settings) return undefined
    try {
      let descriptor
      if (typeof settings.describe === 'function') {
        const raw = settings.describe()
        const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.namespaces) ? raw.namespaces : undefined)
        descriptor = list && list.find((row: any) => row && row.ns === ASSISTANT_NS)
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

    return { cfg, now, liveAssistant, opsTidyNow }
}
