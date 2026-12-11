# 更新日志

本项目的所有值得记录的变更都写在这里。版本号遵循语义化版本。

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
- **收段从不强制**。新增 `goalCheckpointMode`（默认 `suggest`）：`suggest` 只说「可以考虑先收段（还在用同一批上下文就继续做）」，`require` 才改成「先收段再开新方向」，`off` 等价于 `goalCheckpointSteps:0`。插件没有 turn 阻断权，措辞是唯一的着力点，默认档必须让模型能判断「这活还没干完，继续」。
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
- `README.md` 侧边栏 LLM 操作节：同一处「刚刚**同过步**」→「**同步过**」。
- `CHANGELOG.md` 0.7.0 节的 `origin:'ops'` 条目：把同一对「**同过步** / **静拂**」也改了 —— 它不是引用旧注释原文，而是用散文描述行为，留着会让读者以为代码里真有这两个词。
- `index.js` 重大变更消息首句：「或**通到**侧边栏的 LLM 操作」→「或**经**侧边栏的 LLM 操作」（这句会真实落进输入队列给模型看，不只是注释）。

行为、配置面、锚点契约、用例集均不变：`npm test` **246 pass / 0 fail**，与 0.7.7 同数；`node --check index.js client.js anchor.js` 绿；`verify-package.mjs --offline` ALL PASS。按本仓纪律，注释也属于产物（非 build 型插件仓内即发布件），所以不单独攒着，直接走同一条发布回路重发。

## 0.7.7 (2026-12-04)

**fix(settings)：脏位改按「草稿值 ≠ 存值」算 —— 拨完即落盘的开关不再永久挂着「有未保存的改动」。**

真机回灌（沙箱宿主 0.2.2-rc.5 + 0.7.6）：写面已修好（`settings/mutate` 的 `path` 实测为两段 `["ops","enabled"]` / `["download","enabled"]`，四次全部 `ok:true`，`expectedRevision` 0→1→2→3→4 逐次推远，刷新后值仍在），但页脚出现两个提示并存：

```
<span class="dsu-hint dsu-spacer">有未保存的改动</span><span class="dsu-hint">已保存</span>
```

因为 `switchInput` / `segmentInput` 为了避免受控控件闪回， onChange 会先写一份**乐观草稿**再即时提交；而 `dirtyKeys` 当时只看「草稿里有没有这个键」，快照追平后那份草稿已与存储值相同，却仍被计为脏 —— 结果「保存」按钮永远可点，点下去还会把同样的值再写一轮。

- **`dirtyKeys(group)` 改为值比对**：拿 `buckets[group]` 做基准，`draft[group][key] !== bucket[key]` 才算脏；顶层标量走同式的 `scalarDirty(key)`（`todoSync` / `notifyMajorChanges`）。`hasDirty` 与 `flush()` 共用这一个口径，落盘完成后自动变清。仍保留乐观草稿（不改回纯受控），避免写入往返期间开关闪回。
- **不动写面**：0.7.6 定下来的叶路径提交（`scope.mutate` + `[group, key]`）逐字保留，本次只改脏位判定。
- **测试**：`test/settings.test.mjs` +1 用例「拨完即落盘的开关不再留脏」（钉住值比对、`scalarDirty` 接线，并反向断言旧的 `Object.keys(draft[group] || {})` 一行式必须消失）。`npm test` **246 pass / 0 fail**（245 → +1），零回归。

## 0.7.6 (2026-12-04)

**fix(settings)：设置卡的嵌套组改走 `scope.mutate` 叶路径 —— 此前每一次组写都被宿主拒收。**

真机回灌（沙箱宿主 0.2.2-rc.5 + dsh-progress-union 0.7.5）：拿新上的「LLM 操作与队列提醒」卡拨 `ops.enabled` 关，UI 直接报「**有未保存的改动**」+「**保存失败**」；抓同源请求：

```
POST api/settings/mutate  {"ns":"progress-union","ops":[{"op":"set","path":["ops"],"value":{"enabled":false}}],"expectedRevision":0}
→ {"result":{"ok":false,"error":{"code":"settings/rejected","message":"Config field \"ops\" is not volatile"}}}
```

查宿主 `@deepseek-ai/dsh-settings`：`isVolatilePath(schema, path)` 从根节点逐段下钻，`path:["ops"]` 要的是 **`ops` 这个对象自己**带 volatile，而本插件（按宿主表单生成的规则）只在**叶子上**标 `.volatile()`；再看客户端 `config-form.ts` —— `set(field, value)` 写死 `path: [field]` 单段，注释也明说 field 是 “scalar field inside the namespace section”。两条合起来：**嵌套组永远写不进去**。也就是说这个缺陷从设置卡上线那天起就存在，`assistant` / `observer` / `todo` 三组的开关和分段控件同样是“拨得动、落不了盘”（`notifyMajorChanges` / `todoSync` 这类顶层标量不受影响）。用户能真正把配置写进去一直是靠 profile 的 `cordis.patch.yml`，所以从未暴露。

- **新增 `writeOps(ops)`**：走 `scope.mutate` 的多段 path，`commitNow` 只写 `[…, key]` 这一条叶子，`flush()` 把草稿里的脏键一次原子提交；老宿主没有 `mutate` 句柄时才退回原来的整组 `set`（`canMutate()` 判定）。
- **顺带堵住一个静默数据丢失**：原来的整组铺回会把 `assistant` 整对象写回去，而 `apiKey` 是 `role('secret')`、前端快照里只有脱敏值 —— 一旦写入成功就会用脱敏串覆盖真密钥。叶路径只写用户真正动过的字段，`mutate` 的注释也正是为这种“视图不完整”的调用方设计的。
- **文案纠错**：侧边栏 `llmHint` 与实际座位不符（写的是「设置 → 插件 → dsh-progress-union」，实测在「设置 → 进度板」独立分节；bundle 详情页那个座位在本宿主里并不渲染本插件的卡），zh/en 均改为「设置 → 进度板」/ “Settings → Progress board”。
- **测试**：`test/settings.test.mjs` +1 用例「设置卡：每条写路径必须是 Config 里的 volatile 叶子」——从 client.js 扫出全部 `switchInput/segmentInput/numberInput/textInput/secretInput/commit` 接线（26 条）逐条对照 schema，漏标 volatile 或缺键即红；并把“嵌套组不得再整对象铺回”钉成反向断言。`npm test` **245 pass / 0 fail**（244 → +1），零回归。

## 0.7.5 (2026-12-04)

**feat(settings)：`ops.enabled` 等 v0.7.0 四组开关第一次有了真正可达的表单入口；ops 操作块不再把开关位钉在首帧。**

真机回灌（沙箱宿主 0.2.2-rc.5 + 0.7.4）：为了验「关掉 ops 后整块收起」，先往 profile 的 `cordis.patch.yml` 写 `ops: {enabled: false}`，重启后 `/progress-union/ops/providers` 照旧 `disabled:false`。同一条 patch 里 `assistant.mode: registered` 也已写了几个月，而 `configured` 回执一直是 `{mode:""}` —— 两个探针合起来指向同一个根因：**那条目的 `id` 写成了 `dsh-external/dsh-progress-union`，宿主里根本查无此串**。外部 bundle 的 patch 目标 id 是插件自身 `cordis.patch.yml` 里 `insert:` 的 **entry id**（本插件 = `progress-union`），既不是包名也不是 `dsh-external/<包名>`；且同层覆盖是**按键整体替换、不深合并**。改成 `id: progress-union` 后 `configured.mode` 立刻变 `registered`、`disabled` 立刻变 `true`。

顺着这条线查下去又抓到一个更基本的缺口：**设置卡只渲染 `assistant` / `observer` / `todo` 三组**（`readField` 里写死三元，其余组一律落到 observer 的桶），宿主也不会为外部插件另生成通用表单 —— 两个座位（`settings.section` 与 `plugins.bundle.config`）实测都只有那 4 组 10 个控件，全 DOM 搜不到 `ops` 字样。也就是说 0.7.2 上线的「整块开关」和 download/toolGloss/notifyMajorChanges 一样，**只有 schema、没有用户可达的入口**。

- **`ProgressUnionSettings` 补两张卡**：「下载感知与工序」（`download.enabled` / `showSubBar` / `markBackground` / `ttlMs` + `toolGloss.enabled` / `softNarrate` / `maxLen`）与「LLM 操作与队列提醒」（`ops.enabled` + 顶层标量 `notifyMajorChanges`）。开关走 `commitNow` 即时落盘，数字走草稿由「保存」提交，与既有三组同构。
- **`readField` 改为组查表**（`buckets = { assistant, observer, todo, download, toolGloss, ops }`），`flush()` 同步补上三个新组的整体回写；此前若只接线开关不接回写，会表现成「拨了开关但从未落盘」。
- **`LlmOpsBlock` 定期重探开关位**：新增 `OPS_POLL_MS = 15000`，`setOff(true)` 与 `setOff(false)` 成对出现，设置页拨完无需重挂载就跟上；默认 provider/model 只在首次探测回填（`primed` ref），不覆用户手选。卸载收定时器。
- **文案**：zh/en 各 +17 键（`setDl*` / `setGloss*` / `setOps*` / `setNotifyMajor*`）。本插件只注册 `zh`/`en` 两语，其余语种按既有设计回退英文。
- **测试**：`test/settings.test.mjs` +2 用例并扩写 volatile 叶子清单（补 `download.*`/`toolGloss.*`/`notifyMajorChanges`/`ops.enabled`，漏一个就红）：一张断言「有 volatile 就必须有表单入口」，一张断言开关位定期重探不钉首帧。`npm test` **244 pass / 0 fail**（242 → +2），零回归。


## 0.7.4 (2026-12-04)

**fix(download)：工具名本身就是解释器（实测 `pwsh`）时不再被 `isShell` 门拦下。**

真机回灌（沙箱宿主 0.2.2-rc.5 + dsh-progress-union 0.7.3）：改发 `curl.exe -L -o dl073/echarts.tgz http://registry.npmmirror.com/…`，面板 88 帧探针仍 `basis=""` / `subbar=NO-SUBBAR`。但板面 `current` 供出了真因：`自动同步：pwsh · command=New-Item -ItemType Directory -Force -Path dl073 | Out-Null; curl.exe -` —— 这行里的 `pwsh` 是 `lastTool.name`，即宿主把跑命令的工具直接报成解释器名，而不是 `Bash`。0.7.3 只修了命令词表，而 `classifyDownload` 在 `isShell` 那道门上就 `return null`，后面的首词归一与引号体拆分根本轮不到。

