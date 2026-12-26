/**
 * Phase 4 验收：client 契约守卫。
 * 1) 客户端文件不得残留 board 旧命名空间/旧 API 调用（fork 改造回归）；
 * 2) 客户端消费的两条路由形状（snapshot / status）由宿主实测钉住。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { fileURLToPath } from 'node:url'
import { readClientSource, REPO_ROOT } from './lib/client-source.mjs'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

// 必须用 fileURLToPath：`new URL(...).pathname` 在 Windows 得到 `/E:/...`（需去前导斜杠），
// 但 Linux 的 `/` 是根目录，`.replace(/^[/]/,'')` 会把它变成相对路径 → CI 上 ENOENT。
// 源码形态断言读**真源投影**（src/client/*.ts 拼回原 client.js 形态）：
// 产物由 esbuild 打包并改名短标识符，锁丝产物会把打包格式写进契约。
// 行为/物化断言仍读 ../client.js（见 test/client-materialize.test.mjs）。
const clientSource = readClientSource()
const packageFile = fileURLToPath(new URL('../package.json', import.meta.url))

test('client.js 命名空间已切到 union，无 progress-board API 残留', () => {
  const src = clientSource
  assert.match(src, /id: 'dsh-progress-union'/)
  assert.match(src, /const API = '\/progress-union'/)
  assert.match(src, /STATUS_API = '\/dsh-progress\/status'/)
  assert.doesNotMatch(src, /fetch\(`\/progress-board/, '不得残留旧 API 前缀的直接调用')
  assert.match(src, /useUnionTiming/, '迷你条时间面钩子必须在')
})

test('迷你条暂停/继续按钮接线齐全（渲染 + 请求 + 状态门控）', () => {
  const src = clientSource
  // 渲染：两个按钮都在 dock actions 区
  assert.match(src, /className: 'pb-dock-btn pb-dock-goal pb-dock-goal-pause'/, '暂停按钮必须在')
  assert.match(src, /className: 'pb-dock-btn pb-dock-goal pb-dock-goal-resume'/, '继续按钮必须在')
  // 请求面：走 /progress-union/goal 控制路由
  assert.match(src, /fetch\(`\$\{API\}\/goal`/, '必须调用目标控制路由')
  assert.match(src, /action: 'pause'|onGoalControl\('pause'\)/, '暂停必须接线')
  assert.match(src, /onGoalControl\('resume'\)/, '继续必须接线')
  // 门控：只有目标 active 才给暂停，只有 paused/blocked 才给继续
  assert.match(src, /goalActive = goalPhase === 'active'/, '暂停按钮必须按 phase 门控')
  assert.match(src, /goalStopped = goalPhase === 'paused' \|\| goalPhase === 'blocked'/, '继续按钮必须按 phase 门控')
  // 按钮样式必须真的存在（否则是裸浏览器按钮）：背景=主色实心，前景=宿主 on-color 令牌。
  assert.match(src, /\.pb-dock-goal-resume \{[^}]*background: var\(--dsw-alias-brand-primary\)/, '继续按钮需要有主色实心样式')
  assert.match(src, /\.pb-dock-goal-resume \{[^}]*color: var\(--dsw-alias-label-on-color/, '继续按钮前景必须用 on-color 令牌')
})

test('主色实心按钮的前景色不得用 bg-base（玻璃皮肤会把它设成 transparent）', () => {
  const src = clientSource
  // 事故：maid-atelier 皮肤在 body 上把 --dsw-alias-bg-base 设为 transparent，
  // 拿它当 color 会让「继续」渲染成透明字 → 看着像一块纯色块盖住了按钮。
  assert.doesNotMatch(src, /color:\s*var\(--dsw-alias-bg-base/, '--dsw-alias-bg-base 是页面底色语义，不能当前景色')
  assert.match(src, /\.pb-btn-primary \{[^}]*color: var\(--dsw-alias-label-on-color/, '主按钮前景必须用 on-color 令牌')
  // 选择态底板同样不能用 bg-base（透明后选中段会"消失"）。
  assert.doesNotMatch(src, /\[data-on="true"\] \{[^}]*background: var\(--dsw-alias-bg-base/, '分段控件选中态不得用 bg-base 做底板')
})

test('目标文案区分「板目标」与宿主 goal，完成态不报时间面', () => {
  const src = clientSource
  // 官方 GoalBar 与 /progress-goal 是两套状态机，并排在同一 input dock：文案必须能分辨。
  assert.match(src, /goalPaused: '板目标已暂停'/, 'zh 文案需带「板目标」前缀')
  assert.match(src, /goalPaused: 'Board goal paused'/, 'en 文案需带 Board goal 前缀')
  assert.match(src, /独立于宿主的 \/goal/, '悬停提示需说明与宿主 /goal 的关系')
  assert.match(src, /const allDone = summary\.total > 0 && summary\.done === summary\.total/, '完成态需跳过时间面')
})

test('0.18.3 R21：blocked 自证原因 + 一键继续 + armed 零轮在途给诊断行', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  // 原因码 → 可读文案（四种出口原因全覆盖；未知原因原样回显，不吞排障线索）
  assert.match(src, /function goalReasonLabel\(reason, t\)/, '原因映射函数必须在')
  assert.match(src, /if \(raw === 'preempt:user'\) return t\('goalWhyPreempt'\)/, 'preempt:user 必须有中文映射')
  assert.match(src, /if \(raw === 'no-edge'\) return t\('goalWhyNoEdge'\)/, 'no-edge 必须有中文映射')
  assert.match(src, /if \(raw === 'official-goal'\) return t\('goalWhyOfficial'\)/, 'official-goal 必须有中文映射')
  assert.match(src, /if \(raw === 'stall:watchdog'\) return t\('goalWhyWatchdog'\)/, 'stall:watchdog 必须有中文映射')
  assert.match(src, /return raw/, '未知原因码必须原样回显')
  // blocked 渲染原因（不是只写「已受阻」四个字）；paused 仍渲染原因码
  assert.match(src, /goalBlockedReason \? `\$\{t\('goalBlocked'\)\}：\$\{goalReasonLabel\(goalBlockedReason, t\)\}`/, 'blocked 必须渲染原因')
  assert.match(src, /goalPausedReason \? `\$\{t\('goalPaused'\)\}（\$\{goalPausedReason\}）`/, 'paused 仍渲染 pausedReason')
  // 诊断行：armed + currentRound===0 + stallReason，含 nextKickAt 剩余秒
  assert.match(src, /snapshot\.goal\.activation === 'armed' && Number\(snapshot\.goal\.currentRound\) === 0/, '诊断行必须按 armed+零轮门控')
  assert.match(src, /className: 'pb-dock-goal-diag'/, '诊断行必须有独立样式类')
  assert.match(src, /\.pb-dock-goal-diag \{[^}]*font-size: 10px/, '诊断行需要灰字小样式')
  assert.match(src, /goalStallDiag: '在等「\{why\}」，\{sec\}s 后重查'/, 'zh 诊断文案必须在')
  assert.match(src, /goalStallDiag: 'waiting on "\{why\}", rechecking in \{sec\}s'/, 'en 诊断文案必须在')
})

test('W1: 头部入口注册仍在，且带渲染兜底与分面隔离', () => {
  // 仓内文件是 CRLF：多行断言前先归一，否则 \n 永远匹配不到 \r\n。
  const src = clientSource.replace(/\r\n/g, '\n')
  // 入口本体：槽位 + id + 顺序（5 = 排在宿主自带入口之后、其余插件之前，窄窗口不会被裁掉）
  assert.match(src, /name: 'conversation\.session\.header\.utilities'/, '头部工具区槽位注册必须在')
  assert.match(src, /id: 'progress-union-header'/, '头部入口 id 必须在')
  assert.match(src, /order: 5,/, '头部入口顺序必须提前到 5')
  // 渲染兜底：组件抛错只让这一枚消失，不拖垮整排 utilities
  assert.match(src, /class HeaderEntryBoundary extends React\.Component/, '头部入口必须有错误边界')
  assert.match(src, /getDerivedStateFromError/, '错误边界必须真的降级渲染')
  assert.match(src, /function ProgressHeaderButton\(props\) \{\n {6}return h\(HeaderEntryBoundary/, '导出组件必须包在错误边界里')
  // 分面隔离：任一入口注册失败不得中止 apply（否则图标/迷你条/右栏页签一起消失）
  assert.match(src, /const safeEffect = \(label, register\) =>/, '必须有分面隔离助手')
  const safeCalls = src.match(/^\s+safeEffect\($/gm) || []
  assert.equal(safeCalls.length, 4, '四个根 ctx 入口面（设置×2 / 头部 / 迷你条）必须经 safeEffect 注册')
  const seatCalls = src.match(/^\s+seat\(/gm) || []
  assert.equal(seatCalls.length, 2, '两个原生右栏座位（类型 / 面板）必须经显式 seat 句柄注册，可在交接后释放并重新 seat')
  const bare = src.match(/ctx\.effect\(\s*\n\s*\(\) =>\s*\n\s*ctx\.(slots|sidebarRightTabs)/g) || []
  assert.equal(bare.length, 0, '不得残留裸 ctx.effect 入口注册')
})

test('W2: better-sidebar 页签是独立入口，内容仍是自有板子', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /const BS_TAB_ID = 'dsh-progress-union:board'/, 'better-sidebar 页签 id 必须在')
  assert.doesNotMatch(src, /const BS_TAB_ID = 'progress-union'|const BS_TAB_ID = 'dsh-progress-union'\n/, '页签 id 不得与原生 kind 混用')
  // 服务可能晚于 apply 就绪或按生命周期重建 → 必须走 inject 作用域回调，不能一次性 ctx.get
  assert.match(src, /ctx\.inject\(\['betterSidebar'\], \(scope\) => \{/, '必须用 inject 作用域回调等待/重绑 betterSidebar')
  assert.match(src, /typeof svc\.registerTab !== 'function'/, '调用前必须探测 registerTab')
  // 描述符字段齐全
  assert.match(src, /id: BS_TAB_ID,/)
  assert.match(src, /title: \(\) => t\('nav'\),/)
  assert.match(src, /description: \(\) => t\('bsDesc'\),/)
  assert.match(src, /icon: \(size\) => h\(ProgressNavIcon, \{ size: size \|\| 16 \}\)/)
  assert.match(src, /order: 120,/)
  assert.match(src, /single: true,/)
  // 内容是自有板子，且拿到当前会话
  assert.match(src, /h\(ProgressSidePanel, \{/, '页签正文必须是自有 ProgressSidePanel')
  assert.match(src, /sessionId: tabProps && tabProps\.scope \? tabProps\.scope\.sessionId : undefined/)
  // 不传 collapse / toggleFullscreen，避免 better-sidebar 里出现死按钮
  const block = src.slice(src.indexOf("ctx.inject(['betterSidebar']"), src.indexOf("'progress-union: better-sidebar tab'"))
  assert.doesNotMatch(block, /collapse:/, '不得向 better-sidebar 页签传 collapse')
  assert.doesNotMatch(block, /toggleFullscreen:/, '不得向 better-sidebar 页签传 toggleFullscreen')
  // 明确不复用 better-sidebar 的「任务管理」
  assert.doesNotMatch(block, /task.?manage|subagent|后台命令/iu, '不得复用 better-sidebar 的任务管理视图')
})

test('W2: better-sidebar 只是软依赖（未装者必须照常加载）', () => {
  const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
  const declared = pkg.dsh?.client?.inject ?? []
  assert.equal(declared.includes('dsh-better-sidebar'), false, 'dsh.client.inject 不得声明 dsh-better-sidebar')
  assert.equal('dsh-better-sidebar' in (pkg.dependencies ?? {}), false, 'dependencies 不得声明 dsh-better-sidebar')
})

test('S2: bsDesc 在 zh/en 两个字典里都存在', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /bsDesc: '任务串联的进度板（不是 better-sidebar 的「任务管理」）'/, 'zh 文案必须在')
  assert.match(src, /bsDesc: 'Linked-task progress board \(not better-sidebar task manager\)'/, 'en 文案必须在')
})

test('宿主 snapshot/status 两路由的客户端消费形状', async () => {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '渲染截图', status: 'doing', current: '渲染第 7/24 张' }, { title: '合成音轨' }] },
    { agent: harness.agent },
  )
  harness.emit('turn/start', {})
  harness.emit('step/start', {})

  const snap = (await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })).json()
  assert.equal(snap.ok, true)
  assert.equal(snap.enabled, true)
  assert.deepEqual(snap.items.map((i) => i.title), ['渲染截图', '合成音轨'])
  assert.equal(typeof snap.summary.percent, 'number')
  assert.equal('pendingUserChanges' in snap, true)

  const status = (await callRoute(harness, '/dsh-progress/status', { method: 'GET', url: '/dsh-progress/status', headers: {} })).json()
  assert.equal(status.ok, true)
  assert.equal(status.config.pollMs, 1000)
  assert.ok(status.task, 'status.task 必须存在（迷你条数据源）')
  assert.equal(String(status.task.id), String(SESSION))
  // 板开：阶段直接取板 items，不再走关键词猜测
  assert.deepEqual(status.task.stages, ['渲染截图', '合成音轨'])
  assert.equal(status.task.boardDriven, true)
  assert.equal(status.task.current, 0)
  assert.ok(Array.isArray(status.tasks))
})

test('W3: 板只住在右侧边栏——不再注册主区完整面板', () => {
  // 事故：主区面板没有收拢入口，点进去就回不到会话（进去出不来）。
  const src = clientSource.replace(/\r\n/g, '\n')
  // 0.9.3：入口按面路由——bar 面上宿主 kind 已随原生面让位，只能让 better-sidebar 自己开
  assert.match(
    src,
    /const openPanel = \(\) => \{[\s\S]*?service\.openTab\(\{ type: BS_TAB_ID \}\)[\s\S]*?ctx\.sidebarRight\.openTab\(RIGHT_TAB_KIND\)/,
    '头部/迷你条入口必须按面打开：bar 面走 better-sidebar，native 面走宿主右栏',
  )
  assert.match(src, /let surface = 'none'/, '必须有面互斥状态')
  assert.match(src, /inject: \(\) => \(\{ openPanel, togglePanel \}\)/, '头部入口注入的必须是右栏开关（可见则收起，不可见则打开）')
  assert.doesNotMatch(src, /ctx\.slots\.inject\('main'/, '不得再注册主区完整面板')
  assert.doesNotMatch(src, /layout\.selectPanel/, '不得再切主区面板')
  assert.doesNotMatch(src, /function ProgressPanel\(/, '完整面板组件应已移除')
})

test('W5：两条注册路互斥——装了 better-sidebar 就不再注册宿主原生面', () => {
  // 事故：0.9.2 引导页出现两张「进度板」——插件自己注册了一条宿主原生类型 + 引导卡，
  // better-sidebar 又把它那个 descriptor 镜像成同题的原生卡，两条路各出一张。
  const src = clientSource.replace(/\r\n/g, '\n')
  const guard = src.indexOf('const registerOnNative = () => {')
  assert.ok(guard > 0, '原生两面（类型 + 座位）必须收进 registerOnNative()')
  const guardEnd = src.indexOf('const releaseNative = () => {', guard)
  assert.ok(guardEnd > guard, 'registerOnNative 必须在 releaseNative 之前定界')
  const nativeBody = src.slice(guard, guardEnd)
  assert.match(nativeBody, /if \(disposed \|\| surface !== 'none' \|\| nativeDisposer\) return/, '原生面必须先问互斥/卸载状态')
  assert.match(nativeBody, /surface = 'native'/, '落原生面要记账')
  assert.equal((nativeBody.match(/ctx\.sidebarRightTabs\.register/g) || []).length, 1, '原生类型只注册一次')
  assert.match(nativeBody, /icon: ProgressNavIcon,/, '宿主契约：guide[].icon 缺席就画占位方块')
  // native 面必须用显式句柄：可释放、可重新 seat；不得再挂根 ctx.effect
  assert.doesNotMatch(nativeBody, /safeEffect\(|ctx\.effect\(/, 'native 座位不得挂根 ctx.effect（服务重建带不走）')
  const seatCalls = nativeBody.match(/^\s+seat\(/gm) || []
  assert.equal(seatCalls.length, 2, '原生两个座位（类型/面板）都必须经显式 seat 句柄注册')
  // BS 后到时必须交接回 bar 面（原生座位整体释放），否则两卡问题只是延后出现
  assert.match(
    src,
    /const hadNative = nativeDisposer !== null\n\s+releaseNative\(\)\n\s+surface = 'bar'/,
    'native→bar 交接必须真的释放原生座位',
  )
  assert.match(src, /surface = 'none'\n\s+registerOnNative\(\)/, 'bar scope 清理必须恢复 native 面')
  // 收起判定两样 kind 都认（bar 面上宿主侧的 kind 是镜像用的 descriptor id）
  assert.match(src, /active\?\.kind !== RIGHT_TAB_KIND && active\?\.kind !== BS_TAB_ID/, 'bar 面上的镜像 kind 也要认')
  // 服务绑定走 inject 回调，以 service 身份重绑，不再是 registerOnBar 一次性 latch
  assert.match(src, /ctx\.inject\(\['betterSidebar'\], \(scope\) => \{/, 'betterSidebar 到达进入 inject 回调并拿到 scope')
  assert.match(src, /const svc =\n\s+scope && \(scope\.betterSidebar \?\?/, '回调内读取当前 service')
  assert.match(src, /if \(boundBar === svc\) \{/, '同 service 重复回调不得重复注册')
  assert.match(src, /if \(boundBar\) releaseBarBinding\(\)/, '不同 service 到达先释放旧绑定')
  assert.match(src, /return \(\) => cleanupBarScope\(svc\)/, 'inject 回调返回 cleanup 供服务撤回时清理')
  assert.doesNotMatch(src, /registerOnBar\(/, '不得残留一次性 registerOnBar latch')
  // 开关的「开」那一步必须复用 openPanel：直接写宿主 kind 的话，bar 面上是静默 no-op
  // （0.9.3 开发轮实测：改了 openPanel 没改 togglePanel，点头部图标依旧打不开）
  // 文件里有两处 togglePanel（组件内那处只是转调 props），必须锚在带 hideBoardIfShown 的入口面那一处
  const toggleStart = src.search(/const togglePanel = \(\) => \{\n\s+if \(hideBoardIfShown\(\)\) return/)
  assert.ok(toggleStart > 0, '入口面 togglePanel 必须存在')
  const toggleBody = src.slice(toggleStart, src.indexOf('        }', toggleStart))
  assert.match(toggleBody, /openPanel\(\)/, 'togglePanel 的打开分支必须走 openPanel')
  assert.doesNotMatch(toggleBody, /ctx\.sidebarRight\.openTab/, 'togglePanel 不得再直开宿主 kind')
})

test('W4: 侧栏顶部不再画自带的 全面展开/收起/完整面板 按钮（交给右栏 chrome）', () => {
  // 事故：三个按钮都在，但 toggleFullscreen / collapse 在右栏页签里根本没注入（better-sidebar 里更没处传），
  // 点了没反应才是常态。右栏自身的 chrome 已经有全屏与关闭，不再重复造。
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.doesNotMatch(src, /props\.toggleFullscreen/, '不得再渲染自带的全屏按钮')
  assert.doesNotMatch(src, /props\.collapse/, '不得再渲染自带的收起按钮')
  assert.doesNotMatch(src, /t\('sideFull'\)|t\('sideHalf'\)|t\('sideCollapse'\)/, '三个死按钮的文案不得残留')
  assert.doesNotMatch(src, /toggleFullscreen/, '注入面不得再传全屏切换')
})

test('0.6.2：面板来源行只在 snapshot.restoredFrom 存在时渲染', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /\.pb-side-restore \{/, '来源行样式缺失')
  assert.match(src, /sideRestore: '已从归档 v\{seq\} · rev \{revision\} 恢复，共 \{n\} 项'/, 'zh 文案缺失')
  assert.match(src, /sideRestore: 'Restored from archive/, 'en 文案缺失')
  assert.match(src, /snapshot\?\.restoredFrom\s*\n?\s*\? h\(/, '渲染必须由 restoredFrom 门控')
  assert.match(src, /replace\('\{seq\}', String\(snapshot\.restoredFrom\.seq\)\)/, 'seq 未注入')
})

test('0.6.3：提示卡与用量条间距成体系，且不再出现负 margin', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.doesNotMatch(src, /margin:\s*-4px/, '不得再有负上边距（用量条顶进提示卡的根因）')
  assert.match(src, /\.pb-llm \{[^}]*margin: 10px 0 12px/, '.pb-llm 下边距必须 12px')
  assert.doesNotMatch(src, /\.pb-llm \{[^}]*margin: 10px 0 0[;}]/, '旧的 0 下边距必须消失')
  assert.match(src, /\.pb-side > \.pb-usage \{[^}]*margin: 0 0 12px/, '用量条上边距必须归零')
  assert.match(src, /\.pb-side > \.pb-llm \+ \.pb-side-error \{ margin-top: 12px; \}/, '同类块相邻补 12px')
})

// ── 0.7.0 rc.2 / Phase 4：下载子进度条（R2 展示面）──────────────────────

// 把 client.js 里的 downloadRow 抠出来在 vm 外单跑一次：源码正则只能证明「写了」，
// 真调用才能证明「关板时返回 null、无真值时不吐假百分比」。
function loadDownloadRow() {
  const src = clientSource.replace(/\r\n/g, '\n')
  const start = src.indexOf('function downloadRow(dl, t) {')
  assert.ok(start > 0, 'downloadRow 助手必须存在')
  const end = src.indexOf('\n    }\n', start)
  assert.ok(end > start, 'downloadRow 函数体必须能定界')
   
  return new Function('h', 't', `${src.slice(start, end + 6)}\nreturn downloadRow`)(
    (...args) => ({ __el: args }),
    (key) => key,
  )
}

test('rc.2：子条渲染门控——后端不下发 download 时整行不渲染', () => {
  const downloadRow = loadDownloadRow()
  const t = (k) => k
  assert.equal(downloadRow(undefined, t), null, 'snapshot 无 download 键（关板/showSubBar=false/过期）必须不渲染')
  assert.equal(downloadRow(null, t), null)
  assert.equal(downloadRow({ active: false, basis: 'stdout', percent: 50 }, t), null, 'active=false 必须不渲染')
})

test('rc.2：真值档（stdout/board）画实际宽度并显示百分比', () => {
  const downloadRow = loadDownloadRow()
  const row = downloadRow({ active: true, basis: 'stdout', percent: 42.6, kind: 'install', target: 'zod', elapsedSec: 8 }, (k) => k)
  assert.ok(row && row.__el, '子条必须产出元素')
  const [, attrs, ...kids] = row.__el
  assert.equal(attrs.className, 'pb-dock-dl')
  assert.match(String(attrs.title), /dlInstall \u00b7 zod/, '悬停提示需带动作与目标')
  const cls = (n) => (n && n.__el ? String(n.__el[1].className) : '')
  const bar = kids.find((n) => cls(n).indexOf('pb-dock-dl-bar') === 0)
  assert.ok(bar, '必须画进度条')
  assert.equal(cls(bar), 'pb-dock-dl-bar', '有真值时不得加 indeterminate')
  assert.equal(bar.__el[2].__el[1].style.width, '43%', '填充宽度取整百分比')
  const pctNode = kids.find((n) => cls(n) === 'pb-dock-dl-pct')
  assert.ok(pctNode && pctNode.__el[2] === '43%', '百分比文本只在真值档出现')
})

test('rc.2：elapsed 档禁假百分比，走 indeterminate 条纹 + 已用时长；后台加徽标', () => {
  const downloadRow = loadDownloadRow()
  const row = downloadRow({ active: true, basis: 'elapsed', kind: 'clone', target: 'repo.git', elapsedSec: 125, background: true }, (k) => k)
  const [, , ...kids] = row.__el
  const cls = (n) => (n && n.__el ? String(n.__el[1].className) : '')
  const bar = kids.find((n) => cls(n).indexOf('pb-dock-dl-bar') === 0)
  assert.equal(cls(bar), 'pb-dock-dl-bar indeterminate', '无真值必须走条纹档')
  assert.equal(bar.__el[2].__el[1], undefined, '无真值不得写内联 style（假百分比）')
  assert.equal(kids.some((n) => cls(n) === 'pb-dock-dl-pct'), false, '无真值不得出现百分比')
  const badge = kids.find((n) => cls(n) === 'pb-badge-bg')
  assert.ok(badge && badge.__el[2] === 'dlBackground', 'background=true 必须出徽标')
  const time = kids.find((n) => cls(n) === 'pb-dock-dl-time')
  assert.equal(time.__el[2], '2 dlMinUnit', '>=60s 换算成分钟')
})

test('rc.2：子条样式全走宿主令牌，且挂在主条行之后、展开区之前', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const cssStart = src.indexOf('.pb-dock-dl {')
  const cssEnd = src.indexOf('.pb-side {')
  assert.ok(cssStart > 0 && cssEnd > cssStart, '子条样式块必须在侧栏样式之前')
  const css = src.slice(cssStart, cssEnd)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,6}/, '子条样式不得硬编十六进制色')
  assert.doesNotMatch(css, /rgba?\(/, '子条样式不得硬编 rgb 色（皮肤切换会失配）')
  assert.match(css, /var\(--dsw-alias-brand-primary\)/, '填充色必须用主色令牌')
  assert.match(css, /\.pb-badge-bg \{[^}]*var\(--dsw-alias-state-warn-primary\)/, '后台徽标必须用 warn 令牌')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, '条纹动画必须尊重「减少动效」')
  assert.match(src, /\.pb-dock-dl \{ margin-left: 0; \}/, '760px 段需去掉左缩进')
  assert.match(src, /@media \(max-width: 520px\) \{\s*\.pb-dock-dl \{ display: none; \}/, '极窄屏整行收起')
  const rowIdx = src.indexOf("{ className: 'pb-dock-row' }")
  const dlIdx = src.indexOf('downloadRow(snapshot.download, t),')
  const expIdx = src.indexOf('expanded\n            ? h(', dlIdx)
  assert.ok(rowIdx > 0 && rowIdx < dlIdx && dlIdx < expIdx, '子条必须渲染在主条行之后、展开列表之前')
})

test('rc.2：子条文案 zh/en 成对（本仓 client 只有内联 zh/en 两份字典）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const keys = ['dlDownload', 'dlInstall', 'dlClone', 'dlPull', 'dlUnnamed', 'dlBackground', 'dlSecUnit', 'dlMinUnit', 'dlBasisStdout', 'dlBasisBoard', 'dlBasisElapsed']
  for (const k of keys) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
})

// ── rc.3：侧边栏「LLM 操作」小块（R3）────────────────────────────────────

/** 把 opsOutcome 从 client.js 里抠出来真跑：它是纯函数（不依赖 React hooks）。 */
function loadOpsOutcome() {
  const src = clientSource.replace(/\r\n/g, '\n')
  const start = src.indexOf('function opsOutcome(t, json) {')
  assert.ok(start > 0, 'opsOutcome 必须存在')
  const end = src.indexOf('\n    }\n', start)
  assert.ok(end > start, 'opsOutcome 函数体必须能定界')
  return new Function('t', `${src.slice(start, end + 6)}\nreturn opsOutcome`)(
    (key) => key,
  )
}

