/**
 * 0.13.0 验收：辅助 LLM 真实介入 + 序列化契约。
 * - P0：progress_update 返回值必须是 plain JSON（模拟宿主 walkJsonValue），
 *   goalReopened 的 false 分支不得留 undefined 键。
 * - P0：briefArgs 对对象型 arguments 不得产出 [object Object]。
 * - P1：超时按 provider 分档、显式配置优先、下限 2000。
 * - P1：超时降级为 timeout-skipped（不逐条重试）+ 指标累加。
 * - P1：请求瘦身（不再整板）；大幅不符升级 → PLAN-DRIFT + 真实改板（origin=assistant）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-llm-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')

function stubFetch(handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(url, init, calls.length)
  }
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

function proposal(content) {
  return { ok: true, status: 200, async json() { return { choices: [{ message: { content } }] } } }
}

async function booted(config, { planBody = null } = {}) {
  let cwd = ''
  if (planBody) {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-llm-plan-'))
    const dir = path.join(cwd, '.agents', 'plans', 'demo-plan')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tasks.md'), planBody, 'utf8')
  }
  const harness = createHarness({ cwd, config: fullDetail(config) })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

function execUpdate(harness, args) {
  return harness.toolMap.get('progress_update').definition.execute(args, { agent: harness.agent })
}

async function settle(ms = 40) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

/** 逐字复刻宿主 snapshotJsonValue/walkJsonValue 的判定：任何 undefined 键即整树判死。 */
function assertPlainJson(value, where = '$') {
  if (value === null) return
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean') return
  if (type === 'undefined') throw new Error(`${where} 是 undefined（宿主会判 value is not lossless JSON）`)
  if (type === 'function' || type === 'symbol' || type === 'bigint') throw new Error(`${where} 是 ${type}`)
  if (Array.isArray(value)) {
    value.forEach((entry, i) => assertPlainJson(entry, `${where}[${i}]`))
    return
  }
  for (const key of Object.keys(value)) {
    if (Object.prototype.hasOwnProperty.call(value, key) && value[key] === undefined) {
      throw new Error(`${where}.${key} 是 undefined（宿主会判 value is not lossless JSON）`)
    }
    assertPlainJson(value[key], `${where}.${key}`)
  }
}

test('P0：progress_update 返回值是 plain JSON，goalReopened 恒布尔', async () => {
  const harness = await booted()
  const out = await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', percent: 10 }] })
  assertPlainJson(out, 'progress_update')
  assert.equal(out.goalReopened, false, 'goalReopened 必须是布尔 false，不能是 undefined')
  assert.ok(Object.prototype.hasOwnProperty.call(out, 'goalReopened'), '键必须保留（schema 已声明 boolean）')
  // 破坏自证：旧写法 `x === true || undefined` 在 false 分支产 undefined → 上面断言必红。
  assert.equal(typeof out.goalReopened, 'boolean')
})

test('P0：briefArgs 对对象型 arguments 不产 [object Object]', async () => {
  const harness = await booted({ observer: { autoSyncCurrent: true, autoSyncThrottleMs: 0, maxIdleSteps: 1 } })
  await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', percent: 10 }] })
  // PTC 通道传进来的是对象，不是 JSON 字符串（这正是 [object Object] 的来源）。
  harness.emit('tool/call', { name: 'run_code', arguments: { command: 'node build.js' } })
  await settle()
  for (let i = 0; i < 3; i++) harness.emit('step/start', {})
  await settle()
  const snap = await snapshotOf(harness)
  const current = String((snap.items[0] || {}).current || '')
  assert.doesNotMatch(current, /\[object Object\]/, '对象型 arguments 不得被 String() 成 [object Object]')
  assert.match(current, /command=node build\.js/, '对象型 arguments 要按字段摘要成可读文本')
})

