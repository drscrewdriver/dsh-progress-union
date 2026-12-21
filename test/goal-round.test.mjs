/**
 * 真源：src/host/goal-round.ts —— goal 轮的提示面渲染（焦点快照 + 轮次 content）。
 * 纯渲染：同输入同输出；这里钉住「哪些项进焦点、陈旧怎么标、收口指令在不在」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { createGoalRoundText, GOAL_TAG, GOAL_SNAPSHOT_REANCHOR_ROUNDS } = await import('../host/goal-round.js')

function renderer(state, extra = {}) {
  const states = new Map([[state.sessionId, state]])
  const obs = extra.obs || { goalRoundStart: { at: 500 } }
  return createGoalRoundText({
    states,
    cfg: { segmentSteps: extra.segmentSteps === undefined ? 20 : extra.segmentSteps },
    obsOf: () => obs,
    roundDraftOf: () => extra.draft || '',
  })
}

function stateOf(items) {
  return { sessionId: 's1', items }
}

test('焦点快照：doing/blocked 全列、todo 最多 5 个、其余折叠成一行', () => {
  const items = []
  items.push({ id: 'i1', title: '甲', status: 'doing', order: 1, percent: 40, current: '写代码', next: '测试', touchedRound: 1 })
  items.push({ id: 'i2', title: '乙', status: 'blocked', order: 2, percent: 10, note: '等审批', touchedRound: 1 })
  for (let i = 0; i < 8; i += 1) items.push({ id: 't' + i, title: '待办' + i, status: 'todo', order: 10 + i, percent: 0, touchedRound: 2 })
  const r = renderer(stateOf(items))
  const lines = r.renderGoalFocusSnapshot(stateOf(items), 2)
  assert.ok(lines[0].includes('[~] i1 甲（40%）'), 'doing 带 [~]：' + lines[0])
  assert.ok(lines[0].includes('当前：写代码') && lines[0].includes('下一步：测试'))
  assert.ok(lines[1].includes('[!] i2 乙（10%）') && lines[1].includes('阻塞：等审批'), 'blocked 带阻塞原因')
  const todoLines = lines.filter((line) => line.includes('[ ] t'))
  assert.equal(todoLines.length, 5, 'todo 明细最多 5 条，实际 ' + todoLines.length)
  const fold = lines.find((line) => line.startsWith('…另有 3 项不在本轮焦点'))
  assert.ok(fold, '其余折叠成一行')
  assert.equal(fold.includes('最早'), false, '折叠行不得带逐轮增长的年龄数字：' + fold)
  assert.doesNotMatch(fold, /最早 \d+ 轮未动/)
})

test('焦点快照：连续 3 轮未动打陈旧标，元任务单独标注，空板显式给 (空板)', () => {
  const stale = stateOf([{ id: 'i1', title: '甲', status: 'doing', order: 1, percent: 0, touchedRound: 1 }])
  const lines = renderer(stale).renderGoalFocusSnapshot(stale, 4)
  assert.ok(lines[0].includes('[陈旧]'), '4-1=3 → 陈旧：' + lines[0])
  assert.doesNotMatch(lines[0], /陈旧 \d+ 轮/, '不能把逐轮递增的年龄数字写进快照')
  assert.deepEqual(renderer(stale).renderGoalFocusSnapshot(stale, 9), lines, '同一板面在不同轮次的快照文本必须逐字相同')
  const meta = stateOf([{ id: 'i1', title: '审计进度板漂移', status: 'doing', order: 1, percent: 0, touchedRound: 4 }])
  const metaLines = renderer(meta).renderGoalFocusSnapshot(meta, 4)
  assert.ok(metaLines[0].includes('[元任务：仅标注，本轮不处理]'))
  assert.deepEqual(renderer(stateOf([])).renderGoalFocusSnapshot(stateOf([]), 1), ['(空板)'])
})

test('轮次 content：标签成对、目标/轮次/快照/收口指令齐全，段预算随配置', () => {
  const st = stateOf([
    { id: 'i1', title: '甲', status: 'doing', order: 1, percent: 50, current: '写', touchedRound: 1 },
    { id: 'i2', title: '乙', status: 'todo', order: 2, percent: 0, touchedRound: 1 },
    { id: 'i3', title: '丙', status: 'todo', order: 3, percent: 0, touchedRound: 1 },
  ])
  const r = renderer(st, { draft: '建议先跑测试' })
  const [block] = r.renderGoalRoundContent('s1', 2, { objective: '把插件收口', maxRounds: 8 })
  assert.equal(block.type, 'text')
  const text = block.text
  assert.equal(text.split(GOAL_TAG).length - 1, 2, '<progress_goal_round> 必须成对出现')
  assert.ok(text.includes('Objective: "把插件收口"'), 'objective 以 JSON 字符串形式进 content')
  assert.ok(text.includes('Round: 2/8'))
  assert.ok(text.includes('<progress-board-snapshot>') && text.includes('</progress-board-snapshot>'))
  assert.ok(text.includes('助手建议：建议先跑测试'))
  assert.ok(text.includes('【段预算】本回合步数达到 20 步'), 'segmentSteps 透传')
  assert.ok(text.includes('【开轮先清段】'))
  assert.ok(text.includes('progress_goal_report'), '收口出口必须在')
  const noBudget = renderer(st, { segmentSteps: 0 }).renderGoalRoundContent('s1', 1, { objective: 'x', maxRounds: 3 })
  assert.ok(!noBudget[0].text.includes('【段预算】'), 'segmentSteps=0 不写段预算')
})

test('轮次 content：snapshotReuse 只把清单换成一行指针，规则与预算不丢；不传参仍是完整快照', () => {
  const st = stateOf([
    { id: 'i1', title: '甲', status: 'doing', order: 1, percent: 50, current: '写', touchedRound: 1 },
    { id: 'i2', title: '乙', status: 'todo', order: 2, percent: 0, touchedRound: 1 },
  ])
  assert.equal(GOAL_SNAPSHOT_REANCHOR_ROUNDS, 5)
  const r = renderer(st)
  const [compact] = r.renderGoalRoundContent('s1', 3, { objective: '把插件收口', maxRounds: 8 }, { fullRound: 2 })
  const text = compact.text
  assert.ok(text.includes('同第 2 轮（板面无变化，仍以该轮 <progress-board-snapshot> 为准）'), '必须用一行指针指向最近一次完整快照')
  assert.ok(!text.includes('- [~] i1 甲'), '复用后不得重发清单明细')
  assert.ok(!text.includes('- [ ] i2 乙'))
  for (const must of ['Objective: "把插件收口"', 'Round: 3/8', '【开轮先清段】', '【段预算】', 'progress_goal_report']) {
    assert.ok(text.includes(must), '复用时仍须保留：' + must)
  }
  const [full] = r.renderGoalRoundContent('s1', 3, { objective: '把插件收口', maxRounds: 8 })
  assert.ok(full.text.includes('- [~] i1 甲') && full.text.includes('- [ ] i2 乙'), '不传第四参必须仍是完整清单')
})

test('轮次 content：连续 3 轮未动的项在「开轮先清段」里点名并给 remove 形态', () => {
  const st = stateOf([{ id: 'i1', title: '甲', status: 'todo', order: 1, percent: 0, touchedRound: 1 }])
  const [block] = renderer(st).renderGoalRoundContent('s1', 5, { objective: 'o', maxRounds: 9 })
  assert.ok(block.text.includes('连续 ≥3 轮未动'), '陈旧项要单列')
  assert.ok(block.text.includes('i1（甲）'), '陈旧项必须点名 id + 标题')
  assert.ok(block.text.includes("remove:true"), '给可执行的 progress_update 形态')
})
