# 消费者指南（给其他插件用）

本文面向**在自己插件里读进度锚点**的开发者：压缩插件、观察面板、状态侧栏、外部脚本等。锚点是**只读**的——它给你"任务干到哪、时间还剩多少、用户改了什么"，不给你写板的能力（写板仍走 `progress_update` / `/progress-union/action`）。

> 依赖：`dsh-progress-union >= 0.4.0`（`./anchor` 子路径与 `subscribe` 自 0.4.0 起提供）。本文所有代码均为 JS（ESM）。

## 0. 先做版本握手，再谈字段

锚点契约有版本号。零依赖的 `./anchor` 子路径导出握手常量与工具，消费方**先比版本，相等才解析字段**；不等就当作不认识、跳过本次数据（不要猜测字段含义，也不要崩）。

```js
import { ANCHOR_VERSION, ANCHOR_ROUTES, isAnchor, anchorLine } from 'dsh-progress-union/anchor'

// ANCHOR_VERSION === 1（当前锚点 schema 版本）
// ANCHOR_ROUTES = { anchor:'/progress-union/anchor', snapshot:'/progress-union/snapshot', status:'/dsh-progress/status' }

function useAnchor(anchor) {
  if (!anchor || anchor.version !== ANCHOR_VERSION) return   // 不认识的版本：跳过
  if (!isAnchor(anchor)) return                              // 形状不对：也跳过
  // ……到这里才安全读 anchor.board / anchor.time / anchor.userEdits
}
```

`isAnchor(v)` 是**宽松形状校验**：只要求 `version` 是数字、`sessionId` 是字符串、`board.enabled` 是布尔、`board.summary` 是对象且 `total/done/percent` 是数字、`time` 是对象；**新增字段不会让它失败**（老快照也能过）。坏数据返回 `false`，用它当第一道闸门即可。

## 1. 三种读法

### 1.1 同进程 service（`ctx.get('progressAnchor')`）

最快、零 I/O。宿主通过 `ctx.provide('progressAnchor')` 提供；**服务可能缺席**（宿主版本旧、provide 面形状不符、插件未按装），此时 `ctx.get('progressAnchor')` 返回空值——**静默降级**，不要抛、不要阻塞自己的插件。

```js
function readAnchors(ctx, sessionId) {
  let service
  try {
    service = ctx.get && ctx.get('progressAnchor')
  } catch (_err) {
    service = null // 取服务本身就失败：当缺席处理
  }
  if (!service || typeof service.get !== 'function') return null // 静默降级

  // 握手：service.version 必须与 ANCHOR_VERSION 相等
  if (service.version !== ANCHOR_VERSION) return null

  const one = service.get(sessionId)     // 同步返回单个锚点对象
  const all = service.list()             // 同步返回锚点数组（多会话聚合）
  // 可选第二参 atMs（复现/测试用）：service.get(sid, atMs) / service.list(atMs)
  return { one, all }
}
```

- `.get(sessionId, atMs?)` / `.list(atMs?)` 都是**同步**返回，不需要 `await`。
- `service.version` 与 `ANCHOR_VERSION` 相等才解析；不等按"不认识"跳过。
- 从未启用过板的会话也会返回合法锚点：`board.enabled === false`、summary 全 0、`time.etaBasis === 'none'`。**这不是错误**。

### 1.2 HTTP（跨进程 / 外部脚本）

三条只读路由（路径常量见 `ANCHOR_ROUTES`）：

| 路由 | 用途 | 返回 |
| --- | --- | --- |
| `GET /progress-union/anchor?sessionId=<id>[&now=<ms>]` | 锚点主出口（压缩插件用） | `{ ok: true, anchor: {…} }` |
| `GET /progress-union/snapshot?sessionId=<id>` | 板快照（槽位明细） | 板的公开快照 |
| `GET /dsh-progress/status` | 鲸程兼容状态面 | `{ ok, task, tasks, live, activeCount, config }` |

