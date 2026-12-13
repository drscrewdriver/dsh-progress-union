/**
 * 0.18.0 R5（Phase 7）：思考强度透传 + 删除护栏（纠错不是删除）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-effort-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { directChatRequest } = await import('../index.js')

const OPS = '/progress-union/ops'
const ACTION = '/progress-union/action'

function llmMock({ reply = '{}', calls = [], reasoning = '' } = {}) {
  return {
    async *stream(options) {
      calls.push(options)
      if (reasoning) yield { type: 'reasoning-delta', text: reasoning }
      yield { type: 'text-delta', text: typeof reply === 'function' ? reply() : reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function booted({ reply = '{}', calls = [], reasoning = '', ops = {} } = {}) {
  const harness = createHarness({
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'union-effort-cwd-')),
    llm: llmMock({ reply, calls, reasoning }),
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      ops: {
        enabled: true,
        routeProvider: 'local',
        routeModel: 'qwen',
        preferLocal: true,
        fallbacks: [],
        thinkingEffort: 'high',
        ...ops,
      },
    },
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function addItems(harness, titles) {
  const res = await callRoute(harness, ACTION, jsonReq('POST', ACTION, {
    sessionId: SESSION,
    changes: titles.map((title) => ({ title, status: 'todo' })),
  }))
  assert.equal(res.status, 200, JSON.stringify(res.json()))
  return res.json()
}

async function state(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: '/progress-union/snapshot?sessionId=' + SESSION, headers: {} })
  return res.json()
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, ...body }))
  return { status: res.status, json: res.json() }
}

test('directChatRequest：带 reasoning_effort 与 max_tokens 2000，读 reasoning_content', async () => {
  const seen = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) })
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"changes":[]}', reasoning_content: '想了想' } }] }),
      text: async () => '',
      clone() { return this },
    }
  }
  try {
    const res = await directChatRequest({ baseUrl: 'http://host/v1', apiKey: 'k', model: 'm', system: 's', user: 'u', effort: 'high' })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'http://host/v1/chat/completions')
    assert.equal(seen[0].body.reasoning_effort, 'high')
    assert.equal(seen[0].body.max_tokens, 2000)
    assert.equal(seen[0].body.temperature, 0)
    assert.equal(res.body.choices[0].message.reasoning_content, '想了想')
    assert.equal(res.httpStatus, 200)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('directChatRequest：不支持 reasoning 参数 → 去掉字段重试一次成功', async () => {
  const seen = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    seen.push(body)
    if (body.reasoning_effort) {
      return {
        ok: false,
        status: 400,
        json: async () => ({}),
        text: async () => '{"error":"Unsupported parameter: reasoning_effort"}',
        clone() { return this },
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{}', reasoning_content: '' } }] }),
      text: async () => '',
      clone() { return this },
    }
  }
  try {
    const res = await directChatRequest({ baseUrl: 'http://host/v1', model: 'm', system: 's', user: 'u', effort: 'medium' })
    assert.equal(seen.length, 2, '只重试一次')
    assert.equal(seen[0].reasoning_effort, 'medium')
    assert.equal(seen[1].reasoning_effort, undefined)
    assert.equal(res.httpStatus, 200)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('directChatRequest：普通 4xx 不重试（不掩盖真失败）', async () => {
  const seen = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    seen.push(JSON.parse(init.body))
    return {
      ok: false,
      status: 401,
      json: async () => ({}),
      text: async () => '{"error":"invalid api key"}',
      clone() { return this },
    }
  }
  try {
    await assert.rejects(
      () => directChatRequest({ baseUrl: 'http://host/v1', model: 'm', system: 's', user: 'u', effort: 'high' }),
      /HTTP 401/,
    )
    assert.equal(seen.length, 1)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('registered：ops.thinkingEffort=high 透传 reasoningEffort/maxTokens，回执带 reasoning', async () => {
  const calls = []
  const harness = await booted({ reply: '{"thinking":"嗯","changes":[],"answer":"还好"}', calls, reasoning: '模型在想' })
  const res = await ops(harness, { op: 'ask', question: '现在进展如何' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  assert.equal(res.json.effort, 'high')
  assert.equal(res.json.reasoning, '模型在想')
  assert.equal(calls[0].reasoningEffort, 'high')
  assert.equal(calls[0].maxTokens, 2000)
})

test('registered：默认（空 thinkingEffort）不带推理字段', async () => {
  const calls = []
  const harness = await booted({ reply: '{"thinking":"嗯","changes":[],"answer":"好"}', calls, reasoning: '不该出现', ops: { thinkingEffort: '' } })
  const res = await ops(harness, { op: 'ask', question: '随便问问' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.effort, '')
  assert.equal(calls[0].reasoningEffort, undefined)
  assert.equal(calls[0].maxTokens, undefined)
})

test('ops.thinkingEffort 非法值：回落不带字段并 warn，绝不封板', async () => {
  const calls = []
  const harness = await booted({ reply: '{"changes":[],"answer":"好"}', calls, ops: { thinkingEffort: 'turbo' } })
  const res = await ops(harness, { op: 'ask', question: '随便问问' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.effort, '')
  assert.equal(calls[0].reasoningEffort, undefined)
  assert.ok(res.json.warnings.some((line) => line.includes('thinkingEffort=turbo')), JSON.stringify(res.json.warnings))
})

test('纠错指令不得删除：模型给 remove 也一条不落盘，回执 droppedRemoves 说清', async () => {
  let targetId = ''
  const calls = []
  const harness = await booted({
    calls,
    reply: () => JSON.stringify({ thinking: '', changes: [{ kind: 'remove', id: targetId }], answer: '已处理' }),
  })
  await addItems(harness, ['C2-1 镜像预算改状态优先'])
  const snap = await state(harness)
  targetId = snap.items[0].id
  const res = await ops(harness, { op: 'mutate', question: '这一条已经完成了' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.ok, true)
  const after = await state(harness)
  assert.equal(after.items.length, 1, '纠错指令删掉了任务')
  assert.equal(res.json.applied, false)
  assert.ok(res.json.warnings.some((line) => line.includes('丢弃') || line.includes('删除')), JSON.stringify(res.json))
})

test('点名删除才真删：指令含删除动词与 id → remove 落盘', async () => {
  let targetId = ''
  const harness = await booted({
    reply: () => JSON.stringify({ thinking: '', changes: [{ kind: 'remove', id: targetId }], answer: '已删除' }),
  })
  await addItems(harness, ['临时任务要被删掉'])
  const snap = await state(harness)
  targetId = snap.items[0].id
  const res = await ops(harness, { op: 'mutate', question: '删除 ' + targetId })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  assert.equal(res.json.applied, true)
  const after = await state(harness)
  assert.equal(after.items.length, 0)
})

test('mutate 的 system prompt 带删除规则（提示词硬化）', async () => {
  const calls = []
  const harness = await booted({ reply: '{"changes":[],"answer":"无需改动"}', calls })
  await addItems(harness, ['某条任务'])
  await ops(harness, { op: 'mutate', question: '同步一下' })
  assert.ok(calls.length >= 1)
  assert.match(calls[0].system, /Removal rule/)
  assert.match(calls[0].system, /NEVER kind="remove"/)
})
