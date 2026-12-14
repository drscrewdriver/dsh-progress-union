/**
 * 0.19.0 W1：plan-title 纯函数验收（checklist「命名来源」9 条）。
 *
 * 这些断言都脱离宿主：只造临时目录 + spec.md，不跑 apply()。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const { planTitleFromSpec, planTitleOf, truncateTitleBytes } = await import('../plan-title.js')

function specDir(markdown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-title-'))
  if (markdown !== undefined) fs.writeFileSync(path.join(dir, 'spec.md'), markdown, 'utf8')
  return dir
}

test('H1 剥掉 `Spec: ` 前缀', () => {
  const dir = specDir('# Spec: progress-union —— 计划面 task 表主导 / 完成一致\n\n正文\n')
  assert.equal(planTitleFromSpec(dir), 'progress-union —— 计划面 task 表主导 / 完成一致')
})

test('H1 剥掉中文前缀与全角冒号（规范：xxx）', () => {
  const dir = specDir('# 规范：进度面板 goal 修复\n')
  assert.equal(planTitleFromSpec(dir), '进度面板 goal 修复')
})

test('无 H1 返回空串', () => {
  const dir = specDir('## 二级标题\n\n没有一级标题。\n')
  assert.equal(planTitleFromSpec(dir), '')
})

test('spec.md 不存在返回空串且不抛错', () => {
  const dir = specDir(undefined)
  assert.equal(planTitleFromSpec(dir), '')
  assert.equal(planTitleFromSpec(path.join(dir, 'nope')), '')
  assert.equal(planTitleFromSpec(''), '')
})

test('跳过围栏内的 `#` 注释（``` 与 ~~~ 各一例）', () => {
  const backtick = specDir('```sh\n# 这是代码注释\n```\n# 真标题\n')
  assert.equal(planTitleFromSpec(backtick), '真标题')
  const tilde = specDir('~~~\n# 也不是标题\n~~~\n\n# 还是真标题\n')
  assert.equal(planTitleFromSpec(tilde), '还是真标题')
})

test('只取首个 H1，后续二级与多 H1 不影响', () => {
  const dir = specDir('# 第一个\n\n## 二级\n\n# 第二个\n')
  assert.equal(planTitleFromSpec(dir), '第一个')
})

test('H1 为空时 planTitleOf 回落 slug', () => {
  const dir = specDir('## 只有二级\n')
  assert.equal(planTitleOf(dir, 'my-plan').title, 'my-plan')
  assert.equal(planTitleOf(dir, 'my-plan').fromSpec, false)
  // 连 spec.md 都没有：仍是 slug
  const empty = specDir(undefined)
  assert.equal(planTitleOf(empty, 'fallback-slug').title, 'fallback-slug')
})

test('超长中文按 80 字节截断，且不切半个 code point', () => {
  const long = '中'.repeat(40) // 120 字节
  const out = truncateTitleBytes(long, 80)
  assert.ok(Buffer.byteLength(out, 'utf8') <= 80, '不得超过 80 字节')
  assert.equal(out.length, 26, '80/3 → 26 个汉字（78 字节）')
  assert.doesNotMatch(out, /\uFFFD/, '不得出现替换字符（半个 code point 被切掉的痕迹）')
  assert.equal(out.endsWith('…'), false, '不加省略号（与宿主同口径）')
})

test('≤80 字节的输入原样返回（不 trim、不加省略号）', () => {
  const input = 'a b  c'
  assert.equal(truncateTitleBytes(input, 80), input)
  const zh = '中文标题'
  assert.equal(truncateTitleBytes(zh, 80), zh)
  assert.equal(truncateTitleBytes('', 80), '')
})

test('planTitleOf 记下 fromSpec / truncated，供 diag 说明「为什么叫这个名字」', () => {
  const dir = specDir(`# ${'长'.repeat(40)}\n`)
  const hit = planTitleOf(dir, 'slug', 80)
  assert.equal(hit.fromSpec, true)
  assert.equal(hit.truncated, true)
  assert.ok(Buffer.byteLength(hit.title, 'utf8') <= 80)

  const short = specDir('# 短标题\n')
  const plain = planTitleOf(short, 'slug', 80)
  assert.equal(plain.title, '短标题')
  assert.equal(plain.truncated, false)
})