- **新增 `SHELL_INTERPRETERS` + `isShellToolName()`**：除工具名白名单外，再认一批「解释器即工具名」的形状（`sh/bash/zsh/ksh/dash/fish/nu/xonsh/busybox/pwsh/powershell/powershell_ise/cmd/command.com`），判定前先取 basename 并剥 `.exe/.cmd/.bat/.ps1`，所以 `C:\Program Files\PowerShell\7\pwsh.exe` 也算 shell 通道。
- **两处消费面同时接入**：`classifyDownload` 的 `isShell` 门改为 `isShellToolName(toolKey)`；`describeToolStep` 的 shell 分支同样改用它 —— 否则 Windows 会话里「工序人话」依旧退回 `pwsh` 裸名而不是一句话。
- **白名单补齐**：`SHELL_TOOL_NAMES` 补 `shell_exec / shell_run / run_shell / terminal_run`（宿主侧另一类常见命法）。
- **不放宽误判面**：`read_file` / `mcp__tools__fetch` 这类不在词表里的工具名，即使参数里带了 `command` 也仍然返回 `null`；解释器名但拿不出命令文本同样 `null`（软感知纪律不变）。
- **测试**：`test/download-classify.test.mjs` +3 用例（共 22）：pwsh/powershell 工具名命中真机命令串、非 shell 工具名不得被解释器名规则误放、`describeToolStep('pwsh', …)` 出人话。`npm test` **242 pass / 0 fail**（239 → +3），零回归。


## 0.7.3 (2026-12-04)

**fix(download)：Windows 宿主上 `curl.exe` / `Invoke-WebRequest` / `pwsh -Command "…"` 全漏识别，下载子条根本不出来。**

真机回灌（沙箱宿主 0.2.2-rc.5 + dsh-progress-union 0.7.2）：让模型跑 `mkdir -p dl072 && curl -L -o dl072/node.tar.gz https://…`，整个回合里 `snapshot.download` 恒为 idle、`.pb-dock-dl` 一次都没渲染（DOM 探针 20+ 次全为 `NO-SUBBAR`，后台轮询 0 样本）。查下来不是网络问题（curl 因 SChannel `SEC_E_NO_CREDENTIALS` 零字节退出），而是 **分类器只认 POSIX 首词**：DSH 的 Bash 工具在 Windows 上实落 pwsh，命令名带 `.exe` 后缀与路径前缀，首词比对永远对不上。

- **首词归一**：新增 `normalizeHead()`——剥引号、取 basename（`\\` 与 `/` 都给）、去 `.exe/.cmd/.bat/.ps1` 后缀。`headWord()` 与三处 `findIndex(w => w.toLowerCase() === head)`（classifyDownload / glossCommand）统一改用它。于是 `C:\Windows\System32\curl.exe -O …`、`/mingw64/bin/git.exe clone …`、`WGET.EXE -q …` 均能识别。
- **shell 包层拆引号体**：新增 `wrapperSegments()`（`pwsh|powershell|sh|bash|zsh|dash|cmd|wsl` + `-Command|-c|/c|-file` 后的引号体再切一段，只拆一层不递归），并入 `classifyDownload` 的逐段循环。`pwsh -Command "curl.exe -L -o out.bin …"` 不再因为外层首词是 `pwsh` 而整条静默。
- **PowerShell 自有下载词入表**：`DOWNLOADERS` 补 `invoke-webrequest / iwr / invoke-restmethod / irm / start-bitstransfer`；`firstOperand` 的输出型 flag 扩到 `-OutFile / -FilePath / -Destination / -Uri` 等（`iwr URL -OutFile a.txt` 目标取 URL 末段，`iwr -Uri URL -OutFile big.iso` 目标取文件名）。
- **工序可解释同步**：`HEAD_GLOSS` 补 `invoke-webrequest/iwr → 下载文件`、`invoke-restmethod/irm → 发 HTTP 请求`、`start-bitstransfer → 传输文件`、`new-item → 建目录或文件`、`set-variable → 设环境变量`、`test-path → 查路径`，避免 Windows 会话里「最近动作」退回 `Bash×n`。
- **不误判**：新增反例用例 — `pwsh -Command "Get-Process | …"`、`git.exe status --short`、`New-Item -ItemType Directory out` 仍必须返回 `null`（软感知只认词表，不做语义猜）。POSIX 旧用例零修改全绿。
- **测试**：`test/download-classify.test.mjs` +5 用例（共 19），`npm test` **239 pass / 0 fail**（234 → +5），零回归。


## 0.7.2 (2026-12-04)

**feat(ops)：侧边栏 LLM 任务操作面补上整块开关 `ops.enabled`，关掉后不枚举宿主、不发 token、面板整块收起。**

- **配置面**：`Config` 新增 `ops: z.object({ enabled: z.boolean().default(true).volatile() }).default({})`，与 `download` / `toolGloss` 同构。三处同步齐全（schema 叶子 `.volatile()` + `DEFAULT_CONFIG.ops = { enabled: true }` + `apply()` 里 `flatSection('ops', DEFAULT_CONFIG.ops)` 解包），所以设置页改完立即热生效，老 profile 零迁移。
- **`GET /ops/providers`**：`ops.enabled !== true` 时早退，直接报 `{ok:true, disabled:true, providers:[], default:{provider:'',model:''}, configured:{…}}`，且**不再打宿主 `llm.listProviders()`**（省一次宿主调用）。正常路径新增显式 `disabled:false`，让客户端区分「没配服务」和「整块关了」两种空下拉。
- **`POST /ops`**：新增 `forbidden()`（`error.statusCode = 403`），门只卡在三个花 token 的动作上 —— `refine` / `mutate` / `ask` 一律 403 并回可读文案；`validate` 是纯本地零 token 的板面体检，照常 200，不因开关被封。
- **客户端**：`fetchOpsProviders()` 透出 `disabled`；`LlmOpsBlock` 新增 `off` 状态，在全部 hooks 之后 `if (off) return null` 整块不渲染（而不是摆一排点了就报错的按钮，也不是给一个空白下拉）。
- **默认模型口径不变**：仍只走 `assistant.*` 与宿主 `agentDefaultModel.currentSelection()`，本开关不提供 `defaultProvider/defaultModel` 覆盖 —— 计划里的这两个字段由宿主模型选择器承担，避免插件里长出第二套模型配置面（与 rc.3 已实现的 providers 逻辑一致，属口径收敛而非删功能）。
- **测试**：`test/ops.test.mjs` 新增开关用例（providers 报 `disabled:true` 且 `listProviders` 调用数为 0、三动作 403、validate 200）并在原 providers 用例补 `disabled===false`；`test/client.test.mjs` 补 disabled 透出 / `setOff` 早退 / hook 顺序断言。`npm test` **234 pass / 0 fail**，零回归。


## 0.7.1 (2026-12-04)

**fix(ops)：同回合被合并的重大变更也要告知客户端，否则面板 wake 与 R4 提醒还是会在队列里各留一条。**

- `maybeNotifyMajorChange` 从布尔改为**三态**：`'sent'`（真的投了一条）/ `'merged'`（同 rev 或同回合已被合并）/ `'none'`（非结构性、关板、开关关掉、无活 agent 或派发失败）。`applyChanges` 相应回传 `notified` 与 **`noticeMerged`** 两个布尔，`/action` 与 `/ops` 回执一并带。
- 客户端 `mutate()` 的 wake 门控补上第二个条件：`if (addedTitles.length > 0 && body.notified !== true && body.noticeMerged !== true)`。真机实测（0.7.0 钉到沙箱宿主 0.2.2-rc.5）：同回合第一次改板只出**一条**黄档 `<progress-major-change rev="4">`（去重生效），但第 2/3 次因 `notified=false` 仍会触发客户端 wake，导致队列里多发一条绿档「我在进度板新增了任务」。本版消除该重复。
- 行为不变式：`notified=false` 且 `noticeMerged=false` 时客户端 wake **逐字退回 0.6.x**（关板 / 关掉 `notifyMajorChanges` / 无活 agent 均靠这一条兜底，不会让提醒静默消失）。
- **真机实测口径（不属修复，只记录）**：宿主输入流量面板的黄档 DOM 值是 `data-tier="next"`（标签「插话中」，圆点 `rgb(245,158,11)`），且系统注入的 next 档条目只给「收回排队」（**可撤回、不可就地编辑**），而 `later` 绿档条目（`rgb(34,197,94)`）才有完整的上移/下移/编辑/删除/打断并输入按钮——这是宿主渲染规则，插件侧无法改写。另：工具调用长时间执行时 `agent.status` 可不报 `running`，此时按计划的 idle 分支走 `followup`（绿档）。
- 测试：`test/major-change-notice.test.mjs` 补 `noticeMerged` 四组断言（首次 false / 同回合 true / 开关关掉 false / 关板 false），`test/ops.test.mjs` 补「同回合第 2 次 ops 改板：`notified=false` + `noticeMerged=true` + 队列仍只一条」，`test/client.test.mjs` 改钉新门控。`npm test` 233 pass / 0 fail。

## 0.7.0 (2026-12-04)

**feat(release)：下载感知 + 下载子进度条 + 侧边栏 LLM 任务操作 + 重大变更落输入队列 + 工序可解释，五项能力正式转正（rc.1→rc.3 阶梯收口）。**

- **R1 下载软感知**：`classifyDownload(name, argsRaw)` 识别 clone/pull/curl/wget/npm/pip/docker 拉取类动作，只进观察块与催办语料，**绝不拦截、不改写工具调用**；`snapshot.download` 携带 `{active,name,target,bytes,elapsedMs,basis,inBackground}`。
- **R2 下载子进度条**：输入框迷你条在主条下方多一行子条，真值全部来自**自解析 `tool/result` 标准输出**（`parseProgress` 解 `NN%` / `x/y MiB` / Cloning into… / Receiving objects），零跨插件依赖；解不出真值时走 `elapsed` 斜条纹 + 已用时长，**绝不用随机数假扮百分比**。
- **R3 侧边栏 LLM 任务操作**：`ProgressSidePanel` 内 `LlmOpsBlock`（provider/model 双下拉 + 四按钮）→ `POST /progress-union/ops`，细化拆分/按指令改板/问询/校验四 op 共用一条 `callAssistant → parseProposal → validateBoard → applyChanges(origin:'ops')` 通道；**不新开顶级标签、不注册槽位、零新增依赖**，落盘回执经 `applyRemoteSnapshot` 就地刷板。
- **R4 重大变更落输入队列**：`maybeNotifyMajorChange` 在 add/remove/order 型结构变更后把提醒递进 inbox——`running` → `agent.steer`（next-step 黄档可见可编辑），空闲 → `agent.followup`；正文裹 `<progress-major-change rev="N">`，同 rev 不重投、同回合只提一次。
- **R5 工序可解释**：`describeToolStep`/`glossCommand` 规则表（约 70 条命令首词 + 文件类 + `apply_patch` 反推 + `run_code` 递归解 PTC 内层）让观察块「最近动作」行从 `Bash×3` 变成 `Bash 跑测试 → 结果：233 passed`；`toolGloss.enabled=false` 逐字退回 0.6.x 文案。**不注册 act、不挂 tools.guard、不做 autoEventize**，与 dsh-better-tooluse 无任何运行期关系。
- **0.7.0 收口修复（真机实测偏差）**：面板新增任务后 `dsh-input-traffic` 里出现**两条同文排队条目**——客户端 `wakeAgent` 与 R4 服务端提醒是两条独立通道。`applyChanges` 现在回传 `notified`（`/action` 与 `/ops` 回执一并带上），客户端改为 `if (addedTitles.length > 0 && body.notified !== true)` 才补发 wake，**同一次改板在队列里只留一条**；服务端没落队列（关板/无活 agent/开关关掉）时 wake 行为与 0.6.x 完全一致，不退化。
- **文档**：README 新增五小节（下载类感知 / 下载子进度条 / 侧边栏 LLM 任务操作 / 重大变更落输入队列 / 工序可解释），逐节写明「与 dsh-better-tooluse 无运行期关系、零新增依赖、不注册 act」。
- **测试**：五个新文件 `test/download-classify.test.mjs`、`test/parse-progress.test.mjs`、`test/tool-gloss.test.mjs`、`test/ops.test.mjs`、`test/major-change-notice.test.mjs`，加 `test/client.test.mjs` 扩写（源码级契约 + 真调用渲染）；`npm test` **233 pass / 0 fail**（0.6.3 基线 165 → +68），零回归。装机侧：沙箱 profile 换钉后产物哈希与仓内一致（LF 归一），`/ops/providers` 返回 2 个 provider，面板四按钮与双下拉实测可用，队列条目可编辑可删除。

