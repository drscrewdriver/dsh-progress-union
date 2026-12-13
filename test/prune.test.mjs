/**
 * 0.18.2 R1：「清理已完成」选片/护栏纯函数验收（零 LLM、零 IO）。
 * 事故现场：板 27 项全 done、镜像 50 槽占满，用户说「清理旧完成」被两条护栏一起挡住
 * （要逐项点名 + ops 单次 8 条）。这里锁死集合语义的边界。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { MAX_PRUNE_OPS, planPrune, validatePrune } = await import('../prune.js')

const DAY = 86400000
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)

function item(id, status, extra = {}) {
  return { id, title: extra.title || id, status, order: extra.order ?? 0, updatedAt: extra.updatedAt ?? 0, closedAt: extra.closedAt ?? 0, key: extra.key || '', ...extra }
}

test('planPrune：只选 done，doing/todo/blocked 一个不动', () => {
  const items = [
    item('p_1', 'done', { order: 1 }),
    item('p_2', 'doing', { order: 2 }),
    item('p_3', 'todo', { order: 3 }),
    item('p_4', 'blocked', { order: 4 }),
    item('p_5', 'done', { order: 5 }),
  ]
  const plan = planPrune(items, { now: NOW })
  assert.deepEqual(plan.ops.map((op) => op.id), ['p_1', 'p_5'])
  assert.ok(plan.ops.every((op) => op.kind === 'remove' && op.reason === 'done'))
  assert.equal(plan.stats.done, 2)
  assert.equal(plan.stats.removed, 2)
  assert.equal(plan.skipped.length, 0)
})

test('planPrune：order 升序选片（可复现，不随 updatedAt 抖振）', () => {
  const items = [
    item('p_b', 'done', { order: 9, updatedAt: 100 }),
    item('p_a', 'done', { order: 2, updatedAt: 900 }),
    item('p_c', 'done', { order: 5, updatedAt: 1 }),
  ]
  assert.deepEqual(planPrune(items, { now: NOW }).ops.map((op) => op.id), ['p_a', 'p_c', 'p_b'])
})

test('planPrune：keep 保留最近 N 条（order 最大者），其余照清', () => {
  const items = Array.from({ length: 5 }, (_, i) => item('p_' + i, 'done', { order: i }))
  const plan = planPrune(items, { keep: 2, now: NOW })
  assert.deepEqual(plan.ops.map((op) => op.id), ['p_0', 'p_1', 'p_2'])
  assert.equal(plan.stats.kept, 2)
})

test('planPrune：olderThanDays 只清到期项，未到期记 recent 跳过（不静默丢）', () => {
  const items = [
    item('p_old', 'done', { order: 1, closedAt: NOW - 10 * DAY }),
    item('p_new', 'done', { order: 2, closedAt: NOW - 1 * DAY }),
    item('p_never', 'done', { order: 3 }),
  ]
  const plan = planPrune(items, { olderThanDays: 7, now: NOW })
  assert.deepEqual(plan.ops.map((op) => op.id), ['p_old'])
  assert.equal(plan.stats.recent, 1)
  assert.deepEqual(plan.skipped.map((row) => row.id), ['p_new', 'p_never'])
  // 没有完成时间的老项不按「到期」处理：宁可少清，不误清。
  assert.equal(plan.stats.unknownAge, 1)
  assert.ok(plan.ops.every((op) => op.id !== 'p_never'))
})

test('planPrune：计划里未完成的 task 绑定的 done 项跳过并报 plan-open', () => {
  const items = [
    item('p_1', 'done', { order: 1, key: 'task_7', title: '补镜像让位用例' }),
    item('p_2', 'done', { order: 2, key: 'task_8', title: '写文档' }),
  ]
  const planTasks = [
    { key: 'task_7', text: '补镜像让位用例', checked: false },
    { key: 'task_8', text: '写文档', checked: true },
  ]
  const plan = planPrune(items, { planTasks, now: NOW })
  assert.deepEqual(plan.ops.map((op) => op.id), ['p_2'], '计划已勾的才是真完成')
  assert.deepEqual(plan.skipped.map((row) => row.reason), ['plan-open'])
  assert.equal(plan.stats.planOpen, 1)
})

test('planPrune：空板 / 全 done 之外返回空 ops，不抛错', () => {
  assert.deepEqual(planPrune([], { now: NOW }).ops, [])
  assert.deepEqual(planPrune(null, { now: NOW }).ops, [])
  const onlyDoing = [item('p_1', 'doing')]
  const plan = planPrune(onlyDoing, { now: NOW })
  assert.equal(plan.ops.length, 0)
  assert.equal(plan.stats.done, 0)
})

test('validatePrune：只许 remove、id 必须在板、只许 done、不许重复', () => {
  const items = [
    item('p_1', 'done'),
    item('p_2', 'doing'),
  ]
  assert.equal(validatePrune([{ kind: 'remove', id: 'p_1' }], items).ok, true)
  const bad = validatePrune([
    { kind: 'edit', id: 'p_1' },
    { kind: 'remove', id: 'p_2' },
    { kind: 'remove', id: 'p_404' },
  ], items)
  assert.equal(bad.ok, false)
  assert.equal(bad.errors.length, 3)
  assert.match(bad.errors.join('\n'), /只清已完成项/)
  assert.match(bad.errors.join('\n'), /不在板上/)
  const dup = validatePrune([{ kind: 'remove', id: 'p_1' }, { kind: 'remove', id: 'p_1' }], items)
  assert.equal(dup.ok, false)
  assert.match(dup.errors.join('\n'), /重复/)
})

test('validatePrune：超过内部上限（默认 500）整批拒绝，且默认值不被悄悄放宽', () => {
  assert.equal(MAX_PRUNE_OPS, 500)
  const items = Array.from({ length: MAX_PRUNE_OPS + 1 }, (_, i) => item('p_' + i, 'done', { order: i }))
  const ops = items.map((row) => ({ kind: 'remove', id: row.id }))
  const check = validatePrune(ops, items)
  assert.equal(check.ok, false)
  assert.match(check.errors[0], new RegExp(`一次最多清理 ${MAX_PRUNE_OPS} 项`))
  assert.equal(validatePrune(ops.slice(0, MAX_PRUNE_OPS), items).ok, true)
})
