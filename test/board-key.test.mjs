/**
 * 0.18.0 R1 身份接线：旧板补 key、新增写 key、改名不改 key、多义/未命中报结构化错误。
 * 取证素材：test/fixtures/board-f4a3.json（88 项，B9 在 order 55）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, callRoute } = await import('./harness.mjs')

const fixtures = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).record

async function booted({ seed } = {}) {
  const harness = createHarness(seed ? { seed } : {})
  await harness.run()
  await callRoute(harness, '/progress-union/active', { method: 'POST', url: '/progress-union/active', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, active: true, source: 'command' }) })
  return harness
}

function execUpdate(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

test('旧板（无 key）首次读取：全部项补出唯一 key，重复标题加 -2 后缀', async () => {
  const seed = {
    [SESSION]: {
      ...fixtures('board-f4a3.json'),
      sessionId: SESSION,
      userChanges: [],
      items: [
        { id: 'p_1', title: 'B9 全量校验 Actions 结论', status: 'done', percent: 100, order: 0, updatedAt: 1 },
        { id: 'p_2', title: 'B9   全量校验 Actions 结论', status: 'todo', percent: 0, order: 1, updatedAt: 1 },
      ],
    },
  }
  const harness = await booted({ seed })
  const snap = await snapshot(harness)
  const keys = snap.items.map((item) => item.key)
  assert.deepEqual(keys, ['tag:b9', 'tag:b9-2'])
  assert.equal(new Set(keys).size, snap.items.length)
})

test('f4a3 fixture（88 项）加载后 key 唯一且覆盖全部项', async () => {
  const harness = await booted({ seed: { [SESSION]: { ...fixtures('board-f4a3.json'), sessionId: SESSION, userChanges: [] } } })
  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 88)
  const keys = snap.items.map((item) => item.key)
  assert.ok(keys.every((key) => typeof key === 'string' && key.length > 0))
  assert.equal(new Set(keys).size, 88)
  const b9 = snap.items.find((item) => item.order === 55)
  assert.equal(b9.key, 'tag:b9')
})

test('新增写入 key；改名两次不重算 key', async () => {
  const harness = await booted()
  const first = await execUpdate(harness, { changes: [{ title: 'C2-1 镜像预算改状态优先', status: 'todo' }] })
  const id = first.changed[0].id
  const key = first.changed[0].key || (await snapshot(harness)).items[0].key
  assert.equal(key, 'tag:c2-1')
  await execUpdate(harness, { changes: [{ id, title: 'C2-1 镜像预算（改标题一次）' }] })
  await execUpdate(harness, { changes: [{ id, title: 'C2-1 镜像预算（改标题两次）' }] })
  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.items[0].key, 'tag:c2-1')
})

test('归一标题多义：报 AMBIGUOUS_TITLE 并列出候选（≤5）', async () => {
  const seed = {
    [SESSION]: {
      sessionId: SESSION,
      revision: 1,
      userChanges: [],
      items: [
        { id: 'p_1', title: 'C2-1 甲', status: 'todo', percent: 0, order: 0, updatedAt: 1 },
        { id: 'p_2', title: ' C2-1   甲 ', status: 'todo', percent: 0, order: 1, updatedAt: 1 },
      ],
    },
  }
  const harness = await booted({ seed })
  // 0.18.0 R2：失败是返回值（ok:false + error.code/details），不再抛给宿主。
  const ambiguous = await execUpdate(harness, { changes: [{ title: 'C2-1 甲', percent: 50 }] })
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.error.code, 'AMBIGUOUS_TITLE')
  assert.ok(Array.isArray(ambiguous.error.details.candidates))
  assert.equal(ambiguous.error.details.candidates.length, 2)
  assert.ok(ambiguous.error.details.candidates.every((c) => c.id && typeof c.title === 'string'))
  assert.equal(typeof ambiguous.revision, 'number', '失败时也要回板 revision')
})

test('删除未命中：ID_NOT_FOUND 带近似候选（id + title）', async () => {
  const harness = await booted()
  await execUpdate(harness, { changes: [{ title: 'B9 全量校验 Actions 结论 + npm/Release 三方到位' }] })
  const miss = await execUpdate(harness, { changes: [{ title: 'B9 全量校验 Actions 结论', remove: true }] })
  assert.equal(miss.ok, false)
  assert.equal(miss.error.code, 'ID_NOT_FOUND')
  assert.equal(miss.error.details.candidates.length, 1)
  assert.match(miss.error.message, /近似候选/)
})

test('269 字标题连写两次：项数不变、第二次只改字段', async () => {
  const harness = await booted()
  const title = 'B12 ' + '很长的任务标题'.repeat(37) + '很'.repeat(6)
  assert.equal(title.length, 269)
  const first = await execUpdate(harness, { changes: [{ title }] })
  const id = first.changed[0].id
  const second = await execUpdate(harness, { changes: [{ title, note: '第二次只补充说明' }] })
  const snap = await snapshot(harness)
  assert.equal(snap.items.length, 1)
  assert.equal(second.changed.length, 1)
  assert.equal(second.changed[0].change, 'edit')
  assert.equal(snap.items[0].id, id)
  assert.equal(snap.items[0].key, 'tag:b12')
})

test('progress_update schema 接受 key/kind/expectedRevision（native 面）', async () => {
  const harness = await booted()
  const schema = harness.toolMap.get('progress_update').definition.parameters
  const change = schema.properties.changes.items
  assert.ok(change.properties.key, 'schema 缺 key')
  assert.ok(change.properties.kind, 'schema 缺 kind')
  assert.equal(change.properties.kind.enum.includes('remove'), true)
  assert.equal(schema.properties.expectedRevision.type, 'integer')
})