## 0.7.0-rc.3 (2026-12-04)

**feat(ops)：侧边栏板内 LLM 任务操作（R3）+ 重大变更落输入队列（R4）——不新开顶级标签、零新增依赖。**

- **新增导出纯函数** `validateBoard(input)`：接受 `[{...}]` 或 `{items:[...]}`，**绝不抛错**。硬错（项数 >60、缺/过长 title（>180）、`status` 不在枚举、`percent` 越界、`done` 但 round(pct)≠100、`order` 非数字）拦下不写；可疑但可写的只进 warnings（空板、重复 title、order 重复、同时 doing 多项）。它同时是 `/ops` 落盘前的最后一道闸。
- **`GET ${ROUTE_BASE}/ops/providers`**：口径照 prime-memory——先 `ctx.llm.listProviders()`（退 `llm` 服务），映射成 `{id,label,models[]}`，再取 `ctx.get('agentDefaultModel')?.currentSelection?.()` 当默认选中；宿主没给服务时**退回空数组而不是 500**，`default` 退设置页里的 `assistant.provider/model`。路由只挂 union 主前缀，非 GET 返 405。
- **`POST ${ROUTE_BASE}/ops`** `{sessionId,op,question?,provider?,model?}`：四 op 共用一条 `callAssistant → parseProposal → applyChanges` 通道（**零新增依赖、不新开标签**）。`refine`（细化拆分）/`mutate`（按指令增删改排序）落盘；`ask` 只回文本、模型硬塞 changes 也不写；`validate` 纯本地跑，**一次 token 都不花**。护栏：改动截 8 条、未知 id 与空 title 直接丢弃；参数不合法/辅助模型未配置 → 400 且板 revision 不动；模型答非 JSON → 502 且板不动。新增 `OPS_REFINE_SYSTEM` / `OPS_MUTATE_SYSTEM` / `OPS_ASK_SYSTEM` 三个严格 JSON system 常量（要求只输出对象、不写围栏、排序用 0-based `order`）；喂给模型的板**必带项 id**（`<progress-board ids="true">`），否则它无法指认 edit/remove 目标。
- **`origin:'ops'` 新增值**：`noteBoardWrite` 将 `ops` 与 `observer`/`assistant` 同列，**侧边栏的 LLM 操作不算「主模型刚刚同步过」**（`stepsSinceModel` 不归零，催办不会被静默掉）。
- **R4 重大变更落队** `maybeNotifyMajorChange(sid, records, rev)`：仅 `add`/`remove`/`order` 字段变更触发（`current`/`percent`/`status` 不算）。正文裹 `<progress-major-change rev="N">`，内含变更行（`+ 新增：` / `- 删除：` / `↕ 排序：（from → to`）+ 当前清单 + 「不要按旧顺序推进；动手前先用 progress_update 对账」，所以模型不用重新拉板。`agent.status==='running'` → `agent.steer(msg)`（本回合 next-step，在 dsh-input-traffic 里进黄档）；空闲 → `agent.followup(msg)`。消息 `role:'user'` + `source:{kind:'user',producer:'dsh-progress-union',rev}`，正对 `isHumanSteer(row)`（`source.kind` 为 `undefined|'user'`）的黄档渲染条件。**两层去重**：同 rev 不重投（`obs.noticeRev`）+ 同回合只提一次（`turn/start` 使 `obs.turnSeq += 1`，新回合才能再提）；`notifyMajorChanges=false`、关板、无活 agent 均零发；`steer` 抛错只记日志且**绝不退回 `followup` 补发**（避免同一次改板出现两条队列消息）。调用点在 `applyChanges` 的 revision 变更块尾部包 try/catch，提醒失败连带不会让改板失败。
- **面板（client.js）**：`ProgressSidePanel` 在 AddTask 与页脚之间新增 `LlmOpsBlock`——provider/model 双 `select`（拉 `/ops/providers`，默认项为「沿用设置页」）+ 单行输入 + 细化拆分/按指令改板/问询/校验四按钮 → `POST /ops` → 回执里的 `snapshot` 经 `applyRemoteSnapshot` 就地刷板并 `broadcastProgress`（不额外 GET）。只挂一处、`sidebarRightTabs` 零动，**确认不新开顶级标签**。样式 `.pb-ops*` 全走 `--dsw-alias-*` 令牌（brand/error/warn 三档左边线），无硬编 hex/rgb；760px 收掉提示文案，520px 下拉竖排。新增 zh/en 各 15 个 `ops*` 键。
- **测试**：新增 `test/ops.test.mjs`（14 例，含「ops 落盘后观察块仍报 `synced="N 步前"`」）与 `test/major-change-notice.test.mjs`（9 例：idle→followup / running→steer 不排 followup / 非结构性零发 / 同回合合并 / 新回合可再提且 rev 不重 / 开关与关板零发 / 无活 agent 与 steer 抛错只吞不炸 / 不叠加催办队列）；`test/client.test.mjs` 扩 5 例（`opsOutcome` 从源码抠出真跑 + 不新开标签/令牌/双语成对源码断言）。`npm test` 232 pass / 0 fail（rc.2 的 204 → +28），零回归。

## 0.7.0-rc.2 (2026-12-04)

**feat(gloss+ui)：下载子进度条落到输入框迷你条，工序可解释三层上线（R2 展示面 + R5）——真值全部自解析，零跨插件依赖。**

- **子进度条（client.js）**：`ProgressDock` 在主条行（`.pb-dock-row`）之后、展开列表之前渲染 `downloadRow(snapshot.download, t)`。两档形态严格对应后端 `basis`：`stdout` / `board` 才画实际填充宽度并显示百分比；`elapsed`（只有动作记录、没有真值）走 `indeterminate` 斜条纹 + 已用时长，**绝不拿随机数或驻留 100% 假扮百分比**。后台下载追加 warn 色徽标（`.pb-badge-bg`），悬停 title 拼「动作 · 目标 · 字节 · 耗时 · 真值来源」。
- **窄屏与动效**：`@media (max-width: 760px)` 去掉左缩进、限名称宽、隐去时长；`520px` 整行收起，不给主条添高度。条纹动画受 `prefers-reduced-motion: reduce` 关闭。配色全部走 `--dsw-alias-*` 宿主令牌（含 `color-mix`），无硬编 hex/rgb，皮肤切换不失配（延续 0.6.x 的 `--dsw-alias-bg-base` 前景区分纪律）。
- **关板不渲染**：`downloadRow` 首行 `if (!dl || dl.active !== true) return null` —— 后端在板关闭、`download.showSubBar=false` 或记录过期时不下发 `download`，浏览器半不留空行，迷你条高度逐字等于 0.6.x。
- **R5 层 1（可解释规则表）**：新增导出纯函数 `describeToolStep(name, argsRaw, maxLen)` 与 `glossCommand(command)`。命令型工具按**首段首词**二跳分派（`git clone`→克隆仓库、`npm ci && npm test`→按锁文件装依赖、`docker build`→构建镜像、`npx create-vite`→临时跑 create-vite），另有约 70 条首词表覆盖 ls/cat/grep/curl 等；文件类走参数名并只留路径末段；`apply_patch` 从 `*** Update File:` / `+++ b/x` 反推被改文件；`run_code` 递归解 `tools.xxx(` 出「PTC 内层 shell+read」；`act` 包装先 `unwrapAct` 解一层。猜不出退回 `key=value`（单值截 24），全空返回空串——沿用 `filePathOf` 的「拿不到就不记」纪律，不写「执行了一个操作」这类空话。
- **R5 层 2（结果回显）**：`recordTool` 给 `o.tools[]` 附 `gloss` 与 `cid`；`tool/result` 到达时 `attachToolResult()` 按 callId 对齐（缺失则退化为 120s 窗口内最后一条未挂结果的动作）写 `result = resultDigest(text, failed)`（≤60 字，区分 `结果：` / `失败：` / `失败（无输出）`，且不覆盖 `lastToolError`）。观察块「最近动作」行、todo 校对输入、助手审查输入三处统一走 `toolLabel()`，形如 `Bash 跑测试 → 结果：188 passed in 6.4s`。
- **R5 层 3（叙述纪律）**：`systemPrompt.context` 观察块尾部追加一行静态纪律 `▸ 每步工具前用一行写清「▸ <动作> → <本步目的>」`，`toolGloss.softNarrate=false` 可关；**不做 pre-step 逐条注入、不注册 act、不挂 tools.guard、不做 autoEventize**（grep 复核），与 dsh-better-tooluse 无任何运行期关系、零新增依赖。
- **退回保证**：`toolGloss.enabled=false` 时三处渲染逐字退回 0.6.x 的 `name×count → name` 串（新用例按 0.6.x 原算法重算后逐字节比较）。
- **locales**：client.js 内联 zh/en 两份字典各补 11 个 `dl*` 键（`dlDownload/dlInstall/dlClone/dlPull/dlUnnamed/dlBackground/dlSecUnit/dlMinUnit/dlBasisStdout/dlBasisBoard/dlBasisElapsed`），用例断言两字典成对出现。
- **测试**：新增 `test/tool-gloss.test.mjs`（11 例）+ `test/client.test.mjs` 扩 5 例（子条三档形态与关板门控走**真调用**：从源码抠出 `downloadRow` 在 stub `h/t` 下实际渲染，而非只做源码正则）；`npm test` 204 pass / 0 fail（rc.1 的 188 → +16），零回归。

## 0.7.0-rc.1 (2026-12-04)

**feat(download)：下载类软感知与进度真值数据面（R1 + R2 后端）——只识别与催办，绝不拦截工具。**

