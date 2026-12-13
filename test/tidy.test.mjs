/**
 * 0.18.0 R3（Phase 5）：有限自动整理——确定性规则 + 每条带证据 + 护栏逐条红。
 * 整理必须「宁可不做也不做错」：近似标题不合并、用户手改项不动、remove 只允许真重复。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { planTidy, validateTidy, MAX_TIDY_OPS } from '../tidy.js'

const mk = (id, title, extra = {}) => ({ id, title, status: 'todo', percent: 0, order: Number(id.replace(/\D/g, '')) || 0, ...extra })

test('planTidy：同 key 合并，保留 order 最小的一条，证据写清与谁重复', () => {
  const items = [
    mk('a1', 'B9 全量可见', { key: 'tag:b9' }),
    mk('a2', 'B9 全量可见', { key: 'tag:b9' }),
  ]
  const { ops, stats, skipped } = planTidy(items)
  assert.deepEqual(skipped, [])
  assert.equal(ops.length, 1)
  assert.equal(ops[0].kind, 'remove')
  assert.equal(ops[0].id, 'a2')
  assert.equal(ops[0].keep, 'a1')
  assert.match(ops[0].evidence, /key=tag:b9/)
  assert.equal(stats.keyMerges, 1)
  const check = validateTidy(ops, items)
  assert.equal(check.ok, true, check.errors.join('；'))
})

test('planTidy：同 key 但措辞不同不擅自删——记 key-conflict 交人工裁决', () => {
  const items = [
    mk('a1', 'B9 全量可见', { key: 'tag:b9' }),
    mk('a2', 'B9 全量可见（重记一遍）', { key: 'tag:b9' }),
  ]
  const { ops, skipped } = planTidy(items)
  assert.equal(ops.length, 0, '证据不足的 remove 不许自动落地')
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'key-conflict')
  assert.match(skipped[0].evidence, /key=tag:b9/)
})

test('planTidy：归一标题 100% 相同才合并；近似标题不合并', () => {
  const same = [mk('a1', '接数据面'), mk('a2', '  接数据面  ')]
  const merges = planTidy(same)
  assert.equal(merges.ops.length, 1, '空白差异折叠后一字不差，算重复')
  assert.equal(merges.ops[0].reason, 'same-title')

  const near = [mk('a1', '接数据面'), mk('a2', '接数据面板')]
  assert.equal(planTidy(near).ops.length, 0, '近似标题不合并（不做语义猜测）')
})

test('planTidy：done 孪生 close 掉同 key 的 todo 项', () => {
  const items = [
    mk('a1', '建镜像', { status: 'done', percent: 100, key: 't:abc' }),
    mk('a2', '把镜像建起来', { key: 't:abc' }),
  ]
  const { ops, stats } = planTidy(items)
  assert.equal(ops.length, 1)
  assert.deepEqual([ops[0].kind, ops[0].id, ops[0].status, ops[0].percent], ['edit', 'a2', 'done', 100])
  assert.equal(ops[0].reason, 'done-twin')
  assert.match(ops[0].evidence, /key=t:abc/)
  assert.equal(stats.twins, 1)
  assert.equal(validateTidy(ops, items).ok, true)
})

test('planTidy：plan 缺项才补，已在板上（同 key 或同标题）不补；已完成任务不补', () => {
  const items = [mk('a1', 'task_30 相关命中注入')]
  const planTasks = [
    { id: 'task_30', text: 'task_30 相关命中注入', line: 30 },
    { id: 'task_31', text: 'task_31 省略项列出 id', line: 31 },
    { id: 'task_32', text: 'task_32 已勾完的项', line: 32, checked: true },
  ]
  const { ops, stats } = planTidy(items, { planTasks })
  assert.equal(ops.length, 1)
  assert.equal(ops[0].kind, 'add')
  assert.equal(ops[0].title, 'task_31 省略项列出 id')
  assert.match(ops[0].evidence, /tasks\.md:31/)
  assert.equal(stats.planAdds, 1)
  assert.equal(validateTidy(ops, items).ok, true)
})

test('planTidy：用户手改项一律跳过（并记 skipped 说明原因）', () => {
  const items = [
    mk('a1', 'B9 全量可见', { key: 'tag:b9' }),
    mk('a2', 'B9 全量可见', { key: 'tag:b9', updatedBy: 'user' }),
  ]
  const { ops, skipped } = planTidy(items)
  assert.equal(ops.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].id, 'a2')
  assert.equal(skipped[0].reason, 'user-edited')
})

test('planTidy：超过单批上限就停（不偷偷剪掉后半批的语义）', () => {
  const items = Array.from({ length: 30 }, (_, i) => mk('a' + (i + 1), 'dup', { key: 'tag:x' }))
  const { ops } = planTidy(items)
  assert.equal(ops.length, MAX_TIDY_OPS)
  assert.equal(validateTidy(ops, items).ok, true)
})

test('validateTidy：护栏逐条红（超限/无证据/remove 非同 key/改用户项/close 非 done/add 缺标题）', () => {
  const items = [
    mk('a1', '甲', { key: 'tag:a' }),
    mk('a2', '乙', { key: 'tag:b' }),
    mk('a3', '丙', { key: 'tag:a', updatedBy: 'user' }),
  ]
  assert.match(validateTidy(Array.from({ length: 13 }, () => ({ kind: 'add', title: 'x' })), items).errors.join(' '), /超过单批上限/)
  assert.match(validateTidy([{ kind: 'edit', id: 'a1', status: 'done' }], items).errors.join(' '), /缺少证据/)
  assert.match(validateTidy([{ kind: 'remove', id: 'a2', keep: 'a1', evidence: 'x' }], items).errors.join(' '), /key 相同/)
  assert.match(validateTidy([{ kind: 'remove', id: 'a1', keep: 'a2', evidence: 'x' }], items).errors.join(' '), /key 相同/)
  assert.match(validateTidy([{ kind: 'remove', id: 'a3', keep: 'a1', evidence: 'x' }], items).errors.join(' '), /用户手改项/)
  assert.match(validateTidy([{ kind: 'edit', id: 'a1', status: 'doing', evidence: 'x' }], items).errors.join(' '), /close 成 done/)
  assert.match(validateTidy([{ kind: 'add' }], items).errors.join(' '), /缺少 title/)
  const ghost = validateTidy([{ kind: 'edit', id: 'ghost', status: 'done', evidence: 'x' }], items)
  assert.equal(ghost.ok, false)
})