- `GET` 纯只读、零副作用；其他方法返回 405。
- `sessionId` 必填且长度 ≤ 240，缺失/非法返回 400。
- `now` 仅供复现/测试；正常消费不要传，让服务端用当前时间。
- 服务缺席（路由未注册）时请求会 404，同样按"读不到就降级"处理。

可照抄的 curl（假设宿主本地端口 `8729`，换成你的实际端口即可）：

```bash
# 锚点主出口（把 <sid> 换成真实 sessionId）
curl -s "http://127.0.0.1:8729/progress-union/anchor?sessionId=<sid>"

# 带 jq 取锚点本体并做版本握手
curl -s "http://127.0.0.1:8729/progress-union/anchor?sessionId=<sid>" \
  | jq -c '.anchor | select(.version == 1)'

# 板快照
curl -s "http://127.0.0.1:8729/progress-union/snapshot?sessionId=<sid>"

# 鲸程状态面
curl -s "http://127.0.0.1:8729/dsh-progress/status"
```

JS 里也可以用导出的路由常量拼 URL，避免硬编码：

```js
import { ANCHOR_ROUTES, ANCHOR_VERSION } from 'dsh-progress-union/anchor'

const res = await fetch(`http://127.0.0.1:8729${ANCHOR_ROUTES.anchor}?sessionId=${encodeURIComponent(sid)}`)
if (!res.ok) return // 降级
const { anchor } = await res.json()
if (!anchor || anchor.version !== ANCHOR_VERSION) return // 握手不过：跳过
```

### 1.3 sessionProjection（键 `progressAnchor`）

插件若已注入宿主的 `sessionProjections` 注册表，可用全局多会话聚合投影，键为 **`progressAnchor`**。它**只含 revision 稳定字段**（`version / agg / sessions[]`，每会话 `sessionId/enabled/revision/summary/pendingUserChanges/steps/startedAt/boardUpdatedAt`）；**时间/ETA 字段不在投影里**，要走上面的 service 或 HTTP 现读。

判脏用 **`agg`**（聚合版本号）：宿主在 `apply(state)` 里比较 `aggregateVersion() === state.agg`，相等返回同引用（不 republish），不等才重建。消费方照此判断即可：

```js
// 伪代码：拿到投影 state 后
if (state.version !== ANCHOR_VERSION) return   // 握手
if (state.agg === lastSeenAgg) return          // 没脏：复用缓存
lastSeenAgg = state.agg
for (const row of state.sessions) {
  // row.revision 变了才需要重新去 service/HTTP 取该会话的完整时间层
}
```

注册表缺席时本插件**静默不注册**，消费方读不到 `progressAnchor` 投影也属正常，按 capability absence 降级即可。

## 2. 订阅变更（0.4.0 新增）

不用轮询：订阅 revision 变化，收到通知再去读锚点。

```js
import { ANCHOR_VERSION } from 'dsh-progress-union/anchor'