test('rc.3：opsOutcome 把 validate 回执压成文本，ok/warning/error 三档颜色分开', () => {
  const outcome = loadOpsOutcome()
  const t = (key) => key
  const clean = outcome(t, { op: 'validate', validation: { ok: true, count: 3, errors: [], warnings: [] } })
  assert.equal(clean.kind, 'ok')
  assert.equal(clean.text, 'opsValidOk · 3 opsItemsUnit')
  const warned = outcome(t, { op: 'validate', validation: { ok: true, count: 2, errors: [], warnings: ['空板：没有任何任务项'] } })
  assert.equal(warned.kind, 'warn', '可疑但可写 → warn 档，不能当成错误')
  assert.match(warned.text, /空板/)
  const bad = outcome(t, { op: 'validate', validation: { ok: false, count: 4, errors: ['项数 4 超过上限'], warnings: [] } })
  assert.equal(bad.kind, 'bad')
  assert.match(bad.text, /opsValidBad/)
  assert.match(bad.text, /项数 4 超过上限/)
})

test('rc.3：opsOutcome 对 refine/mutate/ask 只回文本，没落地也不冒充成功', () => {
  const outcome = loadOpsOutcome()
  const t = (key) => key
  const refined = outcome(t, { op: 'refine', answer: '已拆成两步', changes: [{ id: 'a' }], warnings: [] })
  assert.equal(refined.kind, 'ok')
  assert.equal(refined.text, '已拆成两步')
  const empty = outcome(t, { op: 'mutate', answer: '', changes: [], warnings: [] })
  assert.equal(empty.text, 'opsNoChanges', '模型没给出可落地改动必须直说')
  const warned = outcome(t, { op: 'ask', answer: '只有 1 项在做', changes: [], warnings: ['同时 doing 2 项'] })
  assert.equal(warned.kind, 'warn')
  assert.equal(warned.text, '只有 1 项在做\n同时 doing 2 项')
})

