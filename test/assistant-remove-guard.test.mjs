/**
 * 0.18.0 R4 验收：自动改板默认禁删。
 *  - assistant.allowRemove 默认 false：observer 助手提议里的 remove 一律丢弃，零落盘；
 *  - 丢弃不许静默：观察块出现 dropped-removes:N；
 *  - 显式 allowRemove=true 才放行（这里用一个删除用例证明开关真的接线了）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')

function stubFetch(handler) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(url, init, calls.length)
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

function proposal(content) {
  return { ok: true, status: 200, async json() { return { choices: [{ message: { content } }] } } }
}

async function booted(config) {
  const harness = createHarness({ config: fullDetail(config) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function execUpdate(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}

const BASE = { mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0, maxCallsPerTurn: 1, timeoutMs: 5000 }

test('默认禁删：助手提议里的 remove 零落盘，且观察块报出丢弃条数', async () => {
  const harness = await booted({ assistant: { ...BASE } })
  const added = await execUpdate(harness, { changes: [{ title: '甲任务', status: 'doing', percent: 10 }, { title: '乙任务' }] })
  const killId = added.changed[0].id
  const stub = stubFetch(() => proposal(JSON.stringify({ board: { changes: [{ kind: 'remove', id: killId }] }, round: { status: 'continue' }, note: '清理无用任务' })))
  try {
    for (let i = 0; i < 6; i++) harness.emit('step/start', {})
    await settle()
    const snap = await snapshotOf(harness)
    assert.equal(snap.items.length, 2, '默认禁删：一条都不许落盘')
    assert.ok(snap.items.some((item) => item.id === killId), '被点名的项必须还在')
    assert.match(harness.contexts.get('progress-union-observer')(), /dropped-removes:1/, '丢弃必须可见，不许静默')
  } finally {
    stub.restore()
  }
})

test('allowRemove=true：显式打开后删除才落盘', async () => {
  const harness = await booted({ assistant: { ...BASE, allowRemove: true } })
  const added = await execUpdate(harness, { changes: [{ title: '甲任务', status: 'doing', percent: 10 }, { title: '乙任务' }] })
  const killId = added.changed[0].id
  const stub = stubFetch(() => proposal(JSON.stringify({ board: { changes: [{ kind: 'remove', id: killId }] }, round: { status: 'continue' }, note: '按配置删除' })))
  try {
    for (let i = 0; i < 6; i++) harness.emit('step/start', {})
    await settle()
    const snap = await snapshotOf(harness)
    assert.equal(snap.items.length, 1, '显式开关打开后删除生效')
    assert.equal(snap.items.some((item) => item.id === killId), false)
  } finally {
    stub.restore()
  }
})
