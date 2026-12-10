/**
 * 0.12.0：辅助 LLM 的有序回退链（「回退链/队列」多行选择）。
 *
 * 钉住四件事（任何一条被回退都会红）：
 * 1) buildAssistantChain 的纯决策：registered 主路由+fallbacks 去重/剔半成品、direct 单条、'' 空链；
 * 2) 传输失败才切下一条，成功即停（不是每条都试一遍）；
 * 3) 目录可读时跳过未注册路由（不浪费一次全额超时）；全链未注册仍回 provider-not-registered；
 * 4) 坏 JSON **不**切路由（解析在调用侧，链层只包传输）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute, fullDetail } = await import('./harness.mjs')
const { buildAssistantChain } = await import('../index.js')

function settle(ms = 60) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function booted(config, llm) {
  const harness = createHarness({ config: fullDetail(config), llm })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function snapshotOf(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

/** 触发一次审查：先建一条 doing 项，再连发 6 个 step/start 越过 maxIdleSteps。 */
async function triggerReview(harness) {
  await harness.toolMap.get('progress_update').definition.execute({ changes: [{ title: '任务', status: 'doing', percent: 10 }] }, { agent: harness.agent })
  for (let i = 0; i < 6; i++) harness.emit('step/start', {})
  await settle()
}

function streamStub(handler) {
  const calls = []
  const llm = {
    listProviders: () => [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }],
    listModels: async (id) => [{ id: id === 'p1' ? 'm1' : 'm2' }],
    async *stream(options) {
      calls.push(options)
      yield* handler(options)
    },
  }
  return { calls, llm }
}

test('buildAssistantChain：registered 去重、剔半成品、顺序即用户意图（不重排）', () => {
  const chain = buildAssistantChain({
    mode: 'registered',
    provider: 'p1',
    model: 'm1',
    fallbacks: [
      { provider: 'p1', model: 'm1' }, // 与主路由重复
      { provider: 'p2', model: 'm2' },
      { provider: 'p3', model: '' }, // 半成品
      { provider: '', model: 'm4' }, // 半成品
      { provider: 'p4', model: 'm4' },
    ],
  })
  assert.deepEqual(chain.map((r) => `${r.provider}/${r.model}`), ['p1/m1', 'p2/m2', 'p4/m4'])
  assert.equal(chain.every((r) => r.direct === undefined), true, 'registered 路由不带 direct 标记')
  // 主路由本身是半成品时也要剔除，但后面的回退行仍保留
  assert.deepEqual(buildAssistantChain({ mode: 'registered', provider: '', model: 'm1', fallbacks: [{ provider: 'p2', model: 'm2' }] }).map((r) => r.provider), ['p2'])
})

test('buildAssistantChain：direct 只一条且带 baseUrl；空 mode 是空链', () => {
  const direct = buildAssistantChain({ mode: 'direct', model: 'mini', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: 'k', provider: 'ignored', fallbacks: [{ provider: 'p2', model: 'm2' }] })
  assert.equal(direct.length, 1, 'direct 不参与回退链')
  assert.equal(direct[0].direct, true)
  assert.equal(direct[0].baseUrl, 'http://127.0.0.1:9999/v1')
  assert.equal(direct[0].apiKey, 'k')
  assert.equal(direct[0].provider, '', 'direct 路由没有 provider 概念')
  assert.deepEqual(buildAssistantChain({ mode: '' }), [], "mode='' 是空链")
  assert.deepEqual(buildAssistantChain({ mode: 'direct', model: '', baseUrl: 'http://x/v1' }), [], '缺 model 的 direct 也不成链')
})