test('0.7.9：回执拆「思考 / 输出」两区，体检通过不占输出区，打回次数只在 >1 时出现', () => {
  const outcome = loadOpsOutcome()
  const t = (key) => key
  const clean = outcome(t, {
    op: 'refine',
    thinking: '按数据面与展示面拆两步',
    answer: '已拆成两步',
    changes: [{ id: 'a' }],
    warnings: [],
    attempts: 1,
    validation: { ok: true, count: 4, errors: [], warnings: [] },
  })
  assert.equal(clean.think, '按数据面与展示面拆两步', '思考区拿 thinking 字段')
  assert.equal(clean.text, '已拆成两步', '体检顺利通过时不再往输出区插一行「校验通过」')
  assert.equal(clean.kind, 'ok')
  const retried = outcome(t, { op: 'mutate', answer: '重新给一版', changes: [{ id: 'a' }], warnings: [], attempts: 2 })
  assert.match(retried.text, /opsRetried 1/, '被打回过一次必须告知用户重问了几轮')
  const noRetry = outcome(t, { op: 'mutate', answer: '删掉了', changes: [{ id: 'a' }], warnings: [], attempts: 1 })
  assert.equal(noRetry.text.includes('opsRetried'), false, '一次过的不应多一行噪声')
  const warned = outcome(t, { op: 'refine', answer: '已落盘', changes: [{ id: 'a' }], warnings: [], attempts: 1, validation: { ok: true, count: 4, errors: [], warnings: ['同时 doing 2 项'] } })
  assert.equal(warned.kind, 'warn', '体检有提醒 → warn 档，要落进输出区')
  assert.match(warned.text, /同时 doing 2 项/)
  const broken = outcome(t, { op: 'refine', answer: '已落盘', changes: [{ id: 'a' }], warnings: [], attempts: 1, validation: { ok: false, count: 61, errors: ['项数 61 超过上限'], warnings: [] } })
  assert.equal(broken.kind, 'bad')
  assert.match(broken.text, /opsValidBad/)
  assert.match(broken.text, /项数 61 超过上限/)
  const quiet = outcome(t, { op: 'ask', answer: '只有 1 项在做', changes: [], warnings: [] })
  assert.equal(quiet.think, '', '模型没给 thinking 时思考区整块缺席，不留空框')
})