- **新增导出纯函数** `classifyDownload(name, argsRaw)`：安装器词表（npm/pnpm/yarn/bun/pip/uv/conda/brew/cargo/go/dotnet/mix/composer）只认 `install|add|i|ci|clone|fetch|pull` 等**真产生网络拉取**的动词，显式排除 `test|run|ls|list|view|freeze|build`；`git clone`、`docker pull`、`curl -O`、`wget`、`npx` 走各自分支；`--dry-run` 段不记；后台线索取独立 `&` / `nohup` / `--detach` / `detached` 参数 / 后台执行器工具名。猜不出目标一律返回 `null`，沿用 `filePathOf` 的「拿不到就不记」纪律。
- **新增导出纯函数** `parseProgress(name, resultText)` → `{percent, bytesDone, bytesTotal} | null`：覆盖 wget/curl 的 `45%` 与 `12.3MB/27.8MB`、`45.2 kB of 1.2 MB`、pip/uv 的单尾单位 `75.2/128.6 MB`、括号里的总量 `Downloading numpy (12.6 MB)`、git 的 `Receiving objects: 62%`、pnpm 的 `[3/12] Installing` 步数比（仅下载语境采信）。前置逆序断言挡掉 `zip45%` / `-12%` / `150%`；**无命中返回 null，绝不臆造数值**。
- **两函数开头统一 `unwrapAct(name, argsRaw)`**（一层解包 `{tool, input}`），使 `act` 包装下的下载也能识别。**不注册 act、不挂 tools.guard、不做 autoEventize**：本插件仍然只是观察者。
- **配置面**（逐叶子 `volatile`，设置页改完即生效）：`download.{enabled,ttlMs:480000,showSubBar,markBackground}`、`toolGloss.{enabled,softNarrate,maxLen:46}`、`notifyMajorChanges`；`download.enabled=false` 时观察块与快照逐字退回 0.6.x。
- **订阅面**：`session/event` 新增 `tool/result` 分支→`recordToolResult()`，把 `data.message` 文本压平取**尾部 400 字**写 `obsOf(sid).lastResult`，按 callId/ttl 对齐后驱动 `parseProgress` 写 `downloadGuess`。归档侧的 `interesting` 白名单**刻意不收** `tool/result`（工具输出是大 payload），真值只走观察者单值字段 → 长会话下 observers 内存仍有界。
- **快照**：`publicSnapshot` 追加 `download`（8 键：`active/basis/kind/target/percent/bytes/background/elapsedSec`），真值优先级 `stdout` > 板项 `board` > 只有动作记录的 `elapsed`；过期或跑满 100% 驻留 30 秒后整块清掉。`items[]` 追加 `isDownload`。`ANCHOR_VERSION` 仍为 1，只追加字段。
- **观察块**：下载进行中追加 `⬇ 下载中：<target>（45% · 12.3MB/27.8MB · 后台）` 行；板上没有对应 doing 下载项时再追一条催办子句。关板/全完成仍返回空串。
- **发布卫生**：上一版遗留的 `dsh.plugin.json` 与 `STAR_VERSION` 双清单漂移已归位（0.6.3），本次三处同步写 `0.7.0-rc.1`；`publishConfig.tag` 临时置 `rc`（避开包门禁 V4），正式版改回 `latest`。另补 `dsh.client.inject` 五个 `@deepseek-ai/dsh-client-*` 的 **optional peerDependencies**（照 dsh-brief-sidebar 先例，范围同 `engines.dsh`）——长期挂着包门禁 V3 的漏配检测，现在转绿。
- **测试**：新增 `test/download-classify.test.mjs`（14 条：命中/误判边界/后台线索/act 透传/观察块接线/快照三档）与 `test/parse-progress.test.mjs`（9 条：六类工具样本出真值，无进度行一律 null）；全量 **165 → 188 条通过**，0.6.x 基线零回归。

## 0.6.3 (2026-12-02)

**feat(panel)：黄色提示卡与「本会话语用量」条不再互相压边 —— 面板上下间距成体系。**

- **现象**（用户截图）：`.pb-llm`（进度辅助 LLM 未启用提示）的底边框被用量条压住，卡片最后一行文字贴着边框。
- **根因**：`.pb-llm { margin: 10px 0 0 }` 底部没有间距，同时 `.pb-side > .pb-usage { margin: -4px 0 12px }` 用负上边距向上吃 4px——两条相邻元素正好互相吃掉，实测间距 ≈ 0。
- **修复**：提示卡 `10/12`、用量条 `0/12`；另补 `.pb-side > .pb-llm + .pb-side-error { margin-top: 12px }` 让 readError / actionError / autoWarn 与提示卡相邻时不贴边。
- **不变式**：`.pb-side` 内相邻块最小间距 ≥ 8px，任何 `margin-top` 不得为负（`client.test.mjs` 断言源码，回归即红）。
- **测试**：全量 **165 条通过**（0.6.2 的 164 + 本次间距断言 1）。

## 0.6.2 (2026-12-02)

**fix(resume)：冷启动从归档回灌板 —— 意外中止后任务记录与版本号不再从 0 重开。**

- **现象**：进程被强杀 / 宿主崩溃 / 换 `DSH_HOME` 后重开同一会话，板里任务全没了、`revision` 回到 0，模型收到「进度板当前为空，先建 2–5 项」把整份计划重建一遍。
- **根因**：`ensureState()` 只管 KV，KV 缺失就造空板；`kickoffContext()` 看到 `items.length === 0` 就发「为空」；归档里的 `items`/`revision` 从来没被拿来回灌（0.6.0 只把它渲染成一次性的 `<progress_resume>` 文本）。
- **修复**：新增导出纯函数 `mergeArchiveIntoState(state, archive, atMs)`——板为空或归档 `revision` 更新时回灌 `items` 与 `revision`（取 max，**单调不回头**），并接续 `board.enabled`（归档只可能由已开板会话写出）；`ensureState()` 末尾接 `hydrateOnce()`（每会话每进程只读一次盘，回灌即落盘并同步 `archiveHeadCache`）。
- **模型侧**：`kickoffContext()` 改走 `ensureState()`（模型请求可能早于面板轮询），新增「已从上一版会话归档接续（归档 vN · rev N · HH:MM，共 N 项）…不要从 0 重建计划」分支 + `restoredNudged`（同进程只催一次）；`renderResumeBlock(loaded, state)` 追加「板已按本归档回灌，直接沿用」行。
- **顺带修**：`captureArchive()` 末尾 `void persist()`——`archiveSeq` 不再只写内存（线上出现 record `1` / index `3` 的漂移）。
- **面板**：快照新增 `restoredFrom{seq,revision,at,reason,degraded,items}`，标题下渲染虚线来源行「已从归档 v3 · rev 27 恢复，共 5 项」，用户能分辨「接续板」与「新板」。`emptyState` 补 `restoredFrom:null`，老记录零迁移（读取处一律 `isObject` 判空）。
- **约束**：不改 `archive.js` 契约（`ARCHIVE_VERSION` 仍为 1）、不改 `ANCHOR_VERSION`；`archiveEnabled=false` 时回灌完全关闭；回灌异常只吞掉，绝不阻断板。
- **测试**：新增 `test/restore-hydrate.test.mjs`（9 条：KV 缺失回灌 / 再写一次 rev+1 / KV 落后采用归档 / KV 不落后不回灌 / 关档不回灌不写盘 / head 坏降级 / kickoff 文案唯一 / `archiveSeq` 落盘 / 老记录无字段），`client.test.mjs` +2 条；全量 **154 → 165 条通过**。反向验证：把 `adopted` 强制 `false` → 新增用例红 2 条，还原后全绿。

## 0.6.1 (2026-12-02)

**chore(release)：star 面板 v4 收口 —— 三动作描边胶囊 + `v4.supported` 键，自 `0.6.1-rc.1` 晋级（行为无新增）。**

- 收口版：只改版本号与本文档，0.6.1-rc.1 起的行为原样晋级（commit `3585e15`）。

## 0.6.1-rc.1 (2026-12-02)

**feat(star 面板 v4)：三动作改为描边胶囊按钮 `dsh-star-btn`，收敛键换代 `v4.supported` 并清掉 v3/v2/v1 旧键。**（据 git 历史 `a764ef6` 补写）

## 0.6.0 (2026-12-02)

**feat(会话归档)：每回合落一版可回放归档 + handoff 规则摘要 + 重启注入一次 —— 「重启不从零理解任务」。新增对外契约面（`./archive` 子路径、三条只读路由、锚点追加 `archive` 字段），按 semver 记为 **minor**；旧 consumer 零改动（`ANCHOR_VERSION` 仍为 1，只追加字段/路由/命令）。**

- **为什么**：板状态本来就在宿主 KV 里（`storages/progress_union/sessions/*.json`），所以「重启从零」不是落盘缺失，而是**没有版本链、没有可读摘要、没有注入**。`persist()` 是覆盖写，只有当前态。
- **新模块 `archive.js`（零依赖 ESM）**：`ARCHIVE_VERSION=1`、`ARCHIVE_ROUTES`（latest/versions/version）、`ARCHIVE_KEEP_VERSIONS=10`、`ARCHIVE_KEEP_DAYS=7`、`isArchive`（宽松形状）、`archiveLine`、`archiveDir`（`sha256(sessionId)` 前 16 hex）、`archiveVersionPath`（`v000007.json`）、`pickRestoreTarget`（head → head-1 → null）、`computeChecksum/verifyChecksum`（除 checksum 外全字段稳定序列化+`sha256`）、`truncateArchive`（先砍 `doneSoFar` 再砍 `filesTouched`）、`pruneArchives`。
- **写入面**：`turn/end` 延后一个 `queueMicrotask` 落 `reason:'turn'`（避开宿主 `commit()` 的 `appending` 窗口，CCI 0.17 `manifest-failed` 即此）；`applyChanges` 成功后 200ms 去抖落 `reason:'revision'`（同 revision 已归档则跳过）；`session/disposed` 与插件卸载同步落 `reason:'dispose'`。顺序固定「先版本文件、后 `index.json`」，崩溃最多多一个孤儿版本，索引不脏。
- **handoff 纯规则**（不调模型）：`objective / doneSoFar / inFlight / nextItems / filesTouched / openUnits / lastTurn`；事件原料来自 `session/event` 的 240 条环形缓冲（只收 tool/assistant/turn/user 四类，不把大 payload 常驻内存）；宿主事件面缺失时降级 `generatedBy:'rules-board-only'`。
- **恢复**：head checksum 坏 → 自动回退 head-1 且 `degraded:true`；两者都坏 → null + `degraded`，**绝不把「读不到」当「从零开始」**。每实例每会话首个模型请求注入一次 `<progress_resume seq revision reason at>`（objective / 正在做 / 接下来 / 已完成 / 涉及文件 / 未闭合单元 / 恢复说明），之后不再注入；`/progress-resume [seq]` 命令兜底（纯文本，不写板）。
- **保留策略**：每会话 ≤10 版、只留 7 天内；head 与 head-1 无条件保留（闲置超 7 天收敛到 2 版）；复用既有 4s sweep 定时器、默认 24h 扫一次，磁盘上限约 `10 × 32KB/会话`。
- **对外面**：`ctx.provide('progressAnchor')` 新增 `.archive(sid)` / `.handoff(sid)`；锚点安装追加 `archive:{seq,revision,at,reason,handoff,degraded}`；HTTP 三路由（非 GET → 405、缺参 → 400、读失败 → 200 `{ok:false,degraded}`）。
- **配置**（六键，全部 default，老 profile 零迁移）：`archiveEnabled=true`、`archiveKeepVersions=10`、`archiveKeepDays=7`、`archiveHandoffTurns=3`、`archiveInjectOnResume=true`、`archiveMaxBytes=32768`。
- **R9 失败不阻断**：归档任何失败只写 `state.archiveError`（快照 `archive.error` 回显），绝不阻断板写入、绝不抛到宿主。
- **测试**：新增 `test/archive.test.mjs`（契约/路径/校验和/原子序/保留策略/裁剪）、`test/archive-restore.test.mjs`（head 坏→head-1→null、三路由 405/400）、`test/archive-inject.test.mjs`（turn 落版/revision 去抖/dispose 兜底/一次注入/degraded 文案/命令/失败不阻断/大板裁剪/sweep prune 接线），全量 **154 条通过**（0.5.14 的 125 条无回归）。

