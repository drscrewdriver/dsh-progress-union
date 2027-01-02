# 更新日志

本项目的所有值得记录的变更都写在这里。版本号遵循语义化版本。


## 发布通道（dist-tags）

<!-- channel-table:begin 由 _tools/channel-coverage.mjs --write-table 生成，勿手改 -->
| 通道 | 目标版本 | 状态 |
|---|---|---|
| latest | 0.26.53 | latest |
| fixed | 0.26.53 | live |
| nolatest | 0.26.2 | frozen |
| rc | 0.26.52-rc.1 | live |
| next | 0.26.52-rc.1 | live |
<!-- channel-table:end -->

## 0.26.57 (2027-01-02)

### Changed

- **板状态改为插件自有文件**：`$DSH_HOME/dsh-progress/board.json`（整板快照、tmp+rename 原子写；不再写宿主 KV 的 `storages/progress_union`）。首次启动若新文件不存在而旧 KV 目录存在，从 `storages/progress_union/sessions/*.json` 全量迁入并写 `.migrated-from-kv` 标记；旧目录保留为只读回退。
- **进度/统计文件归位**：`PROGRESS_FILE` → `dsh-progress/progress.json`、`STATS_FILE` → `dsh-progress/stats.json`；旧根 `dsh-progress.json` / `dsh-progress-stats.json` 存在且新文件缺失时一次性复制到新根（旧文件不动）。`readFileTasks` 跳过插件自有文件（board/progress/stats）。
- **`dsh.dataDirs` 升级 v3**：三区域 `progress-union-data`（dsh-progress，config，带凭据/日志 exclude）、`progress-union-archive`（dsh-progress-archive，config）、`progress-union-diag`（progress-union-diag，cache）。validator `--strict` ok（3 areas，0 error / 0 warning）。
- 测试：新增 `test/datadir.test.js`（迁移/新根读写）；测试进程用 `--import ./test/setup-env.mjs` 隔离 DSH_HOME；全量 `npm test` 738/738 通过。

## 0.26.56 (2027-01-02)

### Added

- **`dsh.dataDirs` 协议 v2 声明**：`package.json` 的 `dsh` 字段新增机器可读数据目录声明，供备份/迁移/同步工具自动发现进度板数据。区域 `dsh-progress-data`（`root: "dshHome"`、`path: "dsh-progress"`、`role: "config"`）与 `dsh-progress-archive-data`（`root: "dshHome"`、`path: "dsh-progress-archive"`、`role: "config"`）；仅静态元数据，不改存储逻辑/配置/工具。注：KV 后端 `$DSH_HOME/storages/progress_union` 属协议 §5.13 保留路径，不能声明；根级单文件 `dsh-progress.json`、`dsh-progress-stats.json` 无法用目录条目表达。验证：`npx dsh-data-dirs@latest validate package.json --json` → `ok: true, protocolVersion: 2, areas: 2`，0 error / 0 warning。
- **只读硬监工（0.26.56）**：纯状态机 `src/supervisor.ts` → `supervisor.js` 观察 turn/step/tool/output、`agent/status`、`subagent/descriptor` 与 assistant 重试事件，区分 running / watching / retrying / stalled（stream-silent 或 agent-idle-turn-open）/ ended。
- prompt context `progress-union-supervisor`（order 65）只陈述 ≤ `sectionMaxChars` 的事实，不催办、不 followup；`supervisor.enabled=false` 逐字恢复无注入。
- 只读路由 `GET /progress-union/supervisor?sessionId=` 返回 `{ ok, enabled, phase, sessions }`，未知/非法 sessionId 返回空 sessions 不抛错；板快照在顶层与每项附加 `supervisor: { phase, stalledMs }`（关闭时零形状变化）。
- `turn/end` 默认旧行为不变；`supervisor.holdOnBackground=true` 时后台长工具/子代理信号让任务进入 watching，由 4s sweep 的 `tick()` 在静默 `quietGraceMs` 或 `bgWatchMaxMs` 超限后调 `endTask`。source 锚：`src/host/time-engine.ts`、`src/host/bindings.ts`、`src/host/routes.ts`、`src/index.ts`。
- 测试：`test/supervisor.test.mjs` 10 项纯状态机路径 + `test/supervisor-host.test.mjs` 6 项 harness 集成；全量 `node --test test/*.test.mjs` 736/736 通过。

### Fixed

- **goal 续轮在 pre-step 被误判孤儿（续轮消息被剥离 / 整步 reject、连烧 25 轮预算）**：见 0.26.52-rc.1——身份栅栏改为按「当前目标 + 当前轮次」自愈收养；孤儿剥离后仅剩上下文提醒时整步 reject；`turn/end blocked` 且无 `step/start` 的续轮立即标 `blocked`（Blocker 含「续轮异常」），不再自动重排。
- **`fixed` 通道随 `latest` 前进**：registry 上 `fixed` 停在 0.26.48，与本仓登记的语义（2026-12-17 起随 `latest` 前进）不符；已重指到 `0.26.49`，`_tools/channel-registry.json` 的 target 与上方通道表同步更新，`node _tools/channel-coverage.mjs --only dsh-progress-union --check` 全绿。

## 0.26.55 (2026-12-27)

**正式版**：与 `0.26.55-rc.1` 同构建转正（代码一致，经 rc 通道验证）。

### Changed

- **DSH 0.4.0 适配（rc 预发布）**：`engines.dsh` 与 `@deepseek-ai/dsh-*` peer 上界抬到 `<0.5.0-0`，纯声明面变更，无运行时行为变化。

## 0.26.54 (2026-12-26)## 0.26.54 (2026-12-26)

### Fixed

- **板关闭但仍有条目的会话 staleMin 恒为 0（暂停会话被看板当成永远运行中）**：`staleOf` 原先只在 `state.enabled === true` 时用 `state.updatedAt` 计时；`/progress off` 或面板暂停后 `enabled=false` 且回合不再 active，参照点归零 → `staleMin` 永远 0。现在只要板里还有条目就按 `updatedAt` 照常计算陈旧分钟数，与 `buildAnchor` 仍发布 summary/items 的行为一致；dsh-union-taskboard 等消费方据 `staleMin` 把停滞未完成的会话归入搁置区停滞条。回归测试：`test/time-engine.test.mjs` 新增 `enabled:false` + 条目的用例。

## 0.26.53 (2026-12-26)

**修复：betterSidebar 服务替换后进度板页签重绑（不再停在旧服务或丢失页签）。**

- `src/client/index.ts`：进度板页签改经 `ctx.inject` 订阅 `betterSidebar` 作用域；首启已有服务、晚到或被替换时都注册到当前服务，服务撤回时恢复 native 页签并释放注册；旧作用域清理带归属守卫，不误删新服务的注册。
- 测试：新增 `test/client-surface-rebind.test.mjs`，覆盖服务撤回、直接替换、重复回调不重注册与旧作用域清理时序。

## 0.26.52 (2026-12-22)

**正式版封顶：续轮身份栅栏自愈 + 续轮异常标记。**

### 本轮内容
- **pre-step 身份栅栏自愈**：goal 续轮消息来源绑定「当前目标 + 当前轮次」（goalId 匹配、phase=active、activation=armed、round 等于 roundsStarted 或 currentRound）即为合法续轮；内存 `attempt` 丢失、被误标 stale 或与消息漂移时不再把真轮次当孤儿剥掉，而是重建 attempt 并放行。此前漂移时会把 goal 消息从 decision 摘掉、只留运行环境提醒给模型（模型答「没有具体任务」，回合还记成正常完成），下一轮起剥离后为空被整步 reject（turn/end blocked），直到 25 轮预算烧完。
- **孤儿轮次剥离后仅剩环境提醒 → 整步 reject**：剥离后若剩余消息只有 `agent-instructions` / `runtime-context` / `skill-catalog` 三类上下文提醒，绝不 enter（不让模型只看环境不见任务）；有真实用户消息或其它业务消息时仍只摘孤儿、不连坐。
- **续轮异常标记**：goal 派出的回合若 `turn/end` 为 `blocked` 且本回合没有任何 `step/start`（进入模型步前就被宿主拒绝），立即把目标落 `blocked` 并写明「续轮异常：第 N 轮在进入模型步前被宿主拒绝（turn blocked，无 step），已停止自动续轮；排查后可用 /progress-goal resume 重试」，不再在 idle 边沿重排下一轮——同一故障从「烧完 maxRounds」收敛为 1 次可见异常；走过模型步的 blocked 回合不误标。

### 兼容性
回 latest 与 Latest 徽标；`fixed` 通道随 latest 前进到 0.26.52，`rc` 与 `next` 通道保留 0.26.52-rc.1。


## 0.26.52-rc.1 (2026-12-22)

**RC 1/1 — 续轮身份栅栏自愈 + 续轮异常标记。**

### 本轮细分
- **pre-step 身份栅栏自愈**：goal 续轮消息来源绑定「当前目标 + 当前轮次」（goalId 匹配、phase=active、activation=armed、round 等于 roundsStarted 或 currentRound）即为合法续轮；内存 `attempt` 丢失、被误标 stale 或与消息漂移时不再把真轮次当孤儿剥掉，而是重建 attempt 并放行。此前漂移时会把 goal 消息从 decision 摘掉、只留运行环境提醒给模型（模型答「没有具体任务」，回合还记成正常完成），下一轮起剥离后为空被整步 reject（turn/end blocked），直到 25 轮预算烧完。
- **孤儿轮次剥离后仅剩环境提醒 → 整步 reject**：剥离后若剩余消息只有 `agent-instructions` / `runtime-context` / `skill-catalog` 三类上下文提醒，绝不 enter（不让模型只看环境不见任务）；有真实用户消息或其它业务消息时仍只摘孤儿、不连坐。
- **续轮异常标记**：goal 派出的回合若 `turn/end` 为 `blocked` 且本回合没有任何 `step/start`（进入模型步前就被宿主拒绝），立即把目标落 `blocked` 并写明「续轮异常：第 N 轮在进入模型步前被宿主拒绝（turn blocked，无 step），已停止自动续轮；排查后可用 /progress-goal resume 重试」，不再在 idle 边沿重排下一轮——同一故障从「烧完 maxRounds」收敛为 1 次可见异常；走过模型步的 blocked 回合不误标。

### 兼容性
rc/next 通道预发布，不影响 latest（0.26.51）与 Latest 徽标；正式版另行收口。

## 0.26.51 (2026-12-22)

> **已知问题（异常版本，已在 0.26.52 修复，请升级）**：本版 pre-step 身份栅栏在内存 `attempt` 漂移时会把 goal 续轮消息误当孤儿剥离（模型只收到运行环境提醒、答「没有具体任务」；后续轮次剥离后为空被整步 reject，`turn/end blocked` 无 step，直到烧完 `maxRounds` 25 轮预算）。0.26.52 已改为「当前目标 + 当前轮次」自愈收养、仅提醒整步 reject、无 step 的 blocked 立即落 `blocked` 并标「续轮异常」。

**正式版封顶：设置项更名移位 + 换目标重算预算。**

### 本轮内容
- **`goalMaxRounds` 设置项更名为「总目标轮次预算上限」并移到设置卡最后一行**（英文 `Total goal round budget cap`）：同一会话同一时间只有一个目标，旧「单目标」措辞易被读成可并存多个目标。提示同步说明：`/progress-goal edit` 换成不同目标文本 = 目标切换，按当前设置上限重算预算（`roundsStarted` 清零、新 goal id、phase=active、armed，不继承旧目标的已用轮数/阻塞/完成态）；同一目标文本的 edit 不算切换、不重算。当前目标可用 `/progress-goal budget <n>` 指定数量调整预算（上限仍为该设置值，范围 1–100、默认 25）；调低设置仍立即压低已有目标。

### 兼容性
回 latest 与 Latest 徽标；`fixed` 通道随 latest 前进到 0.26.51，`rc` 与 `next` 通道保留 0.26.51-rc.1。


## 0.26.51-rc.1 (2026-12-22)

**RC 1/1 — 设置项更名移位 + 换目标重算预算。**

### 本轮细分
- **`goalMaxRounds` 设置项更名为「总目标轮次预算上限」并移到设置卡最后一行**（英文 `Total goal round budget cap`）：同一会话同一时间只有一个目标，旧「单目标」措辞易被读成可并存多个目标。提示同步说明：`/progress-goal edit` 换成不同目标文本 = 目标切换，按当前设置上限重算预算（`roundsStarted` 清零、新 goal id、phase=active、armed，不继承旧目标的已用轮数/阻塞/完成态）；同一目标文本的 edit 不算切换、不重算。当前目标可用 `/progress-goal budget <n>` 指定数量调整预算（上限仍为该设置值，范围 1–100、默认 25）；调低设置仍立即压低已有目标。

### 兼容性
rc/next 通道预发布，不影响 latest（0.26.50）与 Latest 徽标；正式版另行收口。

## 0.26.50 (2026-12-22)

**正式版封顶：4 个 rc（rc.1–rc.4）逻辑细分后收口。**

### 本轮内容
- **progress-goal 默认预算收到 25 轮，并新增可热调上限 `goalMaxRounds`**：volatile 配置叶子（整数 1–100，默认 25，设置页有数字输入，`DEFAULT_CONFIG` / `Config` / 面板 fallback 三处默认同步）。它同时是新目标默认预算与 `/progress-goal budget` / 旧状态归一化的当前上限：调低立即压低已有目标（`roundsStarted` 已超上限时下一次驱动落 `blocked`，理由含「达到预算上限 N 轮」，不重置轮数）；调高只影响新目标与后续 `budget`，旧目标保持原值、需手动 `budget` 加回；非法值回落 25、运行期 >100 截到 100。
- **goal 轮快照去重**：`<progress-board-snapshot>` 去掉逐轮递增的 `[陈旧 N 轮]` / `最早 N 轮未动`，改为稳定 `[陈旧]`；板面与上轮逐字相同时本轮清单只发一行 `同第 K 轮` 指针，快照变化立即完整、未变每 5 轮重锚、goalId 变化/重启首轮完整；Objective、Round、开轮先清段、段预算、推进/收尾规则每轮保留。**S 快照离线估算**（2026-12-21 21:08 会话样本）：81 轮 goal 消息中快照字符 420,607 → 约 136,000（约 -57%；完整 28 次、紧凑 53 次），非真机 token 计数。
- **lean 观察块结构门 + 催办内联**：`id:status` 排序指纹变化（新增/删除/status 翻转）立即重渲染；rev 变但只改 percent/current/next/note/标题时走 `emitSalience` + `refreshMs×3` 天花板，窗口内复用旧文本。删除独立 `progress-union-nudge` context（注册 7→6），lean 且滞后时在观察块（重）渲染时把 `<progress-nudge>` 行并入同一块；lean 标签去掉 `synced`，`full` 输出/行为不变。**S 快照离线估算**：187 条带 observer 快照按结构指纹 + 300s 天花板回放，保留 33/187 条、93,197 字符（-83%，乐观上限）；118 次 rev 变化中 87 次只改同状态文本、15 次行未变。

### 兼容性
回 latest 与 Latest 徽标；`fixed` 通道随 latest 前进到 0.26.50，`rc` 通道保留 0.26.50-rc.4。

## 0.26.50-rc.4 (2026-12-22)

**RC 4/4 — 文档与 BDD 镜像收口。**

### 本轮细分
- README 补 `goalMaxRounds` 配置行与 YAML 示例，重写观察者 lean / 显著性门与 goal 快照去重三节；CHANGELOG 记录本轮四组改动；受影响切片的 BDD 影子镜像哈希随源码刷新（46 切片全对齐）。

### 兼容性
rc 通道预发布，不影响 latest / 通道表 / Latest 徽标；正式版 0.26.50 最后封顶。