let service
try { service = ctx.get('progressAnchor') } catch { service = null }
if (service && service.version === ANCHOR_VERSION && typeof service.subscribe === 'function') {
  const off = service.subscribe(({ sessionId, revision }) => {
    // 板 revision 变了 → 此刻再去读最新锚点
    const anchor = service.get(sessionId)
    // ……处理 anchor
  }, sessionId) // 第二参省略则订阅全部会话

  // 不再需要时务必退订
  // off()
}
```

- 回调参数是 `{ sessionId, revision }`（**只有这两个字段**，不含锚点本体——拿到通知后自行 `get`）。
- **同一 revision 不重复触发**：内部按会话记住上次推送的 revision，重复读/无关事件不会回调。
- 传 `sessionId` 只听该会话；不传（或 `undefined`）听全部会话，返回的 `off()` 会退订该订阅铺开的所有会话。
- **服务缺席静默降级**：`ctx.get('progressAnchor')` 为空、版本不符、或没有 `subscribe` 方法时，不要报错，安静跳过即可。
- 订阅期间板被关掉/会话结束不会再有新 revision；退订后零回调。

## 3. 锚点对象形状（version=1，字段名冻结）

```json
{
  "version": 1, "sessionId": "", "revision": 0, "updatedAt": 0,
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

- `board.inFlight`：doing/blocked 项的明细（≤6 条），带 `current`/`next`。
- `board.pendingUserChanges` / `userEdits`：未确认的用户改动（最近 20 条），**硬约束**，见下。
- `time.etaMin` / `etaP75Min`：ETA 中位数 / P75（分钟）；`etaBasis` 说明来源（board/todo/local/prior/none）；`overMin` 已超时；`staleMin` 进度中断分钟数。
- `persistent`：板状态是否持久化成功；`slotTrail` 恒为 `null`（预留位）。

## 4. 四条消费规则（压缩/摘要场景尤其重要）

1. **只读不写**：消费方只能 `get/list`/HTTP GET/读投影，绝不代写锚点、板或 official todo。锚点是快照，不是输入面；写板走 `progress_update`，写 todo 由本插件的 `todoSync` 机制负责。
2. **板禁用不是错误**：`board.enabled === false` 是正常的"该会话没开板"状态，summary 全 0、`time.etaBasis === 'none'`；静默按无进度处理，不要报错或注入噪声。
3. **字段缺失按旧版本容忍**：`isAnchor` 只校验必备骨架；新版本可能增加字段，老快照可能没有新字段。用可选链读新增字段（`anchor.time?.etaP75Min`），缺失就当 0/空，不因缺少某个字段判整个锚点非法。
4. **不要缓存 ETA 超过 staleMin**：`staleMin > 0` 表示真实进度已中断 N 分钟，此时 `etaMin` 是基于旧进度的推算，**不要当新节奏沿用**。缓存时间以 `staleMin` 为界——陈旧 ETA 读出来只作"历史参考"，不要拿它给新计划兜底。`overMin > 0` 同理要如实转述"已超预估"。

> 压缩摘要的四条细则（保护区必嵌 / userEdits 硬约束 / revision 对账 / staleMin 标注）见主 [README](../README.md#给压缩插件的锚点契约只读)。

## 5. 单行摘要 `anchorLine`

给状态条、日志、notifier 用的一行文本，形如：

```
45% 3/7 · ETA 6m · stale 12m
```

- 格式：`<percent>% <done>/<total>` + 可选 ` · ETA <n>m`（`etaMin > 0` 才有） + 可选 ` · stale <n>m`（`staleMin > 0` 才有）。
- 值四舍五入为整数分钟；缺值段自动省略；坏形状返回空串 `''`。

```js
import { anchorLine } from 'dsh-progress-union/anchor'

const line = anchorLine(anchor)
// '45% 3/7 · ETA 6m · stale 12m'
// 老快照/无 ETA：'80% 4/5'
// 未启用板：'0% 0/0'
if (line) statusBar.text = line
```

## 6. 会话归档与 handoff（0.6.0 新增）

板是「当前态」，归档是「版本链 + 可读摘要」。想让模型/你的插件在会话重启后知道「这任务干到哪、下一步是什么」，读归档的 `handoff`，不要自己从板猜。

### 6.1 三种读法

- **同进程 service**：`ctx.get('progressAnchor').archive(sessionId)` → `{ seq, revision, at, reason, handoff, degraded } | null`；`.handoff(sessionId)` 直接拿 handoff。
- **锚点里顺带读**：`progressAnchor.get(sid).archive`（只追加字段，可选链读；`ANCHOR_VERSION` 仍是 1）。
- **HTTP / 外部脚本**：三条只读路由 —— 非 GET → 405，缺 `sessionId` → 400。

```bash
# 最新一版（含 degraded 标记）
curl "http://127.0.0.1:<web-port>/progress-union/archive/latest?sessionId=<sid>"

# 版本列表（倒序，limit 默认 20、上限 100）
curl "http://127.0.0.1:<web-port>/progress-union/archive/versions?sessionId=<sid>&limit=5"

# 指定版本（seq 从 1 起，单调递增）
curl "http://127.0.0.1:<web-port>/progress-union/archive/version?sessionId=<sid>&seq=7"
```

```js
import { isArchive, ARCHIVE_VERSION, ARCHIVE_ROUTES } from 'dsh-progress-union/archive'

const anchor = ctx.get('progressAnchor')
if (anchor.version !== 1) return            // 版本握手，不匹配跳过
const view = anchor?.archive?.(sessionId)   // 0.6.0 之前不存在 → 可选链降级
if (view && isArchive({ ...view, version: ARCHIVE_VERSION, board: { summary: {} } })) {
  // view.handoff.objective / inFlight / nextItems / filesTouched
}
```

> 路由返回 `{ ok, degraded, archive }`；读不到时 `ok:false`，`degraded:true` 表示 head 坏已回退 head-1，`reason:'missing'` 表示从未归档（不是坏版）。

### 6.2 归档记录形状（`version=1`，字段只追加）

```json
{
  "version": 1, "sessionId": "session-…", "seq": 7, "revision": 12,
  "at": 1756200000000, "reason": "turn|revision|dispose|manual",
  "task": { "title": "一句话任务名", "goal": { "objective": "", "phase": "active", "roundsStarted": 0 } },
  "board": {
    "enabled": true,
    "summary": { "total": 3, "done": 1, "doing": 1, "todo": 1, "blocked": 0, "percent": 45 },
    "items": [ { "id": "p_x", "title": "", "status": "doing", "percent": 40, "current": "", "next": "", "order": 1, "unit": "", "targetTurns": 2, "closedAt": 0 } ]
  },
  "handoff": {
    "objective": "一句话任务目标",
    "doneSoFar": ["…"],
    "inFlight": [ { "title": "", "current": "", "next": "" } ],
    "nextItems": ["…"],
    "filesTouched": ["path"],
    "openUnits": [ { "id": "p_x", "title": "", "unit": "", "overTurns": 1 } ],
    "lastTurn": { "turn": 12, "startSeq": 0, "endSeq": 0, "summary": "…" },
    "generatedBy": "rules|rules-board-only"
  },
  "truncated": false,
  "checksum": "sha256:…"
}
```

| 字段 | 含义 |
| --- | --- |
| `seq` | 每会话单调递增的版本号（头部即 `index.headSeq`）；`/progress-resume <seq>` 用它取历史版 |
| `revision` | 写入时板的 `revision`——用来对账「注入的归档是否已落后于当前板」 |
| `reason` | `turn` 回合收尾 / `revision` 改板去抖 / `dispose` 退出兜底 |
| `handoff.objective` | goal.objective → 板首项标题 → `'未命名任务'` 的规则回退 |
| `handoff.doneSoFar` | 已完成项（按 `closedAt` 倒序，≤5）+ 最近 turn 的写/命令行（≤3） |
| `handoff.inFlight` / `nextItems` | doing/blocked 明细（≤6）/ todo 前 3 |
| `handoff.filesTouched` | 最近 `archiveHandoffTurns` 个 turn 工具调用里的路径（≤12，去重） |
| `handoff.openUnits` | 非 done 且跨 turn 超过 `targetTurns` 的未闭合单元（≤5） |
| `handoff.generatedBy` | `rules` 含事件原料；`rules-board-only` 表示宿主事件面缺失、只有板 |
| `truncated` | 超过 `archiveMaxBytes`（默认 32KB）被裁剪过 |
| `checksum` | 除自身外全字段的 `sha256`；`verifyChecksum()` 判坏版 |

### 6.3 消费规则

1. **先看 `degraded`**：为 `true` 时必须提示「来自上一版归档，可能落后」，并按当前板（`anchor.revision`）对账后再行动。
2. **`ok:false` 不是错误**：`missing`（从未归档）静默按无归档处理；只有 `degraded` 才值得提一句。
3. **归档只读**：写盘由插件在 turn/revision/dispose 三个钩子完成；consumer 不得代写，也不要直接改 `index.json`。
4. **别把 handoff 当全文**：它是有界的规则摘要，需要完整原文时读 `board.items` 或宿主 session log。

## 7. 快速自检清单

- [ ] 先用 `ANCHOR_VERSION` 握手，不等就跳过
- [ ] 同进程读包在 try/catch 里，服务缺席静默降级
- [ ] HTTP 用 `ANCHOR_ROUTES` 拼路径，`GET` + `sessionId`
- [ ] 多会话用 projection 的 `agg` 判脏，时间字段现读
- [ ] 订阅后 `off()` 退订，同 revision 不重复
- [ ] `board.enabled=false` 当正常状态
- [ ] 新增字段可选链读取，缺失容忍
- [ ] ETA 缓存不超过 `staleMin`
- [ ] 归档读不到时先看 `degraded` / `reason`，不要把 `missing` 当坏版
- [ ] 归档路径用 `ARCHIVE_ROUTES`，`handoff` 只读不写

## 8. 0.18.0 新增面：身份 key / 镜像格式 / 整理与撤销 / 错误码 / 思考强度

### 8.1 身份 key：item.key

快照里的每一项都带 key：由归一标题派生（折叠空白、去掉尾部 -2 这类重名后缀），改标题不改变身份。
id 与 key 都可作为改动目标；快照另给 percentChangedAt（最近一次 status/percent 实质变化的时间，
legacy 项回落 updatedAt），落伍/停摆判定读它。

### 8.2 todo 镜像格式

一条板项对应一条官方 todo，镜像 content 即该行：done 只有标题；doing/blocked 带进度与当前动作
（例如「[~] 标题（40%）· 当前：跑集成测试」）。镜像条数上限是 todo.maxMirrorItems（0 = 跟随单次改动上限 50），
超出部分不写镜像，改在 snapshot.mirrorReport 里给 listed / hidden / hiddenByStatus——
镜像条数少于板是截断所致，不得据此删板。

**0.18.1 起：让位 = 隐藏，不是删板。** 被条数上限挡掉的 done 叫「让位」，三面都逐条可指认：

| 面 | 字段/文案 | 说明 |
| --- | --- | --- |
| snapshot | `mirrorReport.evicted`（≤8 条 `{id,key,title}`）+ `mirrorReport.evictedTotal` | `evictedTotal === hiddenByStatus.done`，`listed + hidden === total` |
| 面板 | 「镜像 50/76（隐藏 26：done 26） · 让位 26：D33、D34…（板内保留）」 | 明细超 8 条时给 `+N` 余数 |
| 观察块 | `[镜像让位] N 项 done 未进镜像（板内保留，不是删除）` | 让模型知道板上还在，不去补删 |

让位的选片顺序是 `order` 升序（不是 `updatedAt`）：`updatedAt` 随任意写板变化，会让让位对象
不可复现、面板字面来回跳。回灌侧同时加硬防护——镜像不完整（进来的条数少于板项数）时即使
调用方传 `prune:true` 也不产生任何 remove。

### 8.3 整理（tidy）与撤销（undo）

/ops 的 op=tidy 是确定性动作（零 LLM）：同 key / 归一标题 100% 相同合并、close done 孪生、补 plan 缺项，
回执带 undoBatchId。撤销有两条入口，共用同一条环：POST /progress-union/tidy/undo 与
POST /progress-union/ops/undo（body 为 sessionId + batchId）。环存在 state.undoLog（旧板写在 tidyLog 下，
读到即搬），保留最近 10 批；批后被改过的条目不会被覆盖，回执给 partial 明细（id/title/reason）。
origin=ops 的批次只在含删除时入环（每条带 before 快照），这是「误删可整批还原」的依据。

### 8.4 结构化错误码

写板/撤销失败一律是返回值，不是异常：ok:false + error:{ code, message, details, snapshot? }。
常见 code：INVALID_SESSION、INVALID_BATCH、BATCH_NOT_FOUND（批次已被挤出环）、
AMBIGUOUS_TITLE（归一标题多义，details 给候选）、GATE_BOARD（目标收口时板未完成，
details.blockers 与 details.suggestions 可照抄修复）、GATE_PLAN（板已完成但 tasks.md 有余项，
details.unchecked 带 file:line）。

### 8.5 思考强度

ops.thinkingEffort 取空串 / off / low / medium / high（空 = 不带推理字段；非法值回落宿主默认并 warn）。
/ops 回执给 effort 与 reasoning（不超过 4000 字，面板折叠显示）。自动改板默认禁删：
assistant.allowRemove 默认 false，observer 助手提议的 remove 一律丢弃并在观察块报 dropped-removes:N。

### 8.6 抢占只认用户消息（0.18.1）

只有 `source.kind === 'user'` 的新消息会抢占并暂停正在跑的目标（`pausedReason = 'preempt:user'`）。
后台任务完成（`tool-jobs`）、指令注入（`agent-instructions`）、无 source 的未知消息、以及本插件
自己的 producer 回声都不会暂停目标——宁可少暂停，不误伤长跑目标。

被挡下的来源只记诊断，`snapshot.goal` 可见（不进模型上下文）：

| 字段 | 含义 |
| --- | --- |
| `preemptIgnored` | 累计被挡下的非用户消息条数 |
| `lastIgnoredKind` | 最后一次被挡下的 `source.kind`（无 source 记 `unknown`） |
| `lastIgnoredAt` | 最后一次被挡下的时间戳（毫秒） |

暂停的归因收口：`pausedReason` 只有 `control-plane`（`POST /progress-union/goal`）、`command`
（`/progress-goal pause`）、`preempt:user` 三种；其余来源不会走到暂停路径。

### 8.7 清理已完成（prune）：集合动作（0.18.2）

板堆满时（典型：27 项 done 占着镜像槽）不需要逐项点名 id，也不需要模型：

```bash
# 一次清掉全部已完成项（doing/todo/blocked 不动），回执带 undoBatchId
curl -s -X POST "http://127.0.0.1:8729/progress-union/ops" \
  -H 'content-type: application/json' \
  -d '{"sessionId":"<sid>","op":"prune"}'

# 只清 7 天前完成的，保留最近 3 条
-d '{"sessionId":"<sid>","op":"prune","olderThanDays":7,"keep":3}'

# 空跑：只回将清理的清单，不落盘
-d '{"sessionId":"<sid>","op":"prune","dryRun":true}'
```

回执：`applied` / `changes[]`（`{id,title,removed}`）/ `undoBatchId` /
`stats{done,removed,kept,planOpen,recent,unknownAge}` / `skipped[]{id,title,reason}`。

口径：

- 只清 `status === 'done'`；选片按 `order` 升序（可复现，与镜像让位同口径），与 `updatedAt` 无关。
- 计划里**未勾**的 task 绑定项（key/title 命中）跳过并报 `plan-open`——那是计划没勾，不是垃圾。
- 一次单批上限 500 项（`MAX_PRUNE_OPS`）；模型面 `MAX_CHANGES=50`、ops 的 8 条上限都不适用。
- 撤销与整理共用一条环：`POST /progress-union/tidy/undo`（或 `/ops/undo`，body 为 `sessionId` + `batchId`）。
- 指令面同效：`op:"mutate"` 的 `question` 命中「清理已完成 / 清空 done / 归档旧完成」时，
  服务端本地 prune（回执 `via:"prune"`），不调用任何模型；`ops.enabled=false` 也放行。
  点名删除（「删除 p_xxx」）与纠错（「标记完成」）的旧口径不变。