test('传输失败才切下一条：主路由抛错 → 第二条接住，且只调两次', async () => {
  const { calls, llm } = streamStub(function* (options) {
    if (options.provider === 'p1') throw new Error('assistant-empty')
    yield { type: 'text-delta', text: '{"note":"第二条接住"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0, maxCallsPerTurn: 1,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  assert.deepEqual(calls.map((c) => `${c.provider}/${c.model}`), ['p1/m1', 'p2/m2'], '主路由失败后必须切到第二条，且不再多调')
  const snap = await snapshotOf(harness)
  assert.equal(snap.assistant.fallbacks, 1, '快照回显回退链条数（只追加字段）')
  assert.match(harness.contexts.get('progress-union-observer')(), /助手审查：第二条接住/)
})

test('第一条成功即停：不得把链上剩下的路由也调一遍', async () => {
  const { calls, llm } = streamStub(function* () {
    yield { type: 'text-delta', text: '{"note":"主路由就好"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  assert.deepEqual(calls.map((c) => c.provider), ['p1'])
})

test('坏 JSON 不切路由：只调主路由一次，仍按原逻辑记 assistantError', async () => {
  const { calls, llm } = streamStub(function* () {
    yield { type: 'text-delta', text: '这不是 JSON' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  assert.deepEqual(calls.map((c) => c.provider), ['p1'], '格式解析失败是模型质量问题，切路由只会掩盖配置问题')
  assert.match(harness.contexts.get('progress-union-observer')(), /助手审查失败：proposal-unparsable/)
})

test('目录可读时跳过未注册路由：零调用直接落到已注册那条', async () => {
  const calls = []
  const llm = {
    listProviders: () => [{ id: 'p2', name: 'P2' }],
    listModels: async () => [{ id: 'm2' }],
    async *stream(options) {
      calls.push(options)
      yield { type: 'text-delta', text: '{"note":"跳过了未注册的 p1"}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  assert.deepEqual(calls.map((c) => c.provider), ['p2'], '未注册的主路由应被跳过，不浪费一次全额超时')
  assert.match(harness.contexts.get('progress-union-observer')(), /助手审查：跳过了未注册的 p1/)
})

test('全链都未注册 → 仍回 provider-not-registered，且零调用', async () => {
  let streamCalls = 0
  const llm = {
    listProviders: () => [{ id: 'other', name: 'other' }],
    listModels: async () => [{ id: 'm' }],
    async *stream() { streamCalls += 1; yield { type: 'text-delta', text: '{}' } },
  }
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  assert.equal(streamCalls, 0, '全链都解析不到时一次调用都不发起')
  assert.equal((await snapshotOf(harness)).assistant.error, 'provider-not-registered')
  assert.match(harness.contexts.get('progress-union-observer')(), /助手未生效：/)
})

test('全链传输失败：错误里逐条点名各路由原因', async () => {
  const llm = {
    listProviders: () => [{ id: 'p1' }, { id: 'p2' }],
    listModels: async (id) => [{ id: id === 'p1' ? 'm1' : 'm2' }],
    async *stream(options) {
      throw new Error(options.provider === 'p1' ? 'assistant-empty' : 'assistant finish: length')
      yield undefined
    },
  }
  const harness = await booted({
    assistant: {
      mode: 'registered', provider: 'p1', model: 'm1', minIntervalMs: 0,
      fallbacks: [{ provider: 'p2', model: 'm2' }],
    },
  }, llm)
  await triggerReview(harness)
  const text = harness.contexts.get('progress-union-observer')()
  assert.match(text, /p1\/m1：assistant-empty/, '链级错误必须点名每条路由的传输原因')
  assert.match(text, /p2\/m2：assistant finish: length/)
})

test('direct 模式行为零变化：单条、无链、无跳过', async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return { ok: true, status: 200, async json() { return { choices: [{ message: { content: '{"note":"direct 原样"}' } }] } } }
  }
  try {
    const harness = await booted({
      assistant: {
        mode: 'direct', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mini', minIntervalMs: 0,
        fallbacks: [{ provider: 'p2', model: 'm2' }],
      },
    })
    await triggerReview(harness)
    assert.equal(calls.length, 1, 'direct 不做回退链：一次就是一次')
    assert.ok(calls[0].url.endsWith('/chat/completions'))
    assert.match(harness.contexts.get('progress-union-observer')(), /助手审查：direct 原样/)
  } finally {
    globalThis.fetch = original
  }
})