test('P1：超时按 provider 分档（本地 90s / 远端 30s），显式配置优先，下限 2000', async () => {
  const { assistantTimeoutPlan } = await import('../index.js')
  // 纯函数面：分档口径不依赖网络，才能既快又稳地锁住。
  assert.equal(assistantTimeoutPlan({ provider: 'local-35', model: 'Qwen4-35B-A3B-NVFP4', timeoutMs: 0 }), 90000, '本地路由默认 90s')
  assert.equal(assistantTimeoutPlan({ provider: 'openai', model: 'gpt-4o-mini', timeoutMs: 0 }), 30000, '远端路由默认 30s')
  assert.equal(assistantTimeoutPlan({ provider: 'local-35', model: 'Qwen4-35B', timeoutMs: 5000 }), 5000, '显式配置优先')
  assert.equal(assistantTimeoutPlan({ provider: 'openai', model: 'gpt-4o-mini', timeoutMs: 500 }), 2000, '下限 2000')
})

test('P1：超时降级为 timeout-skipped，不逐条重试，并累加跳过指标', async () => {
  // 两条远端路由：第一条超时后必须**立即**停，不得把第二条也跑一遍。
  const harness = await booted({
    assistant: {
      mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini',
      // 下限 2000（assistantTimeoutPlan 的硬底线），所以这里就用 2000。
      minIntervalMs: 0, maxCallsPerTurn: 1, timeoutMs: 2000,
    },
  }, {})
  await execUpdate(harness, { changes: [{ title: '造帧', status: 'doing', percent: 10 }] })
  // 桩必须**尊重 signal**：真实 fetch 在 abort 时会 reject AbortError，
  // 不尊重 signal 的桩根本走不到超时分支（那会把断言变成假绿）。
  const stub = stubFetch((_url, init) => new Promise((_resolve, reject) => {
    const signal = init && init.signal
    if (signal) signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  }))
  try {
    for (let i = 0; i < 6; i++) harness.emit('step/start', {})
    await settle(2800)
    const snap = await snapshotOf(harness)
    assert.equal(stub.calls.length, 1, '超时后不得对剩余路由逐条重试')
    assert.equal(snap.assistant.error, 'timeout-skipped', '超时记为本轮跳过')
    assert.ok(snap.assistant.skips >= 1, '跳过指标必须可读')
  } finally {
    stub.restore()
  }
})

test('P1：请求瘦身——未升级时不塞整块板', async () => {
  const harness = await booted({ assistant: { mode: 'direct', baseUrl: 'http://x/v1', model: 'm', minIntervalMs: 0, maxCallsPerTurn: 1 } })
  // 12 个已完成项 + 1 个在做的项：瘦身窗口只该出现未关闭项。
  const done = []
  for (let i = 0; i < 12; i++) done.push({ title: `已完成任务 ${i}`, status: 'done', percent: 100 })
  await execUpdate(harness, { changes: done })
  await execUpdate(harness, { changes: [{ title: '在做的任务', status: 'doing', percent: 20 }] })
  const seen = []
  const original = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    seen.push(String((init && init.body) || ''))
    return proposal('{"board":{"changes":[]},"round":{"status":"continue"},"note":"ok"}')
  }
  try {
    for (let i = 0; i < 6; i++) harness.emit('step/start', {})
    await settle(120)
    const body = seen.find((s) => s.includes('chat/completions') || s.includes('"messages"')) || ''
    assert.ok(body.length > 0, '必须真的发起一次请求')
    assert.doesNotMatch(body, /已完成任务 0/, '已完成且本窗口无变化的项不得出现在助手输入里')
    assert.match(body, /在做的任务/, '未关闭项必须在')
  } finally {
    globalThis.fetch = original
  }
})

