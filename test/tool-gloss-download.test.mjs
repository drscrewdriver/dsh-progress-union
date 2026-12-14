/**
 * 真源：src/host/tool-gloss.ts —— 下载/安装识别（classifyDownload）、字节换算与进度抽取。
 * 补 test/tool-gloss.test.mjs 的工序人话面：那边走 index.js 的观察者投影，这里直测纯函数。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const tg = await import('../host/tool-gloss.js')

const args = (value) => JSON.stringify(value)

test('classifyDownload：curl/git/npm/docker 各自归到 download/clone/install/pull', () => {
  const curl = tg.classifyDownload('bash', args({ command: 'curl -L https://example.com/pkg.tgz -o out.tgz' }))
  assert.equal(curl.kind, 'download')
  assert.equal(curl.target, 'pkg.tgz', 'URL 取末段')
  const clone = tg.classifyDownload('bash', args({ command: 'git clone https://github.com/x/y.git' }))
  assert.equal(clone.kind, 'clone')
  assert.equal(clone.target, 'y.git')
  const npm = tg.classifyDownload('shell', args({ command: 'npm install lodash' }))
  assert.equal(npm.kind, 'install')
  assert.equal(npm.target, 'lodash')
  const docker = tg.classifyDownload('bash', args({ command: 'docker pull nginx' }))
  assert.equal(docker.kind, 'pull')
  assert.equal(docker.target, 'nginx')
  const fetchTool = tg.classifyDownload('download_file', args({ url: 'https://h/a.zip' }))
  assert.equal(fetchTool.kind, 'download')
  assert.equal(fetchTool.target, 'a.zip')
  assert.equal(fetchTool.command, '', '抓取类工具没有命令行')
})

test('classifyDownload：后台线索与 --dry-run 只影响命中，不误伤同条命令其它段', () => {
  const bg = tg.classifyDownload('bash', args({ command: 'wget https://h/x.tgz &' }))
  assert.equal(bg.background, true, '自成一词的 & 是后台线索')
  const noBg = tg.classifyDownload('bash', args({ command: 'wget https://h/x.tgz' }))
  assert.equal(noBg.background, false)
  assert.equal(tg.classifyDownload('npm', args({ command: 'npm install --dry-run lodash' })), null, '只试跑不拉取')
  assert.equal(tg.classifyDownload('read_file', args({ path: 'a.ts' })), null, '读文件不是下载')
  assert.equal(tg.classifyDownload('bash', args({ command: 'ls -la' })), null)
})

test('bytesOf / formatBytes：单位表双向，非法值给 null / 空串', () => {
  assert.equal(tg.bytesOf('27.8', 'MB'), 27800000)
  assert.equal(tg.bytesOf('1.2', 'GiB'), Math.round(1.2 * 1073741824))
  assert.equal(tg.bytesOf('5', ''), 5, '无单位按字节')
  assert.equal(tg.bytesOf('-1', 'MB'), null)
  assert.equal(tg.bytesOf('abc', 'MB'), null)
  assert.equal(tg.bytesOf('1', 'xx'), null, '未知单位给 null')
  assert.equal(tg.formatBytes(999), '999B')
  assert.equal(tg.formatBytes(1500), '1.5KB')
  assert.equal(tg.formatBytes(1000000), '1MB')
  assert.equal(tg.formatBytes(null), '')
  assert.equal(tg.formatBytes(-5), '')
})

test('parseProgress：百分比/字节对/单尾单位/步数比，取最后一条并可回推百分比', () => {
  const withBytes = tg.parseProgress('bash', 'Receiving objects: 62% (12/19), 12.3MB/27.8MB')
  assert.equal(withBytes.percent, 62)
  assert.equal(withBytes.bytesDone, 12300000)
  assert.equal(withBytes.bytesTotal, 27800000)
  const pctOnly = tg.parseProgress('bash', ' 45.2%')
  assert.equal(pctOnly.percent, 45.2)
  assert.equal(pctOnly.bytesTotal, null)
  const sharedUnit = tg.parseProgress('bash', '1024/2048 MB')
  assert.equal(sharedUnit.bytesDone, 1024 * 1000000)
  assert.equal(sharedUnit.bytesTotal, 2048 * 1000000)
  assert.equal(sharedUnit.percent, 50, '字节对可回推百分比')
  const pipSize = tg.parseProgress('bash', 'Downloading numpy (12.6 MB)')
  assert.equal(pipSize.bytesTotal, 12600000)
  assert.equal(pipSize.bytesDone, null, '只有括号体积时不猜已下多少')
  const steps = tg.parseProgress('bash', '[3/12] Installing packages')
  assert.equal(steps.percent, 25)
  assert.equal(tg.parseProgress('bash', '1145%'), null, '越界百分比不当进度')
  assert.equal(tg.parseProgress('bash', ''), null)
})

test('unwrapAct / isDownloadItem：act 壳拆内层；下载项只认分组词与标题动词', () => {
  const unwrapped = tg.unwrapAct('act', args({ tool: 'bash', input: { command: 'git fetch origin' } }))
  assert.equal(unwrapped.name, 'bash')
  assert.deepEqual(JSON.parse(unwrapped.argsRaw), { command: 'git fetch origin' })
  const actInner = tg.unwrapAct('act-inner-3', args({ tool: 'curl_tool', arguments: { url: 'https://h/z' } }))
  assert.equal(actInner.name, 'curl_tool')
  assert.equal(tg.isDownloadItem({ group: 'install' }), true)
  assert.equal(tg.isDownloadItem({ title: 'Downloading repo' }), true)
  assert.equal(tg.isDownloadItem({ title: '写文档' }), false)
  assert.equal(tg.isDownloadItem(null), false)
})
