/**
 * 0.18.0 R5（Phase 7）指令意图与删除护栏：纠错指令 0 删除，显式删除且点名才放行。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyOpsInstruction, guardRemovals } from '../intent.js'

const items = [
  { id: 'p_aaa111', key: 'tag:b9', title: 'B9 全量可见' },
  { id: 'p_bbb222', key: 'tag:c2', title: 'C2 收口' },
]

test('classifyOpsInstruction：中英双语删除/纠错词表 + 点名对象', () => {
  assert.equal(classifyOpsInstruction('这条已完成，同步一下').removeVerb, false)
  assert.equal(classifyOpsInstruction('这条已完成，同步一下').progressVerb, true)
  assert.equal(classifyOpsInstruction('删除 B9 全量可见').removeVerb, true)
  assert.equal(classifyOpsInstruction('please remove the duplicate').removeVerb, true)
  assert.equal(classifyOpsInstruction('mark it done').progressVerb, true)
  const hit = classifyOpsInstruction('删除 p_aaa111 与「C2 收口」')
  assert.deepEqual(hit.targets, ['p_aaa111', 'C2 收口'])
})

test('纠错指令：整批 remove 丢弃并给重问文案，edit 不受影响', () => {
  const changes = [
    { id: 'p_aaa111', remove: true },
    { id: 'p_bbb222', status: 'done', percent: 100 },
  ]
  const out = guardRemovals({ op: 'mutate', instruction: 'B9 已完成，标记完成', changes, items })
  assert.equal(out.changes.length, 1)
  assert.equal(out.changes[0].id, 'p_bbb222')
  assert.equal(out.dropped.length, 1)
  assert.equal(out.dropped[0].reason, 'no-remove-verb')
  assert.match(out.reask, /不是删除/)
})

test('有删除动词但没点名：仍然丢弃', () => {
  const out = guardRemovals({ op: 'mutate', instruction: '清理一下重复项', changes: [{ id: 'p_aaa111', remove: true }], items })
  assert.deepEqual(out.changes, [])
  assert.equal(out.dropped[0].reason, 'target-not-named')
  assert.match(out.reask, /点名/)
})

test('显式删除且点名：放行被点名的那条，其余丢弃', () => {
  const changes = [
    { id: 'p_aaa111', remove: true },
    { id: 'p_bbb222', remove: true },
  ]
  const out = guardRemovals({ op: 'mutate', instruction: '删除 p_aaa111 这条', changes, items })
  assert.equal(out.changes.length, 1)
  assert.equal(out.changes[0].id, 'p_aaa111')
  assert.equal(out.dropped.length, 1)
  assert.equal(out.dropped[0].id, 'p_bbb222')
})

test('非 mutate/refine 面与无 remove 的批次原样返回（零副作用）', () => {
  const changes = [{ id: 'p_aaa111', remove: true }]
  assert.deepEqual(guardRemovals({ op: 'ask', instruction: '删除 p_aaa111', changes, items }), { changes, dropped: [], reask: '' })
  assert.deepEqual(guardRemovals({ op: 'tidy', instruction: '删除 p_aaa111', changes, items }), { changes, dropped: [], reask: '' })
  const edits = [{ id: 'p_aaa111', percent: 50 }]
  assert.deepEqual(guardRemovals({ op: 'mutate', instruction: '标记进度', changes: edits, items }), { changes: edits, dropped: [], reask: '' })
})

// 0.18.2 R1：集合语义。「清理已完成」清的是**一类**对象，不该要求用户背 id；
// 但只放行 status==='done'——进行中/未开始一律丢弃。回退即红。
test('0.18.2 集合语义：清理已完成 / 清空 done / 归档旧完成 → bulkDone 且只放行 done 项', () => {
  const board = [
    { id: 'p_d1', title: '写测试', status: 'done' },
    { id: 'p_d2', title: '修文档', status: 'done' },
    { id: 'p_x1', title: '进行中', status: 'doing' },
    { id: 'p_x2', title: '待办', status: 'todo' },
  ]
  const removes = board.map((item) => ({ id: item.id, remove: true }))
  for (const instruction of ['清理旧完成todo槽 todo槽50顶满了', '清理已完成', '删除所有已完成项', '清空 done', '归档旧完成']) {
    assert.equal(classifyOpsInstruction(instruction).bulkDone, true, instruction)
    const out = guardRemovals({ op: 'mutate', instruction, changes: removes, items: board })
    assert.deepEqual(out.changes.map((change) => change.id), ['p_d1', 'p_d2'], instruction + '：只清 done')
    assert.deepEqual(out.dropped.map((row) => row.reason), ['target-not-done', 'target-not-done'], instruction)
    assert.match(out.reask, /只清已完成项/)
  }
})

test('0.18.2 集合语义不误伤纠错：无集合措辞的指令仍按点名删除判定', () => {
  const board = [{ id: 'p_d1', title: '写测试', status: 'done' }]
  assert.equal(classifyOpsInstruction('把写测试标记完成').bulkDone, false)
  const out = guardRemovals({ op: 'mutate', instruction: '把写测试标记完成', changes: [{ id: 'p_d1', remove: true }], items: board })
  assert.deepEqual(out.changes, [])
  assert.equal(out.dropped[0].reason, 'no-remove-verb')
  // 点名删除自己的 done 项仍然放行（旧路径不回归）
  const named = guardRemovals({ op: 'mutate', instruction: '删除 p_d1', changes: [{ id: 'p_d1', remove: true }], items: board })
  assert.deepEqual(named.changes.map((change) => change.id), ['p_d1'])
})

test('0.18.2 集合语义：没给 id、只给标题的 remove 也能按 done 放行/按非 done 丢弃', () => {
  const board = [
    { id: 'p_d1', title: '写测试', status: 'done' },
    { id: 'p_x1', title: '进行中', status: 'doing' },
  ]
  const out = guardRemovals({
    op: 'mutate',
    instruction: '清理已完成',
    changes: [{ title: '写测试', remove: true }, { title: '进行中', remove: true }],
    items: board,
  })
  assert.deepEqual(out.changes.map((change) => change.title), ['写测试'])
  assert.deepEqual(out.dropped.map((row) => row.reason), ['target-not-done'])
})
