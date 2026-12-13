/**
 * 0.18.0 R3：ops 板面全量可见。
 * 三层渲染（相关命中 → order 填额度 → 省略行列 id）、字符预算、runOps 回执 board 收据、
 * 问询只读自述。旧版 cap=24 会把 106 项板的第 56 项整项切掉，这里逐条钉死。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-board-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')

const OPS = '/progress-union/ops'

function llmMock(reply, calls) {
  return {
    async *stream(options) {
      if (calls) calls.push(options)
      yield { type: 'text-delta', text: typeof reply === 'function' ? reply() : reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function boot({ reply = '{}', calls = [] } = {}) {
  const harness = createHarness({
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'union-board-cwd-')),
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
    },
    llm: llmMock(reply, calls),
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  return harness
}

async function seed(harness, titles) {
  const update = harness.toolMap.get('progress_update').definition.execute
  for (let i = 0; i < titles.length; i += 50) {
    const changes = titles.slice(i, i + 50).map((title) => ({ title }))
    const r = await update({ changes }, { agent: harness.agent })
    assert.equal(r.ok, true, JSON.stringify(r.error || r))
  }
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, body))
  return res.json()
}

const ASK = JSON.stringify({ answer: '板上推进正常。', changes: [] })
const FILLER = '逐条核对批处理说明文字并回填证据链'
const promptOf = (calls, i = 0) => calls[i].messages[0].content[0].text

test('renderOpsBoard：106 项板不再被 24 项下限切掉（order 55 的 B9 必须出现在 prompt）', async () => {
  const calls = []
  const h = await boot({ reply: ASK, calls })
  const titles = Array.from({ length: 106 }, (_, i) => (i === 55 ? 'B9 全量可见' : `批处理项 ${i + 1}`))
  await seed(h, titles)
  const snap = await snapshot(h)
  assert.equal(snap.items.length, 106)
  const target = snap.items.find((item) => item.title === 'B9 全量可见')
  assert.ok(target, 'B9 项应已落板')
  const r = await ops(h, { sessionId: SESSION, op: 'ask', question: '整体进度如何' })
  const prompt = promptOf(calls)
  assert.ok(prompt.includes('B9 全量可见'), '长板里 order 55 的项必须还在（旧版 cap=24 会切掉）')
  assert.ok(prompt.includes(target.id), '板面必须带 id，模型才能指认')
  assert.deepEqual(r.board, { total: 106, listed: 106, omitted: 0 }, '106 项应全部列出')
})

test('相关命中注入：问 B9 必含 B9，无关问题不扩总字符', async () => {
  const calls = []
  const h = await boot({ reply: ASK, calls })
  const titles = Array.from({ length: 200 }, (_, i) => (i === 180 ? `B9 深埋在板尾 ${FILLER}` : `滚动项 ${i + 1} ${FILLER}`))
  await seed(h, titles)
  const snap = await snapshot(h)
  const deep = snap.items.find((item) => item.title.startsWith('B9'))
  await ops(h, { sessionId: SESSION, op: 'ask', question: 'B9 这项现在怎样了' })
  await ops(h, { sessionId: SESSION, op: 'ask', question: '整体进度大概如何' })
  const related = promptOf(calls, 0)
  const plain = promptOf(calls, 1)
  assert.ok(related.includes(deep.title), '问题点名 B9 时，被预算切掉的项必须强制入选')
  assert.ok(related.includes(deep.id))
  assert.equal(plain.includes('B9'), false, '无关问题不做相关注入')
  const delta = Math.abs(related.length - plain.length)
  assert.ok(delta <= 400, `相关注入只占相关项那几行，不许把整板拉长（delta=${delta}）`)
  assert.ok(plain.length < 14000, `板面必须受字符预算约束（实际 ${plain.length}）`)
})

test('省略项列表：K>0 时必须出现「…省略 K 项：<id,key>」且 id 可指认', async () => {
  const calls = []
  const h = await boot({ reply: ASK, calls })
  await seed(h, Array.from({ length: 200 }, (_, i) => `滚动项 ${i + 1} ${FILLER}`))
  const snap = await snapshot(h)
  const r = await ops(h, { sessionId: SESSION, op: 'ask', question: '整体进度如何' })
  const prompt = promptOf(calls)
  assert.ok(r.board.omitted > 0, '200 项长标题板必须触发省略')
  assert.equal(r.board.total, 200)
  assert.equal(r.board.listed + r.board.omitted, r.board.total)
  const line = prompt.split('\n').find((row) => row.startsWith('…省略 '))
  assert.ok(line, '省略行必须出现')
  assert.match(line, new RegExp(`^…省略 ${r.board.omitted} 项：`))
  const tail = snap.items[snap.items.length - 1]
  assert.ok(line.includes(tail.id), '被省略项必须列出 id')
  assert.equal(prompt.split(tail.id).length - 1, 1, '省略项的 id 只出现在省略行里')
})

test('runOps 回执带 board 收据（ask / 无改动 / 已落盘三处）', async () => {
  const calls = []
  const h = await boot({ reply: ASK, calls })
  await seed(h, ['甲', '乙', '丙'])
  const ask = await ops(h, { sessionId: SESSION, op: 'ask', question: '做到哪了' })
  assert.deepEqual(ask.board, { total: 3, listed: 3, omitted: 0 })
  const idle = await ops(h, { sessionId: SESSION, op: 'mutate', question: '看看就好' })
  const reply = JSON.stringify({ thinking: '补一项', changes: [{ kind: 'add', title: '丁' }], answer: '已加' })
  assert.equal(idle.applied, false)
  // 换一条会落盘的回复
  const h2 = await boot({ reply, calls: [] })
  await seed(h2, ['甲', '乙', '丙'])
  const applied = await ops(h2, { sessionId: SESSION, op: 'mutate', question: '加一项丁' })
  assert.equal(applied.applied, true)
  assert.deepEqual(applied.board, { total: 3, listed: 3, omitted: 0 }, '收据描述的是喂给模型的那块板（落盘前）')
  assert.equal((await snapshot(h2)).items.length, 4, '落盘后板确实多了一项')
})

test('ask 回执自报只读；指令含动作动词时提示改用 mutate', async () => {
  const h = await boot({ reply: ASK })
  await seed(h, ['甲', '乙'])
  const plain = await ops(h, { sessionId: SESSION, op: 'ask', question: '做到哪了' })
  assert.match(plain.answer.split('\n')[0], /只读问询/)
  assert.match(plain.answer.split('\n')[0], /按指令改板/)
  const pointing = await ops(h, { sessionId: SESSION, op: 'ask', question: '把甲改成 done' })
  assert.match(pointing.answer, /mutate|按指令改板/, '要落板的措辞必须给出改板出口')
  assert.equal(pointing.applied, false)
})