## 0.5.14 (2026-12-02)

**fix(快捷入口)：`close()` 传的是注册 kind 而不是页签 id —— 0.5.12 起「点头部图标收起，再展开右栏，任务板页签还在」。**

现象（用户原话）：「任务板打开情况下点击顶部任务板按钮，再打开右侧板栏，会发现任务板没有临时注销标签页。」

- **根因**：宿主 `ISidebarRight.close(tabId)` 只认 **`layout.tabs` 的键**，而右栏的页签 id 是宿主 mint 出来的 `tab1/tab2/…`
  （`persistence.ts` 的 zod 校验 `^tab[1-9][0-9]*$` 即此契约），注册时的 `kind`（`progress-union`）从来不是键。
  `closeIn()` 先查 `surface.layout.tabs[tabId]`，查不到直接 `return` —— 0.5.12 传 `close(RIGHT_TAB_KIND)` 是一次**静默 no-op**：
  入口命中了、命中后折叠也做了，唯独页签从没被关。于是「收起→展开右栏→板还摊在那儿」。
- **fix**：改用 `ctx.sidebarRight.active().id` 这个真实页签 id；`id` 不是非空字符串时宁可不关（只折叠），
  绝不再拿 `kind` 或 `undefined` 顶上。页签类型仍注册着，再点入口由 `openTab` 重新打开 —— 语义仍是「临时注销」。
- **test**：`test/entry-toggle.test.mjs` 的桩从 `id: 'dsh-progress-union'`（把 bug 写进了断言）改成真实形态 `tab3/tab4`，
  并新增两条守卫：①回归锁——`close` 的实参永远不等于 `KIND`；②拿不到 `tabId` 时不得调用 `close`，折叠照做。全量 125 条通过。

## 0.5.13 (2026-12-02)

**release(重新切包)：0.5.12 内容复验 + 发版双向校验 —— 无运行时代码变更。**

起因：桌面 profile 一直钉在 **0.5.7**，而那版 `client.js` 第 16 行 `const PROGRESS_EVENT = 'progress-union:changed'` 漏分号，
紧随其后的 star IIFE 以 `(function () {` 开头，被 ASI 拼成「对字符串的调用」（`TypeError: "progress-union:changed" is not a function`），
factory(require) 物化即抛错 → 整个浏览器半边（头部图标 / 输入框迷你条 / 右栏页签 / better-sidebar 页签 / 设置分节）一起消失，
而宿主半边照常工作，现场只剩「入口没了」。0.5.9 已修，但 profile 钉的是 0.5.7，任何一次重装都会把修好的版本顶回旧版 ——
本次发版即为把这条例行链路切断：先复核 0.5.12 已发布包与仓库 HEAD 逐字节一致（仅 CRLF→LF 归一，`client.js` 分号在位），
再把「发版前后各验一遍」固化成动作。

- **发版前**：`node --check index.js client.js anchor.js` + `npm test`（123 例，含 `test/client-materialize.test.mjs` 真的在 vm 里物化一次 client.js 锁死 ASI 路径）+ `npm pack --dry-run` 清单核对。
- **发版后（registry 回填校验）**：从 npmjs 拉回正式 tgz，断言 ①`client.js` 的 `PROGRESS_EVENT` 行分号在位、②`package.json`/`dsh.plugin.json`/`STAR_VERSION` 三处版本恒等、③tgz 内每个文件与仓库工作树逐字节一致（去 EOL）、④在解包目录原地跑 `node --check` 与全量测试。
- **事实**：npm 上 `dsh-progress-union@0.5.12` 的 tgz 与仓库 `v0.5.12` 标签逐字节一致（仅 CRLF→LF 归一），无 stale-build、无漏文件。
- 桌面 profile 侧已把钉版从 `0.5.7` 升到 `0.5.12` 并复核 123/123 绿；本次 0.5.13 为同一内容的干净重切，便于一次性把各机器上的旧钉版推平。

## 0.5.12 (2026-12-01)

**fix(快捷入口)：板在右栏时点头部图标 = 模拟点掉页签上的 ×，再收起整栏——不再出现「收起后展开右栏，板还摊在那儿」。**

0.5.11 的失败留档（为什么它不算修好）：

- **现象**：0.5.11 把入口改成 `toggleExpanded()` 只折叠整栏。用户点完再展开右栏，进度板仍停在原位。用户原话：「我要的是临时关闭进度板并隐藏右侧边栏，不是恢复侧边栏发现进度板还在」。
- **根因**：`ISidebarRight` 上「藏起来」有两种语义——`toggleExpanded()` 只折叠列，活动页签还是本板；`close(tabId)` 才是页签上 × 的行为。0.5.11 只用了前者，所以本板从未被关掉。
- **fix**：命中「本板是当前活动页签」后，先 `ctx.sidebarRight.close(RIGHT_TAB_KIND)`（等价点 ×，临时关闭；页签类型仍注册，再点入口由 `openTab` 重新打开），再用 `isExpanded()` 复查后决定是否 `toggleExpanded()`——关页签若已让宿主自动折叠，就不再翻回展开。两步各自 try/catch，软依赖坏了不把异常抛进 React 事件。
- **test**：`test/entry-toggle.test.mjs` 扩到 8 条，新增「折叠态板仍是活动页签 → 只关页签、不反手展开」与「停在别的页签 → 不得关掉本板页签」两条守卫。全量 123 条通过；`scripts/check-surface-classes.mjs` 仍是 0.5.10 起就有的 3 条既有告警（本版未新增类名）。

## 0.5.11 (2026-12-01)

**fix(快捷入口)：头部图标改成开关——板已经在右侧边栏（或 better-sidebar 工作台）展开时先收起，而不是只会重复打开。**

现象：0.5.10 把板收敛进右侧边栏后，右栏已经摊着进度板时再点头部图标，什么都不发生——看上去「点了没反应」。

- **根因**：头部入口注入的是 `openPanel`（纯 `ctx.sidebarRight.openTab(RIGHT_TAB_KIND)`）。页签已打开且右栏已展开时，`openTab` 只是重新聚焦同一页签，没有任何收起路径；而输入框迷你条那一路（`togglePanel`）早就会收起，两个入口行为不一致。
- **fix**：头部入口改注入 `openPanel + togglePanel`，点击走 `togglePanel`：右栏展开且正停在本板 → `toggleExpanded()` 收起；右栏展开但停在别的页签 → `openTab()` 把本板切到前台（不动展开态）；两处都没展开 → `openTab()` 打开。`openPanel` 保留为兜底，旧宿主/缺注入时仍是「只会打开」，不会变哑。
- **fix(软面)**：`togglePanel` 现在同时问 better-sidebar 的底部工作台（`getSnapshot().state.bottomOpen` + 工作台当前 `active` 页签 === `dsh-progress-union:board`）；命中就 `closeTab()` 收起那一面，不误伤宿主右栏。读快照或关闭抛错时静默回落，软依赖坏了不拖累原生那一路。
- **test**：新增 `test/entry-toggle.test.mjs`（7 条）——用 vm 真物化 client.js 并执行 `apply`，锁死四种点击语义 + 软面抛错回落；W3 守卫同步改为「头部入口必须注入右栏开关」。全量 122 条通过；`scripts/check-surface-classes.mjs` 的 3 条告警在 0.5.10 就存在（已用 HEAD 归档复现：检查器扫到自己的源码 + `pb-dock-enable` 未定义样式），本版未新增类名。
## 0.5.10 (2026-12-01)

**fix(侧栏顶部)：删掉板子自带的「全面展开 / 恢复半开 / 收起」三个按钮——它们点了本来就没有反应，全屏与收起交给右侧边栏自己的 chrome。**

现象：右栏进度板顶部那排按钮里，「全面展开」按下去什么都不发生；「收起」同理。

- **根因**：`ProgressSidePanel` 渲染的三个按钮只调 `props.toggleFullscreen` / `props.collapse`。原生右栏页签里虽注入了这两个回调，但宿主 `toggleFullscreen(target)` 的前置条件很硬——`isTargetCurrent(target)` 且 `isExpanded()` 且不是 float host，任一不满足就直接 return（静默）；而重写"全面展开"按钮的 `target` 又依赖 `document.activeElement` 落在侧栏内。better-sidebar 页签里这两个 prop 根本没传（`?.` 静默跳过），于是"点了没反应"成了常态。
- **fix**：三个按钮与它们的 locale 文案（`sideFull`/`sideHalf`/`sideCollapse`）、`tabInfo` 读取、`collapse`/`toggleFullscreen` 注入与 `toggleFullscreen` helper 一并删除。全屏用右侧边栏自己的全屏按钮（`Ctrl+Alt+Enter`），收起用页签上的关闭或侧栏折叠——两处都是宿主提供、状态本来就可信的控件。
- **test**：新增 W4 守卫，钉死「不得再渲染 `props.toggleFullscreen` / `props.collapse`」「三个文案不得残留」「注入面不得再传全屏切换」。
## 0.5.10-rc.1 (2026-12-01)

**fix(入口面)：进度板只住在右侧边栏；主区「完整面板」整块移除——那个面没有收拢入口，进去出不来。**

现象：点头部入口（或右栏里的「完整面板」链接）后，板以整页大页铺满主区，右上角只有令牌与「Agent 更新」，没有任何收拢/返回会话的控件。

- **根因**：0.5.8 把头部图标固定到 `ctx.layout.selectPanel('progress-union')` 注册的主区面板。宿主的主区面板只负责「把某个 key 的面板铺满主区」，收拢动作属于面板自己；本插件从未提供，宿主也不代给，于是那一页成了单向门。
- **fix**：删掉 `main` 槽位注册与 `ProgressPanel` 组件（-386 行），头部入口与右栏「完整面板」链接一并去掉；头部入口改注入 `openPanel`（= `ctx.sidebarRight.openTab(RIGHT_TAB_KIND)`），只把右栏页签切到本板。全屏交给右侧边栏自身的 chrome（全屏按钮 / Ctrl+Alt+Enter），收起用页签关闭或侧栏折叠。
- **test**：新增 W3 守卫，钉死「不得再注册主区面板」「不得调用 layout.selectPanel」「完整面板组件已移除」。
## 0.5.9 (2026-12-01)

