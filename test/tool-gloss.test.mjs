/**
 * 0.7.0 rc.2 验收：R5 工序可解释。真源：src/host/tool-gloss.ts（导出面经 ../index.js 驱动）。
 * 下载/安装识别、字节与进度抽取的纯函数面另见 test/tool-gloss-download.test.mjs。
 * 层 1 = describeToolStep 规则表；层 2 = o.tools 的 gloss + tool/result 回显；
 * 层 3 = 观察块末尾的静态叙述纪律行（softNarrate）。
 * 硬约束：toolGloss.enabled=false 时观察块输出与 0.6.x 逐字一致。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')
const { describeToolStep, glossCommand, resultDigest } = await import('../index.js')

async function booted(config) {
  const harness = createHarness({ config: fullDetail(config) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute({ changes: [{ title: '改造接口', status: 'doing' }] }, { agent: harness.agent })
  return harness
}

function observerText(harness) {
  const fn = harness.contexts.get('progress-union-observer')
  assert.ok(fn, 'progress-union-observer 上下文必须注册')
  return fn()
}

function actionLine(text) {
  const line = String(text).split('\n').find((l) => l.startsWith('最近动作：'))
  return line || ''
}

// ── 层 1：规则表（纯函数）────────────────────────────────────────────────

test('glossCommand：git/docker/包管理器二跳与首词表', () => {
  assert.equal(glossCommand('git clone https://x/y.git'), '克隆仓库')
  assert.equal(glossCommand('git commit -m "msg"'), '提交改动')
  assert.equal(glossCommand('docker build -t img .'), '构建镜像')
  assert.equal(glossCommand('npm test'), '跑测试')
  assert.equal(glossCommand('pnpm add zod'), '加依赖')
  assert.equal(glossCommand('uv pip install ruff'), '装 Python 包')
  assert.equal(glossCommand('ls -la'), '列目录')
  assert.equal(glossCommand('npx --yes create-vite@3 app'), '临时跑 create-vite')
  // 首段才是本轮意图：复合命令不再被后段带偏
  assert.equal(glossCommand('npm ci && npm test'), '按锁文件装依赖')
  // 表外词：返回空串，不编「执行 x」
  assert.equal(glossCommand('myCustomTool --run'), '')
})

test('describeToolStep：文件类与检索类工具走参数名，路径只留末段', () => {
  assert.equal(describeToolStep('read', JSON.stringify({ file_path: 'src/deep/nested/mod.ts' })), '读文件 mod.ts')
  assert.equal(describeToolStep('write', JSON.stringify({ path: 'a/b/out.md' })), '写文件 out.md')
  assert.equal(describeToolStep('edit', JSON.stringify({ filePath: 'a/b/c.py' })), '改文件 c.py')
  assert.equal(describeToolStep('str_replace_editor', JSON.stringify({ command: 'view', path: 'x/y.ts' })), '读文件 y.ts')
  assert.equal(describeToolStep('apply_patch', JSON.stringify({ input: '*** Begin Patch\n*** Update File: pkg/lib/entry.js\n@@' })), '改文件 entry.js')
  assert.equal(describeToolStep('grep', JSON.stringify({ pattern: 'unwrapLive' })), '搜 unwrapLive')
  assert.equal(describeToolStep('webfetch', JSON.stringify({ url: 'https://docs.example.com/a/b?x=1' })), '抓网页 docs.example.com')
  assert.equal(describeToolStep('websearch', JSON.stringify({ query: 'cordis volatile schema' })), '搜网页 cordis volatile schema')
  assert.equal(describeToolStep('todo_write', JSON.stringify({ todos: [1, 2, 3].map((i) => ({ content: 't' + i })) })), '更新官方清单 ×3')
  assert.equal(describeToolStep('run_code', JSON.stringify({ code: 'tools.shell(1); tools.read(2)' })), 'PTC 内层 shell+read')
})

test('describeToolStep：act 透传后仍出人话（不记成 act）', () => {
  const raw = JSON.stringify({ tool: 'bash', input: { command: 'git push origin main' } })
  assert.equal(describeToolStep('act', raw), '推送远端')
})

test('describeToolStep：猜不出退回 key=value，全空则空串（不写空话）', () => {
  assert.equal(describeToolStep('frobnicate', JSON.stringify({ widget: 'fluxcapacitor-mark-ii' })), 'widget=fluxcapacitor-mark-ii')
  // 兼容兜底也要有界：单值截 24
  assert.equal(describeToolStep('frobnicate', JSON.stringify({ widget: 'supercalifragilisticexpialidocious' })), 'widget=supercalifragilisticexpi')
  assert.equal(describeToolStep('frobnicate', '{}'), '')
  assert.equal(describeToolStep('frobnicate', ''), '')
  // 命令型但参数不是命令：同样不硬编
  assert.equal(describeToolStep('bash', JSON.stringify({ cwd: '/tmp' })), 'cwd=/tmp')
})

test('describeToolStep：maxLen 生效且截断带省略号', () => {
  const out = describeToolStep('search', JSON.stringify({ pattern: 'a'.repeat(80) }), 20)
  assert.ok(out.length <= 20, `长度 ${out.length} 应 ≤20`)
  assert.ok(out.endsWith('…'), '截断必须带省略号')
})

test('resultDigest：≤60 字、区分成败、无输出不写空话', () => {
  const long = 'x'.repeat(200)
  const ok = resultDigest(long, false)
  assert.ok(ok.startsWith('结果：'))
  assert.ok(ok.length <= 60, `长度 ${ok.length} 应 ≤60`)
  assert.equal(resultDigest('  built 42 frames ', true), '失败：built 42 frames')
  assert.equal(resultDigest('', true), '失败（无输出）')
  assert.equal(resultDigest('', false), '')
})

// ── 层 2/3：接进观察者（真事件流）──────────────────────────────────────

test('层 2：最近动作带人话，tool/result 追加结果尾巴', async () => {
  // 0.9.2 防抖：这里验的是同一次渲染内的实时拼尾，关掉刷新窗让两次断言各自重渲染
  const harness = await booted({ observer: { refreshMs: 0 } })
  harness.emit('tool/call', { name: 'Bash', callId: 'c1', arguments: JSON.stringify({ command: 'npm test' }) })
  assert.match(actionLine(observerText(harness)), /^最近动作：Bash 跑测试$/)
  harness.emit('tool/result', { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '188 passed in 6.4s' }] } })
  assert.match(actionLine(observerText(harness)), /^最近动作：Bash 跑测试 → 结果：188 passed in 6\.4s$/)
})

test('层 2：连续同名同参仍走 ×N，且新动作会让上一条的结果尾巴作废', async () => {
  const harness = await booted()
  for (let i = 0; i < 3; i++) harness.emit('tool/call', { name: 'Bash', callId: 'c' + i, arguments: JSON.stringify({ command: 'npm test' }) })
  assert.match(actionLine(observerText(harness)), /^最近动作：Bash×3 跑测试$/)
})

test('层 3：softNarrate 默认开，出静态「▸ 动作 → 本步目的」纪律行', async () => {
  const harness = await booted()
  const text = observerText(harness)
  assert.match(text, /^▸ 每步工具前用一行写清「▸ <动作> → <本步目的>」/m)
})

test('softNarrate:false 只撤纪律行，人话动作保留', async () => {
  const harness = await booted({ toolGloss: { softNarrate: false } })
  harness.emit('tool/call', { name: 'Bash', callId: 'c1', arguments: JSON.stringify({ command: 'git status' }) })
  const text = observerText(harness)
  assert.doesNotMatch(text, /▸ 每步工具前/, '关掉后不得再推叙述纪律')
  assert.equal(actionLine(text), '最近动作：Bash 看仓库状态')
})

test('enabled:false：最近动作逐字退回 0.6.x 的 name×count，且不算 gloss', async () => {
  const harness = await booted({ toolGloss: { enabled: false } })
  harness.emit('tool/call', { name: 'Bash', callId: 'c1', arguments: JSON.stringify({ command: 'npm test' }) })
  harness.emit('tool/call', { name: 'Bash', callId: 'c2', arguments: JSON.stringify({ command: 'npm test' }) })
  harness.emit('tool/call', { name: 'Read', callId: 'c3', arguments: JSON.stringify({ file_path: 'a/b.ts' }) })
  harness.emit('tool/result', { message: { toolCallId: 'c3', isError: false, content: [{ type: 'text', text: 'export const x = 1' }] } })
  // 0.6.x 原算法重算一遍：name（同名连续计数）+ ' → ' 连接，无人话、无结果尾巴、无纪律行
  const legacy = '最近动作：' + ['Bash×2', 'Read'].join(' → ')
  assert.equal(actionLine(observerText(harness)), legacy)
  assert.doesNotMatch(observerText(harness), /▸ 每步工具前/)
})
