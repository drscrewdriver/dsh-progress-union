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
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')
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
  const harness = createHarness({ config: fullDetail() })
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

// ── Windows 宿主实测形状（v0.7.3）───────────────────────────────────
// 真机回灌：DSH 0.2.2 沙箱的 Bash 工具实落 pwsh，命令名带 .exe / 路径前缀，
// 只认 POSIX 首词时 `curl.exe -L -o …` 整条漏识别（子条根本不出现）。

test('classifyDownload：Windows 形态的 .exe / 绝对路径首词照样识别', () => {
  const a = classifyDownload(...sh('New-Item -ItemType Directory -Force -Path dl072; curl.exe -L -o dl072/node.tar.gz https://nodejs.org/dist/v22.12.0/node-v22.12.0.tar.gz'))
  assert.equal(a?.kind, 'download', '复合命令里带 curl.exe 的那一段必须被抓到')
  assert.equal(a.target, 'node.tar.gz')
  assert.equal(classifyDownload(...sh('C:\\Windows\\System32\\curl.exe -O https://example.com/a.bin')).kind, 'download')
  assert.equal(classifyDownload(...sh('/mingw64/bin/git.exe clone https://github.com/a/b')).kind, 'clone')
  assert.equal(classifyDownload(...sh('WGET.EXE -q https://example.com/x')).kind, 'download')
})

test('classifyDownload：pwsh/cmd 包层的引号体不再漏识别', () => {
  assert.equal(classifyDownload(...sh('pwsh -Command "curl.exe -L -o out.bin https://example.com/out.bin"')).kind, 'download')
  assert.equal(classifyDownload(...sh('powershell -Command "Invoke-WebRequest -Uri https://example.com/f.zip -OutFile f.zip"')).kind, 'download')
  assert.equal(classifyDownload(...sh('cmd /c "wget -qO- https://example.com/y"')).kind, 'download')
  assert.equal(classifyDownload(...sh('sh -c \'npm install left-pad\'')).kind, 'install')
})

test('classifyDownload：PowerShell 自有下载 cmdlet 入表', () => {
  assert.equal(classifyDownload(...sh('Invoke-WebRequest -Uri https://example.com/big.iso -OutFile big.iso')).kind, 'download')
  assert.equal(classifyDownload(...sh('iwr https://example.com/a -OutFile a.txt')).target, 'a', 'URL 在前时目标取 URL 末段')
  assert.equal(classifyDownload(...sh('iwr -Uri https://example.com/big.iso -OutFile big.iso')).target, 'big.iso', '-OutFile 显式给目标时用文件名')
  assert.equal(classifyDownload(...sh('Start-BitsTransfer -Source https://example.com/b -Destination b.bin')).kind, 'download')
})

test('classifyDownload：Windows 形状不得误判（无拉取语义的 pwsh 命令仍返回 null）', () => {
  for (const cmd of [
    'pwsh -Command "Get-Process | Select-Object -First 5"',
    'curl.exe -s -X POST https://example.com/api -d \'{}\'',
    'Invoke-WebRequest -Uri https://example.com/page',
    'git.exe status --short',
    'New-Item -ItemType Directory out',
  ]) {
    const r = classifyDownload(...sh(cmd))
    if (cmd === 'curl.exe -s -X POST https://example.com/api -d \'{}\'' || cmd === 'Invoke-WebRequest -Uri https://example.com/page') {
      // 拉取器就是单一动词，这两条允许命中（与 POSIX 口径一致），但不许是 install 型误判。
      assert.ok(!r || r.kind !== 'install', cmd)
      continue
    }
    assert.equal(r, null, `不该误判成下载：${cmd}`)
  }
})

test('glossCommand：Windows 命令名给人话而不是退回 Bash×n', async () => {
  const { glossCommand } = await import('../index.js')
  assert.match(glossCommand('curl.exe -L -o a.bin https://x/a.bin'), /发 HTTP 请求|下载/)
  assert.match(glossCommand('Invoke-WebRequest -Uri https://x -OutFile y'), /下载文件/)
  assert.match(glossCommand('git.exe clone https://github.com/a/b'), /克隆|拉取/)
})

// ── v0.7.4：工具名本身是解释器（宿主实测报成 `pwsh` 而不是 `Bash`）──
// 0.7.3 只修了命令词表，但 isShell 这道门在上一行就把整条判成非 shell，
// 所以下面这些形状在 0.7.3 上依旧全漏——这两个用例就是那次的真机回灌。
test('classifyDownload：工具名为 pwsh/powershell 时不再被 isShell 门拦下', () => {
  const pwsh = (command) => ['pwsh', JSON.stringify({ command })]
  const real = 'New-Item -ItemType Directory -Force -Path dl073 | Out-Null; curl.exe -L -o dl073/echarts.tgz http://registry.npmmirror.com/echarts/-/echarts-5.5.0.tgz'
  const hit = classifyDownload(...pwsh(real))
  assert.equal(hit?.kind, 'download', 'pwsh 工具名 + 分号后的 curl.exe 必须命中')
  assert.equal(hit.target, 'echarts.tgz')

  assert.equal(classifyDownload(...pwsh('wget https://example.com/a.bin')).kind, 'download')
  const p2 = ['powershell', JSON.stringify({ command: 'Invoke-WebRequest -Uri https://example.com/files/big.iso -OutFile big.iso' })]
  assert.equal(classifyDownload(...p2).target, 'big.iso')
  const p3 = ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', JSON.stringify({ command: 'git.exe clone https://github.com/a/b' })]
  assert.equal(classifyDownload(...p3).kind, 'clone')
  assert.equal(classifyDownload(...pwsh('npm install lodash')).kind, 'install')
})

test('classifyDownload：解释器名不得把非 shell 工具变成 shell', () => {
  // read/search 这类工具名不在词表里，带了 command 字段也不许当下载通道。
  assert.equal(classifyDownload('read_file', JSON.stringify({ command: 'curl -O https://x/a.bin' })), null)
  assert.equal(classifyDownload('mcp__tools__fetch', JSON.stringify({ command: 'wget https://x/a.bin' })), null)
  // 解释器名但拿不出命令文本 → 仍然 null，不臆造。
  assert.equal(classifyDownload('pwsh', JSON.stringify({})), null)
})

test('describeToolStep：pwsh 工具名走 shell 分支而不是退回空串', async () => {
  const { describeToolStep } = await import('../index.js')
  const step = describeToolStep('pwsh', JSON.stringify({ command: 'New-Item -ItemType Directory -Force -Path d1 | Out-Null; curl.exe -L -o a.bin http://x/a.bin' }), 46)
  assert.ok(step, 'pwsh 形态必须有人话')
  assert.match(step, /建目录或文件|发 HTTP 请求|下载/)
})