**fix(致命)：client 半整体加载失败——第 16 行漏分号使 star IIFE 被 ASI 拼成对字符串的调用。**

现象：0.5.6→0.5.8 期间，装了本插件的现场**一个入口都没有**：会话头部那排图标里没有进度板、输入框上方没有迷你条、右栏「+」/更多菜单里没有进度板、better-sidebar 里也没有独立页签；而宿主半正常（`/dsh-progress/status` 照常 200，进度文件照常写）。0.5.7 的分面隔离、错误边界、顺序调整因此全部无效——它们都在 apply 里，而 apply 根本没被执行。

- **根因**：`client.js` 第 16 行 `const PROGRESS_EVENT = 'progress-union:changed'` 没有分号，紧接着第 23 行以 `(function () {` 开头的 star 内联块（v3 阶梯注入）。ASI 不会在「字符串字面量 + 换行 + `(`」之间插分号，整段被解析成 `'progress-union:changed'(function(){...})`（IIFE 当参数）。
- **后果**：宿主浏览器半是 factory-form CJS，materialization 时抛 `TypeError: "progress-union:changed" is not a function`；cordis 把该行记成 import/activate 失败，boot audit 只对**可选条目**打一行 console.warn，页面照常启动。于是插件静默消失，宿主半不受影响。
- **fix**：补分号，物化恢复（`apply: function`，`inject: [slots, locale, layout, sidebarRight, sidebarRightTabs, sessions]` 原样导出）。
- **test(物化守卫)**：新增 `test/client-materialize.test.mjs`，用最小 stub（window/document/localStorage/CustomEvent/React）在 `vm` 里真的执行 client.js 并调用 `factory(require)`，锁死 apply/inject 的导出形状。此前所有测试都只断言源码文本，没有一处真的物化过 client.js，所以这条缺陷能连过 0.5.7 / 0.5.8 两个版本。

## 0.5.8 (2026-12-01)

**fix(独立入口)：进度板在侧栏里不再「没有入口」，头部图标回到主区完整面板。**

现象：装了 better-sidebar 之后，点头部图标看到的是它的「任务管理」（子代理页），本板既没有独立页签卡片、也不再以完整面板出现。

- **根因(入口不可发现)**：W1 的 `sidebarRightTabs.register` 只给了 `id/kind/priority/title`，没有 `guide` 条目。宿主 0.2.x 的 `guide()` 只汇总各类型的 `guide` 条目——没有它就进不了「+」/开始页；better-sidebar 接管开始页时同样只搬 `guide()`，本板因此在这两处都不出现，唯一入口只剩一枚头部图标。
- **根因(打开的不是本板)**：0.5.7 把头部图标改挂 `togglePanel → ctx.sidebarRight.openTab('progress-union')`，只能落进右栏那排 tab；而 better-sidebar 默认在检测到子代理时自动激活「任务管理」页（本次会话有子代理、带未读红点），眼前看到的就是子代理页，看起来像本板被绑到了子代理上。本板与子代理没有任何数据关系，反方向也不成立：better-sidebar 的「任务管理」未被替代。
- **fix(完整面板)**：头部图标注入的 `openPanel` 改回 `openFullPanel`（`ctx.layout.selectPanel('progress-union')`），主区整页面板重新成为主面；右栏窄条仍可从 `guide` 卡片与 + 菜单打开，两者互不替代。
- **feat(guide 条目)**：W1 注册补 `guide: [{ id, order: 20, title: t('nav'), description: t('bsDesc') }]`，在宿主开始页与 better-sidebar 接管页各得一张「进度板」卡片，且描述明写「不是 better-sidebar 的『任务管理』」。
## 0.5.7 (2026-12-01)

**fix(头部入口找回) + feat(better-sidebar 独立页签) —— 两条互不合并的工作流。**

W1 头部图标（`conversation.session.header.utilities`，右栏开关左侧那排）：

- **fix(分面隔离)**：apply 里 7 个入口面（设置分节 / 配置卡 / 右栏类型 / 右栏正文 / 整页面板 / 头部图标 / 迷你条）改为各自 `safeEffect` 注册，任一面的同步抛错只 `console.warn` 一行、不再中止整个 apply。此前一处失败会连带头部图标、迷你条、右栏页签一起消失——用户看到的就是「入口没了」。
- **fix(渲染兜底)**：`ProgressHeaderButton` 拆出内层组件并套 `HeaderEntryBoundary`（`getDerivedStateFromError` → 渲染 null）。组件渲染期抛错只会让这一枚图标不出现，不会拖垮整条 utilities 行。
- **fix(顺序)**：`order: 12 → 5`，排在宿主自带 utilities 之后、其余插件入口之前；窄窗口从尾部裁切时就裁不到它。
- 宿主侧核对：`slots`/`locale`/`layout`/`sidebarRight`/`sidebarRightTabs`/`sessions` 六个服务在当前宿主 bundle 里都存在（`app.asar` 字符串统计 9~134 次），硬 inject 不是本次的失败面，因此保留静态 inject（cordis 的等待语义比运行期探测更可靠），只加隔离与兜底。

W2 better-sidebar 页签（`ctx.betterSidebar.registerTab`）：

- **feat(独立页签)**：新增 `BS_TAB_ID = 'dsh-progress-union:board'`，用 `ctx.inject(['betterSidebar'], …)` 延迟注册，描述符字段齐全（`id/title/description/icon/order:120/single/component`）。正文仍是本插件自有的 `ProgressSidePanel`（任务串联 + 进度条），**不用** better-sidebar 的「任务管理」（那是子代理/后台命令编排视图）。
- **软依赖**：`package.json` 的 `dsh.client.inject` 与 `dependencies` 都没加 `dsh-better-sidebar`；未安装时该块保持 PENDING，静默跳过，W1 与其它面不受影响。不传 `collapse`/`toggleFullscreen`，避免出现点了没反应的全屏/收起按钮。
- **文案**：zh/en 各加 `bsDesc`（「任务串联的进度板（不是 better-sidebar 的「任务管理」）」/ "Linked-task progress board (not better-sidebar task manager)"）。
- **test**：`test/client.test.mjs` 新增 4 组契约守卫——头部入口仍在且带错误边界、7 面无裸 `ctx.effect`、better-sidebar 描述符字段齐全且正文为自有板子、软依赖不落 `package.json`、`bsDesc` 双字典齐全。

## 0.5.6 (2026-12-01)

**fix(迷你条)：主色按钮文字改用 on-color 令牌 —— 玻璃/壁纸皮肤下「继续」不再是一块空色块。**

起因：用户截图里 100% 完成态的迷你条，「继续」只剩一块主色实心，看不到文字（看起来像被颜色盖住）。

- **根因**：`.pb-dock-goal-resume` 用 `color: var(--dsw-alias-bg-base)` 当**前景色**。该令牌是「页面底色」语义（宿主 `design-platform.css:177`），`@smalltailqwq/dsh-client-ui-skin-maid-atelier` 等玻璃皮肤会把它设成 `transparent` → 文字透明；默认主题下它恰好是白色，所以平时看不出来，切皮肤/切变体才时好时坏。
- **fix(前景色)**：`.pb-dock-goal-resume`（含 `:hover`）与 `.pb-btn-primary` 统一改 `var(--dsw-alias-label-on-color, #fff)`——宿主给「有色底上的文字」用的语义令牌（`design-platform.css:254/406`）。
- **fix(设置卡选中态)**：`.dsu-seg > button[data-on="true"]` 底板 `bg-base` → `bg-layer-1`，玻璃皮肤下分段控件选中段不再"消失"。
- **fix(双目标辨识)**：文案改「板目标已暂停 / 板目标已受阻 / 板目标推进中」，悬停提示标注「进度板目标，独立于宿主的 /goal」。官方 GoalBar（`ui-goal`，order 10）与 `/progress-goal`（order 5）是两套独立状态机、同挂 `conversation.input.dock`，并排出现时必须能分清谁控制谁。
- **fix(完成态)**：`done === total` 时不再拼接「预计剩 / 已超预估 / 中断」，只留计数与令牌用量。
- **test**：新增守卫——全文禁止 `color: var(--dsw-alias-bg-base)`、主按钮/继续按钮的「背景=主色 + 前景=on-color」双断言、板目标文案与 `allDone` 断言；`node --test` 107 用例全绿。

## 0.5.4 (2026-11-29)

**feat(浮窗暂停/继续)：迷你条加目标控制按钮，暂停真停、继续真跑。**

起因：用户要「浮窗应该有一个暂停/继续按钮，接线 pause/resume，重新 resume 会话应该主动继续」。

- **feat(HTTP 控制面)**：新增 `POST /progress-union/goal` `{sessionId, action:'pause'|'resume'|'status'}` → `{ok, goal}`；非法 action 或缺 sessionId 一律 400。`/progress-board` 旧前缀同样可用。
- **feat(pause 真停)**：`pauseGoal` 落 `paused/disarmed` 后**撤回已排队的下一轮**（`inbox.remove`），并清掉内存 attempt —— 否则暂停后那一轮还会照跑、或恢复后被栅栏判 stale 平白丢一轮。回合正在跑时 `controlGoal` 会中断它（`agent.cancel({kind:'user'}, {keepInbox:true})`，用户排队输入不丢）。
- **feat(resume 真跑)**：`resumeGoal` 重新武装后**等点火落地才返回**（`kickGoalDrive` 现在返回 run promise，`create/edit/resume` 全部 await）。所以浮窗点「继续」→ 下一轮立刻进 inbox，不是只改了个 phase 等人来推。
- **feat(迷你条按钮)**：`ProgressDock` 动作区按 phase 门控——`active` 显示「暂停」（品牌色描边），`paused`/`blocked` 显示「继续」（品牌色实心，全条唯一强调色）；请求在飞时禁用防连点。副标题插入「目标已暂停 / 目标已受阻」。zh/en 双语文案。
- **fix(liveAgentOf)**：`agentOfSession` 只在 hook 时记录一次，插件热装/重启后可能缺项；新增兜底扫 `agents.list()`，控制面不再因为查不到 agent 而静默不中断。
- **test**：新增 `test/goal-control.test.mjs`（6 例：pause 撤队列 / resume 立刻派发 / resume 后循环继续 / status 只读 / 400 分支 / 运行中中断且 keepInbox）+ `client.test.mjs` 增加按钮接线守卫（渲染+请求+phase 门控+样式）。
- 全量 `npm test` **100/100** 绿。
## 0.5.3 (2026-11-29)

**fix(/progress-goal 出不来重启死循环)：异常退出后没有任何回到目标循环的路径。**

起因：用户贴出 `/progress-goal` 的回执「目标当前为 active；先用 clear 清除，或 edit 改目标」，问「目前的情况无法从异常退出回到 goal 循环中吧」。核对代码后确认：**确实没有自愈路径**，而且是三重锁。

