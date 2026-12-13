/**
 * 0.18.0 R4（Phase 6）落伍判定：doing 停摆 / todo 有 done 孪生——纯函数，边界逐条钉住。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { staleItems } from '../stale.js'

const MIN = 60000
const NOW = 1_700_000_000_000
const mk = (id, extra = {}) => ({
  id,
  key: '',
  title: '任务 ' + id,
  status: 'todo',
  percent: 0,
  percentChangedAt: NOW - 5 * MIN,
  updatedAt: NOW - 5 * MIN,
  order: 0,
  ...extra,
})

test('doing 停摆：超过 doingMs 才算，边界内不报', () => {
  const items = [
    mk('a', { status: 'doing', percentChangedAt: NOW - 21 * MIN }),
    mk('b', { status: 'doing', percentChangedAt: NOW - 19 * MIN }),
  ]
  const out = staleItems({ items }, NOW)
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], { id: 'a', key: '', title: '任务 a', status: 'doing', ageMin: 21, evidence: 'no-progress' })
})

test('只改 current/note 不解除停摆：percentChangedAt 才是进度锚', () => {
  const items = [mk('a', { status: 'doing', percentChangedAt: NOW - 47 * MIN, updatedAt: NOW - 1 * MIN })]
  const out = staleItems({ items }, NOW)
  assert.equal(out.length, 1)
  assert.equal(out[0].ageMin, 47, 'updatedAt 刚被文案更新过，但进度 47 分钟没动 → 仍是落伍')
})

test('legacy 项没有 percentChangedAt：回退 updatedAt', () => {
  const items = [{ ...mk('a', { status: 'doing' }), percentChangedAt: undefined, updatedAt: NOW - 30 * MIN }]
  assert.equal(staleItems({ items }, NOW)[0].ageMin, 30)
})

test('todo 有 done 孪生（同 key）：done 已落定超 twinMs 才报，证据带 done id', () => {
  const items = [
    mk('done1', { status: 'done', key: 'tag:b9', percentChangedAt: NOW - 30 * MIN }),
    mk('todo1', { status: 'todo', key: 'tag:b9' }),
  ]
  const out = staleItems({ items }, NOW)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, 'todo1')
  assert.equal(out[0].evidence, 'done-twin:done1')
  assert.equal(out[0].ageMin, 30)
  // done 刚完成（窗口内）不报：可能只是镜像在途。
  const fresh = staleItems({ items: [mk('done1', { status: 'done', key: 'k', percentChangedAt: NOW - 2 * MIN }), mk('todo1', { key: 'k' })] }, NOW)
  assert.deepEqual(fresh, [])
})

test('不同 key / 空 key 不算孪生；done 项本身永不落伍', () => {
  const items = [
    mk('d', { status: 'done', key: 'a', percentChangedAt: NOW - 90 * MIN }),
    mk('t1', { status: 'todo', key: 'b' }),
    mk('t2', { status: 'blocked', key: '' }),
  ]
  assert.deepEqual(staleItems({ items }, NOW), [])
})

test('排序：最久没动的在前；空板与坏输入返回空数组', () => {
  const items = [
    mk('a', { status: 'doing', percentChangedAt: NOW - 25 * MIN }),
    mk('b', { status: 'doing', percentChangedAt: NOW - 40 * MIN }),
  ]
  assert.deepEqual(staleItems({ items }, NOW).map((e) => e.id), ['b', 'a'])
  assert.deepEqual(staleItems({ items: [] }, NOW), [])
  assert.deepEqual(staleItems(null, NOW), [])
  // doingMs/twinMs 可覆盖（测试与未来的设置项用同一入口）。
  assert.deepEqual(staleItems({ items }, NOW, { doingMs: 60 * MIN }), [])
})
