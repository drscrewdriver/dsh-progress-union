/**
 * 0.12.1 验收：辅助/ops LLM 失败诊断日志。
 * 用户现场：ops 路由链全挂时只剩一句「调用失败（This operation was aborted）｜
 * （assistant-empty）」，没有日志 → 无从判断是超时、空响应还是适配器崩溃。
 * 本套断言：
 *  - 传输层失败落 assistant-*.jsonl（phase/route/耗时/abort/错误/响应头尾）；
 *  - 整条链失败再落 ops-chain-*.jsonl（每条路由的尝试次数、transport、格式打回原因）；
 *  - 日志绝不包含 apiKey；
 *  - diagLog=off 与测试进程默认（无 diagRoot）都不落盘。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

const OPS = '/progress-union/ops'

function booted({ config = {}, llm } = {}) {
  return createHarness({
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0, timeoutMs: 20000 },
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
      ...config,
    },
    llm,
  })
}

async function enabled(harness) {
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '接数据面', status: 'doing' }, { title: '写面板' }] },
    { agent: harness.agent },
  )
  return harness
}

function diagDir(root) {
  return path.join(root, 'progress-union-diag')
}

function readRecords(root, prefix) {
  const dir = diagDir(root)
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const name of fs.readdirSync(dir).filter((n) => n.startsWith(prefix))) {
    for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      out.push(JSON.parse(line))
    }
  }
  return out
}

test('ops 链全挂：落传输层 + 链级两条记录，含 abort/attempts/无 apiKey', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-root-'))
  const llm = {
    // 模拟宿主适配器在超时/中断时抛出的真实错误文案
    async *stream() {
      yield* []
      throw new Error('This operation was aborted')
    },
  }
  const harness = await booted({ config: { diagRoot: root }, llm })
  await enabled(harness)
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, op: 'ask', question: '下一步做什么', provider: 'local', model: 'qwen' }))
  assert.equal(res.status, 502, '全链失败必须是 502')

  const transport = readRecords(root, 'assistant-')
  assert.equal(transport.length, 1, '每条路由的传输失败各记一条')
  const rec = transport[0]
  assert.equal(rec.phase, 'ops-ask')
  assert.equal(rec.route.provider, 'local')
  assert.equal(rec.route.model, 'qwen')
  assert.equal(rec.route.hasApiKey, false)
  assert.equal(rec.error.message, 'This operation was aborted')
  assert.ok(rec.elapsedMs >= 0)
  assert.equal(typeof rec.request.userHead, 'string')

  const chain = readRecords(root, 'ops-chain-')
  assert.equal(chain.length, 1, '链级现场只记一条')
  assert.equal(chain[0].op, 'ask')
  assert.deepEqual(chain[0].chain, [{ provider: 'local', model: 'qwen' }])
  assert.equal(chain[0].attempts.length, 1)
  assert.equal(chain[0].attempts[0].transport, 'This operation was aborted')
  assert.match(chain[0].failures[0], /调用失败（This operation was aborted）/)

  // 密钥绝不落盘
  const raw = fs.readFileSync(path.join(diagDir(root), fs.readdirSync(diagDir(root))[0]), 'utf8')
  assert.ok(!raw.includes('sekret'), '日志不得包含 apiKey 明文')
})

test('空响应：assistant-empty 记录带 finish reason 与响应长度', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-root-'))
  const llm = {
    async *stream() {
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const harness = await booted({ config: { diagRoot: root }, llm })
  await enabled(harness)
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, op: 'ask', question: '看看', provider: 'local', model: 'qwen' }))
  assert.equal(res.status, 502)

  const rec = readRecords(root, 'assistant-')[0]
  assert.equal(rec.error.message, 'assistant-empty')
  assert.equal(rec.finishReason, 'stop')
  assert.equal(rec.response.chars, 0)
})

test('diagLog=off：一条都不写', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-root-'))
  const llm = { async *stream() { yield* []; throw new Error('boom') } }
  const harness = await booted({ config: { diagRoot: root, diagLog: 'off' }, llm })
  await enabled(harness)
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, op: 'ask', question: '看看', provider: 'local', model: 'qwen' }))
  assert.equal(res.status, 502)
  assert.equal(fs.existsSync(diagDir(root)), false, 'off 时不得创建诊断目录')
})

test('测试进程无 diagRoot：默认不落盘（不污染真实 DSH_HOME）', async () => {
  const llm = { async *stream() { yield* []; throw new Error('boom') } }
  const harness = await booted({ llm })
  await enabled(harness)
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, op: 'ask', question: '看看', provider: 'local', model: 'qwen' }))
  assert.equal(res.status, 502)
  assert.equal(fs.existsSync(path.join(process.env.DSH_HOME, 'progress-union-diag')), false)
})

test('/progress diag：命令能列出最近记录并给目录', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-diag-root-'))
  const llm = { async *stream() { yield* []; throw new Error('boom') } }
  const harness = await booted({ config: { diagRoot: root }, llm })
  await enabled(harness)
  await callRoute(harness, OPS, jsonReq('POST', OPS, { sessionId: SESSION, op: 'ask', question: '看看', provider: 'local', model: 'qwen' }))
  const command = harness.commandMap.get('progress')
  const out = command.handler({ agent: harness.agent, rawInput: 'diag 3' })
  assert.equal(out.kind, 'success')
  assert.match(out.text, /诊断目录/)
  assert.match(out.text, /ops-ask/)
  assert.match(out.text, /boom/)
})
