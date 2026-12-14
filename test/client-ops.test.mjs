/**
 * 真源：src/client/ops.ts —— 侧栏「LLM 操作」块的纯面：候选归一、标签、回执拆区与取数。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientModule } from './lib/client-module.mjs'

const ops = await loadClientModule('src/client/ops.ts')

test('OPS_ACTIONS / OPS_POLL_MS：三个动作与常量面稳定', () => {
  assert.deepEqual(ops.OPS_ACTIONS, [['refine', 'opsRefine'], ['mutate', 'opsMutate'], ['ask', 'opsAsk']])
  assert.equal(ops.OPS_POLL_MS, 15000)
})

test('opsIdOf / opsLabelOf：对象取 id/value/label，字符串原样，空值给空串', () => {
  assert.equal(ops.opsIdOf({ id: 'a' }), 'a')
  assert.equal(ops.opsIdOf({ value: 'b' }), 'b')
  assert.equal(ops.opsIdOf({ label: 'c' }), 'c')
  assert.equal(ops.opsIdOf('d'), 'd')
  assert.equal(ops.opsIdOf(null), '')
  assert.equal(ops.opsLabelOf({ label: '甲', id: 'a' }), '甲')
  assert.equal(ops.opsLabelOf({ id: 'a' }), 'a')
  assert.equal(ops.opsLabelOf(7), '7')
  assert.equal(ops.opsLabelOf(undefined), '')
})

test('opsModelLabel：本地/云端标记只在有 local 字段时追加', () => {
  const t = (key) => 'T:' + key
  assert.equal(ops.opsModelLabel(t, { label: 'm1', local: true }), 'm1 · T:opsLocalTag')
  assert.equal(ops.opsModelLabel(t, { label: 'm1', local: false }), 'm1 · T:opsCloudTag')
  assert.equal(ops.opsModelLabel(t, { label: 'm1' }), 'm1', '没有 local 判定信息就不猜')
  assert.equal(ops.opsModelLabel(t, 'raw'), 'raw')
})

test('opsOutcome：答案/体检/重试/降级/计划落地/删除拦截各归其区', () => {
  const t = (key) => 'T:' + key
  const plain = ops.opsOutcome(t, { answer: '做了两件事', changes: [{}] })
  assert.equal(plain.kind, 'ok')
  assert.ok(plain.text.includes('做了两件事'))
  assert.equal(plain.think, '', '没有 reasoning/thinking 就不占思考区')
  const reasoned = ops.opsOutcome(t, { reasoning: '  完整推理  ', answer: 'ok' })
  assert.equal(reasoned.think, '完整推理')

  const bad = ops.opsOutcome(t, { op: 'validate', validation: { ok: false, count: 1, errors: ['板项缺 title'] } })
  assert.equal(bad.kind, 'bad')
  assert.ok(bad.text.includes('T:opsValidBad · 1 T:opsItemsUnit'))
  assert.ok(bad.text.includes('板项缺 title'))

  const warned = ops.opsOutcome(t, { answer: 'ok', warnings: ['注意 A'] })
  assert.equal(warned.kind, 'warn')
  assert.ok(warned.text.includes('注意 A'))

  const retry = ops.opsOutcome(t, { answer: 'ok', attempts: 3, routeIndex: 1 })
  assert.ok(retry.text.includes('T:opsRetried 2'))
  assert.ok(retry.text.includes('T:opsRouteDowngraded'), '降级路由要可见')

  const grounded = ops.opsOutcome(t, { answer: 'ok', plan: { ok: true, slug: 'p', file: 'tasks.md', done: 1, total: 2, listed: 3 } })
  assert.ok(grounded.text.includes('T:opsPlanGrounded p/tasks.md · 1/2 · T:opsPlanPending 3'))
  const missed = ops.opsOutcome(t, { answer: 'ok', plan: { ok: false, asked: 'x' } })
  assert.ok(missed.text.includes('T:opsPlanMiss x'))

  const empty = ops.opsOutcome(t, {})
  assert.equal(empty.kind, 'ok')
  assert.ok(empty.text.includes('T:opsNoChanges'), '没有改动要明说')
  assert.equal(empty.undoBatchId, '')
  assert.equal(empty.applied, false)
  const batch = ops.opsOutcome(t, { answer: 'x', undoBatchId: 'b1', applied: true, droppedRemoves: [1] })
  assert.equal(batch.undoBatchId, 'b1')
  assert.equal(batch.applied, true)
  assert.ok(batch.text.includes('T:opsDropped'), '删除拦截要有专行')
})

test('postOps / fetchOpsProviders：请求形状与降级默认值', async () => {
  const calls = []
  const saved = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return { ok: true, json: async () => ({ providers: [{ id: 'p' }], default: { id: 'd' }, disabled: true, unconfigured: true }) }
  }
  try {
    const posted = await ops.postOps({ action: 'refine' })
    assert.equal(calls[0].url, '/progress-union/ops')
    assert.equal(calls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'refine' })
    assert.deepEqual(posted.body, { providers: [{ id: 'p' }], default: { id: 'd' }, disabled: true, unconfigured: true })

    const providers = await ops.fetchOpsProviders()
    assert.deepEqual(providers, { providers: [{ id: 'p' }], default: { id: 'd' }, disabled: true, unconfigured: true })

    globalThis.fetch = async () => ({ ok: false, json: async () => { throw new Error('bad json') } })
    const degraded = await ops.fetchOpsProviders()
    assert.deepEqual(degraded, { providers: [], default: null, disabled: false, unconfigured: false })
  } finally {
    globalThis.fetch = saved
  }
})