## 0.26.50-rc.3 (2026-12-22)

**RC 3/4 — lean 观察块结构门与催办内联。**

### 本轮细分
- lean 观察块按结构指纹 `id:status` 门控：新增/删除/status 翻转立即重渲染；rev 变但只改 percent/current/next/note/标题时走 `emitSalience` + `refreshMs×3` 天花板，窗口内复用旧文本。删除独立 `progress-union-nudge` context（注册 7→6），滞后催办 `<progress-nudge>` 行在观察块（重）渲染时并入同一块；lean 标签去掉 `synced`，full 输出/行为不变。S 快照离线估算：187 条带 observer 快照保留 33/187 条、93,197 字符（-83%）。

### 兼容性
rc 通道预发布，不影响 latest / 通道表 / Latest 徽标；正式版 0.26.50 最后封顶。

## 0.26.50-rc.2 (2026-12-22)

**RC 2/4 — goal 轮焦点快照稳定化与去重复用。**

### 本轮细分
- `<progress-board-snapshot>` 去掉逐轮递增的 `[陈旧 N 轮]` / `最早 N 轮未动`，改为稳定 `[陈旧]`；板面与上轮逐字相同时本轮清单只发一行 `同第 K 轮` 指针（未变连续满 5 轮重锚一次，防压缩丢窗），goalId 变化/重启首轮完整；Objective、Round、开轮先清段、段预算、推进/收尾规则每轮保留。S 快照离线估算：goal 快照字符 420,607 → 约 136,000（约 -57%，完整 28 次、紧凑 53 次），非真机 token 计数。

### 兼容性
rc 通道预发布，不影响 latest / 通道表 / Latest 徽标；正式版 0.26.50 最后封顶。

## 0.26.50-rc.1 (2026-12-22)

**RC 1/4 — progress-goal 预算上限 `goalMaxRounds`。**

### 本轮细分
- 单目标轮次预算默认从 256 收到 25，新增 volatile 配置叶子 `goalMaxRounds`（整数 1–100，默认 25）：`DEFAULT_CONFIG` / `Config` schema / 设置面板三处默认同步；新目标默认取该值，`/progress-goal budget` 与旧状态归一化都以它为上限（调低立即压低已有目标，调高只影响新目标与后续 budget）；非法值回落 25、运行期 >100 截到 100。设置页数字输入可热调。

### 兼容性
rc 通道预发布，不影响 latest / 通道表 / Latest 徽标；正式版 0.26.50 最后封顶。

## 0.26.49 (2026-12-19)

**修复：板项标题等用户文本里的 `{{...}}` 被宿主当成提示词变量，让每轮装配抛 `malformed prompt variable reference`、回合直接中断。**

- `src/host/bindings.ts`：新增注册壳 `literalPrompt()`，插件注册的 1 个 section（`progress-union-policy`）与 6 个 context（user-edits / kickoff / resume / observer / nudge / goal-checkpoint）全部显式声明 `interpolate: false`；宿主按字面文本渲染，不再扫描 `{{variable}}`。
- 原文逐字节到达模型：不删字、不转义、不插不可见字符；`{{ position: 'relative', display: 'inline-flex' }}`、`{{model}}`、`{{}}`、未闭合 `{{` 均原样保留。
- 回归测试 `test/bindings.test.mjs`：七处定义 `interpolate === false`，且 `text()` 与含敌意载荷的原文严格相等（宿主 `renderContextSections` 另做真机冒烟：带标志原样返回、不带标志复现原异常）。

**修复：connect（`trae` / `workbuddy` 家族）API 异常时，`/progress-goal` 自动续轮不再越烧越多轮。**

- 新增 `src/host/connect-api.ts`（零依赖纯逻辑）：`isConnectProvider` / `isConnectApiAnomaly` / `extractAttemptFailure` / `connectApiBlockReason`；口径 = provider 家族前缀 + 结构化 `failure.code`（`ABORTED` / `CONTEXT_WINDOW_EXCEEDED` / `IMAGE_OFFLOAD_REQUIRED` 之外的失败码都算异常），不读上游易变文案。
- `src/host/time-engine.ts`：`request/header` / `model/selection` 跟踪会话当前 provider（同一会话中途切模型也跟得上），`assistant/attempt` 的 finish error 落回合级记录；`turn/end` **最终**为 `error` 且同回合命中时 `blockGoal` 落 `blocked` + 原因（`connect API 异常（trae:RATE_LIMIT），已停止自动续轮；修复后可 /progress-goal resume`），`roundsStarted` 不再增长；成功/取消/被恢复的回合只清记录不 block，随后 `idle` 与看门狗也不再派发。显式 `/progress-goal resume` 仍可重新点火。
- 识别只走会话事件，不依赖 `agent/request-error`（该 waterfall 会被 `dsh-session-guard` 短接）；`session/disposed` / `agent/disposed` 清理 provider 与失败记录两表。
- 回归测试 `test/connect-api.test.mjs`（纯逻辑矩阵、attempt stream 提取、原因文案 ≤200 字）与 `test/goal-connect-api.test.mjs`（trae 429 / workbuddy-global 403 / 502 / 非 connect / 豁免码 / 失败后 completed / provider 中途切换 / turn 不匹配 / 缺尝试事件 fail-open / resume 重新点火）。
- BDD 阶梯：新增切片 46（`src/host/connect-api.ts` → `bdd/host/connect-api.feature`，0.26.49），`0.26.48` 记为在阶梯外发布；锚点门禁改为比较 src 集合（允许追加切片）并支持 `skippedVersions`。

## 0.26.49-rc.1 (2026-12-19)

- 预发布：BDD 镜像 `bdd/host/connect-api.feature` 与本切片同 commit；正式版为同构建双发。

## 补发：0.19.0–0.26.0 的缺件包补救（`fixed` 通道）

0.19.0 起的每个已发布版本都缺 `plan-title.js`（`index.js` 从 0.19.0 就 import 它，`files[]` 从未包含），
装上即整插件不加载。npm 不允许重发同版本号，因此每个破坏版本发一个**只修打包面**的补丁版，
统一打在 `fixed` 标签上（`latest` 仍为 0.26.47，常规安装不受影响）：

> 安装：`dsh-progress-union@fixed` → 0.26.47。旧线可精确装 `@0.19.1`…`@0.25.1`。
> `nolatest` 是本通道的遗留别名（同一 0.26.47）；当前 granular token 被 npm 策略禁止 DELETE dist-tag
> （2FA 绕过限制，403），无法回收，保留不影响任何解析。

| 破坏版本 | 补丁版 | 与基线差异 |
|---|---|---|
| 0.19.0 | 0.19.1 | `files[]` 补 `plan-title.js`；版本号同步（client.js / dsh.plugin.json） |
| 0.20.1 | 0.20.2 | 同上 |
| 0.21.0 | 0.21.1 | 同上 |
| 0.22.0 | 0.22.1 | 同上 + `assert-pack` 换递归 import 版 |
| 0.23.0 | 0.23.1 | 同上 |
| 0.24.0 | 0.24.1 | 同上 |
| 0.25.0 | 0.25.1 | 同上 |
| 0.26.0 | 0.26.47 | 同上 |

验收：8 个包各自 `npm test` 586/586 绿、`assert-pack` 绿、仓根 `node --check` 绿；解包后入口
`import` 成功（35 个导出）；农场实测 0.19.1（0.2.1-rc.3 格）与 0.26.47（0.3.0-rc.1 格）冒烟均
`ok/A-fixed`；`npm pack dsh-progress-union@0.26.47` 与本地产物 shasum 一致（`e9167672…`）。
0.18.3 及更早不受影响（它不 import `plan-title.js`）。

## 0.26.48 (2026-12-18)

**bundle 列表磁贴图标改为「P2 里程碑旗」：旗杆 + 三角旗 + 完成勾圆，固定色底板。**

- 重写 `icon.svg`：底板 `#EEF3FF`（圆角方块 rx=14），图形 `#4F7CFF`（旗杆 `M21 12v40`、三角旗 `M21 14h23l-6.5 7.5L44 29H21z`、完成勾圆 cx43 cy45 r7）。
- `package.json`：新增 `"icon": "icon.svg"`（`files[]` 已含 `icon.svg`）。宿主 bundle 列表按 package.json `icon` 字段经 `<img>` 渲染磁贴，故磁贴用固定色而非 currentColor/主题令牌。
- 未改 `ProgressNavIcon`（右栏 guide / better-sidebar tab / 顶栏按钮共用字形）。

## 0.26.48-rc.1 (2026-12-18)

- 预发布：bundle 列表磁贴图标改为 P2 里程碑旗（icon.svg + package.json `icon` 字段）；正式版为同构建双发。

## 0.26.47 (2026-12-15)

**修复四个已发布版本共有的缺件包：`index.js` 从 0.19.0 起就 `import './plan-title.js'`，而 `files[]` 里从来没有它 —— 装上即整插件消失。**

- 症状（实测于 0.26.0 + 宿主 0.2.2-rc.5 农场格）：宿主只打一行
  `progress-union (dsh-progress-union): failed to import: ERR_MODULE_NOT_FOUND ... plan-title.js`，
  随后工具、斜杠命令、侧边栏页签、设置面**全部不出现**；农场 `smoke` 只报 `not-activated`，看不出是缺件。
  影响版本：**0.19.0 / 0.20.1 / 0.22.0 / 0.26.0**（首版发布至今的每一个含 `plan-title.js` 的版本）。
- 根因两层叠加：① `files[]` 漏项；② 旧 `assert-pack.mjs` 与仓内 586 条用例都查不出来——前者只比对
  `main` / `exports` / `dsh.*` **声明**，不展开入口自己的相对 import；后者直接 import 仓根文件（磁盘上有），
  从不走打包清单。
- 修复：`files[]` 补 `plan-title.js`；`scripts/assert-pack.mjs` 增加第二层断言——从入口出发**递归展开相对
  import**，把「宿主真会 require 到的文件」全部纳入清单比对（`package.json` 按 npm 无条件入包豁免）。
- 新增 `test/pack-manifest.test.mjs`（纯静态，不跑 npm pack）：入口可达的每个相对 import 必须被 `files[]`
  覆盖、且在磁盘上存在。红绿已自证：从 `files[]` 删掉 `plan-title.js` → 两处同时转红；加回 → 复绿。
- 验证：`npm run build` / `npm run typecheck` / `node scripts/assert-pack.mjs`（8 入口 + 29 相对 import）
  / `npm test` **588 通过 0 失败 0 skip**；农场格 `0.2.2-rc.5` 装 0.26.47 后 `smoke` 转绿。

## 0.26.0 (2026-12-15)

**TS 化收官：`src/index.ts` 只剩 Config schema 与 apply 装配（692 行），宿主全部行为搬进 15+ 个 `src/host/*` 域模块，全仓源码 <1000 行，`@ts-nocheck` 全仓清零。**

- 0.26.0 一次性搬出三刀的成果：goal 状态机与续轮驱动（`goal` / `goal-round`）、命令（`commands`）、HTTP 路由（`routes`）、
  侧边栏 ops（`ops` / `ops-llm`）、时间引擎（`time-engine`）、归档与诊断接线（`archive-wiring`）、观察注入面与回勾（`inject-face`）、
  kickoff 提醒（`kickoff`）、锚点双平面（`anchor-view`）、工具/命令注册（`bindings`）、板传输流（`board-flow`）、
  配置解包（`config`）、模块级纯函数（`runtime-pure`）。`src/index.ts` 6352 → 692 行；源码最大文件 `goal.ts` 954 行。
- `@ts-nocheck` 全仓清零（host/client/index），`tsc --noEmit` 0 错误；`src/plan-title.d.ts` 为仓根 `plan-title.js` 补类型落点。
- 行为零改动：586/586 用例绿，35 个导出与 `DEFAULT_CONFIG`/`Config` 与 0.25.0 逐项一致。
- 测试两处真源重定向（断言语义不变）：`rc4.test.mjs` 读 `host/ops-llm.js`（TODO_RECONCILE_SYSTEM），`client.test.mjs` 读
  `host/ops.js` 与 `host/config.js`（DEFAULT_CONFIG 断言改读新真源，schema 断言仍读 index.js）。
