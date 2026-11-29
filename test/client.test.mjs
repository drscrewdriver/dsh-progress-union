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
  // 按钮样式必须真的存在（否则是裸浏览器按钮）
  assert.match(src, /\.pb-dock-goal-resume \{[^}]*background: var\(--dsw-alias-brand-primary\)/, '继续按钮需要有主色实心样式')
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
