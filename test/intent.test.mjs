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
