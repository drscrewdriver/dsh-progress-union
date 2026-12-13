/**
 * 版本单源守卫（progress-union-settings-star-and-ladder task_6）。
 *
 * 真源只有一个：`package.json.version`。`scripts/star-version.mjs` 负责把它派生到
 * STAR_VERSION 字面量 + `dsh.plugin.json`（宿主读这份）。本文件把「双清单漂移必须被
 * 抓住」钉成断言：
 *   - 一致   → `--check` 退码 0
 *   - 不一致 → `--check` 退码 1，且 stderr 同时打印两侧值
 *   - 写入模式 → 两处都改成真源值，之后 `--check` 退码 0
 * 红绿：删掉 `scripts/star-version.mjs` 里的 `pluginDrift` 分支 → 本文件转红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts', 'star-version.mjs')

/** 临时目录造一对清单 + 一个带 STAR_VERSION 字面量的文件（脚本只认 --root 以内）。 */
function makeSandbox({ pkgVersion, pluginVersion, starVersion }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-version-'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-version', version: pkgVersion }, null, 2) + '\n')
  if (pluginVersion !== null) {
    fs.writeFileSync(path.join(dir, 'dsh.plugin.json'), JSON.stringify({ id: 'fixture/version', version: pluginVersion }, null, 2) + '\n')
  }
  fs.writeFileSync(path.join(dir, 'client.js'), 'var STAR_VERSION = "' + starVersion + '";\n')
  return dir
}

function run(dir, ...args) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--root', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || ''),
    }
  }
}

const readVersion = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).version

test('版本单源：两份清单一致时 --check 退码 0 且不改文件', () => {
  const dir = makeSandbox({ pkgVersion: '1.2.3', pluginVersion: '1.2.3', starVersion: '1.2.3' })
  const before = fs.readFileSync(path.join(dir, 'dsh.plugin.json'), 'utf8')
  const result = run(dir, '--check')
  assert.equal(result.code, 0, '一致时 --check 必须退码 0：' + result.stderr)
  assert.match(result.stdout, /ok 1\.2\.3/, '--check 应回报真源版本')
  assert.equal(fs.readFileSync(path.join(dir, 'dsh.plugin.json'), 'utf8'), before, '--check 不得改文件')
})

test('版本单源：dsh.plugin.json 与 package.json 漂移 → --check 退码 1 并打印两侧值', () => {
  const dir = makeSandbox({ pkgVersion: '1.2.3', pluginVersion: '0.0.1', starVersion: '1.2.3' })
  const result = run(dir, '--check')
  assert.equal(result.code, 1, '漂移时 --check 必须退码 1')
  assert.match(result.stderr, /0\.0\.1/, 'stderr 必须打印 dsh.plugin.json 的值')
  assert.match(result.stderr, /1\.2\.3/, 'stderr 必须打印 package.json 的值')
  assert.equal(readVersion(dir, 'dsh.plugin.json'), '0.0.1', '--check 不得替人改文件')
})

test('版本单源：写入模式把 dsh.plugin.json 一并改真源值，之后 --check 退码 0', () => {
  const dir = makeSandbox({ pkgVersion: '1.2.3', pluginVersion: '0.0.1', starVersion: '0.0.1' })
  const write = run(dir)
  assert.equal(write.code, 0, '写入模式必须退码 0：' + write.stderr)
  assert.equal(readVersion(dir, 'dsh.plugin.json'), '1.2.3', 'dsh.plugin.json 必须被改成真源值')
  const literal = fs.readFileSync(path.join(dir, 'client.js'), 'utf8')
  assert.match(literal, /STAR_VERSION = "1\.2\.3"/, 'STAR_VERSION 字面量也必须派生成真源值')
  assert.equal(run(dir, '--check').code, 0, '写入后再查必须退码 0')
})

test('版本单源：仓里没有 dsh.plugin.json 时不报错（单清单仓照样可用）', () => {
  const dir = makeSandbox({ pkgVersion: '2.0.0', pluginVersion: null, starVersion: '2.0.0' })
  const result = run(dir, '--check')
  assert.equal(result.code, 0, '无 dsh.plugin.json 时不得退非 0：' + result.stderr)
})

test('版本单源：本仓当前 package.json 与 dsh.plugin.json 一致且 --check 退码 0', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'dsh.plugin.json'), 'utf8')).version
  assert.equal(plugin, pkg, 'dsh.plugin.json 必须与 package.json 同版本')
  const result = run(ROOT, '--check')
  assert.equal(result.code, 0, '本仓 --check 必须退码 0：' + result.stderr)
})
