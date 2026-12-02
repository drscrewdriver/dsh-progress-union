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

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

// 必须用 fileURLToPath：`new URL(...).pathname` 在 Windows 得到 `/E:/...`（需去前导斜杠），
// 但 Linux 的 `/` 是根目录，`.replace(/^[/]/,'')` 会把它变成相对路径 → CI 上 ENOENT。
const clientFile = fileURLToPath(new URL('../client.js', import.meta.url))
const packageFile = fileURLToPath(new URL('../package.json', import.meta.url))

test('client.js 命名空间已切到 union，无 progress-board API 残留', () => {
  const src = fs.readFileSync(clientFile, 'utf8')
  assert.match(src, /id: 'dsh-progress-union'/)
  assert.match(src, /const API = '\/progress-union'/)
  assert.match(src, /STATUS_API = '\/dsh-progress\/status'/)
  assert.doesNotMatch(src, /fetch\(`\/progress-board/, '不得残留旧 API 前缀的直接调用')
  assert.match(src, /useUnionTiming/, '迷你条时间面钩子必须在')
})

test('迷你条暂停/继续按钮接线齐全（渲染 + 请求 + 状态门控）', () => {
  const src = fs.readFileSync(clientFile, 'utf8')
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
  const src = fs.readFileSync(clientFile, 'utf8')
  // 事故：maid-atelier 皮肤在 body 上把 --dsw-alias-bg-base 设为 transparent，
  // 拿它当 color 会让「继续」渲染成透明字 → 看着像一块纯色块盖住了按钮。
  assert.doesNotMatch(src, /color:\s*var\(--dsw-alias-bg-base/, '--dsw-alias-bg-base 是页面底色语义，不能当前景色')
  assert.match(src, /\.pb-btn-primary \{[^}]*color: var\(--dsw-alias-label-on-color/, '主按钮前景必须用 on-color 令牌')
  // 选择态底板同样不能用 bg-base（透明后选中段会"消失"）。
  assert.doesNotMatch(src, /\[data-on="true"\] \{[^}]*background: var\(--dsw-alias-bg-base/, '分段控件选中态不得用 bg-base 做底板')
})

test('目标文案区分「板目标」与宿主 goal，完成态不报时间面', () => {
  const src = fs.readFileSync(clientFile, 'utf8')
  // 官方 GoalBar 与 /progress-goal 是两套状态机，并排在同一 input dock：文案必须能分辨。
  assert.match(src, /goalPaused: '板目标已暂停'/, 'zh 文案需带「板目标」前缀')
  assert.match(src, /goalPaused: 'Board goal paused'/, 'en 文案需带 Board goal 前缀')
  assert.match(src, /独立于宿主的 \/goal/, '悬停提示需说明与宿主 /goal 的关系')
  assert.match(src, /const allDone = summary\.total > 0 && summary\.done === summary\.total/, '完成态需跳过时间面')
})

test('W1: 头部入口注册仍在，且带渲染兜底与分面隔离', () => {
  // 仓内文件是 CRLF：多行断言前先归一，否则 \n 永远匹配不到 \r\n。
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  // 入口本体：槽位 + id + 顺序（5 = 排在宿主自带入口之后、其余插件之前，窄窗口不会被裁掉）
  assert.match(src, /name: 'conversation\.session\.header\.utilities'/, '头部工具区槽位注册必须在')
  assert.match(src, /id: 'progress-union-header'/, '头部入口 id 必须在')
  assert.match(src, /order: 5,/, '头部入口顺序必须提前到 5')
  // 渲染兜底：组件抛错只让这一枚消失，不拖垮整排 utilities
  assert.match(src, /class HeaderEntryBoundary extends React\.Component/, '头部入口必须有错误边界')
  assert.match(src, /getDerivedStateFromError/, '错误边界必须真的降级渲染')
  assert.match(src, /function ProgressHeaderButton\(props\) \{\n      return h\(HeaderEntryBoundary/, '导出组件必须包在错误边界里')
  // 分面隔离：任一入口注册失败不得中止 apply（否则图标/迷你条/右栏页签一起消失）
  assert.match(src, /const safeEffect = \(label, register\) =>/, '必须有分面隔离助手')
  const safeCalls = src.match(/^\s+safeEffect\($/gm) || []
  assert.equal(safeCalls.length, 6, '六个入口面（设置×2 / 右栏类型 / 右栏面板 / 头部 / 迷你条）都必须经 safeEffect 注册')
  const bare = src.match(/ctx\.effect\(\s*\n\s*\(\) =>\s*\n\s*ctx\.(slots|sidebarRightTabs)/g) || []
  assert.equal(bare.length, 0, '不得残留裸 ctx.effect 入口注册')
})

test('W2: better-sidebar 页签是独立入口，内容仍是自有板子', () => {
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /const BS_TAB_ID = 'dsh-progress-union:board'/, 'better-sidebar 页签 id 必须在')
  assert.doesNotMatch(src, /const BS_TAB_ID = 'progress-union'|const BS_TAB_ID = 'dsh-progress-union'\n/, '页签 id 不得与原生 kind 混用')
  // 服务可能晚于 apply 就绪 → 必须 deferred inject，不能一次性 ctx.get
  assert.match(src, /ctx\.inject\(\['betterSidebar'\], \(bs\) => \{/, '必须用 deferred inject 等待 betterSidebar')
  assert.match(src, /typeof service\.registerTab !== 'function'/, '调用前必须探测 registerTab')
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
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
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
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /const openPanel = \(\) => ctx\.sidebarRight\.openTab\(RIGHT_TAB_KIND\)/, '头部/迷你条入口必须打开右栏页签')
  assert.match(src, /inject: \(\) => \(\{ openPanel, togglePanel \}\)/, '头部入口注入的必须是右栏开关（可见则收起，不可见则打开）')
  assert.doesNotMatch(src, /ctx\.slots\.inject\('main'/, '不得再注册主区完整面板')
  assert.doesNotMatch(src, /layout\.selectPanel/, '不得再切主区面板')
  assert.doesNotMatch(src, /function ProgressPanel\(/, '完整面板组件应已移除')
})

test('W4: 侧栏顶部不再画自带的 全面展开/收起/完整面板 按钮（交给右栏 chrome）', () => {
  // 事故：三个按钮都在，但 toggleFullscreen / collapse 在右栏页签里根本没注入（better-sidebar 里更没处传），
  // 点了没反应才是常态。右栏自身的 chrome 已经有全屏与关闭，不再重复造。
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  assert.doesNotMatch(src, /props\.toggleFullscreen/, '不得再渲染自带的全屏按钮')
  assert.doesNotMatch(src, /props\.collapse/, '不得再渲染自带的收起按钮')
  assert.doesNotMatch(src, /t\('sideFull'\)|t\('sideHalf'\)|t\('sideCollapse'\)/, '三个死按钮的文案不得残留')
  assert.doesNotMatch(src, /toggleFullscreen/, '注入面不得再传全屏切换')
})

test('0.6.2：面板来源行只在 snapshot.restoredFrom 存在时渲染', () => {
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /\.pb-side-restore \{/, '来源行样式缺失')
  assert.match(src, /sideRestore: '已从归档 v\{seq\} · rev \{revision\} 恢复，共 \{n\} 项'/, 'zh 文案缺失')
  assert.match(src, /sideRestore: 'Restored from archive/, 'en 文案缺失')
  assert.match(src, /snapshot\?\.restoredFrom\s*\n?\s*\? h\(/, '渲染必须由 restoredFrom 门控')
  assert.match(src, /replace\('\{seq\}', String\(snapshot\.restoredFrom\.seq\)\)/, 'seq 未注入')
})

test('0.6.3：提示卡与用量条间距成体系，且不再出现负 margin', () => {
  const src = fs.readFileSync(clientFile, 'utf8').replace(/\r\n/g, '\n')
  assert.doesNotMatch(src, /margin:\s*-4px/, '不得再有负上边距（用量条顶进提示卡的根因）')
  assert.match(src, /\.pb-llm \{[^}]*margin: 10px 0 12px/, '.pb-llm 下边距必须 12px')
  assert.doesNotMatch(src, /\.pb-llm \{[^}]*margin: 10px 0 0[;}]/, '旧的 0 下边距必须消失')
  assert.match(src, /\.pb-side > \.pb-usage \{[^}]*margin: 0 0 12px/, '用量条上边距必须归零')
  assert.match(src, /\.pb-side > \.pb-llm \+ \.pb-side-error \{ margin-top: 12px; \}/, '同类块相邻补 12px')
})