test('P1：大幅不符 → PLAN-DRIFT 升级并真实改板（origin=assistant）', async () => {
  const planBody = '## Phase 1\n- [ ] t01 第一件事\n- [ ] t02 第二件事\n- [ ] t03 第三件事\n'
  const harness = await booted(
    { assistant: { mode: 'direct', baseUrl: 'http://x/v1', model: 'm', minIntervalMs: 0, maxCallsPerTurn: 1, autoApply: true, authority: 'both' }, observer: { escalateMismatchCount: 3 } },
    { planBody },
  )
  // 板只有 1 项且与 tasks.md 对不上 → missing 至少 3 项，命中升级阈值。
  await execUpdate(harness, { changes: [{ title: '完全无关的任务', status: 'doing', percent: 10 }] })
  const bodies = []
  const original = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    bodies.push(String((init && init.body) || ''))
    return proposal('{"board":{"changes":[{"kind":"add","title":"t01 第一件事","status":"todo"}]},"round":{"status":"continue"},"note":"按计划补缺项"}')
  }
  try {
    for (let i = 0; i < 6; i++) harness.emit('step/start', {})
    await settle(150)
    assert.ok(bodies.length >= 1, '必须发起审查请求')
    assert.match(bodies[0], /PLAN-DRIFT/, '大幅不符必须注入结构化漂移事实')
    const snap = await snapshotOf(harness)
    const added = snap.items.find((x) => x.title === 't01 第一件事')
    assert.ok(added, '升级必须真实改板（不是只切 full 展示）')
    assert.equal(added.updatedBy, 'assistant', '落地来源必须是 assistant')
    assert.equal(snap.assistant.escalations >= 1, true, '升级次数必须可读')
  } finally {
    globalThis.fetch = original
  }
})


test('P2：staleMs / fileStaleMs 配置生效（默认值等价旧行为）', async () => {
  const { createHarness: make, jsonReq: req, callRoute: route, SESSION: sid, withClock } = await import('./harness.mjs')
  // 两个方向都要能区分「读了配置」和「读的是硬编码常量」：
  //   staleMs 调**小**（默认 10min 时不该出现，60s 时必须出现）；
  //   fileStaleMs 调**大**（默认 2min 时该显示陈旧，60min 时必须为 0）。
  const harness = make({ config: { staleMs: 60_000, fileStaleMs: 60 * 60 * 1000 } })
  await harness.run()
  await route(harness, '/progress-union/active', req('POST', '/progress-union/active', { sessionId: sid, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '造帧', status: 'doing', percent: 10 }] },
    { agent: harness.agent },
  )
  const clock = withClock()
  try {
    // 2 分钟：默认 10min 停滞门还没到，但显式 staleMs=60s 已经到了 → kickoff 必须出现。
    clock.advance(2 * 60 * 1000)
    const text = harness.contexts.get('progress-union-kickoff')()
    assert.match(text, /2 分钟没有更新/, 'staleMs 配置必须真的生效（不是只改了常量）')
    // fileStaleMs=60min：2 分钟的间隔远低于阈值 → 必须判为不陈旧。
    // 若引用点退回硬编码 FILE_STALE_MS(2min)，这里会读出 ≥2，断言转红。
    const anchor = harness.provided.get('progressAnchor').get(sid)
    assert.equal(anchor.time.staleMin, 0, 'fileStaleMs 配置必须真的生效（不是只改了常量）')
  } finally {
    clock.restore()
  }
})

test('P2：停滞阈值配置化后默认等价旧行为，且可被覆盖', async () => {
  const { DEFAULT_CONFIG } = await import('../index.js')
  assert.equal(DEFAULT_CONFIG.staleMs, 10 * 60 * 1000, '默认等于旧 STALE_MS')
  assert.equal(DEFAULT_CONFIG.idleEndMs, 10 * 60 * 1000, '默认等于旧 IDLE_END_MS')
  assert.equal(DEFAULT_CONFIG.fileStaleMs, 2 * 60 * 1000, '默认等于旧 FILE_STALE_MS')
  assert.equal(DEFAULT_CONFIG.observer.escalateMismatchCount, 3)
  assert.equal(DEFAULT_CONFIG.assistant.timeoutMs, 0, '0 = 按 provider 分档')
})
