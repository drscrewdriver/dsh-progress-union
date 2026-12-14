/**
 * 真源：src/host/plan-parse.ts —— tasks.md / checklist.md / spec.md 的解析、板↔计划的漂移
 * 判定与计划目录挑选（IDF 加权，歧义不回退 mtime）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const pp = await import('../host/plan-parse.js')
const NL = String.fromCharCode(10)

const SAMPLE = [
  '# 计划标题',
  '## Phase 1: 起步',
  '- [ ] task_0.1 搭骨架',
  '- [x] t01 已完成的项',
  '### 分组 A',
  '* [x] P0-1 收尾 ✅（验证：跑通；2026-12-15）',
  '- [ ] 没有 id 的行',
  '',
].join(NL)

test('parseChecklistMarkdown：分段、id 四种写法、行号键、证据剥离与计数', () => {
  const parsed = pp.parseChecklistMarkdown(SAMPLE)
  assert.equal(parsed.phases.length, 2, '两个标题段；没有标题的裸列表挂在当前段')
  const tasks = parsed.phases.flatMap((phase) => phase.tasks)
  assert.deepEqual(tasks.map((t) => t.id), ['task_0.1', 't01', 'p0-1', ''])
  assert.equal(tasks[3].kind, 'loose')
  assert.equal(tasks[3].key, 'L7', '无 id 的行给稳定行号键')
  assert.equal(tasks[0].checked, false)
  assert.equal(tasks[1].checked, true)
  assert.equal(tasks[2].evidence, '跑通；2026-12-15', '勾选行的 ✅ 尾巴进 evidence，正文里剥掉')
  assert.deepEqual(parsed.counts, { total: 4, done: 2, pending: 2 })
  assert.deepEqual(pp.parseChecklistMarkdown('').counts, { total: 0, done: 0, pending: 0 })
})

test('normalizeTaskId / idTokenHit：去加粗小写化；id 命中要求整 token 边界', () => {
  assert.equal(pp.normalizeTaskId(' **TASK_0.1** '), 'task_0.1')
  assert.equal(pp.idTokenHit('task_5 标题', 'task_5'), true)
  assert.equal(pp.idTokenHit('task_50 标题', 'task_5'), false, 'task_5 不得命中 task_50')
  assert.equal(pp.idTokenHit('task_5x', 'task_5'), false)
  assert.equal(pp.idTokenHit('引用了 task_5，后面还有字', 'TASK_5'), true, '大小写归一')
  assert.equal(pp.idTokenHit('', 'task_5'), false)
})

test('taskMatchesItem：id → 标题全等 → 长标题包含，短标题不猜', () => {
  const task = { id: '', text: '实现计划挑选的 IDF 打分', checked: false }
  assert.equal(pp.taskMatchesItem(task, { title: '实现计划挑选的 IDF 打分' }), true)
  assert.equal(pp.taskMatchesItem({ id: 't3', text: 'x' }, { title: '前置 t3 收尾' }), true)
  assert.equal(pp.taskMatchesItem({ id: '', text: 'abc' }, { title: 'x' }), false, '标题短于 4 不猜')
  assert.equal(pp.taskMatchesItem(null, { title: 'x' }), false)
})

test('buildPlanDrift：missing/extra/doneMismatch/duplicated 四个方向各自可辨', () => {
  const plan = {
    phases: [
      {
        tasks: [
          { key: 'task_1', id: 'task_1', text: '标题', checked: true },
          { key: 'task_2', id: 'task_2', text: '缺的项', checked: false },
        ],
      },
    ],
  }
  const drifted = pp.buildPlanDrift({ items: [{ id: 'a', title: 'task_1 标题', status: 'done' }, { id: 'b', title: '完全无关的项', status: 'todo' }] }, plan)
  assert.deepEqual(drifted.missing, ['task_2'], '未勾且板上没有 → missing')
  assert.deepEqual(drifted.extra, ['完全无关的项'], '板上对不上的 → extra')
  assert.deepEqual(drifted.doneMismatch, [], '文件已勾且板已 done 不算漂移')
  assert.equal(drifted.aligned, false)
  assert.equal(drifted.total, 2)
  assert.equal(drifted.pending, 1)

  const lag = pp.buildPlanDrift({ items: [{ id: 'a', title: 'task_1 标题', status: 'doing' }] }, plan)
  assert.deepEqual(lag.doneMismatch, ['task_1'], '文件领先于板 → doneMismatch')
  assert.equal(pp.buildPlanDrift({ items: [] }, { phases: [{ tasks: [{ key: 'k', id: '', text: 't', checked: true }] }] }).aligned, true, '全部已勾 + 空板 = 对齐')

  const dup = pp.buildPlanDrift(
    { items: [{ id: 'a', title: 'task_1 标题' }, { id: 'b', title: 'task_1 标题 副本' }] },
    plan,
  )
  assert.deepEqual(dup.duplicated, ['task_1 标题 副本'], '第二条起记 duplicated，不算 extra')
})

test('parseSpecOutline：只取 H1–H3 骨架 + 每节首行，跳表格/引用/围栏，封顶 16 节', () => {
  const markdown = ['# 规格', '第一段说明', '## 第二节', '| 表格 |', '> 引用', '正文', '### 第三节', 'x'].join(NL)
  const outline = pp.parseSpecOutline(markdown)
  assert.deepEqual(outline.map((s) => s.level), [1, 2, 3])
  assert.equal(outline[0].first, '第一段说明')
  assert.equal(outline[1].first, '正文', '表格/围栏/引用都不当首行')
  const many = Array.from({ length: 20 }, (_, i) => '## 节' + i + NL + '行').join(NL)
  assert.equal(pp.parseSpecOutline(many).length, 16)
})

test('boardTokens：ASCII 词、编号串、版本串、CJK 2/3-gram 都进，单字不进', () => {
  const tokens = pp.boardTokens([{ title: '进度板 sync' }], 'task_1.2 与 0.25.0-rc.1')
  assert.ok(tokens.has('sync'))
  assert.ok(tokens.has('task_1.2'), '编号串整体保留')
  assert.ok(tokens.has('0.25.0-rc.1'), '版本串整体保留')
  assert.ok(tokens.has('进度板'), '3-gram')
  assert.ok(tokens.has('进度') && tokens.has('度板'), '2-gram')
  assert.equal(tokens.has('进'), false, '单字分辨力为 0，不进 token')
})

test('planDirCandidates / pickPlanDir：必须有勾选文件才算候选；显式 slug 丢失时不悄悄换', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-pick-'))
  const plans = path.join(cwd, '.agents', 'plans')
  for (const slug of ['alpha', 'beta', 'spec-only']) fs.mkdirSync(path.join(plans, slug), { recursive: true })
  fs.writeFileSync(path.join(plans, 'alpha', 'tasks.md'), '- [ ] task_1 alpha token' + NL, 'utf8')
  fs.writeFileSync(path.join(plans, 'beta', 'checklist.md'), '- [ ] beta 事项' + NL, 'utf8')
  fs.writeFileSync(path.join(plans, 'spec-only', 'spec.md'), '# 只有规格' + NL, 'utf8')
  const candidates = pp.planDirCandidates(cwd)
  assert.deepEqual(candidates.map((c) => c.slug).sort(), ['alpha', 'beta'], 'spec-only 没有勾选文件，不算候选')
  assert.equal(candidates.find((c) => c.slug === 'alpha').file, 'tasks.md')
  assert.equal(candidates.find((c) => c.slug === 'beta').source, 'checklist')

  const scored = pp.scorePlanCandidates(candidates, pp.boardTokens([{ title: 'alpha token' }]))
  const top = scored.sort((a, b) => b.score - a.score)[0]
  assert.equal(top.cand.slug, 'alpha', '只命中 alpha 的 token 应把它排第一')

  assert.equal(pp.pickPlanDir(cwd, 'alpha', []).kind, 'hit')
  const lost = pp.pickPlanDir(cwd, 'gone', [])
  assert.equal(lost.kind, 'none')
  assert.equal(lost.bound, true, '显式绑定目录没了：bound=true 且不回退其它计划')
  assert.equal(pp.pickPlanDir(cwd, '', [{ title: 'alpha token' }]).kind, 'hit')
  const one = fs.mkdtempSync(path.join(os.tmpdir(), 'union-plan-one-'))
  fs.mkdirSync(path.join(one, '.agents', 'plans', 'only'), { recursive: true })
  fs.writeFileSync(path.join(one, '.agents', 'plans', 'only', 'tasks.md'), '- [ ] x' + NL, 'utf8')
  const only = pp.pickPlanDir(one, '', [])
  assert.equal(only.kind, 'hit')
  assert.equal(only.candidates.length, 0, '唯一候选直接命中，不打分')
})
