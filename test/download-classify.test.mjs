/**
 * v0.7.0 R1 验收：下载识别（classifyDownload）与板项标记（isDownloadItem）。
 * 口径与 spec 一致：**软感知** —— 词表命中才记，猜不出返回 null；
 * 绝不把 npm test / git status / pip list 这类无网络拉取的动作误判成下载。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-dl-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { classifyDownload, isDownloadItem, unwrapAct } = await import('../index.js')

const sh = (command) => ['bash', JSON.stringify({ command })]

test('classifyDownload：安装类命中并取到包名', () => {
  assert.deepEqual(classifyDownload(...sh('npm install lodash'))?.kind, 'install')
  assert.equal(classifyDownload(...sh('npm install lodash')).target, 'lodash')
  assert.equal(classifyDownload(...sh('pnpm add -D vite')).target, 'vite')
  assert.equal(classifyDownload(...sh('yarn add react')).kind, 'install')
  assert.equal(classifyDownload(...sh('pip install requests')).target, 'requests')
  assert.equal(classifyDownload(...sh('uv pip install httpx')).kind, 'install')
  assert.equal(classifyDownload(...sh('brew install ripgrep')).target, 'ripgrep')
  assert.equal(classifyDownload(...sh('cargo add serde')).target, 'serde')
  assert.equal(classifyDownload(...sh('npx create-vite app')).target, 'create-vite')
})

test('classifyDownload：clone / pull / 单一下载器', () => {
  const clone = classifyDownload(...sh('git clone https://github.com/acme/widget.git'))
  assert.equal(clone.kind, 'clone')
  assert.equal(clone.target, 'widget.git')
  assert.equal(classifyDownload(...sh('git pull')).kind, 'clone')
  const pull = classifyDownload(...sh('docker pull nginx:latest'))
  assert.equal(pull.kind, 'pull')
  assert.equal(pull.target, 'nginx:latest')
  assert.equal(classifyDownload(...sh('wget https://host/big.zip')).target, 'big.zip')
  assert.equal(classifyDownload(...sh('curl -O https://mirror/x.tar.gz')).target, 'x.tar.gz')
  assert.equal(classifyDownload(...sh('curl -L https://api.dev/pkg.tgz -o pkg.tgz')).target, 'pkg.tgz')
})

test('classifyDownload：不误判（无网络拉取的动作一律 null）', () => {
  for (const cmd of [
    'npm test', 'npm run dev', 'npm ls', 'npm view foo', 'npm ci --dry-run',
    'git status', 'git log --oneline -5', 'git diff', 'ls -la', 'echo hi',
    'pip list', 'pip show requests', 'pip freeze', 'conda info', 'brew list',
    'cargo build', 'cargo test', 'dotnet test', 'node build.mjs', 'python train.py',
    'grep -rn todo src', 'cat package.json',
  ]) {
    assert.equal(classifyDownload(...sh(cmd)), null, `不得把「${cmd}」当下载`)
  }
  assert.equal(classifyDownload('todo_write', JSON.stringify({ todos: [] })), null)
  assert.equal(classifyDownload('read', JSON.stringify({ file_path: 'a.md' })), null)
  assert.equal(classifyDownload('bash', JSON.stringify({})), null)
  assert.equal(classifyDownload(undefined, undefined), null)
})

test('classifyDownload：后台线索（工具名 / & / nohup / --detach / detached 参数）', () => {
  assert.equal(classifyDownload(...sh('npm install heavy-dep &')).background, true)
  assert.equal(classifyDownload(...sh('nohup pip install torch > log.txt 2>&1 &')).background, true)
  assert.equal(classifyDownload(...sh('docker pull big/image --detach')).background, true)
  assert.equal(classifyDownload('exec_background', JSON.stringify({ command: 'wget https://h/f.bin' })).background, true)
  assert.equal(classifyDownload('bash', JSON.stringify({ command: 'wget https://h/f.bin', detached: true })).background, true)
  // 前台的 & 只在该段真是命令时才生效：`a && b` 不得判成后台
  assert.equal(classifyDownload(...sh('npm ci && npm test')).background, false)
})

test('classifyDownload + unwrapAct：act 包装透传到内层工具', () => {
  const wrapped = ['act', JSON.stringify({ tool: 'bash', input: { command: 'npm i left-pad' } })]
  const hit = classifyDownload(...wrapped)
  assert.equal(hit?.kind, 'install')
  assert.equal(hit.target, 'left-pad')
  assert.deepEqual(unwrapAct('act', JSON.stringify({ tool: 'read', input: { file_path: 'x' } })), {
    name: 'read', argsRaw: JSON.stringify({ file_path: 'x' }),
  })
  // 非 act 工具原样返回，不做二次展开
  assert.deepEqual(unwrapAct('bash', '{"command":"ls"}'), { name: 'bash', argsRaw: '{"command":"ls"}' })
})

test('classifyDownload：非 shell 通道的下载工具名', () => {
  const hit = classifyDownload('download_file', JSON.stringify({ url: 'https://cdn/a.iso' }))
  assert.equal(hit.kind, 'download')
  assert.equal(hit.target, 'a.iso')
  assert.equal(classifyDownload('download', JSON.stringify({})), null, '拿不到目标就不记')
})

test('isDownloadItem：分组词与标题动词命中', () => {
  assert.equal(isDownloadItem({ group: 'download', title: '拉模型' }), true)
  assert.equal(isDownloadItem({ group: 'deps-install', title: '装依赖' }), true)
  assert.equal(isDownloadItem({ title: 'git clone 主仓' }), true)
  assert.equal(isDownloadItem({ title: 'Install python deps' }), true)
  assert.equal(isDownloadItem({ title: '渲染截图' }), false)
  assert.equal(isDownloadItem({ group: 'release', title: '发包到 npm' }), false)
  assert.equal(isDownloadItem(null), false)
})

// —— 接线面：recordTool 命中 → 观察块出 ⬇ 行 + 快照 download 字段 ——

async function booted() {
  const harness = createHarness()
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '拉取素材', status: 'doing' }, { title: '合成音轨', status: 'todo' }] },
    { agent: harness.agent },
  )
  return harness
}

function observerText(harness) {
  return harness.contexts.get('progress-union-observer')()
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', {
    method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {},
  })
  return res.json()
}

test('观察块：下载中出现一行，板无下载项时追催办子句', async () => {
  const harness = await booted()
  // 板上的 doing 项是「拉取素材」→ 标题不含下载动词，仍算没挂上：催办子句应出现
  harness.emit('tool/call', { name: 'bash', callId: 'c1', arguments: JSON.stringify({ command: 'wget https://cdn/x.zip' }) })
  const text = observerText(harness)
  assert.match(text, /⬇ 下载中：x\.zip/, text)
  assert.match(text, /板上没有对应的 doing 下载项/, text)
})

test('观察块：板上有 doing 下载项时不催办', async () => {
  const harness = await booted()
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: 'wget 拉取素材包', status: 'doing' }] },
    { agent: harness.agent },
  )
  harness.emit('tool/call', { name: 'bash', callId: 'c1', arguments: JSON.stringify({ command: 'wget https://cdn/x.zip' }) })
  const text = observerText(harness)
  assert.match(text, /⬇ 下载中：x\.zip/, text)
  assert.doesNotMatch(text, /板上没有对应的 doing 下载项/, text)
})

test('观察块：download.enabled=false 时整行消失（逐字退回 0.6.x）', async () => {
  const harness = createHarness({ config: { download: { enabled: false } } })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  harness.emit('tool/call', { name: 'bash', callId: 'c1', arguments: JSON.stringify({ command: 'wget https://cdn/x.zip' }) })
  const text = observerText(harness)
  assert.doesNotMatch(text, /⬇/, 'download.enabled=false 必须逐字退回 0.6.x 观察块')
})

test('快照 download：elapsed 档（只有动作记录时 percent 为 null，不假扮进度）', async () => {
  const harness = await booted()
  harness.emit('tool/call', { name: 'bash', callId: 'c9', arguments: JSON.stringify({ command: 'git clone https://github.com/a/b.git' }) })
  const dl = (await snapshot(harness)).download
  assert.equal(dl.active, true)
  assert.equal(dl.basis, 'elapsed')
  assert.equal(dl.kind, 'clone')
  assert.equal(dl.target, 'b.git')
  assert.equal(dl.percent, null)
  assert.equal(dl.background, false)
  assert.deepEqual(Object.keys(dl).sort(), ['active', 'basis', 'bytes', 'elapsedSec', 'kind', 'percent', 'target', 'background'].sort())
  assert.ok(Object.keys(dl).length <= 8, 'download 键数必须 ≤8')
})

test('快照 download：stdout 档优先于板项（tool/result 带真值）', async () => {
  const harness = await booted()
  harness.emit('tool/call', { name: 'bash', callId: 'c2', arguments: JSON.stringify({ command: 'wget https://cdn/x.zip' }) })
  harness.emit('tool/result', {
    callId: 'c2',
    message: { toolCallId: 'c2', toolName: 'bash', content: [{ type: 'text', text: 'x.zip  45% [====>  ] 12.3MB/27.8MB  4.1MB/s' }] },
  })
  const dl = (await snapshot(harness)).download
  assert.equal(dl.basis, 'stdout')
  assert.equal(dl.percent, 45)
  assert.equal(dl.bytes, '12.3MB/27.8MB')
})

test('快照 download：无下载时是稳定的非激活对象（前端可无条件读）', async () => {
  const harness = await booted()
  const dl = (await snapshot(harness)).download
  assert.deepEqual(dl, { active: false, basis: '', kind: '', target: '', percent: null, bytes: '', background: false, elapsedSec: 0 })
})

test('快照 items 追加 isDownload（老字段不动）', async () => {
  const harness = await booted()
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: 'npm install 依赖', status: 'todo', group: 'deps' }] },
    { agent: harness.agent },
  )
  const snap = await snapshot(harness)
  const byTitle = new Map(snap.items.map((i) => [i.title, i]))
  assert.equal(byTitle.get('npm install 依赖').isDownload, true)
  assert.equal(byTitle.get('拉取素材').isDownload, false, '中文标题不靠语义猜，只认词表')
  assert.ok(Object.keys(byTitle.get('拉取素材')).includes('isDownload'), '只追加字段')
  for (const key of ['id', 'title', 'status', 'percent', 'current', 'next', 'approach', 'note', 'group', 'order', 'updatedAt', 'updatedBy']) {
    assert.ok(Object.keys(snap.items[0]).includes(key), `老字段 ${key} 不得丢`)
  }
})