1. **没有点火源**：续轮驱动器只挂在 `agent/status` 的 `running→idle` 边沿上。宿主重启后 agent 由构造器以 `idle` 起家（`setPhase` 只在状态**变化**时 emit），这个边沿永远不会发生 → 目标保持 `active/armed` 但一轮都不派发。同时建目标本身也不点火，`/progress-goal X` 之后如果没有下一条用户消息，同样空转。
2. **命令面把门焊死**：`createGoal` 对 `active/paused/blocked` 一律抛错（就是截图那句），`resumeGoal` 只认 `paused/blocked` → 用户唯一能试的两条路都被拒；`clear` + 重建虽然能绕，但既不清预算也不点火。
3. **排队中的一轮会被静默吞掉**：inbox 是持久化 projection，崩溃前 `followup` 的那一轮重启后还在 `next-turn` 里；但内存 `attempt` 没了，pre-step 身份栅栏判 `attempt && ...` 为假 → `{kind:'reject'}` 丢掉整步，而 `roundsStarted` 在排队时就已 +1 → 白烧一轮预算。更糟的是宿主 resume 时**不会**唤醒 durable inbox，这一轮既不会被执行、又挡住新轮。

- **fix(建目标即点火)**：`createGoal` / `editGoal` / `resumeGoal` 落盘后立刻 `kickGoalDrive()` 派发，不再等回合边沿。
- **fix(重启自愈)**：新增 `kickGoalDrive()` 点火器。会话重新挂载（`installAgentHook`，覆盖 `agent/created` 与存量 agent）时，对 `active+armed` 目标延迟 2.5s 补点火；多会话同时挂载按 400ms 错开，避免启动瞬间齐开回合。存活校验对齐官方 driver（`ctx.agents.get(id) !== agent` 即放弃）。设置项 `goalResumeOnLoad`（`Config` 新叶子，默认 `true`）可关。
- **fix(resume 接受 active)**：`/progress-goal resume` 现在接受 `active`（重新武装 + 点火）；同目标再敲一次 `/progress-goal <同一 objective>` 也按 resume 处理，只有换目标才要求 `edit`。
- **fix(孤儿轮次)**：`driveGoal` 遇到 inbox 里的遗留轮次——本进程排的就等它跑；上一次进程留下的若 `inbox.remove` 可用就撤掉并按当前进度重排（`roundsStarted` 顺势 +1，不重复执行旧轮）。
- **fix(pre-step 栅栏双修)**：① 重启后 `attempt` 为空但来源绑定本目标且轮次对齐 → **收养**该轮（重建 attempt）而不是 reject；② 真孤儿只摘掉这一条消息，同一步里的用户消息不再被连坐 `reject`。
- **test**：`test/goal-drive.test.mjs` 扩到 11 例，新增「建目标即点火」「同轮未消费不得连排两轮」「孤儿轮次只丢自己」「重启收养排队轮」「重启清掉遗留轮并重排」「resume 接受 active」等；harness 补齐宿主 `inbox`（含 `remove`）。旧码在「建目标即点火」「重启自愈」等例上全红。
- 全量 `npm test` **93/93** 绿。

## 0.5.2 (2026-11-29)

**fix(/progress-goal 自动续轮彻底不工作)：`driveGoal` 拿不到 agent，每轮派发都抛 TypeError 被静默吞掉。**

起因：用户报「已经用 /progress-goal 设了规则，还是没检查完成就中途停止」。回查 session-`3353b1ac`：`/progress-goal` 建目标成功（`Status: active` / `Activation: armed` / `Rounds: 0/256`），但此后**没有任何一轮被派发** —— 会话日志里没有一条 `<progress_goal_round>`，持久化状态里 `roundsStarted` 恒为 `0`，轮次预算却一直显示满额。

- **根因**：`driveGoal(state)` 第一行 `const { agent } = state` 期望拿到官方 driver 的 `DriverState`（其带 `agent` 字段），而本插件实际传入的是 `driveStateFor()` 的 live state —— `{ attempt, requested, run, stopping }`，**没有 `agent`**。于是 `String(agent.session?.id ?? agent.id)` 必然抛 `TypeError: Cannot read properties of undefined (reading 'session')`，而 `requestGoalDrive` 的 `catch` 原本是静默的 → 续轮驱动器从落地起就 100% 空转，表面一切正常（目标 active/armed），实际永不续轮。
- **fix**：`driveStateFor()` 在 live state 上带 `agent`（对齐官方 `DriverState` 形状），`driveGoal` 解构即得。
- **fix(可观测)**：`requestGoalDrive` 的单轮失败不再静默，改走 `ctx.logger.warn`（带 stack）——这正是本次事故「无日志、无报错、状态还像对的」的成因。
- **test(回归)**：新增 `test/goal-drive.test.mjs`（5 例）——idle 边沿必须派发一轮带 `plugin:progress-goal-goal` source 的续轮消息并落盘 `roundsStarted=1`、无目标时不派发、pre-step 身份栅栏放行自己/reject 伪造轮次、预算到顶转 blocked、官方目标 active 时让路。旧代码在本测试第一例即失败。
- **fix(侧栏排版)**：进度板侧栏头部里，副标题原本和标题同属左侧块、与右侧三个按钮同行；
  按钮 `flex: none` 把文字列压到约 8em，中文说明被折成每列 2~3 字（335px 侧栏实测截图）。
  改为 `.pb-side-sub` 脱离 `pb-side-head`、作为其兄弟节点独占整行（`max-width: none` + 自带 14px 下边距，
  接替旧 head 的 `margin-bottom`），可用宽度回到整个面板内容宽。新增 `test/layout-squeeze.test.mjs`（3 例）钉住契约。
- 全量 `npm test` **87/87** 绿。

## 0.5.1 (2026-11-26)

**fix(头部图标反色)：板样式改为 apply 阶段注入 document.head + 按钮内联兜底。**

起因：深色主题下会话头部那枚进度板图标偶尔显示成「浅底深字」的反色块。

- 根因是样式到达时序，不是主题或配色：`.pb-header-btn` 的规则只在组件内 `h('style', null, CSS)` 里，而头部按钮 (`conversation.session.header.utilities`) 比侧栏面板 / dock 都先挂载；dock 在进度板为空时又提前 `return null`，连自己的 `<style>` 都不渲染 → 按钮先以浏览器默认 `<button>`（`ButtonFace` 底 + 1px 边框 + `ButtonText` 字）出场，碰巧打开过面板后才正常。
- **fix(全局注入)**：抽出 `ensureHeadStyle(id, css)`，`ensureUnionSettingsStyle` 复用；新增 `ensureUnionBoardStyle()`（id `dsh-progress-union-board-style`）在 `apply()` 内调用，板样式不再依赖任何组件挂载。
- **fix(内联兜底)**：`ProgressHeaderButton` 加 `HEADER_BTN_FALLBACK` 内联关键外壳（尺寸 / 透明底 / 无边框 / `label-secondary` 字色 / `appearance:none`）。因内联优先级高于样式表，hover 反馈改由 `useState` 驱动，不再依赖 `.pb-header-btn:hover`。
- 全量 `npm test` **79/79** 绿。

## 0.5.0 (2026-11-26)

**plan 文档（spec/tasks/checklist）喂给任务管理 LLM + PTC 通道容错。**

起因：对比 PTC 会话与直调会话，发现「任务文件打勾管理」与「todolist 从任务表转出」都明显弱化。查证后是三个独立缺陷叠成一条链。

- **fix(PTC 容错)**：`applyOneChange` 的 status 支路不再对未知词表抛错。PTC 通道（`run_code` 内 `tools.progress_update`）**不经过工具 JSON Schema**，模型按官方 todo 词表传 `pending` / `in_progress` / `completed` 时会撞上旧版的 `throw new Error('未知状态：pending')`，而 `applyChanges` 是全成全败 —— 一项词表错就让整批 changes 全部丢失（真机会话实测）。
  - 新增 `normalizeStatus()`：22 个别名归一（`pending→todo`、`in_progress|in-progress|running|wip→doing`、`completed|complete→done`、`waiting|failed|stuck→blocked`），大小写与空格容错。
  - 归一失败改为**跳过该字段 + 记 warning**，不再整批失败；新增/编辑两支路行为一致。
  - `applyChanges` 返回值与 `progress_update` 工具 output 新增 `warnings: string[]`，模型下一轮能自己修。
  - **只对 status 宽容**：`remove` 找不到目标、新增缺 title、`percent` 非数字、歧义 title 仍抛错（那些是真 bug，静默会掩盖）。
- **fix(PTC 观察者盲区)**：`session/event` 新增 `tool/ptc-dispatch` 分支。PTC 会话里外层 `tool/call` 只有 `run_code`，内层 `shell`/`read`/`edit`（实测单会话 153 条）全在 `ptc-dispatch` 上——旧版观察者的「最近动作」在 PTC 会话里恒为 `run_code`，助手拿不到任何原料。
  - 只处理终态事件（`dispatch-start` 是起始事件，会重复记）。
  - `recordTool` 增加同 `name+brief` 连续去重（带 `×N` 计数），PTC 一步几十次同名调用不再挤掉窗口。
  - 失败的 dispatch 记 `lastToolError`，观察块新增「最近失败：<name> · <消息>」行。
- **feat(plan 文档接入)**：新增 `planSync` 三档（`off` / **`read`（默认）** / `sync`）与 `plan.*`（`maxFiles` / `maxBytes` / `maxTasks` / `rescanMs` / `echoBack`）。
  - 扫描 `<session.cwd>/.agents/plans/*/`，按 `tasks.md`/`checklist.md` 的 mtime 取最新计划目录；只有 `spec.md` 的计划不进候选（没勾选表可喂）。
  - 新增纯解析器 `parseChecklistMarkdown()`（Phase 分组、`- [ ]`/`- [x]` 两态、`t\d+` id 提取、`✅（验证：…；日期）` 证据尾剥离）与 `parseSpecOutline()`（H1–H3 骨架 + 每节首行）。
  - **观察块**追加一行 `[plan] <slug>：勾选 3/15，当前 Phase 2`（`planSync=off` 时零注入）。
  - **助手输入**追加 `<plan slug="…" file="tasks.md">` 段：勾选计数 + 各 Phase 进度 + 未完项（带 id）+ spec 大纲 —— 这是「让任务管理 LLM 读 plan 文档细化任务板」的主通道。
  - `/progress plan <slug>` 显式绑定、`/progress plan off` 解绑（不存在的 slug 报错并列出候选）；不绑定时按 mtime 自动选，多计划并存时可用 `planSlug` 状态钉住。
  - **`sync` 模式回勾**（默认关）：板项 `done` 且正文命中 tasks.md 中仍为 `- [ ]` 的行 → 改 `- [x]` 并追加 `✅（验证：…；YYYY-MM-DD）`。三层护栏：默认不开、只改仍未被勾选且正文匹配的行、只动勾选态与证据尾（绝不改任务本体）。同一行 10 分钟内不重复回勾。
