/**
 * Phase 8 host integration: prompt section, read-only route, event feeding, turn/end hold switch.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-supervisor-'))
const { SESSION, createHarness, callRoute, getReq } = await import('./harness.mjs')

const SUP_ROUTE = '/progress-union/supervisor'
const STATUS_ROUTE = '/dsh-progress/status'

async function boot(config = {}) {
  const harness = createHarness({ config })
  await harness.run()
  return harness
}

function supJson(res) {
  assert.equal(res.status, 200)
  return res.json()
}

test('prompt section is registered and follows enabled; route is read-only and total for unknown ids', async () => {
  const on = await boot()
  assert.equal(typeof on.contexts.get('progress-union-supervisor'), 'function')
  const empty = supJson(await callRoute(on, SUP_ROUTE, getReq(SUP_ROUTE)))
  assert.equal(empty.enabled, true)
  assert.equal(empty.phase, 'idle')
  assert.deepEqual(empty.sessions, {})
  const unknown = supJson(await callRoute(on, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=nope')))
  assert.equal(unknown.phase, 'idle')
  assert.deepEqual(unknown.sessions, {})
  const post = await callRoute(on, SUP_ROUTE, { method: 'POST', url: SUP_ROUTE, headers: {} })
  assert.equal(post.status, 405)
  assert.equal(on.listeners.some(item => item.type === 'session/event'), true)

  const off = await boot({ supervisor: { enabled: false } })
  const offCtx = off.contexts.get('progress-union-supervisor')
  assert.equal(offCtx(), '')
  off.emit('turn/start', {})
  assert.equal(offCtx(), '')
  const offRoute = supJson(await callRoute(off, SUP_ROUTE, getReq(SUP_ROUTE)))
  assert.equal(offRoute.enabled, false)
  assert.equal(offRoute.phase, 'idle')
  assert.deepEqual(offRoute.sessions, {})
})

test('session events feed the supervisor; route and context expose running/retrying facts', async () => {
  const h = await boot()
  h.emit('turn/start', {})
  h.emit('step/start', {})
  h.emit('tool/call', { name: 'read_file' })
  let data = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(data.phase, 'running')
  assert.equal(data.sessions[SESSION].turn.steps, 1)
  assert.equal(data.sessions[SESSION].last.tool, 'read_file')
  assert.match(h.contexts.get('progress-union-supervisor')(), /phase=running/)

  h.emit('assistant/attempt', { stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'budget_exceeded', status: 429 } } } }] })
  data = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(data.phase, 'retrying')
  assert.equal(data.sessions[SESSION].retry.attempts, 1)
  assert.equal(data.sessions[SESSION].retry.code, 'BUDGET_EXCEEDED')
  assert.match(h.contexts.get('progress-union-supervisor')(), /code=BUDGET_EXCEEDED/)

  h.emit('assistant/message', {})
  data = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(data.phase, 'running')
  assert.equal(data.sessions[SESSION].retry, null)
})

test('PTC dispatch updates the recent tool name', async () => {
  const h = await boot()
  h.emit('turn/start', {})
  h.emit('tool/ptc-dispatch', { name: 'progress_update', isError: false })
  const data = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(data.sessions[SESSION].last.tool, 'progress_update')
})

test('turn/end default still ends immediately; holdOnBackground=true keeps a background task watching', async () => {
  const plain = await boot()
  plain.emit('turn/start', {})
  plain.emit('tool/call', { name: 'bash' })
  plain.emit('turn/end', { reason: { kind: 'completed' } })
  const plainStatus = (await callRoute(plain, STATUS_ROUTE, getReq(STATUS_ROUTE))).json()
  assert.equal(plainStatus.activeCount, 0, 'default holdOnBackground=false keeps old endTask behavior')
  const plainSup = supJson(await callRoute(plain, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(plainSup.phase, 'watching', 'supervisor still observed the background fact')

  const hold = await boot({ supervisor: { holdOnBackground: true, quietGraceMs: 1000, bgWatchMaxMs: 10000 } })
  hold.emit('turn/start', {})
  hold.emit('step/start', {})
  hold.emit('tool/call', { name: 'bash' })
  hold.emit('turn/end', { reason: { kind: 'completed' } })
  const heldStatus = (await callRoute(hold, STATUS_ROUTE, getReq(STATUS_ROUTE))).json()
  assert.equal(heldStatus.activeCount, 1, 'background task must remain active while watching')
  assert.ok(heldStatus.task)
  const heldSup = supJson(await callRoute(hold, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(heldSup.phase, 'watching')
  assert.equal(heldSup.sessions[SESSION].turn.endReason, 'background-active')

  // Real 4s sweep interval: grace 1s elapsed, so the next sweep settles the task via endTask.
  await new Promise(resolve => setTimeout(resolve, 4300))
  const settled = (await callRoute(hold, STATUS_ROUTE, getReq(STATUS_ROUTE))).json()
  assert.equal(settled.activeCount, 0, 'sweep must settle watching tasks after quiet grace')
  const after = supJson(await callRoute(hold, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=' + SESSION)))
  assert.equal(after.phase, 'ended')
  assert.equal(after.sessions[SESSION].turn.endReason, 'quiet')
})

test('board snapshot carries supervisor summary on top level and each item when enabled', async () => {
  const h = await boot()
  const update = h.toolMap.get('progress_update').definition
  await update.execute({ changes: [{ title: '监工测试项', status: 'doing' }] }, { agent: h.agent })
  h.emit('turn/start', {})
  h.emit('step/start', {})
  const snap = (await callRoute(h, '/progress-union/snapshot', getReq('/progress-union/snapshot?sessionId=' + SESSION))).json()
  assert.equal(snap.supervisor.phase, 'running')
  assert.equal(typeof snap.supervisor.stalledMs, 'number')
  assert.equal(snap.items.length, 1)
  assert.deepEqual(snap.items[0].supervisor, snap.supervisor)
})

test('invalid supervisor state does not leak across sessions', async () => {
  const h = await boot()
  h.emit('turn/start', {})
  h.emit('tool/call', { name: 'bash' })
  h.emit('turn/end', {})
  const other = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE + '?sessionId=other')))
  assert.equal(other.phase, 'idle')
  assert.deepEqual(other.sessions, {})
  const all = supJson(await callRoute(h, SUP_ROUTE, getReq(SUP_ROUTE)))
  assert.equal(all.phase, 'watching')
  assert.ok(all.sessions[SESSION])
})