test('0.8.0：降级过才在输出区报一行位次，一次过不占行', () => {
  const outcome = loadOpsOutcome()
  // 真字典里 opsRouteDowngraded 带占位 N（zh「链上第 N 条路由」/ en「chain route N」），
  // 客户端用 replace('N', 位次) 填数；这里用同构文案验证填位本身。
  const t = (key) => (key === 'opsRouteDowngraded' ? 'chain route N' : key)
  const head = outcome(t, { op: 'refine', answer: '已拆两步', changes: [{ id: 'a' }], warnings: [], attempts: 1, routeIndex: 0 })
  assert.equal(head.text.includes('chain route'), false, '链首服务不得多一行噪声')
  const down = outcome(t, { op: 'mutate', answer: '删掉了', changes: [{ id: 'a' }], warnings: [], attempts: 1, routeIndex: 1 })
  assert.equal(down.text, '删掉了\nchain route 2', '链上第二条→报第 2 条')
  assert.equal(down.kind, 'ok', '降级本身不是错误')
  const deep = outcome(t, { op: 'refine', answer: 'x', changes: [{ id: 'a' }], warnings: [], routeIndex: 3 })
  assert.match(deep.text, /chain route 4/)
})

test('rc.3：LLM 操作块只读 providers + POST /ops，不开新标签也不动路由面', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /fetch\(`\$\{API\}\/ops\/providers`/, 'provider 下拉必须拉宿主面，不在客户端写死')
  assert.match(src, /fetch\(`\$\{API\}\/ops`, \{\n\s+method: 'POST'/, '动作统一走 POST /ops')
  assert.match(src, /const OPS_ACTIONS = \[\s*\['refine', 'opsRefine'\],\s*\['mutate', 'opsMutate'\],\s*\['ask', 'opsAsk'\],/, '恰好三个动作——v0.7.9 起「校验」不再上按钮')
  assert.equal(src.includes("['validate', 'opsValidate']"), false, '按钮位不得残留 validate')
  const server = fs.readFileSync(path.join(REPO_ROOT, 'host', 'ops.js'), 'utf8')
  assert.ok(server.includes("if (op === 'validate')"), '服务端 validate 路由必须保留（只是面板不再露出）')
  // 不新开顶级标签：只允许在 ProgressSidePanel 里渲染一次，且不能新增任何 tab/slot 注册
  const panelStart = src.indexOf('function ProgressSidePanel(props) {')
  const panelEnd = src.indexOf("inject: ['slots', 'locale'", panelStart)
  assert.ok(panelStart > 0 && panelEnd > panelStart, 'ProgressSidePanel 边界必须可定界')
  assert.equal((src.match(/h\(LlmOpsBlock, \{/g) || []).length, 1, '操作块只挂一处（侧栏面板内）')
  const usage = src.indexOf('h(LlmOpsBlock, {')
  assert.ok(usage > panelStart && usage < panelEnd, '操作块必须渲染在 ProgressSidePanel 内部')
  assert.ok(src.indexOf('function LlmOpsBlock({') < panelStart, '组件定义在面板之前')
  assert.equal(src.slice(panelStart, panelEnd).includes('sidebarRightTabs'), false, '不得为 LLM 操作新开右侧顶级页签')
  // 落盘回执就地刷板，不额外 GET 一次
  assert.match(src, /if \(body\.applied === true && body\.snapshot\) onApplied\(body\.snapshot\)/)
  assert.match(src, /const applyRemoteSnapshot = useCallback\(/)
  // 宿主侧 ops.enabled=false 时整块收起（不是报错、不是空下拉）
  assert.match(src, /disabled: !!\(body && body\.disabled === true\)/, 'providers 回执里的 disabled 必须透出来')
  const blockStart = src.indexOf('function LlmOpsBlock({')
  const blockEnd = src.indexOf('\n    }\n', blockStart)
  const block = src.slice(blockStart, blockEnd)
  assert.match(block, /if \(data\.disabled\) \{[\s\S]*setOff\(true\)/, 'disabled 必须先于 setProviders 短路')
  // 0.18.2：ops 关掉时不再整块消失——「清理已完成」是零 LLM 的本地动作，必须留着出口；
  // 模型选择/指令框仍然收起（不然用户会以为关了开关还能让模型动板）。
  assert.match(block, /if \(off\) \{/, '开关关掉时走早退分支')
  assert.match(block, /if \(off\) \{[\s\S]{0,600}pruneButton/, '早退分支只留「清理已完成」按钮')
  assert.match(block, /if \(off\) \{[\s\S]{0,600}pb-ops-btns/, '早退分支仍是标准按钮排')
  const offBranch = block.slice(block.indexOf('if (off) {'), block.indexOf('return h(\n        \'section\''))
  assert.equal(offBranch.includes("t('opsQuestion')"), false, '关掉 LLM 操作后不得再露出指令输入框')
  assert.ok(block.indexOf('if (off) {') > block.indexOf('useEffect('), '早退必须在全部 hooks 之后，不破坏 hook 顺序')
  // 两区渲染：思考区只在模型给了 thinking 时出现，不留空框
  // 0.18.0 R4：思考区改为 details 折叠，头仍是「思考」，位置仍在输出区之前。
  assert.match(block, /out && out\.think \? h\(\s*'details',\s*\{ className: 'pb-ops-think' \}/, '思考区挂在输出区之前（可折叠）')
  assert.match(block, /h\('summary', \{ className: 'pb-ops-area-label' \}, t\('opsThink'\)\)/, '折叠头必须仍叫「思考」')
  assert.match(block, /out && out\.text \? h\(\s*'div',\s*\{ className: out\.kind === 'ok' \? 'pb-ops-out'/, '结论区仍按 ok/warn/bad 三档取色')
  // v0.8.0：未钉定路由时块照常渲染，但三个动作锁住 + 给引导文案，不发请求
  assert.match(src, /unconfigured: !!\(body && body\.unconfigured === true\)/, 'providers 回执里的 unconfigured 必须透出来')
  assert.match(block, /const \[unconf, setUnconf\] = useState\(false\)/, '未钉定位必须存下来')
  assert.match(block, /const locked = Boolean\(disabled\) \|\| unconf/, '锁定位 = 开关关掉或未钉定')
  assert.match(block, /if \(busy \|\| !sessionId \|\| unconf\) return/, '未钉定时 run 直接短路，不去撞 403')
  assert.match(block, /unconf\b[\s\S]{0,160}\? h\('div', \{ className: 'pb-ops-note' \}, t\('opsUnconfigured'\)\)/, '未钉定时给引导行而不是空下拉')
  assert.equal(block.includes("h('option', { value: '' }, t('opsProviderNone'))"), false, '白名单下不再有「沿用设置页」这个误导选项')
  assert.match(block, /opsModelLabel\(t, p\)/, 'provider 候选带本地/云端标记')
  assert.match(block, /label: opsModelLabel\(t, m\)/, 'model 候选带本地/云端标记')
})

test('rc.3：操作块样式只用宿主令牌，窄屏降级', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const cssStart = src.indexOf('.pb-ops {')
  const cssEnd = src.indexOf('.pb-side-footer {')
  assert.ok(cssStart > 0 && cssEnd > cssStart, '操作块样式必须排在侧栏页脚之前')
  const css = src.slice(cssStart, cssEnd)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,6}/, '不得硬编十六进制色')
  assert.doesNotMatch(css, /rgba?\(/, '不得硬编 rgb 色（皮肤切换会失配）')
  assert.match(css, /\.pb-ops-out \{[^}]*var\(--dsw-alias-brand-primary\)/, '结果条左边线用主色令牌')
  assert.match(css, /\.pb-ops-out\.bad \{[^}]*var\(--dsw-alias-state-error-primary\)/, '错误档用 error 令牌')
  assert.match(css, /\.pb-ops-out\.warn \{[^}]*var\(--dsw-alias-state-warn-primary\)/, '可疑档用 warn 令牌')
  assert.match(css, /@media \(max-width: 760px\) \{ \.pb-ops-hint \{ display: none; \} \}/, '窄屏收掉提示文案')
  assert.match(css, /@media \(max-width: 520px\) \{ \.pb-ops-row \{ flex-direction: column; \} \}/, '极窄屏下拉竖排')
  assert.match(css, /\.pb-ops-think \{[^}]*var\(--dsw-alias-border-l2\)/, '思考区左边线用次级边框令牌')
  assert.match(css, /\.pb-ops-think-body \{[^}]*var\(--dsw-alias-label-tertiary\)/, '思考区正文用三级文字令牌（比输出区低一档）')
  assert.match(css, /\.pb-ops-area-label \{[^}]*var\(--dsw-alias-label-tertiary\)/, '分区标题用文字令牌')
  assert.match(css, /\.pb-ops-note \{[^}]*var\(--dsw-alias-state-warn-primary\)/, '未钉定提示行用 warn 令牌，不硬编色')
})

test('rc.3：操作块文案 zh/en 成对（本仓 client 只有内联 zh/en 两份字典）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const keys = ['opsTitle', 'opsHint', 'opsProvider', 'opsModel', 'opsQuestion', 'opsRefine', 'opsMutate', 'opsAsk', 'opsBusy', 'opsNoChanges', 'opsThink', 'opsOut', 'opsRetried', 'opsValidOk', 'opsValidBad', 'opsItemsUnit', 'opsLocalTag', 'opsCloudTag', 'opsRouteDowngraded', 'opsUnconfigured']
  for (const k of keys) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
})

test('0.18.0 R3：问询按钮自证只读（zh/en 都带 read-only 语义）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /opsAsk: '问询（只读）'/, 'zh 按钮必须写明只读')
  assert.match(src, /opsAsk: 'Ask \(read-only\)'/, 'en 按钮必须写明 read-only')
})

// v0.8.1：路由链编辑器的文案。这批键全部是面板上看得见的字，漏一语就是
// 渲染时直接露键名（而不是退成中文）。
test('v0.8.1：链编辑器文案 zh/en 成对', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const keys = ['setOpsChain', 'setOpsChainHint', 'setOpsChainPrimary', 'setOpsChainProvider', 'setOpsChainProviderManual', 'setOpsChainModel', 'setOpsChainModelManual', 'setOpsChainAdd', 'setOpsChainClear', 'setOpsChainMax', 'setOpsChainEffective', 'setOpsChainUnlisted', 'setOpsChainEmpty', 'setOpsChainUp', 'setOpsChainDown', 'setOpsChainRemove']
  for (const k of keys) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
  // 带占位符的键两边都得含 N，否则 replace('N', …) 会静默不填数
  assert.match(src, /setOpsChainMax: '\u94fe\u6700\u957f N \u884c/, 'zh 链长上限文案要带 N 占位')
  assert.match(src, /setOpsChainMax: 'Chain capped at N rows/, 'en 链长上限文案要带 N 占位')
})

// v0.8.4：registered 模式下 provider/model 未填时的警示行文案。
// 这一行专门用来防「界面看着像配好了、实际 assistantReady() 为 false」的误读。
test('v0.8.4：辅助 LLM 未填全的警示行文案 zh/en 成对', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const hits = src.match(/\n\s+setAssistantIncomplete: '[^']+',/g) || []
  assert.equal(hits.length, 2, `setAssistantIncomplete 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
})

// v0.9.0：计划原料的 grounding 回报行。这四个键都是输出区直接可见的字，
// 漏一语就露键名；而 grounding 不回报的话，用户就无法区分「没喂文档」与「喂了答不上」。
test('v0.9.0：计划 grounding 回报文案 zh/en 成对', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  for (const k of ['opsPlanGrounded', 'opsPlanPending', 'opsPlanTruncated', 'opsPlanMiss']) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
  // grounded 行必须拼进输出区，且两种情态（命中/落空）都要有分支
  assert.match(src, /const grounded = pl && pl\.ok && pl\.slug/, '命中计划时要拼 grounding 行')
  assert.match(src, /pl && pl\.ok === false && pl\.asked/, '点名落空/被关时要走 miss 分支')
  assert.match(src, /retried, downgraded, grounded, effort, droppedLine, notes\.join/, 'grounded/effort/删除拦截都必须进输出区的行列表')
})

test('0.7.0：新增任务 wake 与 R4 落队列互斥，同一次改板队列里只留一条', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  // 真机偏差：面板加两项后 input-traffic 出现两条同文排队条目——客户端 wake 与
  // 服务端 R4 提醒各发一条。门控必须读服务端 notified 回执。
  assert.match(src, /if \(addedTitles\.length > 0 && body\.notified !== true && body\.noticeMerged !== true\) \{/, 'wake 前必须让位给服务端已落队列（或已合并）的提醒')
  const wakeStart = src.indexOf('props.wakeAgent?.(')
  const gateStart = src.lastIndexOf('if (addedTitles.length > 0', wakeStart)
  assert.ok(gateStart > 0 && wakeStart - gateStart < 400, 'wake 调用必须在 notified 门控块内')
  // 门控只在 mutate 的成功分支里，失败分支（throw）不得触发 wake
  const throwAt = src.lastIndexOf('throw new Error(body?.error', wakeStart)
  assert.ok(throwAt < gateStart, '错误分支必须在门控之前退出，不共享 wake 通道')
})

// v0.9.2：观察者防抖窗口设置行（refreshMs）——文案 zh/en 成对 + 表单真的有输入位。
test('v0.9.2：观察块刷新窗文案 zh/en 成对且设置卡有输入位', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  for (const k of ['setRefreshMs', 'setRefreshMsHint']) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
  assert.match(src, /numberInput\('observer', 'refreshMs'/, '观察者卡必须有刷新窗输入位（只存 schema 没表单是 v0.7.5 的老坑）')
})

// 0.14.0：心跳两个叶必须同时有 schema 叶子、设置行、中英文案——漏一个设置页就改不了。
test('0.14.0：心跳上限/步数无一漏（zh/en 成对 + 表单输入位 + schema 默认值）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const index = fs.readFileSync(new URL('../host/config.js', import.meta.url), 'utf8')
  const serverSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  for (const k of ['setHeartbeatMaxMs', 'setHeartbeatMaxMsHint', 'setHeartbeatSteps', 'setHeartbeatStepsHint']) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
  assert.match(src, /numberInput\('observer', 'heartbeatMaxMs', 100000, 10000, 'ms'\)/, '心跳时间上限必须有输入位')
  assert.match(src, /numberInput\('observer', 'heartbeatSteps', 3, 1, '步'\)/, '心跳步数下限必须有输入位')
  assert.match(serverSrc, /heartbeatMaxMs: z\.number\(\)[^\n]*default\(100000\)/, 'schema 默认值必须是引擎默认，不能只写 UI')
  assert.match(serverSrc, /heartbeatSteps: z\.number\(\)[^\n]*default\(3\)/, 'schema 默认值必须是引擎默认，不能只写 UI')
  assert.match(index, /heartbeatMaxMs: 100 \* 1000,/, 'DEFAULT_CONFIG 必须与 schema 一致')
})

test('面板镜像行：被上限挡掉的项必须自证（zh/en + 两处渲染 + 文案口径）', () => {
  const src = clientSource
  // 两种语言都必须有这条文案，否则镜像行会退化成裸 key。
  for (const k of ['mirrorTag', 'mirrorHidden', 'mirrorHiddenHint']) {
    const hits = src.match(new RegExp(`\\n\\s+${k}: '[^']+',`, 'g')) || []
    assert.equal(hits.length, 2, `${k} 必须在 zh/en 各出现一次（实得 ${hits.length}）`)
  }
  // 渲染面：迷你条与侧栏都要出这行（只加文案不接线 = 用户看不到）。
  assert.match(src, /const mirrorLine = formatMirrorLine\(/, '迷你条必须算镜像行')
  assert.match(src, /if \(mirrorLine\) sub\.push\(mirrorLine\)/, '迷你条必须把镜像行塞进副标题')
  assert.match(src, /className: 'pb-side-sub pb-side-mirror'/, '侧栏必须渲染镜像行')
  // 行为面：把真实源码里的纯函数取出来跑，钉住文案口径与「不该出现的场合」。
  const start = src.indexOf('function formatMirrorLine(')
  const end = src.indexOf('function usageLabel(', start)
  assert.ok(start > 0 && end > start, 'formatMirrorLine 必须存在于 client.js')
  const t = (k) => ({ mirrorTag: '镜像', mirrorHidden: '隐藏' })[k] || k
  const formatMirrorLine = new Function('t', `${src.slice(start, end)}; return formatMirrorLine`)(t)
  assert.equal(
    formatMirrorLine({ listed: 50, hidden: 38, hiddenByStatus: { done: 28, todo: 10 } }, t),
    '镜像 50/88（隐藏 38：todo 10 / done 28）',
  )
  // 隐藏分布按 doing/blocked/todo/done 固定序，零值不出现。
  assert.equal(
    formatMirrorLine({ listed: 2, hidden: 3, hiddenByStatus: { doing: 1, blocked: 0, todo: 2, done: 0 } }, t),
    '镜像 2/5（隐藏 3：doing 1 / todo 2）',
  )
  // 没有隐藏项（镜像没截断）与没开镜像时都不占行。
  assert.equal(formatMirrorLine({ listed: 66, hidden: 0, hiddenByStatus: {} }, t), '')
  assert.equal(formatMirrorLine(null, t), '')
  // 0.18.1 R3：被让位的 done 必须逐条报出，并明说「板内保留」。
  const t2 = (k) => ({ mirrorTag: '镜像', mirrorHidden: '隐藏', mirrorEvicted: '让位', mirrorEvictedKeep: '板内保留' })[k] || k
  assert.equal(
    formatMirrorLine({ listed: 50, hidden: 26, hiddenByStatus: { done: 26 }, evictedTotal: 2, evicted: [{ id: 'D33', key: 'd33', title: 'D33' }, { id: 'D34', title: 'D34' }] }, t2),
    '镜像 50/76（隐藏 26：done 26） · 让位 2：D33、D34（板内保留）',
  )
  // 明细被截到 8 条时给 +N 余数，不再堆标题。
  assert.equal(
    formatMirrorLine({ listed: 1, hidden: 20, hiddenByStatus: { done: 20 }, evictedTotal: 20, evicted: [{ title: 'D1' }, { title: 'D2' }] }, t2),
    '镜像 1/21（隐藏 20：done 20） · 让位 20 +18：D1、D2（板内保留）',
  )
})

test('tidy 卡：待整理/可撤销自证 + zh/en 键位 + 渲染与接线', () => {
  const src = clientSource
  for (const k of ['tidyTitle', 'tidyApply', 'tidyPendingHint', 'tidyAutoHint', 'tidyUndo', 'tidyUndoHint', 'tidyUndoDone']) {
    const hits = src.match(new RegExp('\\n\\s+' + k + ": '[^']+',", 'g')) || []
    assert.equal(hits.length, 2, k + ' 必须在 zh/en 各出现一次（实得 ' + hits.length + '）')
  }
  // 渲染接线：算行 → 渲染 → 按钮文案带条数 → 撤销走 /tidy/undo。
  assert.match(src, /const tidyLine = formatTidyLine\(tidy, t\)/, '整理卡必须先算一行自证文案')
  assert.match(src, /className: 'pb-ops-tidy-line'/, '整理卡必须渲染该行')
  assert.match(src, /t\('tidyApply'\)\.replace\('\{n\}', String\(tidy\.pendingCount\)\)/, '按钮必须写明要整理几项')
  assert.match(src, /API \+ '\/tidy\/undo'/, '撤销必须走 tidy/undo 路由')
  assert.match(src, /h\(LlmOpsBlock, \{[^}]*tidy: snapshot\.tidy/s, '快照的 tidy 回声必须喂给卡片')
  // 行为面：把真实源码里的纯函数取出来跑。
  const start = src.indexOf('function formatTidyLine(')
  const end = src.indexOf('function usageLabel(', start)
  assert.ok(start > 0 && end > start, 'formatTidyLine 必须存在于 client.js')
  const t = (k) => ({
    tidyApply: '整理 {n} 项',
    tidyPendingHint: '待整理 {n}',
    tidyAutoHint: '自动',
    tidyUndoHint: '可撤销',
  })[k] || k
  const formatTidyLine = new Function('t', src.slice(start, end) + '; return formatTidyLine')(t)
  assert.equal(formatTidyLine({ pending: true, pendingCount: 7, auto: false, undoable: 0 }, t), '待整理 7')
  assert.equal(formatTidyLine({ pending: false, auto: true, undoable: 3 }, t), '可撤销')
  // 没事可做时不占副标题（整理卡整块不出现）。
  assert.equal(formatTidyLine({ pending: false, pendingCount: 0, auto: false, undoable: 0 }, t), '')
  assert.equal(formatTidyLine(null, t), '')
})


// ── 0.18.0 R4：ops 回执的三类呈现（思考折叠 / 删除拦截 / 撤销本次改动）──────────
test('ops 回执（R4）：思考可折叠、删除拦截单独成行、本次改动可撤销', () => {
  const src = clientSource
  assert.match(src, /'details',\s*\{ className: 'pb-ops-think' \}/, '思考区必须可折叠（details/summary）')
  assert.match(src, /h\('summary', \{ className: 'pb-ops-area-label' \}, t\('opsThink'\)\)/, '折叠头仍叫「思考」')
  assert.match(src, /json\.reasoning \|\| json\.thinking/, 'reasoning 优先，thinking 兜底')
  assert.match(src, /API \+ '\/ops\/undo'/, '撤销必须走 ops/undo 路由')
  assert.match(src, /已丢弃 \\d\+ 条删除/, '删除拦截的 warning 行不得重复渲染')
  assert.match(src, /out && out\.undoBatchId \? h\(/, '回执带批次号时才给撤销按钮')
  for (const k of ['opsEffort', 'opsDropped', 'opsUndo', 'opsUndoDone']) {
    const hits = src.match(new RegExp('\\n\\s+' + k + ": '[^']+',", 'g')) || []
    assert.equal(hits.length, 2, k + ' 必须在 zh/en 各出现一次（实得 ' + hits.length + '）')
  }
})


// ── 0.18.0 R4：设置卡「思考强度」下拉 ──────────────────────────────────────
test('R4：设置卡给「思考强度」下拉，值写 ops.thinkingEffort（空=跟随宿主）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /segmentInput\('ops', ops, 'thinkingEffort', ''/, '下拉必须落在 ops 组，写 thinkingEffort')
  for (const opt of ['off', 'low', 'medium', 'high']) {
    assert.match(src, new RegExp("\\['" + opt + "', '" + opt + "'\\]"), '缺选项 ' + opt)
  }
  assert.match(src, /\['', t\('setOpsEffortDefault'\)\]/, '空值 = 跟随宿主默认')
  for (const k of ['setOpsEffort', 'setOpsEffortHint', 'setOpsEffortDefault']) {
    const hits = src.match(new RegExp('\\n\\s+' + k + ": '[^']+',", 'g')) || []
    assert.equal(hits.length, 2, k + ' 必须在 zh/en 各出现一次（实得 ' + hits.length + '）')
  }
})
