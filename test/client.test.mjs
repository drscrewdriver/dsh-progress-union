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
