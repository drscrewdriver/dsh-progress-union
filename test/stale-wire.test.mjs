/**
 * 0.18.0 R4（Phase 6）落伍接线：percentChangedAt 推进、progress_update 回声、observer 段落。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')

const MIN = 60000

let seq = 0
function mkItem(title, extra = {}) {
  seq += 1
  return {
    id: 'p_' + seq,
    key: '',
    title,
    status: 'todo',
    percent: 0,
    current: '',
    next: '',
    approach: '',
    note: '',
    group: '',
    order: seq,
    updatedAt: seq,
    updatedBy: 'agent',
    percentChangedAt: seq,
    closedAt: 0,
    unit: '',
    targetTurns: 2,
    startedTurn: 0,
    touchedRound: 0,
    ...extra,
  }
}

function seeded(items, extra = {}) {
  return {
    [SESSION]: {
      version: 1,
      sessionId: SESSION,
      revision: 7,
      userRevision: 0,
      agentSeenRevision: 0,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      items,
      userChanges: [],
      todoMirror: null,
      planSlug: '',
      archiveSeq: 0,
      archiveError: '',
      restoredFrom: null,
      ...extra,
    },
  }
}

async function booted(seed, config = {}) {
  const harness = createHarness({ seed, config: fullDetail(config) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

const execUpdate = (harness, args) => harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}

test('percent/status 实质变化才推进 percentChangedAt；只改文案不推进', async () => {
  const old = Date.now() - 90 * MIN
  const harness = await booted(seeded([mkItem('停摆项', { key: 't:x', percentChangedAt: old, updatedAt: old })]))
  const item = (await snapshot(harness)).items[0]
  assert.equal(item.percentChangedAt, old, '读旧储存不得把 percentChangedAt 洗成 now')
  // 只改 current：进度锚不动。
  await execUpdate(harness, { changes: [{ id: item.id, current: '只改一句文案' }] })
  assert.equal((await snapshot(harness)).items[0].percentChangedAt, old)
  // 改 percent：进度锚推进。
  await execUpdate(harness, { changes: [{ id: item.id, percent: 40 }] })
  const bumped = (await snapshot(harness)).items[0]
  assert.ok(bumped.percentChangedAt > old, 'percent 变了，进度锚必须推进')
  assert.equal(bumped.percentChangedAt, bumped.updatedAt)
})

test('新增项自带 percentChangedAt；legacy 项回退 updatedAt', async () => {
  const legacy = Date.now() - 33 * MIN
  const harness = await booted(seeded([mkItem('legacy', { key: 't:l', percentChangedAt: undefined, updatedAt: legacy })]))
  const legacyItem = (await snapshot(harness)).items[0]
  assert.equal(legacyItem.percentChangedAt, legacy, 'legacy 项缺省取 updatedAt')
  const added = await execUpdate(harness, { changes: [{ title: '新任务', status: 'todo' }] })
  const fresh = (await snapshot(harness)).items.find((it) => it.id === added.changed[0].id)
  assert.equal(fresh.percentChangedAt, fresh.updatedAt)
})

test('progress_update 回执带 stale（47 分钟 fixture 命中，<=5 条）', async () => {
  const stalled = Date.now() - 47 * MIN
  const items = [
    mkItem('停摆的 doing', { key: 't:a', status: 'doing', percent: 30, percentChangedAt: stalled, updatedAt: stalled }),
  ]
  for (let i = 0; i < 7; i += 1) {
    items.push(mkItem('停摆 ' + i, { key: 't:s' + i, status: 'doing', percentChangedAt: stalled - i * MIN, updatedAt: stalled - i * MIN }))
  }
  const harness = await booted(seeded(items))
  const res = await execUpdate(harness, { changes: [] })
  assert.ok(Array.isArray(res.stale), '回执必须带 stale 数组')
  assert.equal(res.stale.length, 5, '最多 5 条，不许把整板落伍项倒给模型')
  assert.ok(res.stale[0].ageMin >= 46, '最久没动的排第一')
  assert.equal(res.stale[0].evidence, 'no-progress')
  for (const entry of res.stale) {
    assert.ok(entry.id && entry.status && typeof entry.ageMin === 'number')
  }
})

test('observer 注入【落伍项】：<=2 行，带 id 与可执行下一步', async () => {
  const stalled = Date.now() - 47 * MIN
  const harness = await booted(seeded([
    mkItem('停摆 A', { key: 't:a', status: 'doing', percentChangedAt: stalled }),
    mkItem('停摆 B', { key: 't:b', status: 'doing', percentChangedAt: stalled - MIN }),
    mkItem('停摆 C', { key: 't:c', status: 'doing', percentChangedAt: stalled - 2 * MIN }),
  ]))
  const fn = harness.contexts.get('progress-union-observer')
  assert.ok(fn, 'progress-union-observer 上下文必须注册')
  const text = fn()
  const hits = text.match(/【落伍项】/g) || []
  assert.equal(hits.length, 2, '落伍段最多 2 行，不得膨胀观察块')
  assert.match(text, /【落伍项】p_\d+ 停摆 C（doing，49 分钟无进展）/)
  assert.match(text, /progress_update 传这个 id 更新 percent/)
})

test('ops 板面：落伍项带 ⏳ 标记（只有落伍的那条）', async () => {
  const calls = []
  const stalled = Date.now() - 47 * MIN
  const items = [
    mkItem('落伍的 doing', { key: 't:a', status: 'doing', percent: 30, percentChangedAt: stalled, updatedAt: stalled }),
    mkItem('正常的 todo', { key: 't:b' }),
  ]
  const harness = createHarness({
    seed: seeded(items),
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
    },
    llm: {
      async *stream(options) {
        calls.push(options)
        yield { type: 'text-delta', text: JSON.stringify({ answer: '板面正常。', changes: [] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  const res = await callRoute(harness, '/progress-union/ops', jsonReq('POST', '/progress-union/ops', { sessionId: SESSION, op: 'ask', question: '整体进度如何' }))
  assert.equal(res.json().ok, true)
  const prompt = calls[0].messages[0].content[0].text
  assert.ok(prompt.includes('⏳ ' + items[0].id), '落伍项必须带 ⏳ 标记')
  assert.ok(!prompt.includes('⏳ ' + items[1].id), '不落伍的项不得被打标')
})