- **fix(cwd 取错层)**：实测会话事件里 `cwd` 在 **`session` 顶层**，而旧代码读 `session.header.cwd`（恒空）。修正后 `markLineage`（子会话识别）与 `task.project`（项目名）才真正生效；新增 `sessionCwd()` 三路兜底（header.cwd → session.cwd → workspace）。拿不到 cwd 时静默不扫，不猜 `process.cwd()`。
- **fix(上报文件误删)**：`readFileTasks` 的 24h 清理改为「仅当文件声明的 session 不在活跃集合里」才删。旧逻辑只看 mtime，会把常驻会话正在用的任务条顶掉。
- **feat(上报字段)**：`$DSH_HOME/dsh-progress/<sid>.json` 兼容可选 `steps: string[]` 与 `group`（老上报零迁移）。
- 新增 `test/plan.test.mjs`（15 条：解析器 6 + 目录选择 1 + 端到端 8），全量 `npm test` **79/79** 绿。

## 0.4.0 (2026-11-26)

**锚点开放 `./anchor` 子路径与订阅面，附消费者指南。**

- feat(anchor)：新增 `./anchor` 子路径（零依赖导出 `ANCHOR_VERSION` / `ANCHOR_ROUTES` / `BOARD_STATUSES` / `isAnchor` / `anchorLine` 常量、校验与单行摘要）供其他插件握手消费；`progressAnchor` service 新增 `subscribe(listener, sessionId?)` 订阅（回调 `{sessionId, revision}`，同一 revision 去重、退订 `off()`）。
  - 新增 `docs/consumer-guide.md`：三种读法（service / HTTP / sessionProjection）、版本握手、订阅退订、四条消费规则、curl 示例与工具函数用法；README 增「给其他插件用」小节指向该指南。

## 0.3.0 (2026-11-26)

**板变更镜像到官方 todo（可关）+ 助手冲突裁决。**

- feat(todo)：板 → 官方 todo 镜像 + 助手冲突裁决。设置页三段开关 `off` / `mirror` / `reconcile`（默认 **`reconcile`**）——默认从 `mirror` 改为 `reconcile` 属**行为变更**：外部 todo 改动会触发助手裁决，`adopt-todo` 会覆盖模型写的清单，不想要就在设置页关掉或切 `off`；`mirror` 只做板 → todo 单向镜像；`reconcile` 还会据板与最近输出/动作做三选一裁决（adopt-todo / keep-board / merge）。
  - hash 回环防护：自家镜像写入的 todos 由稳定内容哈希识别，命中只更新 ETA 原料、不触发裁决。
  - 200ms 去抖：写板后调度镜像按 `mirrorThrottleMs`（默认 200ms）合并突发变更，避免逐帧写 todo。
  - 助手不可用时只报漂移：无 registered/direct 助手或调用失败/超时/坏 JSON 时，两侧都不改，只在观察块记 `[todo 漂移]` 行，不阻断板与主流程。

## 0.1.8 (2026-11-26)

**修复：registered 通道写错 DSH LLM 契约；配置面搬回宿主设置页。**

- 事故：registered 模式把 system prompt 塞进 `messages[{role:'system'}]`、content 又传裸字符串，而 `llm.stream` 的 `GenerateOptions.system` 才是 adapter 映射到 provider system 槽的字段 → 请求实际没有 system，DeepSeek 回落到内置 “You are a helpful assistant.” 并把它当正文返回，`parseProposal` 失败只剩 `proposal-unparsable`（旧测试把 chunk 桩成 `{content}`，跟着一起错，没能拦住）。
- 修复：改为 `system: ASSISTANT_SYSTEM` + `messages: [{ role: 'user', content: [{ type: 'text', text }] }]`，chunk 只认 `type === 'text-delta'`，`finish.reason` 非 stop/max-tokens 直接报错，空正文报 `assistant-empty`；并透传 `signal`。
- 回归测试：锁定 system 必须在 `options.system`、`messages` 不得出现 `role:system`、content 必须是块数组。
- 设置面：`Config.assistant` 改为**逐叶子 `.volatile()`**（整对象标 volatile 不会生成字段表单——这就是「设置 → 插件」里看不到辅助 LLM 配置的原因）；侧边栏不再放编辑表单，只留只读状态并指向设置页；新增「live ref 逐字段重读」测试。

## 0.1.9 (2026-11-26)

**设置面真正落地：顶层 settings.section + configForms 三组卡片。**

- 上一版只标了 schema 的 volatile，仍无入口——宿主不会凭导出的 `Config` 自动生成表单，设置面必须由**客户端**注册到 `settings.section` 槽（与 dsh-browser-cdp / dsh-spirit 同式）。
- 新增独立分节「进度板」（id `dsh-progress-union`，order 215），卡内三组：
  - 辅助 LLM：mode / provider / model / baseUrl / apiKey / authority / minIntervalMs / autoApply；
  - 观察者：enabled / maxIdleSteps / maxIdleMs / autoSyncCurrent / autoSyncThrottleMs / maxItems；
  - API（只读）：`progressAnchor` service、`/progress-anchor`、`/snapshot`、`/dsh-progress/status` 三条 HTTP。
- 数据臂走宿主原生 `configForms.get(entryId)` 句柄（subscribe / getSnapshot / set，写值带 revision）；宿主无该服务时卡内显示只读提示，不静默丢入口。
- `Config` 增 `protocolHint` 与 `observer.*` 叶子级 volatile；`apply` 对 `cfg.observer` / `cfg.protocolHint` 改用 getter 解包 live ref → 设置页改阈值立即生效。
- 侧边栏保持只读状态行（编辑统一留在设置页，避免两处写同一命名空间）。
- 测试：新增 3 条设置面契约守卫（逐叶子 volatile、外层不标、客户端注册 settings.section + configForms），共 51 用例全绿。

## 0.2.0 (2026-11-26)

**设置面双座位 + 卡片重做（向 browser-cdp / prime-memory 的密度看齐）。**

- 为什么 0.1.9 只"勉强看到"：样式写在数据面板的 `<style>` 里，而设置页是另一个 React 根，样式到不了 → 卡片裸奔、标签与输入框挤成一行。现在改为把样式表注入 `document.head`（id `dsh-progress-union-settings-style`），全命名空间 `.dsu-*` 前缀。
- 双座位：顶层 `settings.section`（独立分节「进度板」）＋ `plugins.bundle.config`（插件详情页卡片，keyed by **包名**）。bundle 页此前是空的，现在与分节共用同一张卡。
- `configForms` 句柄改为 deferred `ctx.inject(['configForms'])` 捕获：该服务可能晚于客户端 apply 就绪，旧写法在那种时序下会永远拿不到写面；现在句柄到位后两个座位自动刷新。
- 卡片结构：可折叠分组卡（标题 + 徽标 + 折叠箭头）／行式 label+control、开关为药丸开关、枚举为分段控件（模式：关闭·已注册·直连；权限：槽位+轮次·仅槽位·仅轮次）、数值带单位后缀（ms / 步 / 项）、底部动作条（保存 / 撤销 / 未保存提示 / 状态）。
- 写入策略：文本与数字走草稿，点「保存」按组一次落盘（避免逐字符写盘）；开关与分段即时落盘（乐观刷新 + 状态回执）。
- 模式为「关闭」时只显示模式行，选中 registered 才出现 provider，选中 direct 才出现 baseUrl/apiKey——不再把互斥字段一起摊开。
- 测试：设置面守卫扩到 8 条断言（双座位、包名 key、configForms、样式注入），共 51 用例全绿。

> 说明：0.1.0 是真实构建产物；0.1.1–0.1.6 由 0.1.0 → 最终态的可核验 diff 按功能块「逻辑分化重建」，每一版都只包含该版本描述的能力，源码逐版可执行；0.1.7 是发布工程面。

## 0.1.7 (2026-11-26)

**发布工程面。**

- 仓库落地：`repository`/`homepage`/`bugs` 指向 GitHub，`publishConfig` 固定 npmjs + public + latest；
- `engines.dsh` 与 `dsh.plugin.json` 对齐（`>=0.2.0-0 <0.3.0-0`），双清单版本同值；
- 包内容纳入 `test/` 与 `CHANGELOG.md`；README 补安装面并移除"不发 npm"表述；
- 测试：47 用例全绿（`node --test test/*.test.mjs`）；代码与 0.1.6 一致，无行为变更。

## 0.1.6 (2026-11-26)

**`/progress-goal` 命令面。**

- `status`/`budget <n>`/`edit <objective>`/`pause`/`resume`/`clear` 六个子命令，其余输入视为新目标；
- 命令只在宿主注册了 `commands` 服务时挂载，缺失则静默降级。

## 0.1.5 (2026-11-26)

**模型侧 `progress_goal_report` 工具。**

- 模型每轮末上报 `continue|complete|blocked`：`complete` 必须给证据且进度板已全 done；`blocked` 需具体 blocker 且连续 3 轮同因才落 phase；
- 助手草案只作建议，绝不自动调用此工具。

## 0.1.4 (2026-11-26)

**助手双通道 + 护栏 + 面板可编辑。**

- `registered` 走宿主 `llm.stream`（复用 Settings→模型里的 provider/model，免密钥）；`direct` 走自建 OpenAI 兼容端点；
- `authority` 三档（slots/rounds/both）+`maxSlotChanges` 护栏：助手可增删改槽位、产出轮次草案，判断权仍归主模型；用户未确认改动优先（先 ack）；
- 面板 `LlmAssistNotice` 升级为可展开编辑器（模式/提供方/模型/端点/密钥/权限/保存），配置写入 settings 命名空间即时生效。

## 0.1.3 (2026-11-26)

**续轮驱动器（重试）。**

- idle 时自动派发下一轮 `followup`，消息带自建 `source.kind`；`pre-step` 身份栅栏精确匹配 attempt/goalId/revision/round，不匹配直接 reject；
- 任何非本域消息进 inbox 视为用户抢占：标记 attempt stale 并暂停目标；
- 轮次草案随 followup 拼入，回合切换时清空，避免跨轮复用。

## 0.1.2 (2026-11-26)

**迷你目标域内核（自建，不复用官方 goals 域）。**

- `goal` 状态机（idle/active/paused/blocked/complete）+ 状态归一化 + 预算 `maxRounds`；
- create/edit/budget/pause/resume/clear 与 `goalView` 播报视图；快照回声新增 `goal` 字段；
- 助手提示词带上当前目标，观察者不再只看到板。

## 0.1.1 (2026-11-26)

**设置面。**

- 导出 `Config`（schemastery），progress-union 出现在「设置 → 插件」，客户端 `scopeOf('progress-union')` 可读写；
- 注入 `settings`/`llm`/`commands`；`.volatile()` 字段支持 live ref（带 `.get()`）解包，面板改了立即生效；
- `DEFAULT_CONFIG.assistant` 扩展（provider/authority/maxSlotChanges），配置回声按 settings 实时值输出。

## 0.1.0 (2026-11-25)

**首个原型。**

- board 槽位真相源（用户可编辑、revision/diff/ack 增量、staleness nudge）；
- 鲸程时间引擎（step 计数、elapsed、ETA 四档 board > todo > local > prior）；
- 只读三层进度锚点 `progressAnchor`（service + HTTP 双平面），供压缩类插件消费。