/**
 * v0.7.0 R2 验收：从工具输出里抽真实进度（parseProgress）。
 * 硬口径：**无命中返回 null**——绝不拿「165/165」「0:00:06」这类计数臆造百分比/字节。
 * 样本取自 curl/wget/pip/uv/git clone/npm·pnpm 的真实打印形态（含 \r 覆写前的单行）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-prog-test-'))
const { parseProgress } = await import('../index.js')

test('parseProgress：wget 进度行（百分比 + 字节对）', () => {
  const hit = parseProgress('bash', '--2026-12-04 10:00:00--  https://cdn/x.zip\nLength: 29150432 (27.8M)\n  45% [=========>            ]  12.3MB/27.8MB  4.5MB/s  eta 4s')
  assert.equal(hit.percent, 45)
  assert.equal(hit.bytesDone, 12300000)
  assert.equal(hit.bytesTotal, 27800000)
})

test('parseProgress：curl 双单写法与 MiB', () => {
  const hit = parseProgress('bash', 'curl: 62.5% (344 MiB / 550 MiB) downloaded')
  assert.equal(hit.percent, 62.5)
  assert.equal(hit.bytesDone, 344 * 1048576)
  assert.equal(hit.bytesTotal, 550 * 1048576)
})

test('parseProgress：curl 的 --:--:-- 进度列不算真值（无 % 无字节对 → null）', () => {
  assert.equal(parseProgress('bash', '  0     0  100 27.8M    0     0  4.5M  0:00:06'), null)
})

test('parseProgress：pip/uv 的单尾单位与 Downloading 行', () => {
  const bar = parseProgress('bash', 'Collecting torch\n   ━━━━━━━━━━━━━━           75.2/128.6 MB 4.1 MB/s eta 0:00:14')
  assert.equal(bar.bytesDone, 75200000)
  assert.equal(bar.bytesTotal, 128600000)
  assert.equal(bar.percent, 58.5)
  const only = parseProgress('bash', 'Downloading numpy (12.6 MB)')
  assert.equal(only.percent, null)
  assert.equal(only.bytesDone, null)
  assert.equal(only.bytesTotal, 12600000)
})

test('parseProgress：git clone 的阶段百分比', () => {
  const hit = parseProgress('bash', 'Receiving objects:  62% (155/250), 4.12 MiB | 2.30 MiB/s, done.')
  assert.equal(hit.percent, 62)
})

test('parseProgress：pnpm/npm 步数比（仅下载语境采信）', () => {
  assert.equal(parseProgress('bash', '[3/12] Installing lodash@4.17.21').percent, 25)
  assert.equal(parseProgress('bash', '[3/12] Running postinstall script'), null, '非下载/安装语境不采信步数比')
})

test('parseProgress：无进度一律 null（不把计数/时间当字节）', () => {
  for (const text of [
    '', 'added 142 packages in 3s', '165/165 tests passed', '0:00:06 --:--:--',
    'On branch main\nnothing to commit, working tree clean',
    'Successfully installed requests-2.31.0', 'Committing finished transaction',
    'v1.2.3 released to npm', '12 files changed, 340 insertions(+)',
  ]) {
    assert.equal(parseProgress('bash', text), null, `不该产出数值：${JSON.stringify(text)}`)
  }
})

test('parseProgress：越界与畸形数值一律不收（不臆造 0..100 之外的百分比）', () => {
  assert.equal(parseProgress('bash', 'progress 999% done'), null)
  assert.equal(parseProgress('bash', '150% CPU'), null)
  assert.equal(parseProgress('bash', '  -12% '), null, '负百分比不是进度')
  assert.equal(parseProgress('bash', 'zip45%'), null, '粘连在词尾的数字不当百分比')
  assert.equal(parseProgress(null, null), null)
  assert.equal(parseProgress('bash', 42), null)
})

test('parseProgress：只取末次命中（进度是递增打印的）', () => {
  const hit = parseProgress('bash', ' 10% [>    ] 2.0MB/20.0MB\n 40% [==>   ] 8.0MB/20.0MB\n 90% [=====> ] 18.0MB/20.0MB')
  assert.equal(hit.percent, 90)
  assert.equal(hit.bytesDone, 18000000)
})
