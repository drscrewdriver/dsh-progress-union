# dsh-progress-union

进度结合原型：**board 槽位真相源 × 鲸程时间/ETA 引擎**，并向压缩类插件暴露只读的 **progressAnchor 三层锚点**。

基于（fork，均 MIT）：

- [l3j3y3/dsh-progress-board](https://github.com/l3j3y3/dsh-progress-board) —— 用户可编辑实时进度板（槽位、revision/diff/ack、staleness nudge）
- [uuhihj/task-progress-bar](https://github.com/uuhihj/task-progress-bar)（鲸程 dsh-progress-widget）—— 事件时间引擎（steps/elapsed/ETA 学习链）

## 安装

```bash
npm i dsh-progress-union          # 走 npm 版本号
# 或本地开发：pnpm --dir <profile> add file:<repo>/dsh-progress-union-<ver>.tgz
```

装好后在 profile 的 `dsh.profile.bundles` 里挂上 `dsh-progress-union`，重启宿主加载；**配置面有两个入口**：设置页左侧的独立分节「进度板」（与记忆 / 模型 / 插件并列），以及插件详情页（bundle 设置页）里的同名配置卡。两处是同一张卡，经宿主 `configForms` 句柄读写；文本/数字改完点「保存」，开关与分段即时落盘，均无需重启。也可在 profile 的 `cordis.patch.yml` 里写 `config:` 作部署面默认值。

## 它解决什么

长程任务被上下文压缩时最容易丢的是"我干到哪了"。本插件把这件事拆成两个正交数据面并统一出口：

- **语义面（board）**：任务槽位 `title/status/percent/current/next`，宿主 KV 持久化，用户面板可改，模型走 `progress_update` 增量补丁——板本体不在上下文里，天然免剪。
- **时间面（widget）**：turn/step 事件计数、已用时长、按"板完成度 > 官方 todo 完成度 > 本机学习分位 > 内置先验"四档推算的剩余时间。

## 给压缩插件的锚点契约（只读）

同一 builder、双平面出口：

- 同进程 service：`ctx.get('progressAnchor').get(sessionId, now?)` / `.list(now?)`
- HTTP：`GET /progress-union/anchor?sessionId=<id>[&now=<ms>]`（`now` 仅供复现/测试）
- UI 投影：`sessionProjections` key `progressAnchor`（多会话聚合，仅 revision 稳定字段；时间字段走上面两个平面）

Schema（version=1，字段名冻结）：

```json
{
  "version": 1, "sessionId": "", "revision": 0, "updatedAt": 0,
  "planSlug": "",
  "board": {
    "enabled": true,
    "summary": { "total": 0, "done": 0, "doing": 0, "todo": 0, "blocked": 0, "percent": 0 },
    "inFlight": [ { "id": "", "title": "", "status": "doing", "percent": 0, "current": "", "next": "" } ],
    "pendingUserChanges": 0
  },
  "time": {
    "startedAt": 0, "elapsedSec": 0, "steps": 0, "etaMin": 0,
    "etaBasis": "board|todo|local|prior|none", "etaP75Min": 0, "overMin": 0,
    "staleMin": 0, "todoDone": 0, "todoTotal": 0
  },
  "userEdits": [ { "revision": 0, "at": 0, "kind": "add|edit|remove", "itemId": "", "title": "", "fields": [] } ],
  "persistent": true,
  "slotTrail": null
}
```

`planSlug`（0.17.1 起）是本会话显式绑定的计划目录名；未绑定时是空串，**不是 `null`**。
它只追加在 `updatedAt` 之后，`version` 仍为 `1`，老 consumer 忽略即可 —— 想看"这个会话在跑哪份计划"的消费方（如 dsh-union-taskboard 的执行区实时道）直接读它。

压缩时的四条消费规则：

1. **保护区必嵌**：`board`（summary + inFlight）+ `time` 拼成 ~150–200 token 锚点写入压缩摘要；锚点由宿主状态现读重建，历史消息里的旧投影不累积、可整体剪除。
2. **userEdits 是硬约束**：`pendingUserChanges > 0` 时，这些 diff 必须先折叠进摘要或确认已被 ack，**不得随正文剪除**（用户改动优先于模型计划）。已 ack 的旧 diff 完全可剪。
3. **revision 对账可剪**：历史段中 `progress_update` 工具返回的 `revision < anchor.revision` ⇒ 该段状态已兑现于锚点，可安全剪；这为"净收益门槛"类算法提供了确定的被切量与恒定的重建成本。
4. **staleMin / overMin 必须如实转述**：`staleMin > 0` → 摘要注明"真实进度已中断 N 分钟"；`overMin > 0` → "已超预估"。压缩后模型不应把陈旧进行中状态误读为新节奏。

同态保证：同 `(revision, steps, now)` 锚点逐字节相等（无时间戳漂移、无随机），可直接当指纹用。

### 给其他插件用

上面的契约是"是什么"，**怎么在自己的插件里读/订阅/降级/握手**见 [docs/consumer-guide.md](docs/consumer-guide.md)（三种读法、版本握手、订阅退订、四条消费规则、curl 示例、`isAnchor`/`anchorLine` 用法）。零依赖的 `./anchor` 子路径自 0.4.0 起可用：

```js
import { ANCHOR_VERSION, ANCHOR_ROUTES, isAnchor, anchorLine } from 'dsh-progress-union/anchor'
// ANCHOR_VERSION 握手 · ANCHOR_ROUTES 三条只读路由 · isAnchor 形状校验 · anchorLine 单行摘要（形如 45% 3/7 · ETA 6m · stale 12m）
```

自 **v0.3.0** 起，板变更会镜像到宿主官方 todo（设置页三段开关 `off` / `mirror` / `reconcile`，默认 `reconcile` 会覆盖模型写的清单，属行为变更，可在设置页关掉或切到 `off`）；详见 [CHANGELOG](CHANGELOG.md#030-2026-11-26)。

## 会话归档（v0.6.0）

重启后「从零理解任务」不是落盘缺失，而是**没有版本链、没有可读摘要、没有注入**。归档把「板 + 目标 + 任务理解摘要（handoff）」按版本写盘，会话重新挂载后的首个模型请求注入一次 `<progress_resume>`，之后交给 `/progress-resume` 兜底。

### 持久化三处，别读错

| 位置 | 内容 | 谁写 | 用途 |
| --- | --- | --- | --- |
| `$DSH_HOME/dsh-progress/board.json` | 板当前态（整板快照，tmp+rename 原子写） | 本插件 `persist()` | 真相源；首次启动从旧 KV 目录迁入并留 `.migrated-from-kv` 标记 |
| `$DSH_HOME/dsh-progress-archive/<sha256(sid) 前16>/vNNNNNN.json` | 归档版本链 + `index.json` + 同名 `.md` | 本插件（turn / revision 去抖 / dispose） | 重启找回任务理解；外部脚本/CCI 可直读 |
| `$DSH_HOME/dsh-progress/<sid>.json` | 旧文件上报协议（鲸程兼容层） | 模型/旧插件 | 仅板关闭时生效，与归档无关 |

### 什么时候落版

- `turn/end`：延后一个 `queueMicrotask` 写一版 `reason:'turn'`（避开宿主 `commit()` 的 `appending` 窗口）。
- `progress_update` 改板：200ms 去抖合并成一版 `reason:'revision'`，同 revision 已归档则跳过。
- `session/disposed` 与插件卸载：同步写一版 `reason:'dispose'`，覆盖 DSH 正常退出。
- 每 24h（复用既有 sweep 定时器）：按「每会话 10 版 / 7 天 / head 与 head-1 永不删」清理——超 7 天只留最新两版，目录上限约 `10 × 32KB/会话`。

### 恢复与注入

- 恢复链：`head → head-1 → null`。head 的 checksum 不匹配自动回退 head-1 并标 `degraded`；两者都坏时如实返回 null，**绝不把「读不到」当成「从零开始」**。
- 注入一次：每个插件实例、每个会话只在重新挂载后的首个模型请求注入 `<progress_resume seq revision reason at>`（objective / 正在做 / 接下来 / 已完成 / 涉及文件 / 未闭合单元 / 恢复说明）；0.9.2 起仅对板启用的会话注入（没管理不注入）。
- 命令兜底：`/progress-resume [seq]` 打印最新或指定版本的 handoff（纯文本，不写板）。

### handoff 规则（不调模型）

`objective / doneSoFar / inFlight / nextItems / filesTouched / openUnits / lastTurn` 全部从板 + 最近 `archiveHandoffTurns` 个 turn 的工具调用/尾段输出里规则抽取，零延迟、零失败点；宿主事件面缺失时退化成 `generatedBy:'rules-board-only'`（仅板）。单版超 `archiveMaxBytes`（默认 32KB）先砍 `doneSoFar` 尾部、再砍 `filesTouched`，标 `truncated:true`。

### 对外读面

同一份 `archive.js` 契约（`ARCHIVE_VERSION=1`、`ARCHIVE_ROUTES`、`isArchive`、`archiveLine`、`archiveDir`、`archiveVersionPath`、`pickRestoreTarget`、`computeChecksum/verifyChecksum`）供 consumer `import 'dsh-progress-union/archive'`：

```bash
curl "http://127.0.0.1:<web-port>/progress-union/archive/latest?sessionId=<sid>"
curl "http://127.0.0.1:<web-port>/progress-union/archive/versions?sessionId=<sid>&limit=5"
curl "http://127.0.0.1:<web-port>/progress-union/archive/version?sessionId=<sid>&seq=7"
```

`progressAnchor` 锚点只**追加** `archive: { seq, revision, at, reason, handoff, degraded }`；`ANCHOR_VERSION` 仍为 1，老 consumer 可选链读取即可。失败只写 `archiveError`（快照 `archive.error` 回显），绝不阻断板写入。

### 配置（设置页「进度板」分节，全部有默认值、老 profile 零迁移）

| key | 默认 | 说明 |
| --- | --- | --- |
| `archiveEnabled` | `true` | 总开关 |
| `archiveKeepVersions` | `10` | 每会话保留版本数（含 head 与 head-1，最小 2） |
| `archiveKeepDays` | `7` | 版本保留天数；超期只留最新两版 |
| `archiveHandoffTurns` | `3` | handoff 回看 turn 数 |
| `archiveInjectOnResume` | `true` | 重启后自动注入一次 |
| `archiveMaxBytes` | `32768` | 单版上限 |
| `goalMaxRounds` | `25` | 总目标轮次预算上限（整数 1–100，设置页可热调，设置卡最后一行）；同一会话只有一个目标，新目标默认取此值，也是 `/progress-goal budget <n>` 的上限；`/progress-goal edit` 换成新目标 = 目标切换，按此值重算预算并清零轮数。调低立即压低已有目标；调高只影响新目标，当前目标可用 `budget <n>` 指定数量加回 |

## 使用

- `/progress`（on）/ `/progress off`：语义与 board 原版一致——开过一次持续启用，收起侧栏不关闭。`/progress plan <slug>` 绑定计划，`/progress diag [n]` 看最近失败诊断。
- 面板：右侧栏「进度」tab（半开/全面展开/直接编辑）；composer 上方迷你条含 `done/total · 预计剩 N min / 已超预估 / 中断`。
- 单协议收敛：板启用的会话不再注入鲸程的文件上报协议（`progress_update` 是唯一写通道）；文件上报层、`$DSH_HOME/dsh-progress/` 读取与 `/dsh-progress/status` 全部按鲸程原行为保留。注意 0.9.2 起 `protocolHint` 默认关——未管理的会话不再被注入协议消息（需要鲸程兼容行为的在设置/patch 里显式开 `protocolHint: true`）。
- ETA 学习样本落在 `$DSH_HOME/dsh-progress/stats.json`（≥20 条/桶即用本机分位）；旧根 `dsh-progress-stats.json` 存在且新文件缺失时一次性复制到新根，旧文件保持原样。

### `/progress-goal`（长程目标自动续轮）

- `/progress-goal <objective>` 建目标即点火：立刻派发第 1 轮，不用再发一条消息催它。
- 每轮走同一会话：回合收尾（`agent/status → idle`）派发下一轮；模型用 `progress_goal_report` 报
  `continue` / `complete`（须全板 done + evidence）/ `blocked`（同因连续 3 轮落 `blocked`）。
- 总目标轮次预算默认 **25 轮**：设置项 `goalMaxRounds`（volatile、整数 1–100、默认 25，设置页可热调）同时决定新目标默认 `maxRounds` 与 `/progress-goal budget <n>` 的上限。同一会话同一时间只有一个目标；`/progress-goal edit <新目标>` 换成不同目标文本 = 目标切换：按当前上限重算预算（`roundsStarted` 清零、新 goal id、phase=active、armed，不继承旧目标的已用轮数/阻塞/完成态）；编辑成同一目标文本不算切换、不重算。当前目标可用 `/progress-goal budget <n>` 指定数量调整预算（`min(n, 上限)`，`n` 须为 ≥1 整数）。调低设置立即压低已有目标（`roundsStarted` 已超上限时下一次驱动落 `blocked`，不重置轮数）；调高只影响新目标与后续 `budget`，旧目标需手动 `budget <n>` 加；旧状态 `maxRounds` 超当前上限时读取即归一到上限；非法值回落 25、运行期 >100 截到 100。预算用尽自动落 `blocked`；`/progress-goal resume` 重新武装并点火。若续轮回合在进入模型步前就被宿主拒绝（`turn/end` 为 `blocked` 且本回合没有任何 `step/start`），目标立刻落 `blocked` 并在 Blocker 写明「续轮异常：第 N 轮在进入模型步前被宿主拒绝（turn blocked，无 step）」，不再自动重排下一轮（同一故障不会烧完整个预算），排查后 `/progress-goal resume` 重试
  （**active 也能 resume**：重启/崩溃后目标还活着但驱动器没跑时，这是回到循环的那条路）。
- **重启自愈**：宿主重启或崩溃后，armed 目标在会话重新挂载时会自动补一次点火（延迟约 2.5s，多会话
  错开排队）。上一次进程遗留的排队轮次会被撤掉重排，不会「既不执行又挡住新轮」；重启前已在 inbox
  里的轮次也会被 pre-step 栅栏收养而不是静默拒绝。设置项 `goalResumeOnLoad`（默认开）可关掉自动点火。

- **浮窗暂停 / 继续**：composer 上方的迷你条右侧按钮直连目标控制面。
  - 目标 `active` → 显示「暂停」：落 `paused`，**撤回已排队的下一轮**，回合正在跑就中断它
    （`keepInbox: true`，不会把你排队中的输入一起丢）。暂停后不会再偷偷跑一轮。
  - 目标 `paused` / `blocked` → 显示「继续」：重新武装 **并立刻派发下一轮**（不等你再发消息），
    所以点完就真继续跑，恢复的是循环而不是一次性。
  - 副标题会带「目标已暂停 / 目标已受阻」；HTTP 面 `POST /progress-union/goal`
    `{sessionId, action:'pause'|'resume'|'status'}` → `{ok, goal}`（其它 action 400）。

## 硬监工（0.26.56，只读 + 事实注入）

`src/supervisor.ts`（构建为根 `supervisor.js`）是不 import DSH 的纯状态机。它从既有事件推导 turn 是否真的收口，并把「假死」拆成四类事实：

- `retrying`：`assistant/attempt` 的预算/限流失败（budget_exceeded、429/401/403 等），记录 provider、attempts、等待时长；后续 assistant 输出或工具调用清除重试。
- `watching`：`turn/end` 后仍有后台信号（`subagent/descriptor` 或 bash/run_code/job 等长工具名）。静默满 `quietGraceMs` 或观察超 `bgWatchMaxMs` 后 `tick()` 返回该会话，由 4s sweep 调 `endTask`。
- `stalled`：turn 仍 open 且事件静默超 `stallMs`（stream-silent），或 agent 报 idle 但 turn 未收口超 `idleStallMs`（agent-idle-turn-open）。
- `running / ended / idle`：正常推进、已收口或未观察。

观测面：prompt context `progress-union-supervisor`（order 65，事实块 ≤ `sectionMaxChars`，空态 `''`，不催办也不触发 followup）；只读路由 `GET /progress-union/supervisor?sessionId=` 返回 `{ ok, enabled, phase, sessions }`；板快照顶层与每项附 `supervisor: { phase, stalledMs }`。

配置在 `supervisor` 子对象（全部 volatile）：`enabled` 默认 true，`holdOnBackground` 默认 **false**（`turn/end` 仍立即 `endTask`，完全保持旧行为）；打开后背景信号未静默的任务保持 active 进入 watching，由 sweep 收口。`quietGraceMs` 30000、`stallMs` 300000、`idleStallMs` 120000、`bgWatchMaxMs` 900000、`sectionMaxChars` 800。监工不 kill job、不 cancel turn、不重派任务；内部异常被静默隔离，不影响进度板主链路。

## 观察者（辅助主工作模型）

板上还有活干（enabled 且存在未完成项）时注入观察块 `<progress-observer>`。≥0.2 宿主会把每次 runtime-context 文本变化落成一条「Current runtime context」快照消息写进会话历史，所以观察块有 `refreshMs` 窗口防抖；`detail: full` 保留 `synced` 档位（本回合/近期/滞后）与原显著性门。

**默认 `detail: lean`（精简）**：观察块只保留清单 + 权威 todo 一行，且**不再输出 `synced` 属性**；档位翻转本身不改变观察块文本。催办不再拆独立 section：当 lean 且模型滞后、观察块因结构/显著事件/天花板而重渲染时，把 `<progress-nudge>` 行并入同一块。lean 的硬触发改为结构指纹 `id:status`（排序拼串）：新增/删除/status 翻转立即重渲染；rev 变了但指纹没变（只改 percent/current/next/note/标题）走既有 `emitSalience` + `3×refreshMs` 天花板，窗口内仍复用旧文本。示例（未滞后时无 nudge 行；nudge 在块内末尾）：

```
<progress-observer revision="7">
- [x] 接口改造（100%）
- [~] 补集成测试（40%） · 下一步：跑全量
- [!] 发版 · 阻塞：等确认
[官方todo] 完成 1/3，未完：补集成测试、发版
<progress-nudge>⚠ 进度已滞后（≥6 步未同步）：先用 progress_update 同步（无变化传 changes=[]）再继续。</progress-nudge>
</progress-observer>
```

**goal 轮快照去重**：`<progress-board-snapshot>` 去掉逐轮增长的 `[陈旧 N 轮]` / `最早 N 轮未动` 年龄数字，只保留稳定 `[陈旧]`；板面与上轮逐字相同时，本轮清单只写一行 `同第 K 轮（板面无变化，仍以该轮 <progress-board-snapshot> 为准）`，不再重发明细。快照一变化立即完整渲染，未变连续满 5 轮重锚一次；goalId 变化或进程重启后的首轮完整。Objective、`Round: n/max`、开轮先清段、段预算与推进/收尾规则每轮保留。S 快照离线估算：goal 快照字符 420,607 → 约 136,000（约 -57%；完整 28 次、紧凑 53 次），不是真机 token 账单。

**0.11.1 起 lean 清单开窗**：板项多于 7 条时，只列以 `doing` 为中心上下各 3 条（总行数 ≤7，贴边时取满 7 行不越界）；被隐藏的项用**行内** `…` 前缀/后缀标注（如 `- …[x] 任务04`、`- [ ] 任务10 …`），不另起占行的「另有 N 项」。这样即便板很长，每次写板注入的观察块也只有 7 行清单。≤7 条的短板不裁剪、无省略号。

**0.13.x 起 full 清单按 doing 开窗 `[-5, +∞)`**：以标记 `doing` 的项为 0——doing 前只保留最近 5 项做上下文（更早的完成项用首行行内 `…` 遮蔽，如 `- …[x] 任务04`），doing 及其后**全部**列出，不再按 `maxItems` 截断、也不再另起「另有 N 项」。窗口随 doing 下移而平移：中后段剩余计划始终全量可见，续做的项不会因为 12 行上限被截掉尾巴。`full` 模式与其它消费面（todo 镜像/reconcile、助手细化、结构性变更提醒、goal 轮快照）共用这条清单规则；`maxItems` 只约束 lean 窗口与 todo 镜像/输出条数。

`detail: full`（设置页可切）保留 0.10.x 的完整块（`最近改动/输出/动作/失败`、助手草案、`[plan]` 行、叙述纪律、大块催办行）：

```
<progress-observer revision="7" synced="滞后">
- [x] 接口改造（100%）
- [~] 补集成测试（40%） · 当前：写 observer 用例 · 下一步：跑全量
- [!] 发版 · 阻塞：等确认
[官方todo] 完成 1/3，未完：补集成测试、发版
对比：官方 todo 完成 2/3 · 板完成 1/3（进度不一致，核对后修正一处）
最近改动：…/src/observer.ts（Edit） · …/test/observer.test.mjs（Write）
最近输出：「接口改造已完成，接下来补测试。」
最近动作：Edit → Bash
⚠ 进度已滞后（≥6 步未同步）：先调用 progress_update 同步再继续；无变化就传 changes=[]。
</progress-observer>
```

**事实进输入，判断不进输入**：

- 文件改动只取带 `file_path/path` 类参数的工具调用（同路径去重留最新、上限 4 条）；作业型命令（Bash）不猜它改了哪个文件；
- 清单对比只做算术：官方 todo 完成数 ≠ 板完成数时出一行“进度不一致，核对后修正一处”，不映射“哪个文件对应哪个清单项”（那是模型自己的判断）；
- 观察者自补的 current 在清单行里带 `（观察者补，待确认）`——事实刷新闻不等于状态已同步。

两层"及时更新"：

1. **观察者自补（事实级）**：心跳双触发——板静默 `heartbeatMaxMs`（默认 100s，时间上限）或距上次写板 `heartbeatSteps`（默认 3 步，步数下限）任一命中，且最近 3 分钟内有工具调用——自动把 doing 项的 `current` 刷成 `自动同步：<工具名> · <参数摘要>`（`updatedBy=observer`）；两次自补之间至少隔 `autoSyncThrottleMs`（默认 20s）防快步骤连发。**只动 current，不动 status/percent**（语义判断归模型）。
2. **催办（语义级）**：同一滞后条件（`maxIdleSteps` 默认 6 步 / `maxIdleMs` 默认 3 分钟）在观察块里升级为直接指令，模型下一次调用 `changes=[]` 确认即视为已同步（重置计时）。

观察者自己的自动写入不抵消催办——`stepsSinceModel` 只在模型（或用户）写板时重置。空板/全完成/关板时观察块为空串，零 token 开销。

**0.14.0 心跳**：旧版没有显式心跳——自补只在 `maxIdleMs`（180s）/ `maxIdleSteps`（6 步）之后才跑，`autoSyncThrottleMs`（170s）只是防自补 rev bump 击穿显著性门的下限，实测历史会话归档 49 版的自补间隔 171–239s（中位 175s）。0.14.0 把两件事拆开：`heartbeatMaxMs`（默认 100s）= 时间上限，`heartbeatSteps`（默认 3）= 步数下限，任一命中即检查（检查挂在 `step/start` 上：单步本身超过 100s 时不会中途打断，下一步立即补）；`autoSyncThrottleMs`（默认 20s）退化为两次写入之间的最小间隔。板越久没写，刷新越接近时间上限；连发快步骤则由步数下限提前触发。

**0.10.0 显著性门（salience gate）**：`full` 保持原语义——revision 变化、同步档位翻档、kickoff、归档接续都是即时重渲染的事实硬触发；同 rev 同档位超窗后按 `salienceOf` 加权（工具失败 0.8 > 助手结论 0.5 > 下载跨档 0.4 > 动作漂移 0.3），`≥ emitSalience` 或静默触达 `refreshMs×3` 天花板才发新快照。`lean` 下缓存键只看结构指纹 `id:status`：新增/删除/status 翻转且 rev 变化立即重渲染；rev 变但只改 percent/current/next/note/标题时，与同 rev 一样走软门（`emitSalience` / `refreshMs×3` 天花板），窗口内逐字复用旧文本。`emitSalience=0` 关闭该门、逐字退回「超窗即重渲染」。

配置（cordis.patch.yml 按实例覆盖）：

```yaml
observer:
  enabled: true
  detail: lean       # 默认 lean=清单(≤7行窗口)+权威todo+块内催办（无 synced / 无独立 section）；full=0.10.x 完整块
  maxIdleSteps: 6
  maxIdleMs: 180000
  autoSyncCurrent: true
  heartbeatMaxMs: 100000   # 0.14.0 心跳时间上限：板静默 ≥100s 必查一次
  heartbeatSteps: 3        # 0.14.0 心跳步数下限：距上次写板 ≥3 步必查一次
  autoSyncThrottleMs: 20000   # 0.14.0：只做两次自补的最小间隔（旧 170s 是防击穿显著性门的下限，不是心跳）
  maxItems: 12       # lean 窗口上限；full 清单改按 doing 的 [-5, +∞) 开窗，不再受此值截断
  maxOutputs: 2
  maxTools: 3
  refreshMs: 100000   # 观察块防抖窗口；lean 同结构指纹/同 rev 窗口内复用，文本型 rev 变化须显著或达 3× 天花板
  emitSalience: 0.8   # 显著性门阈值（0..1）；lean 文本型 rev 变化/同 rev 超窗后 score<此值则攒住不发，0=关闭门退回「超窗即重渲染」
  escalateMismatchCount: 3   # 0.13.0：板↔tasks.md 大幅不符的升级阈值（0=关闭升级）

# 0.13.0：停滞判定阈值（原硬编码常量，现可调；默认值与旧行为逐一等价）。
# 与上面的观察节流（refreshMs / heartbeatMaxMs / heartbeatSteps / autoSyncThrottleMs / maxIdleMs）**不是一回事**：
#   staleMs     = 板整体多久没更新 → kickoff 再推一次（旧 STALE_MS，10 分钟）
#   idleEndMs   = turn 打开但多久无活动 → 兜底结束（旧 IDLE_END_MS，10 分钟）
#   fileStaleMs = 上报/板数据多久未更新 → 显示为陈旧（旧 FILE_STALE_MS，2 分钟）
staleMs: 600000
idleEndMs: 600000
fileStaleMs: 120000

# 总目标轮次预算上限（默认 25，整数 1–100，设置页可热调）：同一会话只有一个目标；
# 新目标默认取此值，也是 /progress-goal budget <n> 的上限；/progress-goal edit 换成新目标 = 目标切换，按此值重算预算（轮数清零）。
# 调低立即压低已有目标，调高只影响新目标与后续 budget（当前目标用 budget <n> 指定数量加回）。
goalMaxRounds: 25
```

另外 `progress_update` 的返回已补拉通道：`inFlight`（≤6 条 doing/blocked 明细）+ `time`（steps/elapsedSec/etaMin/etaBasis/staleMin）——模型本来就必调的确认调用现在同时就是"观察"。

## 辅助 LLM（审查/监视进度）

观察者默认是**规则版（零 LLM 费用）**。可选的辅助模型会把"清单 + 最近输出 + 最近动作 + 最近改动"交给一个小模型做审查：

**配置位置：设置 → 进度板**（或插件详情页的同名卡片）。卡片从上到下依次是：**LLM 操作与队列提醒**（默认展开，模型路由链就在第一张卡里）、辅助 LLM（监控/审查）、观察者（监控）—— 这三张默认展开；下载感知与工序、官方 todo 同步、只读 API 默认折叠，点头部展开即可。观察者的滞后阈值在「观察者」卡里。

```yaml
assistant:
  mode: ''                # '' 关（默认）| 'registered' | 'direct'
  provider: deepseek-account   # registered：Settings→模型 里的 provider 名（走宿主 llm.stream，免密钥）
  model: deepseek-v4-pro       # registered/direct 共用的模型 id
  baseUrl: http://127.0.0.1:8000/v1   # direct 专用
  apiKey: ''              # direct 专用；快照只回布尔 hasApiKey
  authority: both         # slots | rounds | both
  minIntervalMs: 90000    # 两次审查的最小间隔
  timeoutMs: 0            # 0.13.0：单条路由超时。0=按 provider 分档（本地 90s / 远端 30s）；>0 显式优先，下限 2000
  autoApply: true         # false = 只记录建议不落地
  fallbacks:              # registered 的有序回退链（设置卡里可增删/上移/下移）
    - { provider: local-35, model: Qwen3.6-35B-A3B }
```

- **两条通道**：`registered` 走宿主 `llm.stream`（复用 Settings→模型 里已配好的 provider/model，无需另存密钥；system prompt 走 `options.system`，输入走 `ContentBlock[]`）；`direct` 直连自建 OpenAI 兼容端点；
- **回退链（0.12.0）**：`registered` 模式下除主路由外可配有序回退链，设置卡「辅助 LLM（监控/审查）」里就是那张多行编辑器（第 1 行主路由，其余可增/删/上移/下移）。**只有传输失败才切下一条**（超时 / abort / HTTP 错 / 空响应 / finish 非 stop），每条各享全额 `assistant.timeoutMs`；**坏 JSON 不切路由**（那是模型质量差异，切了反而掩盖配置问题，照旧记 `assistantError`）。目录可读时链上未注册的路由直接跳过（不浪费一次超时）；全链都解析不到仍回 `provider-not-registered`，观察块文案不变。`direct` 模式不参与回退链。这条链与「LLM 操作与队列提醒」的模型路由链**互相独立**（各存各的键，改一条不影响另一条）；
- **触发**：板有未完成项，且主模型滞后（`maxIdleSteps`/`maxIdleMs` 超阈值）——与催办/自补同一时机，不额外打扰；
- **职责**：按 `authority` 可增删改槽位（≤8 条/次，用户未确认改动优先）并产出轮次草案（仅建议，判断权归主模型）；每回合配额 + 最小间隔双节流；失败静默（`assistantError` 入观察块，不阻断板与主流程）；
- **超时（0.13.0）**：原来写死 20000ms 且 UI 改不了——本地 35B 每次审查 20s 必被掐断，等于辅助 LLM 从不生效。现在按 provider 分档（本地 90000 / 远端 30000），`assistant.timeoutMs>0` 时显式优先。**超时降级为本轮跳过**（`assistantError='timeout-skipped'` + 跳过计数），不再对注定超时的路由逐条重试，等下一个 `minIntervalMs` 窗口再试；
- **请求瘦身（0.13.0）**：未升级时只喂「未关闭项 + 本窗口变化项」，不再塞整块板快照（原来整板 `renderChecklist` 是 userChars 1.3~2.1k 的主要来源）；
- **大幅不符升级（0.13.0）**：用现成纯函数 `buildPlanDrift` 判「观察到的现实 vs 计划表」——`missing` 或 `doneMismatch` 达到 `observer.escalateMismatchCount`（默认 3）即升级：板面切 full 完整清单，并在输入里注入 `PLAN-DRIFT` 结构化事实，要求助手产出真实 `board.changes` 并落地（`updatedBy=assistant`）。`0` 关闭升级，退回 0.12.x「只喂增量、不改板」；
- **产出**：落地项 `updatedBy=assistant`；审查结论一行进观察块：`助手审查：<note>`；
- **端点建议**：`direct` 优先本地/局域网自建 OpenAI 兼容端点（Ollama、LM Studio、自建 llama.cpp、vLLM、SGLang、Strata、Ninfer 等）；
- 侧边栏与全展开两个视图的**第一个内容块**只做只读状态展示（未启用/已启用 + 端点 + 频率）并指向设置页，**不再放编辑表单**——配置单挂在宿主设置面，避免两处写同一命名空间。

**为什么不做 host 通道**：union 自身不直接持有宿主 chat 会话；`registered` 只借 `llm.stream` 一次性调用（不走主对话），`direct` 则完全不依赖宿主内部 API，两路都只拿回一段 JSON，不触碰会话历史。

## plan 文档接入（v0.5.0，默认只读）

让**任务管理 LLM 直接读 codeplan 的四件套**（重点 `tasks.md` / `checklist.md`，`spec.md` 取大纲），用它们细化任务板——板上不再是模型凭空编的几条，而是与你的计划表对齐的粒度。

扫描位置：`<会话 cwd>/.agents/plans/<计划名>/`。候选目录按「板内任务标题 + 本条用户原话」与任务表正文的 **IDF 加权词重叠**打分，三态裁决：`hit`（分数 ≥0.45 且领先次名 ≥0.15）/ `ambiguous`（有候选但分不出）/ `none`（无候选）；**歧义不猜、不回退 mtime**——宁可不喂也不喂错计划；只有一个候选时必中。

`tasks.md` 是唯一任务事实源：目录里同时有 `tasks.md` 与 `checklist.md` 时只读 `tasks.md`，`checklist.md` 仅在缺 `tasks.md` 时兜底（`source: 'tasks'|'checklist'`）。任务编号识别 `t01` / `T12` / `A3` / `P0-1` / `task_0.1` / `**task_0.1**` 等真实写法；无编号的行给稳定键 `L<行号>`（`kind:'loose'`）。

| `planSync` | 行为 |
|---|---|
| `off` | 完全不读盘，零 token |
| **`read`**（默认） | 观察块出一行 `[plan] slug：勾选 3/15，当前 Phase 2`；助手输入带 `<plan>` 段（勾选计数 + 各 Phase 进度 + 未完项 + spec 大纲）。**不写任何用户文件** |
| `sync` | 在 `read` 基础上，板项 `done` 且正文命中 `tasks.md` 中仍为 `- [ ]` 的行 → 回勾成 `- [x]` 并追加 `✅（验证：…；YYYY-MM-DD）` |

**回勾三层护栏**（写用户文件是高风险动作）：
1. 默认 `read`，`sync` 必须显式开；
2. 只改「当前仍未被勾选」且正文匹配的行——你改过那一行就不动；
3. 只动勾选态与证据尾，**绝不改任务本体**（codeplan 铁律）；同一行 10 分钟内不重复回勾。

显式绑定计划目录（多计划共存时避免选错）：

```
/progress plan manage-session-readonly-star   # 钉住这个计划
/progress plan off                            # 解绑，回到自动选择（三态，歧义不猜）
```

绑了一个不存在的 slug 会报错并列出候选，不会悄悄换成别的计划。

### 计划面以 task 表为主导（v0.12.0）

板是 `tasks.md` 的投影，不是另起一套清单：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `plan.autoBind` | `true` | 空板命中唯一计划时自动写 `planSlug`，后续回合稳定；关掉则每回合重打分 |
| `plan.boardProject` | `suggest` | `off`（不提示）/ `suggest`（kickoff 要求按 tasks.md 逐条搬）/ `auto`（命中且板空时插件直接按未勾 task 建板，`updatedBy=plan`，首项 doing） |
| `plan.taskGate` | `true` | 仅当 `planSlug` 非空时生效：`complete` 要求 tasks 未勾项为 0，或每个未勾项在板上是 `blocked` 且有 `note`（明确放弃） |
| `plan.titleAdopt` | `true` | 绑定计划时把会话标题改成计划名（`spec.md` 首个 H1，缺失回落 slug，按 UTF-8 80 字节截断）。`false` 即逐字退回旧行为；不进设置卡 UI（与 `taskGate` 同待遇） |

- **空板 kickoff 三路**：命中计划 → 「内容必须来自 `<slug>/tasks.md`：逐个未勾 task 原样搬成板项，标题保留 task 编号，共 N 项，不新增/不合并/不改写」；歧义 → 列候选并要求 `/progress plan <slug>` 显式绑定；都没有 → 旧的「2–5 条扁平任务」。
- **漂移可见**：观察块 `[plan]` 行附 `· 缺M/多K`；非空板漂移时 kickoff 每 60s 至多提醒一次「缺 M/多 K/完成态不符 J，先补齐/移除再继续」；`progress_update` 回执附 `completion.plan{hit,slug,source,missing,extra,doneMismatch}`。
- **方向约定**：`missing`=未勾 task 板上没有；`extra`=板项对不上 task；`doneMismatch`=文件已勾但板没 done（文件领先于板）。板 done 而文件未勾是 `read` 模式正常态，不算漂移。
- **回勾按 id 优先**：板项标题带 `task_x.y` 时按 id 命中，标题被改写也能勾上；其次才退回标题子串。

## 计划完成不一致的收口（v0.12.0）

- **目标完成守恒**：`goal=complete` 之后板再被改出未完成项，插件在唯一持久化入口把目标回退为 `active/disarmed`（不自动续轮），`progress_update` 回执带 `goalReopened:true`。
- **非 goal 收尾核对**：`turn/end` 时板还有余项，则下一次模型请求注入一次「上一回合结束时板还有 N 项未完成（doing：…）。若已放弃请标 blocked 并写理由；若已完成请先标 done 再结束。」每回合至多一次。
- **超长回合建议**：单回合**步数**达到 `goalAutoSteps`（默认 40，单位是模型步不是工具调用数）且无目标、板上 ≥`goalAutoMinItems` 项时，注入一次 `/progress-goal` 建议；`goalAuto=arm` 则直接开插件目标（仍让路官方 goal）；`off` 零注入。
- **goal 轮内收段**：每轮提示先给「开轮先清段」（无关/3 轮未更新/未验证项标 blocked 或移除），再给「段预算」：本回合步数达到 `segmentSteps`（默认 30，0=关，单位同为模型步）就停止开新方向、标 done + 证据、写 3 行段摘要并 `progress_goal_report({status:'continue', wrapUp:true, summary})`。
- **goal 轮检查点**：`/progress-goal` 续轮里，本回合跑满 `goalCheckpointSteps` 步（默认 30，单位是**模型步**不是工具调用数；0=关）**且本轮出现收段信号**时，注入 `progress-union-goal-checkpoint` 小块：标 done + 证据、写 3 行段摘要、`progress_goal_report({status:'continue', wrapUp:true})` 再开新方向。
  - **收段从不强制**：`goalCheckpointMode`（默认 `suggest`）只说「可以考虑先收段（还在用同一批上下文就继续做）」；`require` 才改成「先收段再开新方向」；`off` 等价于 `goalCheckpointSteps:0`。宿主有 turn 阻断缝，本插件故意不用，措辞是唯一着力点。
  - **收段信号**：板项 done 增加、tasks.md 勾选增加（绑定计划时）、整个 phase 完成，以及 **本回合工作集换过**（`goalCheckpointHistoryGate`，默认开）。工作集 = 未完成项的 `title+status` 指纹，与轮次起点比对——换过说明这几十步已从旧料挪到新料，历史原文在后续步骤里大概不再被引用；没换过就是还在啃同一批料，1× 阈值不催、只等 `2×goalCheckpointSteps` 兜底轻提示。关掉该门即退回严格口径（只有完成事实或 2× 兜底）。
  - 每轮只发一次，新轮派发或收段后复位。与 `segmentSteps` 的分工：后者是开轮提示里写死的静态预算说明，前者是真到点才响的提醒。
- **收段动作**：`wrapUp:true` 先落一版 `reason:'segment'` 归档（handoff 带 `segmentSummary` 与 `segment{index,steps,ops,objective,at}`，锚点 `board.segment` 同步），`wrapUpCompact=on` 时再调宿主 `compaction.compactNow`（CCI 挂载时由其装配 digest）；服务缺失记 `unavailable`，不阻塞。默认 `off`。

## goal 续轮不静默停摆（v0.18.3）

任何 `goal.phase === 'active'` 的会话必须满足三者之一：有在途轮次、有已排定的点火定时器、
或一个 watchdog 周期内转为 `blocked` 且 `blockedReason` 非空。**禁止**第四种——「状态说在跑、
驱动器没在跑」的静默半死（UI 显示 active，实际零续轮）。

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `goalPreempt` | `yield` | 用户插话的语义：`yield`=让路继续（只让出当前轮，下一 idle 边沿续轮）；`block`=显式停下等你点继续。旧值 `pause` 运行期按 `block` 处理（只记一次诊断，不改你的配置） |
| `goalWatchdogMs` | `60000` | G-INV 兜底周期：补点火 + 不变式巡检；连续两个周期找不到可达路径 → `blocked`（原因 `stall:watchdog`）。`0`=关闭（不建议，裸 return 会重回静默半死） |

- **出口收敛**：所有「不派发」的出口只走两条路——`retryGoalDrive`（可自愈：按 `[5s,15s,60s]`
  退避重排，耗尽转 block）或 `blockGoal`（不可自愈：写 `blockedReason`，面板可见且一键继续）。
  官方 goal 占用、回合非空闲、孤儿 inbox 轮次、退避耗尽各有原因码：
  `official-goal` / `no-edge` / `no-remove` / `stall:watchdog` / `preempt:user`。
- **`paused` 只由显式命令写入**（`/progress-goal pause`、面板按钮、HTTP 控制面）；事件驱动路径
  只能让路或显式 block，不再隐式暂停。
- **诊断字段**：`snapshot.goal` 新增 `stallReason` / `nextKickAt` / `retryCount`；面板在
  `armed` 且零轮在途时显示一行灰字「在等「原因」，N 秒后重查」。
- **面板**：`blocked` 渲染原因可读文案（因你发来新消息而暂停推进 / 长时间等不到空闲回合 /
  宿主目标正在占用 / 续轮链路卡住，已自动停下等你），并保留一键继续；`paused` 仍回显 `pausedReason`。

## 源码布局与构建（v0.20.0 起）

本仓正在从「零构建、纯手写 ESM」迁到「`src/` 是真源、仓根 `.js` 是产物」：

| 路径 | 是什么 |
| --- | --- |
| `src/**/*.ts` | **真源**。宿主半由 `tsc`（`tsconfig.json`）编到仓根；浏览器半在 `src/client/`（11 个模块）由 esbuild 打成单文件。`src/host/` 是宿主半边按域拆出的模块（0.23.0 起：`context` / `util` / `tool-gloss` / `plan-parse` / `diag` / `archive-routes`；0.24.0 起再加 `board` / `todo`；0.25.0 起再加 `plan` / `observer`；0.26.0 起宿主全部行为入 `src/host/`（goal/commands/routes/ops/time-engine/archive-wiring/inject-face/kickoff/anchor-view/bindings/board-flow/config/runtime-pure/ops-llm/goal-round），`src/index.ts` 只剩 Config schema 与 apply 装配，全仓源码 <1000 行、零 `@ts-nocheck`），由 `tsc` 编到仓根 `host/` |
| 仓根 `*.js` | **产物**。已被 `.gitignore` 忽略，`npm run build` 重新生成，不要手改。清单：`index.js`（← `src/index.ts` + `src/host/*.ts`，模块产物落在仓根 `host/`）、`anchor.js` / `archive.js` / `identity.js` / `mirror.js` / `stale.js` / `intent.js` / `tidy.js` / `prune.js`、`client.js`（esbuild bundle）。（`plan-title.js` 仍在仓根手写，尚未搬进 `src/`） |
| `tsconfig.json` / `tsconfig.client.json` | 宿主半（产出）/ 浏览器半（`--noEmit` 只做类型检查） |

```console
npm run typecheck   # 两半类型检查（宿主 tsc / 浏览器 tsc --noEmit）
npm run build       # tsc 产出宿主 .js + esbuild 打 client.js + 同步 STAR_VERSION
node scripts/assert-pack.mjs   # 打包清单断言：宿主会加载的文件必须都在包里
npm test            # node --test（构建后跑）
```

- **产物不入 git**：避免「源码改了产物没重编」的静默漂移；改源码请改 `src/`。
- **迁移是逐版本的**：只有已经有 `src/*.ts` 真源的模块才会进 `.gitignore` 并移出索引，其余留在仓里直到搬完——否则新克隆跑 `npm run build` 产不出那个文件，发布物就缺件。
- `prepack` / `prepare` 都挂 `npm run build`；CI 装依赖用 `--ignore-scripts` 后再显式 build，免得「构建失败」和「装依赖失败」混成同一个红。
- **浏览器半为什么要打包**：宿主注入的 `require` 是受限加载器、不解析相对路径，多文件 ESM 在浏览器半加载不了。
  `scripts/bundle-client.mjs` 用 esbuild 打成一个 `iife`，并由 banner/footer 把整份产物**包进 factory 函数体**——
  各面在模块作用域就写 `class … extends React.Component`，而 `require('react')` 只有 factory 拿得到，
  包进函数体后 require 成了闭包变量，模块初始化自然延后到物化阶段。
- **源码形态断言读真源**：`test/lib/client-source.mjs` 把 `src/client/*.ts` 按原顺序拼回一份「单文件视图」
  （只去掉 import/export），给「这个按钮有没有接线」「这个类名有没有样式」这类断言用；物化/渲染断言仍读 `client.js` 产物。

## 计划会话命名（v0.19.0）

绑定计划时顺手把会话标题改成计划名，侧栏不再停在宿主的「未命名」兜底（那是「没有 title 事件」的显示回退，不是本插件产生的）。

- **名称来源**：`spec.md` 的首个 H1（跳过 ``` / ~~~ 围栏内的 `#` 注释，剥 `Spec:` / `Specification:` / `规范：` 前缀，空白折叠），缺失回落目录 slug；最后按 **80 字节**做 UTF-8 安全截断（不切 code point、不加省略号，与宿主 `maxTitleBytes` 同口径）。
- **三个触发点**：`/progress plan <slug>` 显式绑定、`scanPlan` 自动绑定（`plan.autoBind`）、`/progress-goal` 开局（`planSlug` 非空时）。三处都经 `maybeAdoptPlanTitle`，全函数 try/catch——改名失败绝不影响绑定主流程，错误只进 diag。
- **闸门（写在写之前）**：`plan.titleAdopt=false` 零调用；子会话（`delegationDepth>0`）不命名；用户已 pin（`source.kind==='user'`）不动；标题已等于目标零调用；同 `sessionId+slug` 只写一次；拿不到 cwd 直接跳过（不猜 `process.cwd()`）。
- **`/progress plan off` 零动作**：标题是 durable 历史事实，不是配置的镜像——撤回要再写一次事件且侧栏会跳变。幂等键保留，所以再绑同一 slug 因「标题已等于目标」自然短路。
- **可追溯**：diag 记 `title-adopted`（slug + 最终标题 + 是否来自 H1 + 是否截断 + 走哪条宿主面）/ `title-pinned` / `title-unavailable` / `title-error`。

## 失败诊断日志（v0.12.1）

辅助 LLM 与 ops 路由链的失败不再只剩一句「调用失败」。只要 `diagLog=on`（默认），每次失败都会追加一条 JSONL 到 `$DSH_HOME/progress-union-diag/`：

- `assistant-<YYYY-MM-DD>.jsonl`：单次传输现场——phase、route（provider/model/baseUrl host，**不含 apiKey**）、耗时、是否 abort、HTTP 状态、finish reason、错误 name/message/stack、请求头尾摘要、原始响应头尾（空响应时最关键）；
- `ops-chain-<YYYY-MM-DD>.jsonl`：整条链全挂时的链级现场——每条路由的尝试次数、transport 错误、格式打回原因、请求摘要。

ops 全链失败的错误文案会直接带上日志路径（`（诊断已写入 …）`）；`/progress diag [n]` 打印最近 n 条（默认 5）的紧凑摘要。单文件 4MB 轮转、保留 3 份；测试进程默认不落盘。

**不做**：解析 `findings.md`（codeplan §2 外部内容隔离区，不进上下文）、把 plan 全文塞 systemPrompt（每请求重建会放大 token）。

## 明确不做

- 不修改上游两仓库；不改 dsh-prime-memory / dsh-spirit / dsh-brief-sidebar / dsh-context-compression-improved 的任何代码。
- `slotTrail` 恒为 `null`：prime-memory 关闭槽位 → L1 记忆的"后置清理扇出"仅有定性方案（见 `docs/`），字段为未来集成预留。
- 发布形态：npm 包 `dsh-progress-union` 自 0.1.0 起逐版打 tag 与 GitHub Release；宿主侧按 npm 版本号安装，不再依赖本地 tgz。

## docs/

- `docs/slot-models-comparison.md` —— 官方 todo / board 槽位 / prime-memory 激活槽位 / spirit 回忆卡 的对比与定性结论
- `docs/slot-trail-fanout.md` —— brief-sidebar 记忆槽位清理扇出的定性方案（A/B/C 三档与裁定）
- `docs/spirit-reference.md` —— spirit 情绪指向 / 流程注入 / 人设槽位的可借鉴处理法在本原型的落点

## 开发与测试

```bash
npm test              # node --test test/*.test.mjs（409 用例，纯 mock ctx，无需宿主进程）
npm run verify:live   # 现场验收：读宿主实际落盘的会话记录，核对 todoMirror.count 与板项数
```

`verify:live` 读 `~/.dsh/storages/progress_union/sessions/*.json`（`DSH_HOME` 可覆盖）：

- 用 `todoMirror` 里**有没有 `total`/`truncated` 字段**判定宿主进程跑的是新版还是旧代码——
  rc.4 之前只有 `{hash, at, count, unsupported}`，所以这是版本判定的机器证据，不靠人口头确认；
- 核对 `count === min(板项数, maxMirrorItems)`；
- 板项超过上限时，被让位的 done **只隐藏不删板**：`mirrorReport.evicted`（≤8 条明细）+ `evictedTotal`
  与 `hiddenByStatus.done` 同口径，面板镜像行、观察块 `[镜像让位]` 都写「板内保留，不是删除」；
- 退出码即结论：`0` 通过，`1` 不通过（旧版形态 / 条数不符 / 无 `--min-items` 足量样本，默认 20）。

```bash
node scripts/verify-live-mirror.mjs --session <sessionId>   # 只看一个会话
node scripts/verify-live-mirror.mjs --min-items 20          # 调样本门槛
```

为什么需要它：`todoMirror` 只在**真实 agent 回合**里写，桌面 profile 由 Electron 独占、
headless 档缺该 provider 适配器、农场格宿主没有 agent 会话——三条外部路径都伪造不出这条记录，
所以判据只能落在「读宿主自己写下的东西」上。

## 冷启动接续（v0.6.2）

进程被强杀、宿主崩溃、换 `DSH_HOME` 之后重开同一会话，板不再从零：只要该会话写过归档，冷启动就从归档 head 回灌 `items` 与 `revision`。

- **触发条件**：KV 里没有该会话记录、板为空，或归档 `revision` 比 KV 新。归档是 200ms 去抖写的，**可能比 KV 旧**，所以只有「板空」或「归档更新」才覆盖，绝不无条件往回拽。
- **版本号单调**：`revision = max(KV, 归档)` 后继续递增，**绝不回到 0**；`board.enabled` 一并对齐（归档只可能由已开板会话写出，否则接续板会静默）。
- **模型侧**：首轮注入「已从上一版会话归档接续（归档 vN · rev N · HH:MM，共 N 项）…**不要从 0 重建计划**，先按板上现状对账」，同进程只催一次，恢复态不再出现「进度板当前为空」。
- **面板**：标题下多一行虚线来源「已从归档 v3 · rev 27 恢复，共 5 项」，用户能分辨「接续板」与「新板」。
- **边界**：`archiveEnabled=false` 时整条链路关闭；回灌任何异常只吞掉，绝不阻断板；不改 `archive.js` 契约、不改 `ANCHOR_VERSION`，老记录零迁移。

## 面板间距（v0.6.3）

黄色提示卡（`.pb-llm`）与「本会话语用量」条不再互相压边：提示卡 `10/12`、用量条 `0/12`、同类块相邻补 `12px`。不变式是 `.pb-side` 内相邻块最小间距 ≥ 8px 且任何 `margin-top` 不为负，`client.test.mjs` 直接断言源码，回归即红。

## 下载类感知（v0.7.0）

`classifyDownload(name, argsRaw)` 把「正在等一个网络拉取」这件事识别出来：npm/pnpm/yarn/bun/pip/uv/conda/brew/cargo/go 的 `install|add|i|ci`、`git clone`、`docker pull`、`curl -O`、`wget`、`npx`，以及独立 `&` / `nohup` / `--detach` 的后台线索。**只识别与催办，绝不拦截**：不注册 `tools.guard`、不改写命令、`--dry-run` 段不记、猜不出目标返回 `null`（沿用 `filePathOf` 的「拿不到就不记」纪律，不写「处理中」这类空话）。

识别结果进两条出口：观察块多一行下载事实（动作 · 目标 · 已下字节 · 耗时 · 真值来源），以及 `snapshot.download`（供客户端子条）。配置 `download.enabled=false` 整条链路关闭，`snapshot` 少一个字段，UI 逐字退回 0.6.x。

**Windows 宿主形状（v0.7.3）**：DSH 的 Bash 工具在 Windows 上实落 pwsh，命令名常带 `.exe` 后缀与路径前缀，真下载还常被裹在 `pwsh -Command "…"` 的引号体里。分类器因此做三件事：首词先过 `normalizeHead`（剥引号 → 取 basename → 去 `.exe/.cmd/.bat/.ps1`），shell 包层的引号体额外再切一段（只拆一层），下载器词表补 PowerShell 自有的 `Invoke-WebRequest/iwr/Invoke-RestMethod/irm/Start-BitsTransfer`。反例仍然拦得住：`git.exe status`、`New-Item -ItemType Directory`、`pwsh -Command "Get-Process …"` 依旧返回 `null`。

**工具名即解释器（v0.7.4）**：上面那些只修到命令串，而真机上更靠外的一道门是工具名本身——宿主在 Windows 上报的是 `pwsh` 而不是 `Bash`，不在 shell 名单里时整条识别直接结束。现在 `isShellToolName()` 先取 basename 并剥 `.exe/.cmd/.bat/.ps1`，再比对解释器集（`pwsh/powershell/sh/bash/zsh/ksh/dash/fish/nu/xonsh/busybox/cmd`），`classifyDownload` 的 `isShell` 门与 `describeToolStep` 的 shell 分支共用它，所以子条与工序人话在 `pwsh` 会话里一起活过来。不在词表里的工具名（`read_file` 等）即使带 `command` 仍不算 shell 通道。

## 下载子进度条（v0.7.0）

输入框上方的迷你条在主条行之后渲染一行子条，真值全部来自本插件自解析 `tool/result`（`parseProgress` 覆盖 wget/curl 的 `45%` 与 `12.3MB/27.8MB`、pip/uv 单尾单位、git `Receiving objects: 62%`、pnpm `[3/12]`），**零跨插件依赖**。

两档形态严格对应 `basis`：`stdout` / `board` 才画实际填充宽度并显示百分比；只有动作记录（`elapsed`）走 indeterminate 斜条纹 + 已用时长，**绝不拿随机数或驻留 100% 假扮百分比**（用例直接断言「无真值不得写内联 style」）。后台下载追加 warn 色徽标。`@media (prefers-reduced-motion: reduce)` 关闭条纹动画；760px 去左缩进、520px 整行收起；配色全走 `--dsw-alias-*` 宿主令牌，无硬编 hex/rgb。

## 侧边栏 LLM 任务操作（v0.7.0）

侧边栏板内（AddTask 与页脚之间）多一块「LLM 操作」：provider/model 双下拉 + 输入 + **四颗按钮**，**不新开顶级标签**。

- **细化拆分**：让辅助模型按板上现状把一个粗项拆成可交付小步（add/edit）。
- **按指令改板**：一句自然语言翻成 add/edit/remove/`order` 排序；集合语义（清理已完成 / 清空 done /
  归档旧完成）直接走本地 prune，不进模型，见下一条。
- **清理已完成 (N)**（0.18.2）：零 LLM 的确定性集合动作——一次把全部 done 清出板（按 `order` 升序，
  `doing/todo/blocked` 与计划未勾项不动），回执带 `undoBatchId`，可整批撤销；N=当前完成数，0 时禁用。
  `ops.enabled=false` 时整块只保留这颗按钮（清理不花 token，不该被模型开关连坐）。
- **问询**：只回文本，模型硬塞 `changes` 也不写板。

**介入范围 = 配置白名单（v0.8.0）**。哪些模型能动这块板，只由四个键决定（**v0.8.1 起四个都能在设置面编**，不再需要手写 yml）：

| 键 | 作用 | 默认 |
|---|---|---|
| `ops.routeProvider` / `ops.routeModel` | 主路由（链编辑器第 1 行），两者都填才算钉定；走宿主已注册渠道（registered） | `''` = 未钉定 |
| `ops.fallbacks[]` | 有序降级链（编辑器第 2 行起），元素 `{provider, model}`；缺 provider/model 的条目剔除，与主路由同串的剔除 | `[]` |
| `ops.preferLocal` | 链上同时有本地与云端候选时，把**按名字判定**的本地路由排到链首（只重排、不删、不裁决） | `true` |

- **未钉定即 403**：链为空时 refine/mutate/ask 一律 403，**不会退回宿主主模型**（旧行为是静默沿用 `assistant.*` 与宿主当前选择，那往往就是最贵的云端旗舰）。`GET /ops/providers` 同时报 `unconfigured:true`，面板把三个按钮与输入一起禁用，并在块内给一行「该去哪配」的引导，而不是给一堆禁用下拉。
- **链外一律 403**：面板下拉只列链上条目（不再打宿主 `llm.listProviders()`，也就没有「沿用设置页」这个误导选项）；选了链外组合时服务端拒收并把链上真值告知回去。
- **本地/云端只是标记**：`isLocalRouteName(provider, model)` 靠 `LOCAL_NAME_RE`（local/ollama/lmstudio/vllm/gguf/npu/self-host…）与 `QUANT_RE`（`iq2_xs`、`q4_0`、`:8b`、awq/bnb/4bit…）识别，实测两条真在用的本地路由（provider `local-35`、model `qwen3.8-flash-iq2_xs`）都命中，而 `deepseek-account/deepseek-v4-pro` 不命中。判定结果只用于排序与候选后面的「本地 / 云端」标签，**不参与能不能用的裁决** —— 避免命名误判直接拒掉合法路由。
- **传输失败沿链降级**：一条路由报错/超时/空输出即判死，切链上下一条（每条各享全额 `timeoutMs`，同 prime-memory 的 ADR-0004 语义）。回执带 `route` 与 `routeIndex`，客户端只在 `routeIndex > 0` 时往输出区补一行「已降级到链上第 N 条路由」。
- **最坏调用数**：单条路由内保留 0.7.9 的三轮格式打回，外层再沿链降级 → 最坏 `链长 × 3` 次调用。默认链只有一条时就是 3 次，与 0.7.9 同。

**回答分两区（v0.7.9）**：模型这一次的输出形状是 `{"thinking":"…","changes":[…],"answer":"…"}` —— `thinking` 渲染成低一档灰字的**思考区**（`--dsw-alias-label-tertiary`，模型没给就整块缺席、不留空框），`answer` 与改动条数、体检提醒渲染成**输出区**，输出区按 ok/warn/bad 三档取左边条颜色。

**校验不再上按钮（v0.7.9）**：`validateBoard` 是零 token 的纯本地体检，现在**随每次回答自动跑**，结论只在「有硬错或有提醒」时落进输出区，顺利通过时不再占一行。`POST /ops` 的 `op:"validate"` 路由保留给外部消费者与单测。

**输出不合格 → 打回重试（v0.7.9）**：`validateProposal` 先判模型输出吃不吃得下 —— 非对象 / 缺 `changes` 数组 / 条目不是对象 / `kind` 非 `add|edit|remove` / `edit|remove` 指认板上没有的 id / `add` 缺 title 或 title 过长 / `edit` 空转 / `status` 非枚举 / `percent` 越界 / `order` 非数字 / 问询没给 `answer`。任一项不过，就把逐条原因贴回原提示**重新要一次**（`withOpsFeedback`），最多 `OPS_MAX_ATTEMPTS = 3` 轮（一次原始 + 两次打回）；三轮仍不合规则 **502 且板 revision 一次都不动**——不再有「丢弃非法条目、落盘其余」的半应用。两条**不**打回的护栏：条数超 8 走截断（可部分交付，不为格式多烧一次 token），问询硬塞的 `changes` 直接丢弃。回执带 `attempts`，客户端只在 `>1` 时往输出区补一行「打回重问了 N」。

选模型口径（v0.8.0 收紧）：候选只来自上面的白名单链，不再读宿主 `llm.listProviders()`；`configured` 回的是链首路由，`host` 另给宿主当前选择只作展示。落盘走同一条 `callAssistant → parseProposal → validateProposal → applyChanges(origin:'ops')` 通道：改动截 8 条、非法输出整条打回、未钉定与链外选择返 403。`origin:'ops'` 不算「主模型同步过这块板」，催办计时不被侧边栏操作抹平。

**整块开关 `ops.enabled`（v0.7.2，默认开）**：关掉后 `GET /ops/providers` 直接报 `disabled:true`，客户端据此把「LLM 操作」块整块收起（不是一堆禁用按钮，也不是报错）；`POST /ops` 的 refine / mutate / ask 一律 **403**，唯独 `op:"validate"` 这条路由照常 200 —— 它是零 token 的本地板面体检，与花不花钱无关（v0.7.9 后面板上已无此按钮，路由只为外部消费者与单测保留）。该键与 `download.*` / `toolGloss.*` / `notifyMajorChanges` 同级：逐叶子 `.volatile()`、`DEFAULT_CONFIG.ops`、`flatSection('ops', …)` 三处齐全。表单入口从 **v0.7.5** 起真的存在（见下一节）；开关关掉时服务端的 403 / `disabled` 判定是即时的，客户端块的隐去靠一次轮询重探（最多 15s），无需重加载页面。

模型选择面从 **v0.8.0** 起归本插件自己（上一段旧说法「不提供 defaultProvider/defaultModel 覆盖、由宿主选择器承担」已被本次改判推翻 —— 当时担心的是第二套模型配置面，而真机证明「沿用宿主选择」的实际后果是默认拉到付费旗舰）。

**v0.8.1：整条链改在设置面里编。**形态照 dsh-prime-memory 的「全局默认链」：设置页「LLM 操作与队列提醒」卡内是一张统一列表 —— 第 1 行主路由、其后为有序回退链，每行两个下拉（供应商 / 模型）加上移、下移、删除，底部「+ 添加回退路由」与「清空链」，再挂一行「实际链」只读预览（带 本地 / 云端 标注，与动板时的裁决同一口径）。一次改动提交 `routeProvider` + `routeModel` + `fallbacks` 三个键，不留「主路由已改、降级链还是旧的」的半截状态；不成对的行（只选了供应商没选模型）不入库。链长上限 6 行（含主路由），到顶后添加按钮禁用。

候选数据源是新增的 `GET /ops/catalog`：供应商目录走宿主 `llm.listProviders()`，模型清单走逐家 `llm.listModels(provider)`（内置适配器读本地快照不触网，仍加 4s 限时与 60s TTL 缓存）。**该家不供清单、报错或超时时，那一行降级为手输框**（回执里带 `modelsAvailable:false`）—— 只给下拉会让不供列表的第三方适配器把整个编辑器填不了。当前值不在目录里（手写配置、或该渠道刚被删）时也会补一个标着「不在册」的选项回显，不让它静默消失。

`ops.fallbacks` 也标了 `.volatile()`（宿主成文规则：数组可以作为 volatile 值，只要在固定对象路径上且外面没包着别的 volatile；`ops` 节本身未标，所以 `ops.fallbacks` 合法）。写入必须走 `scope.mutate` 的叶路径，嵌套组整组铺回仍会被 `settings/rejected` 拒。手写 yml 这条路照常有效（数组本来就只能这么维护），例：

```yaml
# 条目 id 是宿主注册名（= 本插件的路由基名 progress-union），不是 npm 包名。
# 写成 dsh-progress-union 会被宿主无视：配置看上去在，实际读不到。
- id: progress-union
  name: dsh-progress-union
  config:
    ops:
      routeProvider: local-35
      routeModel: Qwen3.6-35B-A3B
      fallbacks:
        - { provider: strata, model: qwen3.8-flash-iq2_xs }
```

**v0.9.0：计划文档进 ops 原料 + 换 provider 时模型跟着走。**

- **以计划为纲的细化/问询现在真能读到文件**。本仓早就有 `scanPlan` / `parseChecklistMarkdown` 这套原料机器（原本只喂观察者），ops 此前没接——所以用户写「以 `….agents\plans\<slug>\tasks.md` 为纲再细化」时，模型只能答“这是咨询、不执行”，因为它确实只拿到板子清单。现在 refine / mutate / ask 三路都会把**未完成任务的原文与编号**（带 Phase 分组 + `spec` 大纲）作为 `<plan>` 段喂进去，上限 40 行 / 6000 字，已勾选项不再作为未完喂入。
- **指令里点名即生效**：只认 `.agents/plans/<slug>/…` 形态（反斜杠与正斜杠都吃，不把普通英文词当 slug）。点名落空则回退到板子已绑定/自动选的计划，**不静默换成别的计划也不抛错**；`planSync=off` 时不注入且报 `reason:'disabled'`（与 `not-found` 区分）。
- **grounding 必须可见**：回执带 `plan` 元信息，输出区在喂成功时报「已按纲 `<slug>/<file>` · 勾选 12/30 · 已列未完 40」、落空时报「本次没拿到计划原料（点名落空或计划面已关）」。不这样用户就无法区分「没喂文档」与「喂了但答不上」。
- **细化提示词同时要求深度排期**：有 `<plan>` 段时以其为记录大纲，从未完项导出拆分、**按 Phase 顺序排列（依赖先行）**、标题前缀标出批次（如 `Phase 2 · …`），并不主动造计划外的工作。
- **修一个错配串 bug**：链编辑器里换供应商以前只写 provider、model 原样留着（上一个 provider 的模型名），配出必然调用失败。现在：新 provider 清单里还有当前值就保留，否则**预填该家第一个模型**，拿不到清单则清空（逼重选，不留错值）。

## 设置页开关（v0.7.5 表单入口，v0.7.6 写面修正，v0.7.7 脏位修正）

设置页里的「进度板」分节（宿主把本插件的 composition entry 直接当成一个独立设置节，导航文案 = `setTitle`）现在共 6 组：除原有的辅助 LLM / 观察者 / 官方 todo 同步外，新增两张：

- **下载感知与工序**：`download.enabled`（关掉即观察块不出 `⬇` 行、快照 `download.active` 恒为 false）、`download.showSubBar`（不再下发 download 字段）、`download.markBackground`（后台徽标）、`download.ttlMs`（一次下载算「还在跑」的窗口），以及 `toolGloss.enabled` / `toolGloss.softNarrate` / `toolGloss.maxLen`（关掉后「最近动作」逐字退回 0.6.x 的 `name×count`）。
- **LLM 操作与队列提醒**（v0.8.3 起取消默认折叠、v0.8.4 起排在本节第一张）：`ops.enabled`（整块开关）、**模型路由链编辑器**（v0.8.1：主路由 + 有序降级链，行级下拉/增删/排序；v0.9.0：换 provider 时模型自动预填或清空）与 `notifyMajorChanges`（结构性变更是否落输入队列）。

开关类拨完即落盘，数字类进草稿、点「保存」提交。**v0.7.6 前这里全是坏的**：宿主 `ConfigForm.set(field, value)` 只支持**顶层标量**（它把 path 拼成单段 `[field]`），而 `isVolatilePath` 对 `path:["ops"]` 要的是组对象自己带 volatile——本插件按表单生成规则只在**叶子**上标，所以嵌套组的整对象写回一律 `settings/rejected: Config field "ops" is not volatile`（UI 表现为「保存失败」+「有未保存的改动」）。现在嵌套组走 `scope.mutate([{ op:'set', path:[group, key], value }])` 的**叶路径**（老宿主无 `mutate` 时才退回整组 `set`）；`test/settings.test.mjs` 把「设置卡实写的每条路径 ∈ volatile 叶子」钉成回归闸。**v0.7.7** 再把脏位改成「草稿值 ≠ 存值」——开关拨完即落盘，快照追平后不该再算未保存（否则「已保存」与「有未保存的改动」会并存，「保存」永远可点、还会重写同值）。

两个已经踩实的坑：**一** 叶路径只写用户真正动过的字段，顺便避免了旧写法的隐患——`assistant.apiKey` 是 `role('secret')`，快照里只有脱敏值，整对象铺回一旦成功就是用脱敏串盖掉真密钥；**二** 从 profile 的 `cordis.patch.yml` 手工覆盖时，条目 `id` 必须是插件自身 `insert:` 里的 **entry id**（本插件 = `progress-union`），写成包名或 `dsh-external/<包名>` 会整段静默不下发（不报错，只是配置始终是默认值）；且同层覆盖**按顶层键整体替换、不深合并**。

## 设置页 / bundle 卡尾的 star 行（v0.14.0）

内联 star 面板（`window.__StarPanel`）此前只挂在右侧进度面板底部；v0.14.0 起同一个挂载点也进**主设置分节**（`settings.section`）与**插件详情页配置卡**（`plugins.bundle.config`）——两个座位共用 `ProgressUnionSettings`，一处插入即覆盖两处，没有第二套实现、也没有第二个收敛键。收敛键仍是 `dsh.star.progress-union.v4.supported`：在任一面点过「我已支持」，三面同时收敛成「仓库地址 + 💬 issue」（`test/star-panel.test.mjs` 与 `test/settings.test.mjs` 各钉一半）。版本侧同步加固：`scripts/star-version.mjs --check` 现在同时校验 `dsh.plugin.json` 与 `package.json` 同版本，双清单漂移即退码 1；`prepack` 已接线，日常 `npm pack` / `npm publish` 都会先派生再校验。

## 重大变更落输入队列（v0.7.0）

用户在面板直接改板（或经侧边栏 LLM 操作改板）导致**结构性**变化（add / remove / `order`）时，插件把这件事递到模型的收件队列，而不是等下一次审查才发现板变了：

- 回合正在跑 → `agent.steer(msg)`，本回合 nearest step 就消费（在 dsh-input-traffic 里是黄档，可编辑可撤回）；空闲 → `agent.followup(msg)`，下一轮消费。
- 消息 `role:'user'` + `source:{kind:'user', producer:'dsh-progress-union', rev}`，正对 `isHumanSteer` 的采信条件，因此它被当「人插的话」而不是插件自说自话。
- 正文裹 `<progress-major-change rev="N">`：变更行 + 当前清单 + 「不要按旧顺序推进，动手前先用 progress_update 对账」，模型不必重新拉板。
- **幂等**：同 `rev` 不重投，同回合只提一次（新回合可再提），所以连续改三次板不会在队列里留三条。`notifyMajorChanges=false`、板未启用、没有活着的 agent 时一条都不发；派发失败只记日志且**不退回 `followup` 补发**，绝不让改板本身失败。
- **与客户端 wake 不叠加**：面板“新增任务”原本还会另发一条 wake 消息（0.6.x 就有的客户端通道）。`/action` 回执带两个布尔：`notified`（本回合真的投了一条）与 `noticeMerged`（同 rev / 同回合已被合并），**两者任一为真客户端都不再补发** —— 同一次改板在队列里只留一条带 `<progress-major-change>` 的正式提醒；只有服务端压根没递（关板 / 无活 agent / 开关关掉 / 派发失败）时，wake 行为才逐字退回 0.6.x。
- **黄档靠宿主渲染**：实测（沙箱宿主 0.2.2-rc.5）steer 进去的条目在 `dsh-input-traffic` 里是 `data-tier="next"`、标签「插话中」，但只给「收回排队」（可撤回、不可就地编辑），可编辑的是 `later` 绿档条目；工具长时间执行时 `agent.status` 可以不报 `running`，那一笔就会走 idle 分支的 `followup`（绿档）。插件只决定投递通道，档位外观归宿主。

## 工序可解释（v0.7.0）

三层，全部在本插件内部实现：**不注册 act、不挂 tools.guard、不做 autoEventize**，与 dsh-better-tooluse 没有任何运行期关系（不读它的状态、不共享事件），零新增依赖。

1. **规则表**：`describeToolStep(name, argsRaw)` 把一次工具调用翻成人话。命令型按首段首词二跳分派（`git clone`→克隆仓库、`npm ci && npm test`→按锁文件装依赖、`docker build`→构建镜像），另有约 70 条首词表；文件类只留路径末段；`apply_patch` 从 `*** Update File:` 反推被改文件；`run_code` 递归解 `tools.xxx(`；猜不出退回 `key=value`，全空返回空串。
2. **结果回显**：`tool/result` 按 callId 对齐，写 `resultDigest(text, failed)`（≤60 字，区分「结果：」/「失败：」/「失败（无输出）」）。观察块「最近动作」、todo 校对输入、助手审查输入三处统一成 `Bash 跑测试 → 结果：188 passed in 6.4s`。
3. **叙述纪律**：systemPrompt 观察块尾部追加一行静态提示「每步工具前用一行写清「▸ <动作> → <本步目的>」」，`toolGloss.softNarrate=false` 可关。不做 pre-step 逐条注入。

`toolGloss.enabled=false` 时三处渲染逐字退回 0.6.x 的 `name×count → name` 串。

## 配置键一览（0.18.0）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| ops.boardCharBudget | 8000 | /ops 提示词里板面的字符预算（下限 1200）。与问题相关的命中项先占额度，其余按 order 填，未入选项折成一行 id。 |
| ops.tidy.auto | false | 后台自动整理。关着时只把建议存进 pendingTidy 供面板一键应用；开着时直接落盘且可撤销。 |
| ops.tidy.everyMs | 120000 | 后台整理扫描节流（0 = 每次观察者渲染都算一遍，测试用）。 |
| ops.thinkingEffort | 空串 | 思考强度：空/off/low/medium/high；空表示不带推理字段，回执给 effort 与 reasoning。 |
| assistant.allowRemove | false | 自动改板是否允许删除。关着时 observer 助手的 remove 一律丢弃并报 dropped-removes:N。 |
| todo.maxMirrorItems | 0 | 官方 todo 镜像条数上限；0 = 跟随单次改动上限 50。超出部分的 done **只隐藏、不删板**（让位），逐条明细在 snapshot.mirrorReport.evicted / evictedTotal 里报，面板与观察块同口径；不是删板依据。 |
| ARCHIVE_KEEP_VERSIONS / ARCHIVE_KEEP_DAYS | 30 / 7 | 归档保留（常量，不是配置）：7 天内全留，超期只留 head 与 head-1。 |
