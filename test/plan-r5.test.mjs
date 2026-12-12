/**
 * 0.12.0 R1/R5 验收：计划面以 tasks.md 为主导。
 * - task id 解析覆盖真实写法（t01 / **task_0.1** / task_1: / P0-1 / 无 id → L<行号>）；
 * - tasks.md 与 checklist.md 同存时只认 tasks.md（source='tasks'）；
 * - buildPlanDrift：对齐 / 缺项 / 多项 / 完成态不符；
 * - 自动绑定 + 板=task 投影（auto/suggest/off）；
 * - 空板 kickoff 三路文案；回勾按 id 优先。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { parseChecklistMarkdown, buildPlanDrift } = await import('../index.js')

function mkPlan(cwd, slug, files) {
  const dir = path.join(cwd, '.agents', 'plans', slug)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body, 'utf8')
  return dir
}

async function boot({ config = {}, cwd }) {
  const harness = createHarness({ config, cwd })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function update(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

function kickoff(harness) {
  return harness.contexts.get('progress-union-kickoff')()
}

function snapshotOf(harness) {
  return callRoute(harness, '/progress-union/snapshot', {
    method: 'GET',
    url: `/progress-union/snapshot?sessionId=${SESSION}`,
    headers: {},
  }).then((res) => res.json())
}

test('task id 解析：四种真实写法全部拿到 id，无 id 行给 L<行号> 稳定键', () => {
  const md = [
    '## Phase 0',
    '- [ ] t01 第一件事',
    '- [ ] **task_0.1** 加粗任务',
    '- [ ] task_0.2：中文冒号任务',
    '- [ ] task_1: 半角冒号任务',
    '- [ ] P0-1 连字符任务',
    '- [ ] 无编号任务',
    '- [x] t02 已完成任务',
  ].join('\n')
  const parsed = parseChecklistMarkdown(md)
  const tasks = parsed.phases.flatMap((p) => p.tasks)
  assert.deepEqual(tasks.map((t) => t.id), ['t01', 'task_0.1', 'task_0.2', 'task_1', 'p0-1', '', 't02'])
  assert.equal(tasks[5].key, 'L7', '第 7 行无 id → L7')
  assert.equal(tasks[5].kind, 'loose')
  assert.equal(tasks[5].text, '无编号任务')
  assert.equal(tasks[1].text, '加粗任务', '去掉 ** 包裹')
  assert.equal(tasks[4].text, '连字符任务')
  assert.equal(parsed.counts.total, 7)
  assert.equal(parsed.counts.done, 1)
})

test('单源：tasks.md 与 checklist.md 同存时只认 tasks.md', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-src-'))
  mkPlan(cwd, 'demo', {
    'tasks.md': '## T\n- [ ] task_0.1 真任务\n',
    'checklist.md': '## C\n- [ ] task_0.1 真任务\n- [ ] task_0.2 只存在于 checklist\n- [ ] task_0.3 只存在于 checklist\n',
  })
  const harness = await boot({ cwd })
  const res = await update(harness, { changes: [{ title: 'task_0.1 真任务', status: 'doing' }] })
  assert.equal(res.completion.plan.hit, true)
  assert.equal(res.completion.plan.source, 'tasks', '同存时 counts 必须来自 tasks.md')
  assert.equal(res.completion.plan.missing, 0, '只按 tasks.md 的 1 项算，checklist 不参与计数')

  // 删掉 tasks.md → fallback 到 checklist，source 变 'checklist'
  const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-src2-'))
  mkPlan(cwd2, 'demo', { 'checklist.md': '## C\n- [ ] t01 只有 checklist\n' })
  const h2 = await boot({ cwd: cwd2 })
  const res2 = await update(h2, { changes: [{ title: 't01 只有 checklist', status: 'doing' }] })
  assert.equal(res2.completion.plan.source, 'checklist')
})

test('buildPlanDrift：id 优先 → 标题全等 → 标题包含；缺/多/完成态分得清', () => {
  const plan = {
    phases: [{
      tasks: [
        { id: 'task_0.1', key: 'task_0.1', text: '读取计划文档', checked: false },
        { id: 'task_0.2', key: 'task_0.2', text: '更新进度板', checked: false },
        { id: '', key: 'L9', text: '没有编号的任务', checked: false },
        { id: 'task_9.9', key: 'task_9.9', text: '文件里已勾的任务', checked: true },
      ],
    }],
  }
  // 全对齐：三条 pending 都有板项（id 命中 / 标题包含），checked 项也有对应板项
  const aligned = buildPlanDrift({
    items: [
      { id: 'a', title: 'task_0.1 读取计划文档', status: 'todo' },
      { id: 'b', title: 'task_0.2 更新进度板', status: 'doing' },
      { id: 'c', title: '没有编号的任务', status: 'todo' },
      { id: 'd', title: 'task_9.9 文件里已勾的任务', status: 'done' },
    ],
  }, plan)
  assert.equal(aligned.aligned, true, JSON.stringify(aligned))
  assert.deepEqual(aligned.missing, [])
  assert.deepEqual(aligned.extra, [])

  // 缺 2 项（板只有 1 条）
  const missing = buildPlanDrift({
    items: [{ id: 'a', title: 'task_0.1 读取计划文档', status: 'doing' }],
  }, plan)
  assert.deepEqual(missing.missing, ['task_0.2', 'L9'])
  assert.equal(missing.aligned, false)

  // 板多 1 项
  const extra = buildPlanDrift({
    items: [
      { id: 'a', title: 'task_0.1 读取计划文档', status: 'todo' },
      { id: 'b', title: 'task_0.2 更新进度板', status: 'todo' },
      { id: 'c', title: '没有编号的任务', status: 'todo' },
      { id: 'd', title: 'task_9.9 文件里已勾的任务', status: 'done' },
      { id: 'e', title: '凭空多出来的任务', status: 'todo' },
    ],
  }, plan)
  assert.deepEqual(extra.extra, ['凭空多出来的任务'])

  // 文件已勾但板没 done → doneMismatch（文件领先于板）
  const mismatch = buildPlanDrift({
    items: [
      { id: 'a', title: 'task_0.1 读取计划文档', status: 'todo' },
      { id: 'b', title: 'task_0.2 更新进度板', status: 'todo' },
      { id: 'c', title: '没有编号的任务', status: 'todo' },
      { id: 'd', title: 'task_9.9 文件里已勾的任务', status: 'todo' },
    ],
  }, plan)
  assert.deepEqual(mismatch.doneMismatch, ['task_9.9'])
})

test('空板 kickoff：命中计划 → 要求按 tasks.md 逐条搬（suggest 默认不建板）', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-kick-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n- [ ] task_0.2 乙\n- [x] task_0.3 丙\n' })
  const harness = await boot({ cwd })
  const text = kickoff(harness)
  assert.match(text, /\.agents\/plans\/demo\/tasks\.md/)
  assert.match(text, /共 2 项/)
  assert.match(text, /标题保留 task 编号/)
  const snap = await snapshotOf(harness)
  assert.equal(snap.items.length, 0, 'suggest 模式不得直接建板')
})

test('plan.boardProject=auto：空板 + 命中 → 按未勾 task 建板，顺序/编号/origin 对', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-auto-'))
  mkPlan(cwd, 'demo', {
    'tasks.md': '## P\n- [ ] task_0.1 甲\n- [ ] task_0.2 乙\n- [ ] task_0.3 丙\n- [x] task_0.4 已勾\n',
  })
  const harness = await boot({ cwd, config: { plan: { boardProject: 'auto' } } })
  const text = kickoff(harness)
  assert.match(text, /预建 3 项/)
  const snap = await snapshotOf(harness)
  assert.equal(snap.items.length, 3)
  assert.deepEqual(snap.items.map((x) => x.title), ['task_0.1 甲', 'task_0.2 乙', 'task_0.3 丙'])
  assert.equal(snap.items[0].status, 'doing', '首项 doing')
  assert.equal(snap.items[0].updatedBy, 'plan')
})

test('plan.autoBind：空板命中后写 planSlug（后续回合走 preferred）；关掉则只打分不绑定', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-bind-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n' })
  const h = await boot({ cwd })
  kickoff(h) // scanPlan 触发自动绑定
  const res = await update(h, { changes: [] })
  assert.equal(res.completion.plan.bound, true, 'autoBind 默认开：命中即绑定')

  const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-nobind-'))
  mkPlan(cwd2, 'demo2', { 'tasks.md': '## P\n- [ ] task_0.1 乙\n' })
  const h2 = await boot({ cwd: cwd2, config: { plan: { autoBind: false } } })
  kickoff(h2)
  const res2 = await update(h2, { changes: [] })
  assert.equal(res2.completion.plan.bound, false, 'autoBind=false 时不得静默绑定')
})

test('plan.boardProject=off：空板仍走通用 2–5 条，不会要求读 tasks.md', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-off-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n' })
  const harness = await boot({ cwd, config: { plan: { boardProject: 'off' } } })
  const text = kickoff(harness)
  assert.match(text, /2–5 个扁平任务/)
  assert.doesNotMatch(text, /tasks\.md/)
})

test('回勾按 id 优先：板项标题改写但保留 task id 仍能勾上', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-echo-'))
  const dir = mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 原始标题\n' })
  const harness = await boot({ cwd, config: { planSync: 'sync' } })
  await update(harness, { changes: [{ title: 'task_0.1 改写后的标题', status: 'done', current: '跑通了' }] })
  const text = fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8')
  assert.match(text, /- \[x\] task_0\.1 原始标题 ✅/)
})

test('非空板漂移：kickoff 报「缺 M 项（id）」并要求先对齐', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-r5-drift-'))
  mkPlan(cwd, 'demo', { 'tasks.md': '## P\n- [ ] task_0.1 甲\n- [ ] task_0.2 乙\n' })
  const harness = await boot({ cwd })
  await update(harness, { changes: [{ title: 'task_0.1 甲', status: 'doing' }] })
  const text = kickoff(harness)
  assert.match(text, /板与 tasks\.md 未对齐：缺 1 项（task_0\.2）/)
  // 60s 冷却内不重复
  assert.doesNotMatch(kickoff(harness), /未对齐/)
})

test('task_32：同号双份只记 duplicated，不算 extra；id 命中带 token 边界（task_5 ≠ task_50）', () => {
  const plan = {
    phases: [{
      tasks: [
        { id: 'task_5', key: 'task_5', text: '第五条', checked: false },
        { id: 'task_50', key: 'task_50', text: '第五十条', checked: false },
      ],
    }],
  }
  // 边界：板项写 task_50，不能把 task_5 判成已配对
  const boundary = buildPlanDrift({
    items: [{ id: 'a', title: 'task_50 第五十条', status: 'todo' }],
  }, plan)
  assert.deepEqual(boundary.missing, ['task_5'], 'task_50 不得吞掉 task_5')
  assert.deepEqual(boundary.extra, [], 'task_50 自己有对应 task，不该算多')

  // 同号双份：一条带冒号（手建）、一条不带（观察器补建）——只算重复，不算多
  const dupPlan = {
    phases: [{ tasks: [{ id: 'task_26', key: 'task_26', text: '复现用例', checked: false }] }],
  }
  const dup = buildPlanDrift({
    items: [
      { id: 'a', title: 'task_26: 复现用例', status: 'done' },
      { id: 'b', title: 'task_26 复现用例', status: 'todo' },
    ],
  }, dupPlan)
  assert.deepEqual(dup.missing, [], '有板项就不该报缺')
  assert.deepEqual(dup.extra, [], '第二条是同号重复，不是多出来的任务')
  assert.equal(dup.duplicated.length, 1, JSON.stringify(dup))
  assert.equal(dup.aligned, true, '同号重复不该把 aligned 打红')
})
