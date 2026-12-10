/**
 * 0.12.0 R1 回归：用**真实数据快照**（test/fixtures/plan-pick-2026-12.json）验证计划选择。
 * 数据源：2026-12-10 从 ~/.dsh/dsh-progress-archive 的 5 个真实会话板标题 +
 * 仓内 .agents/plans 的 15 份 tasks.md 正文抽取；测试只读 fixture，不读 home。
 *
 * 断言口径（与 checklist「计划打分不退化 / 歧义不猜」一致）：
 *  - 三个标题意图明确的历史会话必须命中对应计划（旧版逐字切中文会退化成 mtime 最新）；
 *  - 两个意图分散的会话必须 ambiguous（宁可不喂，也不喂错）；
 *  - findings §2.3 的现场：用户原话点名 bcdp-download-inline-pdf、板为空时，
 *    选中 bcdp 而不是标题噪声更高的 wpm-capture-guardrails-alert-svg。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-pick-reg-'))
const { pickPlanDir, boardTokens } = await import('../index.js')

const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/plan-pick-2026-12.json', import.meta.url), 'utf8'))

function buildCwd() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-pick-cwd-'))
  for (const [slug, body] of Object.entries(FIXTURE.plans)) {
    const dir = path.join(cwd, '.agents', 'plans', slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tasks.md'), body, 'utf8')
  }
  return cwd
}

const boards = new Map(FIXTURE.sessions.map((s) => [s.id, s.titles.map((title) => ({ title }))]))

test('fixture 完整：≥5 个真实会话板 + ≥10 份真实 tasks.md', () => {
  assert.ok(FIXTURE.sessions.length >= 5)
  assert.ok(Object.keys(FIXTURE.plans).length >= 10)
  for (const s of FIXTURE.sessions) assert.ok(s.titles.length > 0, `${s.id} 必须有板标题`)
})

test('boardTokens：CJK 取 2/3-gram 不取单字，编号 token 保留', () => {
  const tokens = boardTokens([{ title: 'P1 0.25.0-rc.1 能力声明' }])
  assert.ok(tokens.has('能力'), '2-gram')
  assert.ok(tokens.has('力声明'), '3-gram')
  assert.equal(tokens.has('能'), false, '不得退化成单字（单字在任何中文计划里都命中）')
  assert.ok([...tokens].some((t) => t.includes('0.25')), '编号 token 保留')
})

test('真实会话：意图明确的三个会话命中对应计划（且领先次名 ≥0.15）', () => {
  const cwd = buildCwd()
  const expected = {
    '0a81592e': 'superagent-integration',
    fce4d0ba: 'browser-search-hardening',
    aa17a8c0: 'panel-star-row',
  }
  for (const [sid, slug] of Object.entries(expected)) {
    const picked = pickPlanDir(cwd, '', boards.get(sid))
    assert.equal(picked.kind, 'hit', `${sid} 应命中，实际 ${picked.kind}：${JSON.stringify(picked.candidates)}`)
    assert.equal(picked.hit.slug, slug, `${sid} 应选中 ${slug}`)
    const top = picked.candidates[0]
    const runner = picked.candidates[1]
    assert.ok(top.score - (runner ? runner.score : 0) >= 0.15, `${sid} 与次名分差不足：${JSON.stringify(picked.candidates)}`)
  }
})

test('真实会话：意图分散的两个会话判 ambiguous，不回退 mtime', () => {
  const cwd = buildCwd()
  for (const sid of ['3fe8e12d', '6fe04708']) {
    const picked = pickPlanDir(cwd, '', boards.get(sid))
    assert.equal(picked.kind, 'ambiguous', `${sid} 不应猜计划：${JSON.stringify(picked.candidates)}`)
    assert.equal(picked.hit, undefined)
  }
})

test('findings §2.3 回归：空板 + 用户原话点名 bcdp → 选 bcdp 而不是 wpm', () => {
  const cwd = buildCwd()
  const prompt = '读取计划文档 bcdp-download-inline-pdf 并完成改进项目'
  const picked = pickPlanDir(cwd, '', [], prompt)
  assert.equal(picked.kind, 'hit')
  assert.equal(picked.hit.slug, 'bcdp-download-inline-pdf')
  assert.ok(
    picked.candidates.every((c, i) => i === 0 || c.slug !== 'bcdp-download-inline-pdf'),
    '候选去重',
  )
  const wpm = picked.candidates.find((c) => c.slug === 'wpm-capture-guardrails-alert-svg')
  assert.ok(!wpm || wpm.score < picked.candidates[0].score, 'wpm 不得压过 bcdp')
})

test('显式绑定优先于打分；绑了不存在的 slug 返回 none', () => {
  const cwd = buildCwd()
  const bound = pickPlanDir(cwd, 'panel-star-row', boards.get('fce4d0ba'))
  assert.equal(bound.kind, 'hit')
  assert.equal(bound.hit.slug, 'panel-star-row', '绑定优先于标题匹配')
  assert.equal(pickPlanDir(cwd, 'no-such-plan', boards.get('fce4d0ba')).kind, 'none')
})