- R11 达成：`src/**/*.ts` 全部 <1000 行；仓根产物（index.js 590 / host/*.js 最大 938 / anchor.js 44）均 <1000。

## 0.25.0 (2026-12-15)

**plan 域与观察者投影搬进 `src/host/`：计划扫描/漂移/绑定/会话命名各自成域，观察者的档位与 refreshMs 投影独立成模块，`src/index.ts` 再减 871 行。**

- `src/host/plan.ts`（437 行）：`scanPlan`、plan 解析与漂移投影、`planSlug` 绑定，以及 0.19.0 的计划会话命名
  （`maybeAdoptPlanTitle` 与两张幂等 Set）。`planCache` / `planHintBySession` / `cwdBySession` 随域走，对外只多两个访问器
  `invalidatePlan(sid)` / `noteCwd(sid, session)` 收口原来的直接改表。
- `src/host/observer.ts`（766 行）：观察块投影 + 档位/`refreshMs` 去抖 + 显著性门 + 助手输入拼装；助手链、`planBrief`/`planDriftOf`
  等一律按参数注入，不复制第二份 prompt。
- `src/index.ts` 7223 → 6352 行（−871）；两个新文件都是真类型，`src/host/` 内零 `@ts-nocheck`。
- 行为零改动：586/586 用例绿（`plan*` + `observer` 90/90 单跑亦绿）；35 个导出与 `DEFAULT_CONFIG`/`Config` 与 0.24.0 逐项一致，
  `DEFAULT_CONFIG` 与 `Config` 两段源码逐字节相同。
- 顺带核过：临时去掉 `src/index.ts` 首行 `@ts-nocheck` 复核`TS2304/TS2552/TS2448/TS2454`（未解析标识符）为 0，随后恢复。

## 0.24.0 (2026-12-15)

**板域与 todo 镜像搬进 `src/host/`：写板引擎、撤销环、写板收据与 prune/tidy 计划各归其位，官方 todo 镜像另起一模块，`src/index.ts` 再减 906 行。**

- `src/host/board.ts`（929 行）：`applyChanges` / `undoBatch` / `applyOneChange` 与板状态、写板收据、撤销环纯函数。写板入口全部依赖注入
  （`createBoardOps({ states, now, ensureState, persist, publicSnapshot, notifyAnchor, … })`），`index.ts` 原调用点一字未改。
- `src/host/todo.ts`（254 行）：`boardToTodos` / `hashTodos` / `todoItemsToBoardChanges` / `mirrorBudget` 等纯映射，加上
  `writeTodoMirror` / `scheduleTodoMirror`；镜像去抖定时器表随模块走，不再挂在 `apply()` 闭包里。
- prune/tidy 接线到板域：`planBoardPrune` / `planBoardTidy` / `pruneChangesOf` / `tidyChangesOf` 统一产出 changes，
  HTTP 与 ops 面只保留回执整形（那是路由语义，不是板域）。
- `src/index.ts` 8129 → 7223 行（−906）；两个新文件都是真类型，`src/host/` 内零 `@ts-nocheck`。
- 行为零改动：586/586 用例绿，导出面 35 个与 `DEFAULT_CONFIG`/`Config` 键序与 0.23.0 逐项一致。
- 唯一测试调整：`test/write-path.test.mjs` 的源码形态断言改读 `src/host/board.ts`（`applyChanges` 已搬家），断言意图不变。

## 0.23.0 (2026-12-15)

**宿主半边搬进 `src/`：`index.js` → `src/index.ts`（从此是 tsc 产物），并拆出第一批宿主模块。仓根 `index.js` 进 `.gitignore` 并移出索引。**

- 迁移（语义零改动）：`git mv index.js src/index.ts`，`tsc -p tsconfig.json` 编回仓根 `index.js`
  （`rootDir=src` / `outDir=.`）。首行加 `// @ts-nocheck` + 三行中文说明——这是**迁移期权宜**：
  9156 行历史手写 JS 一次性补类型会炸出上千条与重构无关的错误，类型债在 0.26.0 收口。
  编译产物与迁移前 diff 逐字节对比过语义（只多出头部 4 行与 tsc 的重新排版），全量用例 586 条全绿。
- 拆模块（每个抽完立即跑一次 `npm test`，5 次都是 586 通过 0 失败 0 skip）：
  - `src/host/util.ts`（31 行，原 16 行）：`isObject` / `clone` / `text` / `finiteNumber`——零依赖，
    供新模块共用守卫，不必为了一个类型守卫 import 整个宿主入口。
  - `src/host/tool-gloss.ts`（508 行，原 484 行）：下载语义（`classifyDownload`）、进度真值
    （`parseProgress` / `bytesOf` / `formatBytes`）、工序人话（`glossCommand` / `describeToolStep` /
    `resultDigest`）与 shell 切词词表。唯一闭包依赖 `isObject`，改为从 `./util.js` 导入。
  - `src/host/plan-parse.ts`（489 行，原 399 行）：`parseChecklistMarkdown` / `buildPlanDrift` /
    `parseSpecOutline` / 计划目录候选与 IDF 加权选目录（`pickPlanDir`）。原区域闭包依赖为零，
    `PLAN_DIR` / `PLAN_CHECK_FILES` 随模块定义并导出，`index.ts` 反向 import。
  - `src/host/diag.ts`（186 行，原 108 行）：诊断日志（`diagClip` / `diagError` / `diagRoute` /
    `writeDiag` / `readDiagRecent`）。改成 `createDiagLogger({ getRoot, isEnabled })`——根目录与开关
    作为闭包传入，模块不再读 `config` / `process.env`。
  - `src/host/archive-routes.ts`（153 行，原 99 行）：归档三条只读 HTTP 路由，改成
    `registerArchiveRoutes({ webServer, routes, disposers, readSessionId, sendJson, loadLatestArchive,
    archiveDirOf, readIndex, readArchiveVersion, verifyChecksum })`，路由表与读面逐个注入。
- `src/host/context.ts`（47 行）：`HostContext` 接口 = 迁移期「闭包量清单」（`ctx` / `cfg` / `states` /
  `diag` / `persist` / `saveGoal` / `liveAgentOf` / `sessionCwd` / `planCache` / `ensureState`），
  未定型的字段先标 `any` 并注明 0.26.0 换真类型。同样是**迁移期骨架**：0.23.0 只保证新模块能按
  `Pick<HostContext, …>` 声明依赖面，真正的注入装配留到后续批次。
- 结果：`src/index.ts` 从 9160 行（9156 + 头部 4 行）降到 **8129 行**（-1031），抽出 6 个文件
  （其中 4 个是内容模块、1 个共享守卫、1 个接口骨架），单文件最大 508 行，全部 < 1000 行红线；
  除 `src/index.ts` 外的宿主模块**不允许** `@ts-nocheck`，都是真 TS（函数签名 + 结果接口）。
- 产物化：`.gitignore` 追加 `index.js` 与 `/host/`（tsc 编出的模块目录，真源在 `src/host/`），
  `git rm --cached index.js`；`package.json` 的 `files` 补 `host/`，否则真实安装时 `index.js` 引用的
  模块会缺件（`assert-pack.mjs` 只查 `main`/`exports`/`dsh.*` 指向的文件，查不到这条）。
- 验证：`npm run typecheck`（宿主 + 浏览器两半）/ `npm run build`（tsc + esbuild + star-version）/
  `node --check index.js` `client.js` `anchor.js` / `node scripts/assert-pack.mjs` / 全量 `npm test`
  （**586 通过 0 失败 0 skip**）全绿；`wc -l src/index.ts src/host/*.ts` 见上。

## 0.22.0 (2026-12-15)

**`client.js` 4640 行单闭包拆成 `src/client/` 11 个模块，esbuild 打回单文件。仓根 `client.js` 从此是产物。**

- 真源（零逻辑改动，只按面切分）：`src/client/` 下 `locales.ts`(658) / `settings.ts`(576) /
  `settings-panel.ts`(538) / `ops.ts`(460) / `items.ts`(459) / `panel.ts`(452) / `index.ts`(413) /
  `dock.ts`(400) / `styles.ts`(364) / `core.ts`(276) / `star.ts`(227)，外加 `react-stub.d.ts` /
  `globals.d.ts` 两份**迁移期类型桩**。切分用一次性脚本按 acorn 的**顶层语句**分区，不是按行切——
  按行切会把这行注释里的 `const n` 当成顶层声明导出（第一版就这么炸的）。
- 构建：`scripts/bundle-client.mjs` 用 esbuild 打成 `iife`，banner/footer 把产物包进
  `window.__ModuleLoader__.load({ id, factory(require) { … } })` 的 factory 体内。这一步不是风格选择：
  各面在**模块作用域**就写 `class … extends React.Component`、解构 hooks、`h(...)`，而
  `require('react')` 只有 factory 拿得到；只把 React 做 live-binding 也不行（`extends` 仍在模块作用域求值）。
  包进函数体后 require 成为闭包变量，模块初始化自然延后到物化阶段。
- 验收（三层）：① 全量 `npm test` **586 通过 0 失败 0 skip**；② 物化守卫在 vm 里**真的执行**产物并调用
  `factory(require)`，`apply`/`inject` 形状不变；③ `scripts/check-surface-classes.mjs --dir src/client`
  （136 个类名全部有样式定义）。
- 测试读取面调整：形态类断言（101 条正则）改读 `test/lib/client-source.mjs` 的真源投影
  （按原顺序拼回单文件视图、只去 import/export，引号缩进与迁移前逐字一致），
  不再锁 esbuild 的输出格式；物化/渲染断言仍读 `client.js` 产物。
- 迁移期两处权宜，0.26.0 收口时清掉：① `tsconfig.client.json` 暂关 `strict`
  （宿主下发的 snapshot/ops/todo 没有形状声明，开 strict 会炸出上百条与重构无关的 props 错误）；
  ② `react` 映射到 `react-stub.d.ts`（一律 any）。
- 落地：`client.js` 进 `.gitignore` 并 `git rm --cached`；`npm run build` = `build:host`（tsc）+
  `build:client`（esbuild）+ `star-version`（`STAR_VERSION` 的字面量真源已随 `star.ts` 进 `src/`）。
- 验证：`npm run typecheck` / `npm run build` / 三个 `node --check` / `assert-pack` / 全量 `npm test` 全绿。

## 0.21.0 (2026-12-15)

**七个纯模块批迁到 `src/`（零逻辑改动）。仓根对应 `.js` 全部改为构建产物。**

- 迁移（零逻辑改动，只加类型）：`identity.js`（155 行）/ `mirror.js`（146）/ `stale.js`（72）/
  `intent.js`（162）/ `tidy.js`（237）/ `prune.js`（148）/ `archive.js`（364）→ `src/*.ts`。
  加的是接口（`IdentityItem` / `MirrorTodo` / `StaleEntry` / `OpsIntent`+`GuardResult` /
  `TidyPlan`+`TidyStats` / `PrunePlan`+`PruneStats` / `ArchiveEntry`+`ArchiveIndex`…）、
  入参 `unknown` + 类型守卫，**没有一行控制流或判断条件被改动**。
- 落地（产物不入 git）：七个 `.js` 进 `.gitignore` 并 `git rm --cached`；
  `npm run build` 从 `src/` 重新生成。`package.json#files` 已含 `src/`、`tsconfig*.json`、`scripts/`。
- 验证方式（不靠肉眼 diff）：写了一次性对称差分脚本，把 `v0.20.1` 的旧实现与 build 出的新实现
  喂同一批**确定性伪随机**输入，逐字段比对返回值——
  `stale` 82 / `identity` 456 / `mirror` 208 / `intent` 105 / `tidy` 120 / `prune` 120 / `archive` 22
  次比较，**全部 0 mismatch**。差分脚本抓出过一次真问题：`tidy.js` 会 `import './identity.js'`，
  只落旧 `tidy.js` 会跑成「新 identity + 旧 tidy」，比较不成立（已修成整组旧模块一起落盘）。
- 类型检查抓到的问题（说明闸门有效）：`validateTidy` 的入参本就要接收任意形状的提案，
  把 `TidyOp.kind` 写成必填字面量联合会让 `Array.isArray(ops)` 之后的收窄失败；
  改成 `kind?: string` 并在校验处自己判合法性——语义与旧实现一致。
- 验证：`npm run typecheck` / `npm run build` / 三个 `node --check` / `assert-pack` / 全量
  `npm test`（**586 通过 0 失败 0 skip**）全绿。

## 0.20.1 (2026-12-15)

**TS 工具链立起 + `anchor.js` 试点迁移。仓根 `.js` 从此是构建产物（`src/` 是真源）。**

> 0.20.0 的 tag 已打，但发布门禁在 `assert-pack` 这一步红了（见下），按发版纪律「失败即换版本号、
> 不重推 tag」，本次以 0.20.1 发布，内容与 0.20.0 的规划一致外加这条修复。

- 新增（宿主半边构建）：`tsconfig.json` —— ES2022 / NodeNext / `rootDir: src` / `outDir: "."`（直出
  仓根，`main` / `exports` / `files` / `dsh.client.main` 一字不改）/ `strict` / `allowJs`（迁移期与
  未搬模块并存）/ `types: ["node"]`；`noUncheckedIndexedAccess` 迁移期关闭（8794 行里 `arr[i]`
  会瞬间炸出上千错误，0.26.0 收口后单独评估）。
- 新增（浏览器半边类型检查）：`tsconfig.client.json` —— ES2020 / `esnext` / `bundler` /
  `jsx: react-jsx` / `strict` / **`noEmit`**。client.js 的产出归 esbuild（0.22.0 起），
  这里只做类型检查。
- 新增（`scripts/typecheck.mjs`）：两半的总入口。宿主半永远检查；浏览器半只有在 `src/client/`
  真的存在 TS 源时才检查——`tsc` 的 include 匹配不到文件会报 TS18003，与其塞假占位文件把闸门
  骗绿，不如在输出里明说 `client SKIPPED — 0.22.0 起接入`。Windows 上直接 spawn `tsc.cmd` 会
  EINVAL 且 stdout/stderr 全空，故统一走 `node node_modules/typescript/bin/tsc`。
- 新增（`scripts/bundle-client.mjs`）：esbuild 单文件 bundle 的装机位（0.22.0 接 `src/client/`；
  现在跑会明说 entry 不存在）。宿主注入的 `require` 不解析相对路径，`__ModuleLoader__.load` 薄壳
  只能自己写、子模块必须内联——这是选 esbuild 而不是 tsc 分文件的唯一原因。
- 新增（`scripts/assert-pack.mjs`）：产物不入 git 之后最典型的事故是「忘了 build 就发」。
  脚本真的 `npm pack --dry-run --json` 一次，按 `package.json` 自己的 `main` / `exports` / `dsh.*`
  推出宿主会加载的文件清单再逐个核对——不另写第二份清单（两份必然漂移）。
- 迁移（`anchor.js` → `src/anchor.ts`，**零逻辑改动**）：只加类型（`Anchor` / `AnchorBoard` /
  `AnchorTime` / `AnchorSummary` 接口、`as const` 字面量、`unknown` 入参 + 类型守卫）。
  仓根 `anchor.js` 改由 `npm run build` 产出并进 `.gitignore` + `git rm --cached`。
- 新增（脚本与钩子）：`typecheck` / `build:host` / `build` / `prepack` / `prepare`；
  `devDependencies` 增 `typescript@7.0.2`、`esbuild@0.28.2`、`@types/node@22.20.7`（精确版本）。
- 新增（门禁）：`ci.yml` 序列改为 安装(`--ignore-scripts`) → typecheck → build → 三个 `node --check`
  → `assert-pack` → `npm test`；`_tools/release-matrix.json` 的 gate 同步更新并 `sync-workflow.mjs
  --write` 重渲染 `release.yml`（`--check` 对本仓无漂移）。
- 说明（迁移纪律）：只有已经有 `src/*.ts` 真源的产物才进 `.gitignore` 并移出索引；其余 9 个 `.js`
  按版本线逐个搬完后才跟进——否则新克隆跑 `npm run build` 产不出那些文件，发布物会缺件。
- 修复（`assert-pack` 在 CI 上炸 JSON 解析）：`npm pack --json` 的 stdout 并不纯净——`prepare`
  钩子（star-version）会往里打一行 `star-version: already in sync (x.y.z)`，Linux 上
  `--ignore-scripts` 也拦不住。改为按「第一个 `{`/`[` 到最后一个对应括号」截取后再 `JSON.parse`，
  并对「截出来的清单为空」显式报错（静默放过等于把这条门禁废掉）。
- 验证：`npm run typecheck` / `npm run build` / 三个 `node --check` / `assert-pack` / 全量
  `npm test`（586 通过 0 失败 0 skip）全绿；`npm pack` 清单 95 文件，宿主加载面 8 个文件全部在场。

## 0.19.0 (2026-12-15)

**计划会话命名：绑定 plan 时主动把会话标题改成计划名，侧栏不再停在「未命名」兜底。**

- 新增（`plan-title.js`，112 行纯函数）：`planTitleFromSpec(dir)` 取 `spec.md` 首个 H1——跳过
  ``` / ~~~ 围栏内的 `#` 注释（那是代码注释不是标题），剥 `Spec:` / `Specification:` / `规范：`
  前缀，内部空白折叠成一个空格；`truncateTitleBytes(s, max)` 按 UTF-8 字节安全截断（不切半个
  code point、不加省略号，与宿主 `normalizeSessionTitle` 同口径）；`planTitleOf(dir, slug, max)`
  组合两者并回报 `fromSpec` / `truncated` 供 diag 说明「为什么叫这个名字」。读盘走 48KB 上限。
- 新增（宿主接线 `maybeAdoptPlanTitle`）：三个触发点——`/progress plan <slug>` 显式绑定、
  `scanPlan` 自动绑定（`plan.autoBind`）、`/progress-goal` 开局（`planSlug` 非空）。
  绑定回执仅在真的写入标题时追加「（会话标题已按计划命名）」，不写就不宣称。
- 三道闸在**写之前**判完（标题写入是 durable 事件、且会被 pin 成 `user` 源，写错无法安全回退）：
  用户已 pin 不动、标题已等于目标零调用、同 `sessionId+slug` 只写一次（内存幂等键，重启丢了
  也只多一次比较）；另有 `plan.titleAdopt=false` 零调用、子会话（`delegationDepth>0`）不命名、
  拿不到 cwd 直接跳过。`planTitledSessions` 记住「本插件写的标题」，使换 slug 时能继续命名，
  而用户真手写的标题依旧一次也不动。
- 新增（宿主面降级）：`sessionTitle.rename` 优先，缺席时降级 `sessionController.session.rename`；
  两套都缺席只记 diag `title-unavailable`，零抛错。全函数 try/catch，改名失败不影响绑定主流程。
- 明确不做：`/progress plan off` 对标题**零动作**（标题是历史事实不是配置镜像；撤回要再写一次
  事件且侧栏跳变），幂等键保留，因此再绑同 slug 因「标题已等于目标」自然短路。
- 新增（测试）：`test/plan-title.test.mjs` 10 条 + `test/plan-title-adopt.test.mjs` 18 条
  （触发面 / off 零动作 / 闸门 / 容错）；`test/harness.mjs` 增 `sessionTitle` 替身、
  `delegationDepth`、`sessionId` 三个可选注入。全量 586 通过 0 失败 0 skip。

## 0.18.3 (2026-12-15)

**goal 不静默停摆（G-INV）：要么显式阻塞（可见 + 可恢复），要么绕路继续执行，禁止半死态。**

- 修复（驱动器静默死亡）：`driveGoal` / `kickGoalDrive` 的四处裸 `return` 全部收口到两个出口——
  `retryGoalDrive(sid, reason, delay)`（`setTimeout` + `unref`，按 `[5s,15s,60s]` 退避，耗尽升级 block）
  与 `blockGoal(sid, reason)`（`phase='blocked'` + `blockedReason` + `disarmed` + `blockedStreak`++）。
  官方 goal 占用 → `official-goal`、回合非空闲 → `no-edge`、孤儿 inbox 轮次 → 先清后派（绕路）、
  `inbox.remove` 不可用 → `no-remove`。派发成功路径清 `stallReason/nextKickAt/retryCount`。
- 新增（G-INV 兜底）：`goalWatchdog`（`goalWatchdogMs`，默认 60000，0=关）。每周期①补点火
  （`armed` 且零轮在途且 `nextKickAt` 到期 → `requestGoalDrive`）；②巡检不变式，连续两周期
  既无在途轮次、又无排定定时器、又补不上火 → `blockGoal('stall:watchdog')`。
- 行为变更（用户插话让路）：`goalPreempt` 取值由 `yield|pause` 改为 `yield|block`，默认 `yield`。
  user 消息只让出当前 attempt（`currentRound=0` + 排一个等 idle 边沿的定时器），**不再写 `paused`**；
  `block` 时走 `blockGoal('preempt:user')`。旧值 `pause` 运行期按 `block` 处理并只记一次诊断。
  `paused` 从此只由显式命令（`/progress-goal pause` / 面板 / HTTP 控制面）写入。
- 新增（诊断与面板）：`snapshot.goal` 增 `stallReason` / `nextKickAt` / `retryCount`；面板 `blocked`
  渲染原因可读文案（`preempt:user` / `no-edge` / `official-goal` / `stall:watchdog`，未知原因原样回显）
  + 一键继续；`armed` 且零轮在途时显示「在等「原因」，N 秒后重查」灰字诊断行。
- 新增（测试）：`test/goal-stall.test.mjs` 六条（丢 idle 边沿退避补点火 / watchdog 补点火 /
  让路不暂停 / G-INV 反例 blocked / block 语义与旧值迁移）；`goal-preempt`、`goal` 的既有用例
  按让路语义更新。全量 `node --test test/*.test.mjs` 557 通过 0 失败。

## 0.18.2 (2026-12-15)

- 新增（清理已完成）：`POST /progress-union/ops` 的 `op:"prune"` 是确定性集合动作（零 LLM、零 token）：
  一次把板上**所有**已完成项清出板（按 `order` 升序选片），`doing/todo/blocked` 一项不动；
  计划里仍未勾的 task 绑定项跳过并记 `plan-open`（`recent` 未到期、`unknown-age` 无时间戳同列 `skipped`）。
  整批一个 `undoBatchId`，可经既有 `POST /progress-union/tidy/undo`（或 `/ops/undo`）逐字还原。
  内部上限 `MAX_PRUNE_OPS=500`，不受模型面单次 50 条、ops 单次 8 条限制。
- 新增（面板）：「LLM 操作」块多一颗「清理已完成 (N)」按钮（N=当前 done 数，0 时禁用），
  结果就地写回板面；`ops.enabled=false` 时该块只保留这颗按钮——清理不需要模型，不能把出口一起关掉。
- 修复（集合语义被逐项点名挡死）：「清理旧完成todo槽」这类指令过去在 `guardRemovals` 里
  永远拿不到 targets（reason `target-not-named`），一次也放行不了。`classifyOpsInstruction`
  新增 `bulkDone` 判定（清理已完成 / 清空 done / 归档旧完成 …），该类指令放行 **done 项** 的
  remove，非 done 仍丢弃（reason `target-not-done`）；点名删除的旧路径行为不变。
- 修复（ops 8 条上限拒答）：`op:"mutate"` 的指令命中集合语义时，服务端直接走本地 prune，
  **不进 LLM**，回执 `via:"prune"`——「没点名 id」「一次超过 8 条」都不再是拒答理由。
- 修复（撤销批次口径）：`applyChanges` 新增可选 `limit`（只给本地确定性动作），
  `origin:"prune"` 纳入 before 快照 / 撤销环 / 归档 hint（`reason:"prune"`）。

## 0.18.1 (2026-12-15)

- 修复（越权暂停）：只有 `source.kind === 'user'` 的用户消息可以抢占并暂停 progress-goal；
  后台任务完成（`tool-jobs`）、指令注入（`agent-instructions`）、无 source 的未知消息一律不再把
  `goal.phase` 打成 `paused`，只累加诊断 `goal.preemptIgnored / lastIgnoredKind / lastIgnoredAt`
  （在 `snapshot.goal` 可见，不进模型上下文）。`pauseGoal` 另收口暂停归因，只接受
  `control-plane` | `command` 两条真实入口。
- 修复（镜像让位）：板项超过 `todo.maxMirrorItems` 时，被上限挡掉的 done 只隐藏、绝不删板，
  且逐条可指认——`snapshot.mirrorReport.evicted`（≤8 条 `{id,key,title}`）/ `evictedTotal`、
  面板镜像行「让位 N：标题…（板内保留）」、观察块 `[镜像让位]` 三面同口径
  （`evictedTotal === hiddenByStatus.done`）。done 选片排序由 `updatedAt` 降序改为 `order`
  升序（不再随无关写板抖振）；回灌侧加硬防护：镜像不完整时即使 `prune:true` 也不产生 remove。

## 0.18.0 (2026-12-15)

**0.18.0 正式版（board truth）：板面是真相，三面（面板 / 官方 todo 镜像 / ops 提示词）同步且可指认。**

- 身份：新增 `identity.js`，按 key 与归一标题推导稳定任务身份，重复标题加后缀。
- 镜像：`mirror.js` 保语义镜像（doing 百分比 / blocked 阻塞 / done 只留标题），隐藏项按状态计入
  `mirrorReport`，面板出「镜像 50/88（隐藏 38：done 28 / todo 10）」自证行。
- 写板：`remove` 方言归一、零改动回 `effectState:'noop'`、写板收据 `verified`、结构化错误与
  完成门 blockers/suggestions、并发写与写路径零 fetch 断言。
- 整理：新增 `tidy.js`（`planTidy` / `validateTidy`）：done 孪生 close、同 key 合并、归一标题 100% 相同合并、
  plan 缺项 add；每条 op 带证据，同 key 不同措辞与近似标题一律不自动动（记 `skipped`），用户手改项不动。
- 整理卡：面板在 ops 块下给「整理 N 项」（pendingTidy 一键应用）与「撤销整理」（`/tidy/undo`），
  自动整理开着时只留撤销；zh/en 双语文案，待整理/可撤销各有自证行。
- 落伍：新增 `stale.js`（doing 停摆 / todo 有 done 孪生）；`percentChangedAt` 只在 percent/status
  实质变化时推进（只改文案不解除停摆）；`progress_update` 回执带 `stale`（≤5），观察块注入
  `【落伍项】`（≤2 行，带 id），ops 板面给落伍项标 `⏳`。
- 思考：新增 `callAssistantDetailed`——registered 透传 `reasoningEffort`/`maxTokens` 并累
  `reasoning-delta.text`，direct 追加 `reasoning_effort`（thinking 时 `max_tokens` 2000）并读
  `message.reasoning_content`（服务端不认该字段时去掉字段重试一次）；`/ops` 回执带
  `reasoning`（≤4000）与 `effort`。`ops.thinkingEffort` 软校验（off/low/medium/high，
  非法值回落宿主默认并 warn），默认不带任何推理字段。
- 删除：「已完成 / 没跟上 / 进度不对」是纠错不是删除——`OPS_REMOVE_RULE` 追加进 mutate/refine/
  assistant 三处 system prompt；`validateProposal` 增 op 感知的 remove 授权（缺删除动词或未点名
  id/标题 → 打回），打回耗尽且唯一问题是未授权删除时交 `guardRemovals` 丢弃并回
  `droppedRemoves` + warning（绝不静默、绝不 502）。
- 可见：ops 提示词按字符预算三层渲染（问题相关前 20 项 → order 填额度 → 省略行列出 id），
  回执带 `board:{total,listed,omitted}`；问询按钮与回执自报「只读」。
- 通道：走 `latest` 正式线（`0.18.0-rc.1` 已在 `rc` 线验证同一内容）。`0.17.1-rc.1` 的 anchor
  `planSlug` 已并入本线（merge `d4b9af7`），`ANCHOR_VERSION` 仍为 1。
- `ops.boardCharBudget` 进配置面；consumer-guide 增 8.1–8.5 五节；README 增配置键一览。
- 归档保留 10→30 版且天数优先；归档版追加 `undo:{batchId,origin,changes}` 回放摘要（版本握手不变）。


## 0.17.1 (2026-12-14)

**0.17.1 正式版：把 `0.17.1-rc.1` 的 anchor `planSlug` 收为稳定补丁，`latest` 指到本版。**

- 内容与 `0.17.1-rc.1` 一致：`buildAnchor()` 只在 `updatedAt` 之后追加 `planSlug`（未绑定给空串，
  不是 `null`/`undefined`），`ANCHOR_VERSION` 仍为 `1`，顶层键集合只多这一个键。
- 为什么单独发一个补丁版：`dsh-union-taskboard` 0.7.0-rc.9 的执行区计划名 chip 消费该字段，
  而 `0.18.0` 主线还在 rc 阶段；用正式补丁把这条依赖钉在稳定线上，不逼面板依赖预发布版本。
- 通道：走 `latest` 正式线；`rc` 标签留给 `0.18.0` 预发布线，互不覆盖。


## 0.17.1-rc.1 (2026-12-14)
**进度锚点只追加一个字段：`planSlug`（会话显式绑定的计划目录名）。`ANCHOR_VERSION` 仍为 `1`。**

- `buildAnchor()` 的返回体在 `updatedAt` 之后追加 `planSlug: String((state && state.planSlug) || '')`：
  绑定过计划的会话给出 slug，未绑定给出空串（不是 `null`、不是 `undefined`），消费方可以直接当字符串拼。
- 只追加、不改既有键：`version` / `sessionId` / `revision` / `updatedAt` / `board` / `time` / `userEdits` /
  `persistent` / `slotTrail` / `archive` 逐键仍在，老 consumer 忽略未知键即可，因此 `ANCHOR_VERSION` 不升。
- 断言：`test/anchor.test.mjs` 新增一例，钉住「绑定后带出 slug / 未绑定带出空串 / `version === 1` /
  顶层键集合只多 `planSlug` 一个」。
- 顺带补上两个「用了但没定义」的样式类（`.pb-dock-enable` / `.pb-side-mirror`），并让
  `scripts/check-surface-classes.mjs` 跳过注释行——它此前把自己的文档示例当成漏洞报出来。

## 0.17.0 (2026-12-13)

**0.17.0 正式版（阶梯终点）：v4 形态 + 设置页 / bundle 卡 star 行；dist-tags 终态 `latest=0.17.0` / `rc=0.17.0-rc.1`。**

- 八版阶梯全部走 `_tools/star-row/ladder.mjs` 单步执行：
  `0.14.0-rc.1 → 0.14.0 → 0.15.0-rc.1 → 0.15.0 → 0.16.0-rc.1 → 0.16.0 → 0.17.0-rc.1 → 0.17.0`，
  每步都是「改版本（package.json + dsh.plugin.json）→ 改写 STAR_GEN/STAR_VERSION 哨兵 → 门禁 →
  commit → 轻量 tag → push HEAD + 显式 push tag」，发布由 `release.yml` 按 tag 触发（rc 走 `rc` 标签，
  正式版才动 `latest`）。
- 终态哨兵：`STAR_GEN = "v4"`、`STAR_VERSION = "0.17.0"`；收敛键
  `dsh.star.progress-union.v4.supported` 在**主设置分节**、**bundle 详情页配置卡**、**右侧面板**三面共用。
- 本轮累计修掉两个真缺陷：v3 代际缺分支（0.16.0 记）、`dsh.plugin.json` 版本可与真源漂移（0.14.0 记）。
- 全量 `npm test` 绿；`node scripts/star-version.mjs --check` 退码 0（双清单一致）。

## 0.17.0-rc.1 (2026-12-13)

**chore(star)：面板代际升到 v4——三个描边胶囊动作 + v4.supported 收敛键。**

- `STAR_GEN` 由 v3 提升到 v4：第一行版本号 + 问句 + ⭐ / 「我已支持」 / 💬，三个动作统一成
  描边胶囊（`dsh-star-btn`）；⭐ 与 💬 只跳转不收敛，只有「我已支持」写
  `dsh.star.progress-union.v4.supported` 并就地收敛成「仓库地址 + 💬」。
- 设置页分节与 bundle 详情页配置卡的挂载点（`dsh-star-settings`）不变，收敛键与右侧面板共用：
  任一面确认，三面同时收敛，不分面计数。
- v4 契约用例重新参与门禁：三胶囊 / 只写 `v4.supported` / 收敛态只留仓库链接 + 💬 且无 ⭐ 与问句 /
  单份内联实现守卫；全量 `npm test` 绿。

## 0.16.0 (2026-12-13)

**0.16.0 正式版：v3 两行页脚 + 显式「我已支持」；同时修掉 inline 仓阶梯在 v3 代际上的真实缺陷。**

- 阶梯缺陷（`0.16.0-rc.1` 发版时门禁三连红发现）：inline 仓的 `ladder.mjs` 只改写 `STAR_GEN`
  哨兵、**不重烘内联块**，而本仓内联块此前把「非 v1 / 非 v2」一律落到 v4 分支——于是
  `--gen v3` 静默跑成 v4 语义：收敛键仍是 `v4.supported`、「我已支持」变成描边胶囊，
  两条 v3 契约用例（`dsh-star-support` 文字按钮 / `v3.supported` 收敛）直接红。
  现已把 v3 分支显式留在块内（语义与 `_tools/star-row/gens/inline.star-panel.v3.js` 一致，
  并清 v4/v2/v1 旧键、不迁值），块内注释写明「每一代分支都必须同时留在本文件里」。
- v3 形态：第一行版本号 + 问句 + ⭐ / 「我已支持」，第二行 💬 issue；⭐ 与 💬 只跳转，
  只有「我已支持」写 `v3.supported` 并就地收敛成中性链接行。
- 设置页分节、bundle 详情页配置卡、右侧面板仍挂同一份 `__StarPanel`。
- 全量 `npm test`：420 passed / 0 failed（v3 用例重新参与并全绿）。

## 0.16.0-rc.1 (2026-12-13)

**chore(star)：面板代际升到 v3——两行页脚，「我已支持」才收敛。**

- `STAR_GEN` 由 v2 提升到 v3：第一行版本号 + 问句 + ⭐ / 「我已支持」，第二行 💬 issue；
  ⭐ 与 💬 只跳转不收敛，只有「我已支持」写 `dsh.star.progress-union.v3.supported`。
  收敛后为中性链接行（`dsh-star-foot-collapsed`），不再出现问句与按钮。
- v4 时代的 `v4.supported` 收敛键在本代不读；v1/v2 旧键加载即清、不迁值。
- 设置页与 bundle 卡挂载点不变（同一份 `__StarPanel`）。
- 全量 `npm test` 过门禁（v2 用例让位给 v3 用例）。

## 0.15.0 (2026-12-13)

**0.15.0 正式版：v2 形态固化——一行页脚、点过即收敛。**

- 面板代际 v2：版本号 + 问句 + ⭐ / 💬 单行页脚，点任一动作即写 `v2.dismissed` 并就地收敛成中性链接行。
- v1 的 `dismissed` 键在 v2 加载时清除，不迁值（各代收敛语义独立，避免旧键误判）。
- 设置页分节、bundle 详情页配置卡、右侧面板仍挂同一份 `__StarPanel`，收敛语义一致。
- 全量 `npm test` 通过。

## 0.15.0-rc.1 (2026-12-13)

**chore(star)：面板代际升到 v2——一行页脚、点过即收敛。**

- `STAR_GEN` 由 v1 提升到 v2：一行动作页脚（版本号 + 问句 + ⭐ / 💬），点 ⭐ 或 💬 即写
  `dsh.star.progress-union.v2.dismissed` 收敛成中性链接行；v1 的 `dismissed` 键加载即清、不迁值。
- 设置卡与 bundle 卡的挂载点、收敛键语义不变（同一份 `__StarPanel`，仍三面共用）。
- 全量 `npm test` 过门禁（v1 用例随代际切换自动让位给 v2 用例）。

## 0.14.0 (2026-12-13)

**0.14.0 正式版：设置页 / bundle 卡 star 行落地，双清单版本校验进入 prepack 主链路。**

- star 挂载点 `dsh-star-settings` 进 `ProgressUnionSettings` 返回树：主设置分节 + 插件详情页配置卡
  两个座位与右侧面板共用 `window.__StarPanel` 与收敛键 `dsh.star.progress-union.v4.supported`——
  任一面点过「我已支持」，三面同时收敛成「仓库地址 + 💬 issue」，不分面计数。
- `scripts/star-version.mjs --check` 同时校验 `dsh.plugin.json` 与 `package.json` 同版本，漂移时
  打印两侧值并退码 1；写入模式（`prepack`）一并改回真源值。`test/version-single-source.test.mjs` 钉住。
- 面板代际 v1；下一版起升到 v2。
- 全量 `npm test`：421 passed / 0 failed。

## 0.14.0-rc.1 (2026-12-13)

**feat(settings)：star 行进主设置分节与 bundle 详情页配置卡——同一个挂载点、同一套收敛键。**

- `ProgressUnionSettings` 返回树在 `.dsu-actions` 之后追加 `key: 'dsh-star-settings'` 挂载节点，
  `ref` 与右侧面板（`dsh-star-panel`）逐字同构：`!n.firstChild` 幂等守卫 + `window.__StarPanel.mount()`。
  该组件同时被 `settings.section` 与 `plugins.bundle.config` 两个座位注册，所以一处插入两处生效，
  没有第二套实现、也没有第二个收敛键（`dsh.star.progress-union.v4.supported` 三面共用）。
- 新增断言：`test/settings.test.mjs` 三条（挂载点存在 / ref 幂等且无 `__StarPanel` 时静默跳过 / bundle 卡同一节点）、
  `test/star-panel.test.mjs` 两条（收敛态只留仓库链接 + 💬 issue 胶囊、单份内联实现守卫）。
  红绿对照：把挂载点 key 改名 → settings 3 红；把 `K_V4` 键名改一处 → star-panel 4 红；恢复后各自回绿。
- **版本单源加固**：`scripts/star-version.mjs` 新增 `dsh.plugin.json` 一致性——`--check` 不一致时
  打印两侧值并退码 1，写入模式把它一并改回真源值（只改 version 字面量，保留缩进与键序）。
  新增 `test/version-single-source.test.mjs` 5 条（一致 / 漂移 / 写入修复 / 无清单兼容 / 本仓现状）；
  红绿：删掉 `pluginDrift` 分支 → 2 红。
- 面板代际回到 **v1**（阶梯第一步的有意形态回退，v1 正式版之后逐代升到 v2 / v3 / v4）。
- 全量 `npm test`：421 tests / 421 pass / 0 fail；`node scripts/star-version.mjs --check` 退码 0。

## 0.13.0 (2026-12-12)

**0.13.0 正式版：镜像全量、非破坏裁决、写失败如实上报、收段阶梯、轮提示聚焦、暂停留痕、现场验收脚本化。**

rc.1 → rc.7 七个预发布版本的改动合并发布。要点：

- **todo 镜像（rc.4）**：`todo.maxMirrorItems`（0=跟随上限 50）不再被 `observer.maxItems=12` 截断，超出记 `total/truncated`；`adopt-todo` 只改状态、保留 id/percent，删除仅在镜像完整覆盖板时执行且跳过用户手改项；无 `append`／同步抛错／rejected promise 三类写失败都记 `error` 并在观察块如实显示。
- **收段阶梯（rc.4）**：三级预算提示（1×/1.5×/2×），`require` 启用 L3+latch，`suggest` 只到 L2，不阻断回合；`wrapUpCompact` 默认 `auto`。
- **轮提示聚焦（rc.4）**：goal 轮快照只列 doing/blocked + 5 个 todo + 本轮完成项，其余折叠一行且注明不得删除；`touchedRound` 标陈旧项。
- **目标不再被自身回声误伤（rc.5）**：抢占钩子排除 `producer===dsh-progress-union` 的回声消息；`progress_goal_report` 对 paused 态收尾放行。
- **暂停留痕（rc.6）**：`pausedReason`/`pausedAt` 覆盖命令／控制面／抢占／兜底四条路径，`/progress-goal status` 与拒绝文本都带出原因。
- **现场验收脚本化（rc.7）**：`npm run verify:live` 读宿主实际落盘记录，用 `total/truncated` 字段判定新旧代码，退出码即结论。
- **阈值单位（rc.3）**：`goalAutoSteps`/`segmentSteps` 按模型步计，不再随 PTC 派发密度漂移。
## 0.13.0-rc.7 (2026-12-12)

**test(verify)：现场验收变成可执行、可判真伪的脚本——不再依赖"请用户重开桌面会话再看一眼"。**

- 新增 `scripts/verify-live-mirror.mjs`（`npm run verify:live`）：直接读宿主进程**实际落盘**的
  `~/.dsh/storages/progress_union/sessions/*.json`，逐个会话核对
  `todoMirror.count` 是否等于「板项数（超 `maxMirrorItems` 时取上限）」，
  并据 `total`/`truncated` 字段是否存在判定进程跑的是新版还是旧版代码。
- 退出码即结论：0 = 新版形态且条数正确；1 = 旧版形态 / 条数不符 / 无足量样本（`--min-items`，默认 20）。
  这条判据把 task_24 从"人工目测"降级为"跑一条命令"。
- 新增 4 条用例 `test/verify-live.test.mjs`（正确 / 旧形态 / 超上限截断 / 无样本）；
  红绿对照：把 `bad` 判定改成恒 `false` → 旧形态用例转红（3 pass / 1 fail），恢复后 4/4 绿。
- 实测现状（如实）：本机 32 个含 ≥20 项板的会话记录**全部**是旧形态（`count=12`、无 `total`），
  证明当前桌面宿主进程仍在跑 rc.3 及更早代码——脚本已能自动指出这一点，无需人工比对。

## 0.13.0-rc.6 (2026-12-12)

**fix(goal)：暂停必须留痕——`pausedReason`/`pausedAt`，不再只剩一个无法归因的 `paused`。**

- 目标状态新增 `pausedReason` / `pausedAt`；四条暂停路径各自写入：命令 `command`、浮窗控制面 `control-plane`、抢占 `preempt:<kind>/<producer>`、兜底 `unspecified`。
- `resume` 即清痕（`pausedReason=''`、`pausedAt=0`），不残留上一次原因。
- `/progress-goal status` 在 paused 态追加 `Paused by: <reason>`；`progress_goal_report` 被拒时的错误文本带出「暂停原因：…」，模型不必再猜是谁按的暂停。
- 新增 3 条 F5 回归用例（command / control-plane / preempt），红绿对照：回退后 3 条全红，恢复后 10/10 绿；全量 405 passed / 0 failed。

## 0.13.0-rc.5 (2026-12-12)

**fix(goal)：插件自身 progress_update 回声不再被判为用户抢占，目标不再异常 paused。**

- 抢占钩子排除 `source.producer==='dsh-progress-union'` 的回声消息；真实用户消息仍会暂停目标（红绿对照两条用例）。
- `progress_goal_report` 对 paused 态的 continue/wrapUp 收尾放行兜底，不再抛「只有 active 目标可上报」；complete/blocked 决策仍须 active。
- 新增 3 条 F4 回归用例；全量 401 passed / 0 failed。
- 漂移判定修正：`taskMatchesItem` 的 id 命中加整 token 边界（`task_5` 不再命中 `task_50`）；同一 task 的第二条板项记 `duplicated` 而不是 `extra`——观察器按 tasks.md 补建项与手建同号项并存时，不再把「板该合并」误报成「板多了个任务」。

## 0.13.0-rc.4 (2026-12-12)

**feat(todo/goal)：镜像全量 + 非破坏裁决 + 写失败如实上报 + 收段阶梯 + 轮提示聚焦。**

- R1 镜像全量：`todo.maxMirrorItems`（0 = 跟随上限 50），不再被 `observer.maxItems=12` 截断；超出记 `total/truncated`。板 33 项现在镜像 33 条。
- R2 非破坏 adopt：`adopt-todo` 只改状态、保留 id/percent/current/next/note；删除仅在镜像完整覆盖板时执行，且跳过 `updatedBy==='user'` 的项。板 33 项 + 12 条 todo 不再塌成 12 项。
- R3 如实上报：无 `append` / 同步抛错 / rejected promise 三类失败都记 `error`，观察块显示 `[todo 写入] 失败：…（不得据此删改板项）`，`publicSnapshot.todo` 回声 `total/truncated/error`。
- R4 收段阶梯 + CCI 沉淀：三级预算提示（1×/1.5×/2×；`require` 启用 L3+latch，`suggest` 只 L1/L2），不阻断回合；`wrapUpCompact` 默认 `auto`，anchor `board.segment` 只追加 `summary/archiveSeq` 供 CCI 零 I/O 读取。
- R5 轮提示聚焦：goal 轮快照只列 doing/blocked + 第一个非 done 起 5 个 todo + 本轮完成的 done，其余折叠成一行且注明不得删除；`touchedRound` 标陈旧项，【开轮先清段】给出可执行 `progress_update` 形态。
- 文档纠错：宿主有 `agent/turn-stopping` + `agent.steer` 阻断缝，本插件故意不用（旧「插件没有 turn 阻断权」是事实错误）。

## 0.13.0-rc.3 (2026-12-12)

**refactor(config)：`goalAutoOps` / `segmentOps` 也改成 step 计数（PTC 中性）。**

- 上一版只把 goal 检查点改成步数，`goalAutoOps`（超长回合建议）与 `segmentOps`（段预算）仍在按 `tool/call` 计。PTC（`run_code` 内派发）一步常派发 2–4 条工具，实测长回合 ops/step ≈ 3.1，所以同一个「120」在 PTC 会话里约等于 40 步、在非 PTC 会话里接近 120 步——阈值语义随调用方式漂移，这才是中段以后提醒「过早/过晚」的根因。
- 配置键随之更名并改默认值：`goalAutoOps=120` → `goalAutoSteps=40`，`segmentOps=90` → `segmentSteps=30`（都按 ops/step≈3 折算，保持原触发时机，但单位不再随模式漂移）。旧键不再读取。
- 触发点从 `recordTool`（`tool/call`）搬到 `step/start` 的 `turnSteps` 自增处，与检查点共用同一条时间轴；`maybeSuggestGoal` 只读 `o.turnSteps`，建议文案改成「本回合已 N 步（≥M 步阈值，一步 = 一次模型步）」。
- 锚点 `board.segment` 追加 `steps`（模型步），`ops` 保留给老 consumer（它是调用数，PTC 会话里比步数大几倍，不可当阈值单位）；`ANCHOR_VERSION` 仍为 1。
- 两个键都进设置卡（`goalAutoSteps` / `segmentSteps`，单位「步」），默认值在 `DEFAULT_CONFIG` 与 schema 逐一对齐。
- 断言：goalAuto 按步触发且第二次不重复；**PTC 一步派发 5 条工具 × 4 步 = 20 次调用但只有 4 步时不触发 5 步阈值**（改回按调用数计则第 5 次调用就催，此条转红）；`goalAuto=off` 零注入；`arm` 达步数直接开目标且只开一次；段预算文案为「步数达到 30 步」、`segmentSteps:0` 无段预算；锚点 `board.segment` 键集合含 `steps`。破坏自证：把 `turnSteps` 换回 `turnCalls` → 3 条转红，还原复绿。全量 381 passed / 0 failed。

## 0.13.0-rc.2 (2026-12-12)

**fix(tool)：新增时自带的 id 被丢弃，导致下一步更新整批失败。**

- `applyOneChange` 的新增分支一律用 `newItemId()` 覆盖调用方给的 `id`。模型若在新增时自带语义 id（实测会话 22590b8b turn 10：`{id:"verify-theory", title:"核验…"}`），下一步拿同一个 id 更新就必然 `findItem` 未命中，落进"新增却缺 title"分支，抛 `新增任务必须提供 title；更新任务必须提供 id 或精确 title`，整批改动回滚。改为新增时收下调用方 id（trim + 截断 120 字符，空则退回自动 id）。
- `findItem` 在 id 给了但板上没有时**不再直接放弃**，继续用 `title` 兜底匹配。这样"id 写错但 title 精确"的更新仍能落到正确条目，而不是被当成新增报错。
- 兜底也失败时的报错改为点明是哪个 id 找不到（`找不到 id 为「x」的任务；若要新增请同时提供 title`），不再把所有情况都说成"新增缺 title"。
- 断言：自带 id 新增 → 同 id 更新为 edit 且总数不变；id 未命中但 title 命中 → edit；id 未命中且无 title → 报错文案含该 id；重复 id → 走 edit 不新增第二条。

## 0.13.0-rc.1 (2026-12-11)

> 辅助/观察 LLM 真正介入进度板，并修掉它介入前的两个结构性障碍。所有新配置都有默认值，默认行为与 0.12.x 等价。

**fix(tool)：`progress_update` 返回值违反 plain-JSON 契约（P0）。**

- `execute` 返回的 `goalReopened` 原来是 `result.goalReopened === true || undefined`——false 分支产出 `goalReopened: undefined`，键仍被 `Reflect.ownKeys` 收集，宿主 `snapshotToolValue → walkJsonValue` 整树判死，工具报 `value is not lossless JSON`，模型因此不敢再用这个工具。改为恒布尔。schema 已声明 `boolean`，契约不变。
- `briefArgs` 对**对象型** `arguments`（PTC 通道 `run_code` 内 `tools.progress_update(...)` 传的就是对象）走 `String(raw)` 得到 `[object Object]`，被写进 `current` 污染模型看到的文本。改为先 `JSON.stringify` 再走同一条解析路径。这是文本污染，不是 lossless 根因。

**feat(assistant)：超时可配 + 分档 + 降级（P1）。**

- 新增 `assistant.timeoutMs`（默认 `0` = 按 provider 分档，本地 90000 / 远端 30000；`>0` 显式优先，下限 2000），进 Config schema / DEFAULT_CONFIG / 设置卡 / README。原来写死 20000 且 UI 改不了，本地 35B 每次审查 20s 必被掐断。
- 超时降级为本轮跳过：链层识别 `assistant-timeout` 后**立即停止**本轮剩余路由（不再对注定超时的路由逐条重试），记 `assistantError='timeout-skipped'` + 跳过计数，下一个 `minIntervalMs` 窗口再试；`chain-exhausted` 语义不变。
- 请求瘦身：未升级时只喂「未关闭项 + 本窗口变化项」（新 `renderAssistantWindow`），不再塞整块板快照。

**feat(observer)：大幅不符 → 升级为真实改板 reconcile（P1）。**

- 新增 `observer.escalateMismatchCount`（默认 3，`0`=关闭升级）。用现成纯函数 `buildPlanDrift` 判「现实 vs 计划表」：`missing` 或 `doneMismatch` 达阈值即升级——板面切 full 完整清单 + 输入注入 `PLAN-DRIFT` 结构化事实，要求助手产出真实 `board.changes` 并落地（`updatedBy=assistant`，护栏不变：≤maxSlotChanges、用户改动优先）。
- 快照新增只读字段 `assistant.timeoutMs / skips / escalations`，超时跳过与升级次数可取证。

**feat(observer)：full 清单改为以 doing 为 0 的 `[-5, +∞)` 开窗。**

- full 渲染面（`detail: full` 观察块 + 助手升级/结构性变更提醒/goal 轮快照/todo reconcile 共用 `renderChecklist`）不再按 `maxItems`（默认 12）截断并追加「另有 N 项」：以标记 `doing` 的项为 0，doing 前只留最近 5 项，更早的完成项用首行行内 `…` 遮蔽；doing 及其后全部列出。中后段剩余计划不再被 12 行上限截掉尾巴；lean 的 ≤7 行窗口不变。
- 断言：15 项、doing 第 7 项 → full 列 14 行、首行带 `…`、无「另有」、尾部全列；doing 第 13 项 → 窗口贴底列 8 行；`maxItems: 3` 不再影响 full 行数（防回退）。

**feat(config)：停滞阈值配置化（P2）。**

- `STALE_MS` / `IDLE_END_MS` / `FILE_STALE_MS` 三个硬编码常量改为 Config 叶子 `staleMs` / `idleEndMs` / `fileStaleMs`（默认 600000 / 600000 / 120000，与旧常量逐一等价），进 schema / DEFAULT_CONFIG / 设置卡 / README。
- 边界在注释与 README 固化：`observer.maxIdleSteps/maxIdleMs` = 模型多久没写板 → 催办/问助手；`staleMs` = 板整体停滞 → kickoff；`idleEndMs` = turn 无活动兜底结束；`refreshMs/autoSyncThrottleMs` = 观察节流，**与停滞判定无关**。PTC 的 `tool/ptc-dispatch` 已在终态计入回合动作量，此处无回归。

**test**：新增 `test/llm-intervention.test.mjs`（8 条）——模拟宿主 `walkJsonValue` 的 plain-JSON 扫描、`[object Object]` 文本分支、超时分档/下限、超时跳过不重试、请求瘦身、PLAN-DRIFT 升级真实改板、停滞阈值默认等价与覆盖生效。全量 360 passed / 0 failed。逐项破坏自证（回退改动 → 对应断言转红 → 还原复绿）8/8。

**feat(observer)：心跳双触发——最慢 100s、最快 3 步，170s 不再冒充心跳。**

- 旧行为的“心跳”其实是 `maxIdleMs`（180s）+ `autoSyncThrottleMs`（170s）的副产物：自补只在“板 180s 没写 / 6 步没写”之后才跑，170s 只是防止自补 rev bump 太密击穿显著性门的下限。实测目标会话归档 49 版的自补间隔为 171–239s（中位 175s），从来不是设计值。
- 新增 `observer.heartbeatMaxMs`（默认 100000）与 `observer.heartbeatSteps`（默认 3）：板静默 ≥ 时间上限，或距上次写板 ≥ 步数下限，任一命中即检查一次；`autoSyncThrottleMs` 降到 20s，只做两次写入之间的最小间隔（防快步骤连发刷屏）。
- 快照 `observer` 回声新增只读字段 `heartbeatMaxMs` / `heartbeatSteps`；设置卡与 README 同步。
- 断言：3 步即自补（不必等 6 步 / 180s）、2 步 + 50s 不抢跑、99s 不触发而 >100s 触发、`heartbeatSteps:1` 下 5s 内第二次写入被最小间隔挡住且 20s 后恢复。全量 366 passed / 0 failed。

**feat(goal)：轮内检查点——跑到步数且有收段信号时先收段。**
- 新增 `goalCheckpointSteps`（默认 30，`0`=关）。`/progress-goal` 续轮里本回合跑满这么多**模型步**、**且本轮出现收段信号**时，注入独立小块 `progress-union-goal-checkpoint`（order 64）：把已推进项标 done + 证据、写 3 行段摘要、`progress_goal_report({status:'continue', wrapUp:true})` 再开新方向；已全部完成则报 complete。
- **收段从不强制**。新增 `goalCheckpointMode`（默认 `suggest`）：`suggest` 只说「可以考虑先收段（还在用同一批上下文就继续做）」，`require` 才改成「先收段再开新方向」，`off` 等价于 `goalCheckpointSteps:0`。宿主有 turn 阻断缝，本插件故意不用；预算提示只是把收口选择权交回模型，默认档必须让模型能判断「这活还没干完，继续」。
- **历史有用度门**：新增 `goalCheckpointHistoryGate`（默认开）。收段信号除了「板项完成 / 计划勾选增加 / phase 完成」三个完成事实，还包括**本回合工作集换过**——工作集 = 未完成项的 `title+status` 指纹，与轮次起点比对。换过说明这几十步已从旧料挪到新料上，历史原文在后续步骤里大概不再被引用，这才是「可以收段」的真正依据；没换过就是还在啃同一批料，收段会把仍在用的原文挤掉，于是 1× 阈值不催、只等 `2×goalCheckpointSteps` 兜底轻提示。关掉即退回严格口径（只有完成事实或 2× 兜底）。
- 每轮只发一次：派发新轮时写起点基线（含 `workSet` 指纹）并复位，`performWrapUp` 收段后同轮不再催；文本进缓存，窗口内逐字复用，不制造额外 runtime-context 快照。
- 起点基线在 `turn/start` 才置 `started=true`——派发与回合真正开始之间的间隙里计数还停在上个回合，算进来会让新轮一开局就「满步」。
- 三个键全部进设置卡（`goalCheckpointSteps` / `goalCheckpointMode` / `goalCheckpointHistoryGate`），顺带补上一直没有表单入口的 `segmentOps`；`DEFAULT_CONFIG` 与 schema 默认值逐一对齐（漏写会让 `cfg` 读到 `undefined`，历史门静默失效——本次实测踩到）。
- **单位修正（本条首发即修）**：阈值原本按 `turnCalls`（工具调用数）计，但实测长回合 ops/step ≈ 3.1——PTC 一步常派发 2–4 条工具，30 调用数只在第 10 步就到，等于把「30 步」压成了「10 步」，检查点会过早催收段。现在改为真 step 计数（`step/start` 自增的 `turnSteps`），配置键随之更名 `goalCheckpointOps` → `goalCheckpointSteps`，措辞里也写明「步（模型步）」。断言改为每步塞 3 条工具调用：若实现退回按调用数计，第 1/2/8/9/10 条立即转红（实测 5 条红）。
- 断言：低于阈值不注入、达阈值但无信号不催、done 增量后注入且同轮只发一次、无信号时 2× 兜底、`goalCheckpointSteps:0` 整块关、第 2 轮复位后可再触发、`suggest` 与 `require` 措辞可区分、`mode:off` 整块关、工作集没换过时 1× 不催而 2× 兜底、工作集换过时 1× 即催、关掉历史门退回严格口径（`test/goal-checkpoint.test.mjs`，10 条）。逐项破坏自证：拆掉历史门 → 第 9 条转红；强制措辞 → 第 6 条转红；还原复绿。全量 376 passed / 0 failed。

## 0.12.0 (2026-12-10)

> 计划面 / goal / 完成一致 / 监控配置面四条线一起收口，另加失败诊断日志。新行为全部有默认值与关闭开关（`plan.boardProject=off`、`plan.taskGate=false`、`goalAuto=off`、`diagLog=off`）可退回旧行为。

**feat(plan)：计划面以 `tasks.md` 为唯一任务事实源，板是它的投影。**

- **计划选择不再退化**：`boardTokens` 改 CJK 2/3-gram（不取单字）+ 编号 token；打分改 IDF 加权；`pickPlanDir` 改三态 `hit/ambiguous/none`（hit 需 score ≥0.45 且领先次名 ≥0.15）——**歧义不再回退 mtime 选「最新一份」**，只有一个候选时必中。输入信号从「板标题」扩到「板标题 + 本条用户原话」。
- **单源化**：`tasks.md` 存在时只读它，`checklist.md` 仅 fallback；`scanPlan` 产出 `source:'tasks'|'checklist'`，两份都在时 checklist 不参与计数。
- **task id 识别面**：支持 `t01` / `T12` / `A3` / `P0-1` / `task_0.1` / `task_1:` / `**task_0.1**`；无 id 行给稳定键 `L<行号>`（`kind:'loose'`）。此前 189 份计划里 id 命中率约 0。
- **漂移可见**：新增纯函数 `buildPlanDrift`（id → 标题全等 → 标题包含），观察块 `[plan]` 行附 `缺M/多K`，kickoff 每 60s 至多一次漂移提醒，`progress_update` 回执附 `completion.plan`。
- **自动绑定与投影**：`plan.autoBind`（默认 true）空板命中时写 `planSlug`；`plan.boardProject`（默认 `suggest`，可选 `auto`）——`auto` 命中且板空时按未勾 task 直接建板（`updatedBy='plan'`，首项 doing，不改写 task 标题）。
- **完成校验加 task 门**：`plan.taskGate`（默认 true，仅 `planSlug` 非空时生效）——`complete` 要求 tasks 未勾项为 0，或每个未勾项在板上 `blocked` 且有 `note`。
- **回勾按 id 优先**：板项标题带 `task_x.y` 时按 id 命中；`planSync=sync` 才写盘不变。

**feat(goal)：完成守恒 / 超长回合建议 / 轮内收段 / 收段归档。**

- `goal=complete` 后板再被改出未完成项 → 唯一持久化入口 `persist()` 里回退 `active/disarmed`，回执 `goalReopened:true`。
- 非 goal 会话 `turn/end` 记 `lastTurnEnd`，下一次请求注入一次「上一回合还有 N 项未完成」核对（每回合至多一次）。
- `goalAuto`（默认 `suggest`）+ `goalAutoOps=120` + `goalAutoMinItems=3`：单回合工具调用达阈值时给一次 `/progress-goal` 建议；`arm` 直接开插件目标并让路官方 goal；`off` 零注入。
- goal 轮提示新增「开轮先清段」与「段预算 `segmentOps`（默认 90，0=关）」。
- `progress_goal_report` 新增 `wrapUp` / `segmentSummary`：收段落 `reason:'segment'` 归档（handoff 带 `segmentSummary` + `segment{index,ops,objective,at}`，锚点 `board.segment` 同步）；`wrapUpCompact`（默认 off）为 on 时调宿主 `compaction.compactNow`，缺失记 `unavailable` 不阻塞。

**feat(settings)：监控/审查 LLM 与模型路由链同等易配。**

- 抽出 `ProviderModelPicker`：`registered` 模式下 provider/model 为两级下拉（数据源与路由链同一个 `GET /ops/catalog`），换 provider 自动带该家第一个 model；目录缺失降级手输并标「目录不可用」；未注册值行内红字「未注册」，不再只靠顶部泛化 callout。
- 「用路由链主路由」一键把 `ops.routeProvider/routeModel` 填进监控卡。
- 生效前移：目录可读时先校验 provider/model，解析不到写 `o.assistantError='provider-not-registered'`，观察块点名「<provider>/<model> 未在 Settings → 模型 注册」；目录不可读不误判。

**feat(diag)：辅助/ops LLM 失败落盘可查（0.12.1 并入本版）。**

- 传输层失败写 `$DSH_HOME/progress-union-diag/assistant-<日期>.jsonl`（route/耗时/abort/HTTP 状态/finish reason/错误栈/请求与响应头尾，**不含 apiKey**）；整条 ops 链全挂再写 `ops-chain-<日期>.jsonl`（逐路由尝试次数、transport、格式打回原因）。
- ops 全链失败的错误文案直接带日志路径；新增 `/progress diag [n]`。`diagLog`（默认 on）可关；4MB 轮转保留 3 份；测试进程默认不落盘。

**feat(assistant)：辅助 LLM 支持有序回退链（多行选择）。**

- `assistant.fallbacks`（叶级 volatile 数组，与 `ops.fallbacks` 同构）：`registered` 模式下主路由之后的降级行，设置卡「辅助 LLM（监控/审查）」里复用 `SettingsChainEditor`（同一份增删/排序/换家带模型/目录降级逻辑，只覆盖文案）。
- **只在传输层切路由**：超时 / abort / HTTP 错 / 空响应 / finish 非 stop 才切下一条，每条各享全额 `assistant.timeoutMs`；**坏 JSON 不切**（`parseProposal`/`parseReconcile` 语义零改动，仍记 `assistantError`）。
- 目录可读时跳过未注册路由（零成本）；全链都解析不到仍回 `provider-not-registered`，观察块文案不变；全链传输失败写 `assistant-chain-<日期>.jsonl` 并在错误里逐条点名原因。`direct` 模式行为零变化。
- 与 ops 路由链**互相独立**（`buildAssistantChain` 不做 `preferLocal` 重排——顺序即用户意图）。快照 `assistant.fallbacks` 只追加回条数，旧客户端忽略。

**默认值与迁移**：`planSync` 仍是 `read`，`plan.boardProject` 默认 `suggest`（只提示不建板），`plan.taskGate` 只咬已绑定计划的会话，`goalAuto` 默认只建议，`wrapUpCompact` 默认 off。要完全恢复 0.11.x：`plan.boardProject=off`、`plan.taskGate=false`、`goalAuto=off`、`diagLog=off`。

**测试**：`node --test test/*.test.mjs` **352 passed / 0 failed / 0 skipped**（新增 `plan-r5`、`goal-consistency`、`diag`、`assistant-chain` 四套 + settings 的辅助链 UI 断言 + anchor/archive 结构断言扩展）。

## 0.11.2 (2026-12-08)

**fix(anchor)：`progressAnchor` 服务面登记的是工厂函数而非服务对象——真宿主原样存值，于是所有 consumer 每次都拿到 `function`，判定为 `service-absent`，`后续任务` 一次都没读到过。**

- **根因**：`ctx.provide('progressAnchor', () => anchorApi)` 把工厂当服务值。cordis `provide`（`lib/index.js:799`）把 `value` 原样放进 `impl.value`，`get` 只经 `getTraceable`（`:84`）——非对象直接返回、对象无 tracker 也原样返回，**任何情况下都不会调用函数**。consumer 侧 `asRecord(service)` 恒 `undefined`，`forward` 记录 320/320 全为 `"skipped":"service-absent"`，带前进视图的卡片为 0 张。
- **修复**：`ctx.provide('progressAnchor', anchorApi)`。`anchorApi` 本就具备 `version/get/list/archive/handoff/subscribe` 与 `ANCHOR_VERSION === 1`，契约、HTTP 面、`sessionProjection` 面零改动。
- **测试自证**：`test/harness.mjs` 的假 `provide` 过去自己执行工厂（`provided.set(name, factory())`），与真宿主语义相反——这正是 bug 一直绿的原因。现对齐为「存原值」；`anchor.test.mjs` 新增「service 形状」用例断言 `typeof provided.get('progressAnchor') === 'object'` 且 `get/list/handoff/version` 可直取。
- **测试**：`node --test test/*.test.mjs` **296 passed / 0 failed**。破坏自证：把实参改回 `() => anchorApi` → 该用例与另 6 条锚点用例立即转红（7 fail），还原复绿。

## 0.11.1 (2026-12-06)

**feat(observer)：lean 观察块的清单加窗口——以 doing 为中心上下各留 3 行、总行数 ≤7，长板不再把每步注入的观察块撑大。**

- **背景**：用户确认 lean 已做到「无必要不提示、只显示增量变更」后，进一步要求给全量清单设上限（「上下留 3 不超过 7 行」）。此前 lean 仍按 `maxItems`（默认 12）整列清单，长板每次写板/超窗仍会注入十几行清单。
- **实现**：`renderChecklist(state, maxItems, windowed=true)` 仅用于 lean observer 渲染；以首个 `doing` 为中心取 `[focus-3, focus+3]`、贴边时取满 7 行不越界；隐藏项用行内 `…` 前缀/后缀标注（**不另起一行**，不占行数）；≤7 行的短板不裁剪、无省略号。`full` 模式与其它调用点（todo 镜像/reconcile/assistant/major-change）逐字不变。
- **测试**：`node --test test/*.test.mjs` **295 passed / 0 failed**（新增 4 条窗口专项：长板 12 项居中裁剪 + 行内省略号、短板不裁剪、doing 贴开头贴边、full 长板仍全列）。破坏自证：把 `WINDOW` 从 7 改回 12 → 两条窗口用例即红，还原复绿。

## 0.11.0 (2026-12-06)

**feat(observer)：观察块默认 lean 瘦身——解决真实长会话里档位翻转反复重发整块、token 累积的问题。**

- **实测证据**：`session-608417c4` 观察块注入 6 次（5 次 `synced=滞后`）≈4760 字符 ≈6.2k token；`session-956b55dc` 注入 20 次（15 次滞后）≈22722 字符 ≈29.5k token。根因不是低频软路径，而是 `synced` 档位翻转（本回合→近期→滞后）作为**硬触发绕过显著性门**，每次写板/每滞一步就整块重发。
- **lean（默认）**：观察块只留清单 + `[官方todo]` 一行，砍掉最近输出/动作/失败/改动、助手草案/审查、`[plan]` 行、叙述纪律、自动同步 current 噪音；`synced` 从大块缓存键摘掉（档位翻转不再重发大块）；滞后催办拆成独立小块 `<progress-nudge>`（order 63，几十字，同 rev+档位幂等，写板即清空）。
- **full（显式）**：新增 volatile 叶子 `observer.detail`（`lean|full`，默认 lean），`full` 逐字保留 0.10.x 完整观察块；设置页观察者卡加「观察块详略」分段控件（中英双语），`/progress-union/snapshot` 回声 `observer.detail`。
- **测试**：`node --test test/*.test.mjs` **291 passed / 0 failed**（旧详细块断言经 `fullDetail()` 显式 opt-in full，新增 4 条 lean 专项：无噪音/full 保留、档位翻转零重发、催办小块幂等、snapshot 回声）。破坏自证：把 lean 缓存键改回 `synced` → 档位翻转用例即红，还原复绿。
- **兼容**：只改默认值与渲染/缓存键，不动 hook、路由、锚点契约、`engines.dsh`。

## 0.10.0 (2026-12-06)

> 预发布 `0.10.0-rc.0` 同内容转正式（0.2.2-rc.5 web 农场格实机：本地 tgz farm add 装成、farm smoke HTTP 303 A-fixed 无致命签名、浏览器确认观察者卡三阈值渲染；`npm test` 287 passed / 0 failed），此为其正式版。特性正文见下方 rc.0 节。

## 0.10.0-rc.0 (2026-12-06)

> 预发布：观察块显著性门（salience gate）。先验证农场格与 profile 装机，再转正式 `0.10.0`。

**feat(observer)：给观察块加一道确定性显著性门——板没写、只「最近动作/输出/下载/助手结论」在动时，够「重大」才发新快照，否则攒着。**

- **双层判定**：`revision` 变化、同步档位翻「滞后」（⚠ 催办行）、kickoff、归档接续都是**事实硬触发，永远即时重渲染、不受门限影响**；只有「rev + 档位都没变」的软路径才过门。软路径在 `refreshMs` 窗口内仍逐字复用（0.9.2 行为不变），超窗后不再无条件重渲染，而是先算 `salienceOf(prev,cur)`：`≥ emitSalience` 或静默触达 `refreshMs×3` 兜底上限才发，否则复用上次文本、零新增快照。
- **打分是纯函数**（`salienceOf`/`obsFacts`/`dlBucketOf` 已导出）：工具失败 0.8 > 助手结论 0.5 > 下载跨百分位档 0.4 > 动作漂移 0.3，clamp 0..1。无 `Date.now`/随机/异步/LLM，守 README「同 `(revision, steps, now)` 逐字节相等」同态不变式，且**不进 `anchor.js` 快照契约**（压缩插件消费面不受影响）。工具失败单帧即达 0.8 过门，最小化假阴性漏催。
- **配置面**：新增 volatile 叶子 `observer.emitSalience`（默认 0.8，设置页可调，0=关闭该门退回 0.9.2）；`observer.refreshMs` 默认 90s→100s、`observer.autoSyncThrottleMs` 默认 60s→170s（错周期 + auto-sync≥刷新窗防自补 rev bump 击穿门）。三者逐叶子 volatile，设置页改完即热生效；观察者卡补「显著性发出阈值」输入位（含 zh/en 说明）。
- **兜底与退回**：静默上限 = `refreshMs×3`（默认约 5 分钟）即便低分也强发一次，模型不会因门全盲；`emitSalience=0` 时软路径退化为「超窗即重渲染」，与 0.9.2 逐字一致。
- **跨版本无关**：不新增宿主 API、不改 `engines.dsh`/peers；<0.2 宿主无 runtime-context 快照堆积问题，门无副作用。
- **可观测**：`/progress-union/snapshot` 新增只读 `observer` 回声（`enabled`/`refreshMs`/`emitSalience`/`autoSyncThrottleMs`/`lastScore`），供取证与后续用真实会话 JSONL 反推调参；只追加只读字段，不动 anchor 快照契约。
- **验证**：`node --check index.js client.js anchor.js` 绿；`npm test` **287 passed / 0 failed**（较 0.9.3 +6：`salienceOf`/`dlBucketOf`/`obsFacts` 纯函数与同态、超窗低分攒住、工具失败过门即发、静默上限兜底、`emitSalience=0` 退回、snapshot `observer` 回声，各一例）；`settings.test.mjs` 补 `observer.emitSalience` volatile 叶子钉。农场格 0.2.2-rc.5 web 通道实机：本地 tgz `farm add` 装成、`farm smoke` HTTP 303 A-fixed 无致命签名；浏览器确认 v0.10.0-rc.0 运行中、观察者卡渲染三阈值。

## 0.9.3 (2026-12-06)

> 预发布 `0.9.3-rc.0` 同内容转正式（0.2.2-rc.5 农场格 + better-sidebar 0.33.0 无头实机断言 D1-D5 全绿），此为其正式版。修复正文见下方 rc.0 节。

- 实机基线：同格装回 0.9.2 时引导页出现 2 张「进度板」（原生那张的图标槽 `[class*="cardIcon"]` 为空 = 占位），装 0.9.3 后计数=1、只剩带图标的镜像卡，原生 kind 卡为 0。
- 裸宿主回验（该格不装 better-sidebar）：原生「进度板」卡 1 张且为真实 SVG 图标，点卡即开板 —— 互斥守卫没有误杀原生面。
- 交接与入口：console 出现 `[progress-union] surface=bar（自 native 交接）`；头部入口连点四轮，板状态序列 `[开,收,开,收,开]`（开关语义在 bar 面保持）。

## 0.9.3-rc.0 (2026-12-06)

> 预发布：内容与后续正式版一致，先行验证侧栏引导卡面。

**修复：引导页出现两张「进度板」（一张有图标、一张没有）。**

- 根因：本板同时走两条注册路 —— ① 宿主原生 `ctx.sidebarRightTabs.register` + 引导页条目，② better-sidebar `registerTab`。而 better-sidebar 会把每个未标 `hidden`/`bottomOnly` 的 descriptor **再镜像注册成一条宿主原生类型 + 一张引导页卡**（`kind = descriptor.id`），两条路各出一张卡，宿主与 better-sidebar 都不去重。带图标的那张来自镜像（descriptor 有 `icon`），无图标的那张来自本插件自己的引导条目（宿主契约：`guide[].icon` 缺席就画占位方块）。
- 修复：两条路改为**互斥 + 交接**（与 dsh-brief-sidebar / dsh-canvas-tsx-sidebar 同式）。原生两面（类型 + `sidebar.right.pane.tab` 座位）收进 `registerOnNative()`，先问 `surface`；better-sidebar 到达时走 `registerOnBar()`，若此前已落原生面则整体释放再交接。装了 better-sidebar → 引导页只剩镜像那一张；裸宿主 → 原生面照旧。
- 入口随之按面路由：`openPanel`/`togglePanel` 在 bar 面上改走 `service.openTab({ type: BS_TAB_ID })`（宿主那个 kind 已随原生面让位，直开它是静默 no-op），better-sidebar 半面抛错时落回宿主那一路兜底；`hideBoardIfShown` 的可见性判定同时认原生 kind 与镜像 kind，头部入口在两个面上都还是开关。
- 原生引导条目补 `icon: ProgressNavIcon`（与 better-sidebar 面同一枚字形），裸宿主上卡片不再画占位方块。
- 验证：`npm test` 281 passed / 0 failed；新增 W5 互斥守卫 + 两条 entry-toggle 用例；破坏自证（去掉 `if (surface !== 'none') return` 守卫）→ 3 条转红，还原后复绿。

## 0.9.2 (2026-12-05)

> 预发布 `0.9.2-rc.0` 同内容先行验证（npm provenance 绿标 + 包体与 tag blob 逐字节对账通），此为其正式版。

**fix(injection)：没管理不注入；观察块防抖——实测目标会话 134 条/381KB 的 runtime-context 快照降到每窗口至多一条。**

用户反馈两条：① 没开板的会话也在被注入；② 注入量偏大且总和时间/环境上下文一起出现。拆完宿主与自有会话 JSONL 后两条均坐实：

- **成因（①）**：`protocolHint` 此前默认 `true`，板关闭的每个会话每个用户回合被 pre-step 推一条 ~1.5KB 鲸程文件上报协议消息（落历史累积，实测非板会话 12-13 条/会话）；另 `resumeContext` 漏了 `isEnabled` 门控，板已关但留有归档的会话重启后仍被注一次恢复块。现 protocolHint 默认改 `false`（显式开 `true` 才恢复鲸程兼容行为），resume 块补板启用门控（不预先标记 resumeInjected，重新开板后仍可注）；policy/user-edits/kickoff/observer 四块本就门控正确，未动。
- **成因（②）**：≥0.2 宿主的 `RuntimeContextProjection` 在**每一步** pre-step 重新渲染全部 `systemPrompt.context`，文本一变就往会话历史追加一条「Current runtime context」快照消息（旧注释「每请求重建、不进历史累积」在新宿主上不成立）。观察块里 `synced="N 步前"` 随步数递增、催办行的分钟数逐分跳字——哪怕板没任何变化也每步必抖；而快照是整包的，抖一次就把宿主的时间/环境上下文（cwd、file policy、approval、checkout 路径等）一起重发一份。实测某会话 241 步落 134 条快照/381KB，占会话 4.4%、占全部 user 消息 75%。
- **注入侧修复**：`synced` 属性档位化（本回合/近期/滞后，只在跨 `maxIdleSteps`/`maxIdleMs` 阈值时变）；催办行不再报分钟；新增 `observer.refreshMs`（默认 90s）内容级防抖——同板 revision + 同同步档位在窗口内逐字复用上次观察块，超窗或板写入（rev 变）才重渲染。效果：快照条数从「每步一条」降到每窗口至多一条 + 板变更即时条；实时性代价是工具流/输出行最多晚 refreshMs 可见，而「板没变时的世界动态」本就不该每步重发。
- **设置面**：观察者卡新增「观察块刷新窗」输入位（含 zh/en 说明文案）；refreshMs 为 volatile 叶子，设置页改完即热生效。
- **回归闸**：`time.test.mjs` 单协议收敛用例改为三态（板开不注 / 板关默认不注 / 显式开才注）；`observer.test.mjs` 催办断言改档位文案并新增防抖用例（窗口内逐字复用、rev 变立即重渲染）；`ops.test.mjs`/`major-change-notice.test.mjs` synced 断言改档位；`settings.test.mjs` 补 `observer.refreshMs` 叶子；`client.test.mjs` 补刷新窗文案 zh/en 成对 + 表单接线闸。

## 0.9.0 (2026-12-04)

**feat(ops)：计划文档进 ops 原料（以 tasks.md 为纲的细化/问询终于能读到文件）；fix(chain)：换 provider 时模型跟着走。**

用户拿真板子试了两个问题：① 在侧栏写「是否可以对 `E:\…\.agents\plans\session-exclusion-gate\tasks.md` 任务为纲再细化」，模型回“这属于咨询或讨论性质，并非对当前任务板执行具体操作”；② 链编辑器里换了供应商后，模型栏仍是上一个 provider 的模型名。

- **根因（①）不是提示词推诿，是真没喂文件**：本仓早就有 `scanPlan` / `planDirCandidates` / `pickPlanDir` / `parseChecklistMarkdown` / `readCapped` 这一整套原料机器（v0.5.0 起给观察者用），但 ops 三路只把板子清单拼进 prompt。所以本次不另起炉灶，而是把现有机器接过来，并新增 `opsPlanBrief`：它要的是**未完成任务的原文与编号**（`planBrief` 只给 8 行摘要，不够拆），上限 `OPS_PLAN_MAX_LINES=40` / `OPS_PLAN_MAX_CHARS=6000`，已勾选项不再当未完喂入。
- **点名规则走纯函数** `planSlugFromText`（已导出供单测）：只认 `.agents/plans/<slug>/` 形态，反斜杠与正斜杠都吃，不把普通英文词当 slug。点名落空则回退到板子已绑定/自动选的计划（`scanPlan(sid, override)` 新增第二参），**不静默换成别的计划也不抛错**；`planSync=off` 时不注入并报 `reason:'disabled'`（与 `not-found` 区分）。
- **grounding 必须可见**：三路回执都带 `plan` 元信息，输出区命中时报「已按纲 `<slug>/<file>` · 勾选 done/total · 已列未完 N」、落空/被关时报「本次没拿到计划原料（点名落空或计划面已关）」。否则用户无法区分「没喂文档」与「喂了但答不上」——这正是本次误判发生的地方。
- **深度排期落在提示词层**：`OPS_REFINE_SYSTEM` 现在要求“有 `<plan>` 段时以其为记录大纲，从未完项导出拆分、按 Phase 顺序排列（依赖先行）、标题前缀标批次”；`OPS_MUTATE_SYSTEM` 以计划原文与编号为准；`OPS_ASK_SYSTEM` 旧说法“using ONLY the checklist”改为“板子清单 + `<plan>` 段”，并明写“不得声称自己读不了文件”。
- **根因（②）是写面漏字段**：provider 下拉的 `onChange` 只调 `patchRow(index,'provider',…)`，model 原样留着 → 配出 `local-35/deepseek-v4-pro` 这类错配串，调用必失败。新增 `pickProviderRow`：新 provider 清单里还有当前值就保留，否则预填该家第一个模型，拿不到清单则清空（逼重选、不留错值）；行内模型清单与预填逻辑共用 `modelsOf`，不留两套口径。
- **文档修正**：README 里手写 yml 示例的条目 id 原本是 `dsh-progress-union`（npm 包名）—— 宿主按插件 id 取配置补丁，这个错例本轮真实坑过一人的钉定（导致侧栏锁输入），现改为 `progress-union` 并加注释说明。
- **回归闸**：`test/ops.test.mjs` 新增 5 条（slug 识别、ask 喂入未完项与回执、refine 的段落顺序、planSync=off 照常动作且报 disabled、点名落空回退）；`test/settings.test.mjs` 新增「换 provider 必须同时处理 model」；`test/client.test.mjs` 新增 grounding 文案 zh/en 成对。测试 275/275。

## 0.8.4 (2026-12-04)

**fix(settings)：路由链卡提到设置页第一张；辅助 LLM 的 provider 占位符不再指向不存在的键，未填全时直接告。**

0.8.3 取消折叠后用户仍拿 prime-memory 对比说「差远了」——因为卡虽展开但排在第 4 张，不滚就看不到。同时本轮排查中我自己也被一个占位符误了一次，顺带查出配置面的真问题。

- **卡片排序**：「LLM 操作与队列提醒」整块上提为第一张（原顺序 ops 在第 4）。本次主要交付不应要求用户先滚到页底。
- **占位符修正**：辅助 LLM 的提供方输入框 placeholder 原写的是 `local-35b` —— 宿主注册的键是 `local-35`，`local-35b` 在配置里根本不存在。灰色占位被当成已存值看了两轮（包括我），现改为真实存在的 `deepseek-account` 风格示例（README 同一处错例一并改）。
- **未填全直接告**：`assistantReady()` 在 `mode=registered` 且 provider 或 model 为空时返回 false，观察者/审查整条静默不跑（L2087/L3308 都是早退）—— 而表单看上去像配好了。现在这种情况在提供方行下方给一条警示（新文案 `setAssistantIncomplete`，zh/en 成对），样式沿用本文件已有的琥珀档位，不发明新令牌。
- **回归闸**：`test/settings.test.mjs` 新增「路由链卡排第一 + 占位符不误导 + 未填全要给警示」；`test/client.test.mjs` 新增新文案 zh/en 成对闸。测试 268/268。
- 配置项、路由面、链编辑器行为均无变动；本次只动展示层与文档示例。

## 0.8.3 (2026-12-04)

**fix(ops)：路由链卡不再默认折叠 —— 上一版的链编辑器事实上看不见。**

用户滚完整个设置页后判定「你的进度板还是没有主+fallback，和 prime-memory 可以添加多个的状态差远了」。实查：链编辑器本身在 0.8.1 就已渲染，但「LLM 操作与队列提醒」卡带着 `defaultOpen: false`（仍沿用 0.8.0 两个文本框时代的设定），而它在设置页是第 4 张 —— 折叠 + 靠后，等于把本次主要交付藏起来了。这是展示层缺陷，不该让用户去猜“要点开这张卡”。

- 去掉该卡的 `defaultOpen: false`。`SettingsCard` 的初始态是 `props.defaultOpen !== false`，即**省略才展开**，因此只删标志、不写 `defaultOpen: true`（后者与省略同义，但写上去会让“默认展开”这个约定变得可被随手改回）。
- `test/settings.test.mjs` 钉两条回归闸：ops 卡声明必须不带 `defaultOpen: false`，且必须保持“省略”形态；注释里写清默认语义，避免下次又“顺手加回折叠”。
- 其余全未动：配置面、路由、文案、链长上限、卡片顺序均无变动。用户仍可点头部临时收起该卡，但折叠态只是组件内 `useState`、不写盘，重开设置页即回到展开。

## 0.8.2 (2026-12-04)

**fix(ops)：链编辑器真机回灌两处 —— 手输框丢字与「实际链」预览停在旧路由。**

0.8.1 发完立刻在 0.2.2-rc.5 真机上跑了一轮完整的链编辑流程，拿到三条结论：

- **手输框丢字（真缺陷）**：模型/供应商的手输 input 只挂了 `onBlur` 没挂 `onChange`，React 对「有 `value` 无 `onChange`」的字段按只读处理 —— 下一次重渲染就把用户刚打的字抹回空串（实测 blur 后读回 `value=''`、链也不动）。现在打字只走本地草稿（`editRow`），blur 才提交整链；`test/settings.test.mjs` 加闸：两个手输框必须都带 `onChange`。
- **「实际链」预览停在旧路由（真缺陷）**：目录重取的 effect 只挂 `tick`，而 `apply()` 里 `setTick` 与写盘是并发的 —— 重取拿回的是写前快照，快照追平后没人再取一次。改成同时跟 `storedSig`，预览行跟着权威快照走。
- **下拉本身是通的（取证手法修正）**：一次只派发 `change` 时 React 19 不认为是用户动作，必须连 `input` 一起派。补上后实测：换主路由行模型 → DOM 更新 → 状态「已保存」→ 服务端 `routes[0]` 当场变成新路由（热生效、未重启宿主），console 无 `settings/rejected`。上一轮 s3 那条「选了供应商但模型控件没变下拉」是这个取证问题，不是产品 bug。
- 配置面、路由、文案、链长上限均无变动。

## 0.8.1 (2026-12-04)

**feat(ops)：降级链从「只能手写 cordis.patch.yml」改成设置面直接编。**

0.8.0 把介入范围收紧成白名单是对的方向，但设置面只给了两个文本框（主路由 provider/model）+ 一个开关，`ops.fallbacks` 整条降级链仍然只能去 profile 的 yml 里手写 —— 用户看得到设置面却改不动链，实际等于「配置由代理/开发者代手写」。本次把整条链搬进面板，形态照 dsh-prime-memory 的「全局默认链」。

- **链编辑器（设置页「LLM 操作与队列提醒」卡内）**：统一列表，第 1 行是主路由（挂「主」标签），其后为有序回退链；每行两个下拉（供应商 / 模型）加上移、下移、删除，底部「+ 添加回退路由」与「清空链」，再挂一行「实际链」只读预览（带 本地 / 云端 标注，与动板时的裁决同一口径）。链长上限 6 行（含主路由），到顶禁用添加。
- **整链一次提交**：`routeProvider` + `routeModel` + `fallbacks` 三个键同批写入，不留「主路由已改、降级链还是旧的」的半截状态；不成对的行（只选供应商没选模型）不入库。无 `mutate` 写面时直接告知去 yml 改，不开「整组铺回」的分支（那条路 0.7.5 实测被 `settings/rejected` 拒）。
- **新路由 `GET /ops/catalog`**：供应商目录走宿主 `llm.listProviders()`（同步/Promise 两态都吃），模型清单走逐家 `llm.listModels(provider)`，带 4s 限时与 60s TTL 缓存；**报错或超时不进缓存**（下次开卡重试，不把一次故障长挂一分钟）。目录缺失时该行降级为手输框（回执 `modelsAvailable:false`）；当前值不在目录里时补一个「不在册」选项回显，不静默消失。
- **`ops.fallbacks` 改为 `.volatile()`**：宿主成文规则（`vendor/schemastery/src/index.ts:481-496`）允许数组作 volatile 值，只要在固定对象路径上且外面没有包着别的 volatile；本键位于 `ops.fallbacks` 且 `ops` 节本身未标，因此合法。本仓写面闸 `test/settings.test.mjs` 原本只扫 `switchInput/textInput/...` 的调用点，扫不到直接拼 `path: [...]` 字面量的新写点 —— 本次一并补上采集器，并把「fallbacks 必须 volatile、ops 节不得被标 volatile、不得整组铺回」钉成回归闸。
- 配置键与默认值不变，手写 yml 这条路照常有效（上一版已钉定的 profile 无需迁移）；`GET /ops/providers` 响应形状不变，新增路由只给设置面用。

## 0.8.0 (2026-12-04)

**feat(ops)：介入范围改为配置白名单（主路由 + 有序降级链）；未钉定一律 403，不再静默沿用宿主主模型烧高价 token。**

0.7.x 的 ops 把宿主 `llm.listProviders()` 全量枚举给面板，链空时直接退回 `assistant.*` 与宿主当前选择。真机读到的结果是：`providers` 两个条目且 `models` 都是空数组，`default` 就是 `deepseek-account/deepseek-v4-pro` —— 所谓「可选范围」事实上等于「宿主主模型」，下拉连候选都填不满，而任何注册模型都能被拉来改用户的任务板。本次把范围收紧成白名单，机制照 dsh-prime-memory 的路由链（`buildRouteChain` + ADR-0004 降级语义 + 「部署上限 AND 运行时选择」分层）：

- **新配置面**：`ops.routeProvider` / `ops.routeModel`（主路由，volatile，两者都填才算钉定）、`ops.fallbacks[]`（有序降级链，元素 `{provider, model}`，数组不进表单、只走 `cordis.patch.yml`）、`ops.preferLocal`（volatile，默认开）。
- **`buildOpsChain(primary, fallbacks, preferLocal)`（纯函数，新增）**：主路由在前、条目按配置顺序在后；provider/model 任一缺失的剔除；同 `provider::model` 去重（注定失败的重复尝试不占位）；`preferLocal` 只在链上同时有本地与云端候选时把本地排到链首（**只重排、不删、不裁决**）。`isLocalRouteName` 靠 `LOCAL_NAME_RE`（local/ollama/lmstudio/vllm/gguf/npu/self-host…）与 `QUANT_RE`（`iq2_xs`/`q4_0`/`:8b`/awq/bnb/4bit）识别，实测 `local-35` 与 `qwen3.8-flash-iq2_xs` 都命中、`deepseek-v4-pro` 不命中；判定结果只用于排序与候选后面的「本地 / 云端」标签。
- **未钉定即 403**：链为空时 refine/mutate/ask 一律 403（旧行为是静默沿用宿主主模型），`GET /ops/providers` 同时报 `unconfigured:true`；面板把三个按钮与输入一起禁用，块内给一行「该去哪配」的引导，而不是给一堆禁用下拉。`op:"validate"` 仍 200（零 token，与路由无关）。
- **链外一律 403**：候选不再来自宿主枚举（`listProviders()` 一次都不打），下拉只列链上条目，往下的「沿用设置页」空选项取消；选了链外组合时服务端拒收并把链上真值告知回去。
- **传输失败沿链降级**：一条路由报错/超时/空输出即判死，切下一条（每条各享全额 `timeoutMs`）；单条路由内保留 0.7.9 的三轮格式打回 → 最坏 `链长 × 3` 次调用（默认链一条时就是 3 次，与 0.7.9 同）。回执新增 `route` / `routeIndex`，客户端只在 `routeIndex > 0` 时往输出区补一行「已降级到链上第 N 条路由」；全链失败才 502，并把每条路由的失败原因逐条汇总回去。
- **设置页**：「LLM 操作与队列提醒」卡新增三行（主路由 provider / 主路由 model / 本地候选优先）与一段 `ops.fallbacks` 的 patch.yml 说明；`setOpsHint` 改写为白名单语义。i18n 新增 `opsLocalTag` / `opsCloudTag` / `opsRouteDowngraded` / `opsUnconfigured` 与 `setOpsRoute*` / `setOpsPreferLocal*` / `setOpsFallbackNote`，去掉已无用的 `opsProviderNone`。

**行为变更（本版唯一破坏面）**：没配 `ops.routeProvider/routeModel` 的现有部署，侧边栏三个动作从「能用宿主模型」变为「403 + 引导文案」；旧提示「本开关不提供 defaultProvider/defaultModel 覆盖，由宿主选择器承担」已被推翻（当时担心第二套模型配置面，真机证明实际后果是默认拉到付费旗舰）。`/ops/providers` 回执只增字段不改既有键名（`providers`/`default`/`configured` 仍在，语义改为链上视图），`ANCHOR_VERSION` 仍为 1，零新增依赖、不新开顶级标签。

门禁：`node --check index.js client.js anchor.js` 绿；`npm test` **261 pass / 0 fail**（较 0.7.9 +8：`buildOpsChain` 两例、`isLocalRouteName` 一例、`withOpsFeedback` 一例、providers 白名单重写一例、未钉定 403 / 链外 403 / 沿链降级 / 全链失败各一例、客户端降级行一例）。

## 0.7.9 (2026-12-04)

**feat(ops)：校验不再上按钮；LLM 每次回答分「思考 / 输出」两区；输出不符合校验格式一律打回重问（最多三轮）。**

侧边栏「LLM 操作」原来把 `validateBoard` 做成了第四个按钮，但它本质是每次改板都该跑的内部闸门 —— 摆在界面上既误导用户「不点一下就不安全」，又与落盘后的自动体检重复。同时它掩盖了一个更实质的问题：旧 `runOps` 对模型输出是**宽容丢弃**（`opsChanges` 把幽灵 id、空 title、非法 status 一条条滤掉、剩下的照常落盘），于是一次 refine 可能只改半块板，而模型永远收不到「你刚才哪一条不合规」的反馈。本版改成严格闸门：

- **`validateProposal(state, proposal, op)`（纯函数，新增）**：判定模型这一次的输出吃不吃得下 —— 非对象 / 缺 `changes` 数组 / 条目不是对象 / `kind` 非 `add|edit|remove` / `edit|remove` 指认板上没有的 id / `add` 缺 title 或 title 过长 / `edit` 空转 / `status` 非枚举 / `percent` 越界 / `order` 非数字 / 问询没给 `answer`。与 `validateBoard` 分工明确：后者管板数据合不合法，前者管模型输出能不能吃，它的 `errors` 就是打回时要逐条喂回去的话术。
- **打回重试（`OPS_MAX_ATTEMPTS = 3`）**：`withOpsFeedback` 把逐条原因贴回原提示重新要一次；三轮仍不合规则 **502 且板 revision 一次都不动**（取消半应用）。两条护栏**不**打回：条数超 8 走截断（可部分交付，不为格式多烧一次 token），问询硬塞的 `changes` 直接丢弃。
- **回答分两区**：三路 system 的输出形状升级为 `{"thinking":"…","changes":[…],"answer":"…"}`；`opsOutcome` 返回 `{think, kind, text}`，面板把 `thinking` 渲染成低一档灰字（`--dsw-alias-label-tertiary`）的思考区（模型没给就整块缺席、不留空框），结论进输出区；回执新增 `thinking` / `attempts` / `validation`。
- **界面去掉「校验」按钮**：`OPS_ACTIONS` 降为三项（refine/mutate/ask）；体检随每次回答自动跑，**顺利通过时不再占输出区一行**，只在硬错或有提醒时落进结论。`op:"validate"` 路由保留（外部消费者与单测仍在用）。i18n 去掉 `opsValidate`，补 `opsThink` / `opsOut` / `opsRetried`。

门禁：`node --check index.js client.js anchor.js` 绿；`npm test` **253 pass / 0 fail**（较 0.7.8 +7：`validateProposal` 三例、打回重试与 ask 空答打回三例、两区渲染一例）。`ANCHOR_VERSION` 仍为 1（只追加回执字段，不动既有键）。传输失败（宿主报错/超时）不在打回范围内 —— 那不是格式问题，重试只会多花一份 token。

## 0.7.8 (2026-12-04)

**docs：把 0.7.x 开发期写坏的四句中文注释/文案改回人话（零行为变更）。**

发布前通读 `git diff v0.6.3..HEAD` 的新增注释行（181 行）时抓到四处字符伪影 —— 都是开发期写注释时打错的词，不是宿主或插件行为问题，但它们全在“解释为何这么做”的位置上，读下去会被误导：

- `index.js` noteBoardWrite 上方：「模型刚刚**同过步**」→「刚刚**同步过**」；「催办会被**静拂**」→「会被**静默掉**」。
- `index.js` B2b 段头：「**会把当成人话**留在黄档」→「会**把它**当成人话留在黄档」（主语丢了）。
- `index.js` validate 分支：「面板随时能拿到**大磎**」→「拿到**体检结论**」。
