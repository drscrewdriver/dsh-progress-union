/**
 * 0.7.0 rc.3 验收：R3 侧边栏 LLM 任务操作。
 * validateBoard / validateProposal / buildOpsChain 纯函数 + /ops/providers
 * + /ops 三操作（refine/mutate/ask；validate 只留路由，面板不再放按钮）。
 * 0.7.9 硬约束：模型输出不符格式一律打回重问（最多三轮），绕开半应用；
 * 0.8.0 硬约束：介入范围 = 配置白名单（主路由 + ops.fallbacks），链外一律 403，
 * 未钉定也一律 403，绝不退回宿主主模型；传输失败按链降级。
 * 不新开顶级标签、零新增依赖；
 * origin='ops' 不得让主模型看起来「同步过板」（stepsSinceModel 不归零）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { validateBoard, validateProposal, isLocalRouteName, buildOpsChain, withOpsFeedback, planSlugFromText } = await import('../index.js')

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

async function booted({ config = {}, reply = '{}', calls = [], providers = undefined, models = undefined, cwd = '' } = {}) {
  const llm = {
    ...llmMock(reply, calls),
    ...(providers ? { listProviders: async () => providers } : {}),
    ...(models ? { listModels: typeof models === 'function' ? models : async () => models } : {}),
  }
  const harness = createHarness({
    ...(cwd ? { cwd } : {}),
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      // v0.8.0：ops 的介入范围 = 白名单。默认钉一条 local/qwen（与 llmMock 对得上），
      // 需要测「未钉定」的用例自己把 routeProvider/routeModel 清空。
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
      ...config,
    },
    llm,
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '接数据面', status: 'doing' }, { title: '写面板', percent: 30 }, { title: '补测试' }] },
    { agent: harness.agent },
  )
  return harness
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, body))
  return { status: res.status, json: res.json() }
}

// ── validateBoard（纯函数）──────────────────────────────────────────────

test('validateBoard：合法板通过，接受数组或 {items}', () => {
  const ok = validateBoard([{ id: 'a', title: '甲', status: 'doing', percent: 20, order: 0 }, { id: 'b', title: '乙', status: 'todo', order: 1 }])
  assert.equal(ok.ok, true, ok.errors.join('；'))
  assert.equal(ok.count, 2)
  assert.deepEqual(ok.warnings, [])
  assert.equal(validateBoard({ items: [{ title: '甲' }] }).ok, true)
})

test('validateBoard：硬错逐项拦下（项数/title/status 枚举/done⇒100/percent 越界）', () => {
  assert.equal(validateBoard('nope').ok, false, '非数组必须是硬错')
  const tooMany = validateBoard(Array.from({ length: 61 }, (_, i) => ({ title: 't' + i })))
  assert.match(tooMany.errors.join(' '), /项数 61 超过上限 60/)
  assert.match(validateBoard([{ status: 'doing' }]).errors.join(' '), /缺少 title/)
  assert.match(validateBoard([{ title: '很长的'.repeat(70) }]).errors.join(' '), /title 过长/)
  assert.match(validateBoard([{ title: '甲', status: 'pending-ish' }]).errors.join(' '), /status 非法/)
  assert.match(validateBoard([{ title: '甲', status: 'done', percent: 50 }]).errors.join(' '), /done 但 percent=50/)
  assert.match(validateBoard([{ title: '甲', percent: 140 }]).errors.join(' '), /percent 越界/)
  assert.match(validateBoard([{ title: '甲', order: 'x' }]).errors.join(' '), /order 不是数字/)
  assert.match(validateBoard(['nope']).errors.join(' '), /不是对象/)
})

test('validateBoard：可疑但可写的只进 warnings（空板/重复 title/order 重复/多 doing）', () => {
  const empty = validateBoard([])
  assert.equal(empty.ok, true)
  assert.match(empty.warnings.join(' '), /空板/)
  const dup = validateBoard([{ title: '甲', status: 'doing', order: 0 }, { title: '甲', status: 'doing', order: 0 }])
  assert.equal(dup.ok, true)
  assert.match(dup.warnings.join(' '), /title 与前面重复/)
  assert.match(dup.warnings.join(' '), /order 重复：0/)
  assert.match(dup.warnings.join(' '), /同时 doing 2 项/)
})

// ── validateProposal（模型输出格式门）────────────────────────────────

test('validateProposal：合规输出直接过；thinking 只是展示字段，缺了不打回', () => {
  const state = { items: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] }
  assert.equal(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'doing' }], answer: 'ok' }, 'refine').ok, true)
  assert.equal(validateProposal(state, { changes: [{ kind: 'add', title: '丙' }] }, 'mutate').ok, true, '无 thinking 也必须过')
  assert.equal(validateProposal(state, { board: { changes: [{ kind: 'remove', id: 'b' }] } }, 'mutate').ok, true, '兼容 {board:{changes}} 旧形状')
  assert.equal(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'done' }], answer: '完成' }, 'mutate').ok, true, 'done 不强制带 percent：落盘时由 applyOneChange 补 100')
})

test('validateProposal：吃不下的一律打回（非对象/缺 changes/kind 非枚举/幽灵 id/缺 title/edit 空转/percent 越界）', () => {
  const state = { items: [{ id: 'a', title: '甲' }] }
  const none = validateProposal(state, null, 'refine')
  assert.equal(none.ok, false)
  assert.match(none.errors[0], /不是可解析的 JSON 对象/)
  assert.match(validateProposal(state, { answer: 'x' }, 'refine').errors.join(' '), /缺少 changes 数组/)
  assert.match(validateProposal(state, { changes: ['nope'] }, 'refine').errors.join(' '), /不是对象/)
  assert.match(validateProposal(state, { changes: [{ kind: 'teleport', id: 'a' }] }, 'refine').errors.join(' '), /kind 非法/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'ghost', status: 'done' }] }, 'refine').errors.join(' '), /不在板上/)
  assert.match(validateProposal(state, { changes: [{ kind: 'remove', id: 'ghost' }] }, 'mutate').errors.join(' '), /不在板上/)
  assert.match(validateProposal(state, { changes: [{ kind: 'add', title: '  ' }] }, 'refine').errors.join(' '), /缺少 title/)
  assert.match(validateProposal(state, { changes: [{ kind: 'add', title: '很长的'.repeat(70) }] }, 'refine').errors.join(' '), /title 过长/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a' }] }, 'refine').errors.join(' '), /没有任何要改的字段/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'pending-ish' }] }, 'refine').errors.join(' '), /status 非法/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', percent: 140 }] }, 'refine').errors.join(' '), /percent 越界/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', order: 'x' }] }, 'refine').errors.join(' '), /order 不是数字/)
})

test('validateProposal：条数超上限只截断不打回；ask 只硬要求 answer', () => {  const state = { items: [{ id: 'a', title: '甲' }] }
  const many = { changes: Array.from({ length: 12 }, (_, i) => ({ kind: 'add', title: '拆项 ' + i })) }
  assert.equal(validateProposal(state, many, 'refine').ok, true, '超上限走截断（可部分交付），不因此烧 token 重问')
  assert.equal(validateProposal(state, { changes: [], answer: '  ' }, 'ask').ok, false, 'ask 没 answer 等于没回答')
  assert.equal(validateProposal(state, { changes: [{ kind: 'add', title: '丙' }], answer: '好' }, 'ask').ok, true, 'ask 硬塞 changes 由路由丢弃，不算格式错')
})

// 0.18.2：集合语义的批量 remove 必须过得了格式门——「清理已完成」不要求逐项点名；
// 换个不含集合措辞的指令，同一批 remove 仍然被打回（回退即红）。
test('0.18.2 validateProposal：清理已完成 → 批量 remove done 通过；非集合指令仍按点名判定', () => {
  const state = {
    items: [
      { id: 'p_1', title: '写测试', status: 'done' },
      { id: 'p_2', title: '修文档', status: 'done' },
      { id: 'p_3', title: '进行中', status: 'doing' },
    ],
  }
  const removes = [{ kind: 'remove', id: 'p_1' }, { kind: 'remove', id: 'p_2' }]
  const bulk = validateProposal(state, { changes: removes }, 'mutate', { instruction: '清理已完成' })
  assert.equal(bulk.ok, true, JSON.stringify(bulk.errors))
  const named = validateProposal(state, { changes: removes }, 'mutate', { instruction: '同步一下进度' })
  assert.equal(named.ok, false)
  assert.match(named.errors.join('\n'), /未获授权/)
})

// ── 路由链纯函数（v0.8.0 白名单）───────────────────────────────

test('buildOpsChain：主路由在前、条目按序在后，缺 provider/model 剔除、同串去重', () => {
  const chain = buildOpsChain(
    { provider: 'local-35', model: 'Qwen3.6-35B-A3B' },
    [{ provider: 'local-35', model: 'Qwen3.6-35B-A3B' }, { provider: '', model: 'x' }, { provider: 'strata', model: 'qwen3.8-flash-iq2_xs' }],
    false,
  )
  assert.deepEqual(chain.map((r) => `${r.provider}/${r.model}`), ['local-35/Qwen3.6-35B-A3B', 'strata/qwen3.8-flash-iq2_xs'], '重复与缺 provider 的条目不占位')
  assert.deepEqual(buildOpsChain({ provider: '', model: '' }, [], true), [], '主路由缺失 = 空链（未钉定）')
  assert.deepEqual(buildOpsChain(null, undefined, true), [], '配置形状不对也不抛错')
})

test('buildOpsChain：preferLocal 只重排不删；关掉则严格按配置顺序', () => {
  const primary = { provider: 'deepseek-account', model: 'deepseek-v4-pro' }
  const fallbacks = [{ provider: 'local-35', model: 'Qwen3.6-35B-A3B' }]
  const on = buildOpsChain(primary, fallbacks, true)
  assert.deepEqual(on.map((r) => r.provider), ['local-35', 'deepseek-account'], '本地候选排到链首')
  assert.equal(on.length, 2, '重排不得丢条目')
  assert.deepEqual(buildOpsChain(primary, fallbacks, false).map((r) => r.provider), ['deepseek-account', 'local-35'], '关掉后按配置顺序')
})

test('isLocalRouteName：provider 命名与量化后缀都能命中，云端旗舰不算本地', () => {
  assert.equal(isLocalRouteName('local-35', 'Qwen3.6-35B-A3B'), true, 'provider 名命中')
  assert.equal(isLocalRouteName('strata', 'qwen3.8-flash-iq2_xs'), true, '量化后缀命中')
  assert.equal(isLocalRouteName('ollama', 'llama3.1:8b'), true)
  assert.equal(isLocalRouteName('deepseek-account', 'deepseek-v4-pro'), false, '付费旗舰不得误标为本地')
})

test('withOpsFeedback：无错误时原提示逐字不动，有错误时把原因清单贴回后面', () => {
  assert.equal(withOpsFeedback('BASE', null), 'BASE', '首轮不许改写提示')
  assert.equal(withOpsFeedback('BASE', []), 'BASE')
  const fed = withOpsFeedback('BASE', ['第 1 条 不是对象', '第 2 条 kind 非法'])
  assert.match(fed, /^BASE/, '原提示必须逐字保留在前')
  assert.match(fed, /- 第 1 条 不是对象/)
  assert.match(fed, /- 第 2 条 kind 非法/)
})

// ── /ops/providers ──────────────────────────────────────────────────────

test('providers：候选只来自配置白名单，不再枚举宿主 listProviders', async () => {
  let listed = 0
  const harness = await booted({
    providers: [{ id: 'deepseek-official', models: ['deepseek-v4-pro'] }],
    config: { ops: { enabled: true, routeProvider: 'local-35', routeModel: 'Qwen3.6-35B-A3B', preferLocal: true, fallbacks: [{ provider: 'deepseek-account', model: 'deepseek-v4-pro' }] } },
  })
  const src = harness.ctx.get('llm')
  const origin = src.listProviders
  src.listProviders = async () => { listed += 1; return origin() }
  const res = await callRoute(harness, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })
  const json = res.json()
  assert.equal(json.ok, true)
  assert.equal(json.disabled, false)
  assert.equal(json.unconfigured, false, '钉了主路由就不是未钉定')
  assert.equal(listed, 0, '白名单为准：一个宿主 provider 都不去枚举')
  assert.deepEqual(json.routes.map((r) => `${r.provider}/${r.model}`), ['local-35/Qwen3.6-35B-A3B', 'deepseek-account/deepseek-v4-pro'])
  assert.deepEqual(json.routes.map((r) => r.local), [true, false], '本地/云端标记要随链给出')
  assert.deepEqual(json.providers.map((p) => p.id), ['local-35', 'deepseek-account'], 'providers 仍按 provider 聚合（旧客户端兼容）')
  assert.deepEqual(json.providers[0].models.map((m) => m.id), ['Qwen3.6-35B-A3B'])
  assert.deepEqual(json.default, { provider: 'local-35', model: 'Qwen3.6-35B-A3B' }, '默认就是链首')
  assert.deepEqual(json.host, { provider: 'local', model: 'qwen' }, '宿主当前选择只作展示')

  const bare = await booted({ config: { ops: { enabled: true, routeProvider: '', routeModel: '' } } })
  const j2 = (await callRoute(bare, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })).json()
  assert.equal(j2.unconfigured, true, '链空必须报 unconfigured，而不是只给空数组')
  assert.deepEqual(j2.providers, [])

  const wrong = await callRoute(harness, `${OPS}/providers`, { method: 'POST', url: `${OPS}/providers`, headers: {} })
  assert.equal(wrong.status, 405)
})

test('catalog：链编辑器数据源 = 宿主 provider 目录 + 逐家模型清单 + 已存链原串', async () => {
  let listed = 0
  const harness = await booted({
    providers: [{ id: 'local-35', name: 'local-35' }, { id: 'deepseek-own', name: 'DeepSeek' }],
    models: async (provider) => {
      listed += 1
      return provider === 'local-35'
        ? [{ id: 'Qwen3.6-35B-A3B', name: 'Qwen 3.6 35B' }, { id: 'Qwen3.8-27B' }]
        : [{ id: 'deepseek-flash', name: 'Flash' }]
    },
    config: { ops: { enabled: true, routeProvider: 'local-35', routeModel: 'Qwen3.6-35B-A3B', preferLocal: true, fallbacks: [{ provider: 'deepseek-own', model: 'deepseek-flash' }, { provider: '', model: 'ghost' }] } },
  })
  const get = async () => (await callRoute(harness, `${OPS}/catalog`, { method: 'GET', url: `${OPS}/catalog`, headers: {} })).json()
  const json = await get()
  assert.equal(json.ok, true)
  assert.equal(json.enabled, true)
  assert.equal(json.maxChain, 6, '链长上限要随目录给出，客户端才能拿宿主口径截断')
  assert.deepEqual(json.providers.map((p) => p.id), ['local-35', 'deepseek-own'])
  assert.deepEqual(json.providers[0].models.map((m) => m.id), ['Qwen3.6-35B-A3B', 'Qwen3.8-27B'])
  assert.equal(json.providers[0].models[0].label, 'Qwen 3.6 35B', '无 name 时回退到 id，有 name 用 name')
  assert.equal(json.providers[0].modelsAvailable, true)
  // 回显的是已存配置原串，不是链构建结果：半成品行也要看得见、能修好
  assert.equal(json.chain.fallbacks.length, 2)
  assert.deepEqual(json.chain.fallbacks[1], { provider: '', model: 'ghost' })
  assert.deepEqual(json.routes.map((r) => `${r.provider}/${r.model}`), ['local-35/Qwen3.6-35B-A3B', 'deepseek-own/deepseek-flash'], '生效链那侧仍剔除缺 provider 的行')
  assert.deepEqual(json.host, { provider: 'local', model: 'qwen' }, '宿主当前选择只作展示，不进候选')

  await get()
  assert.equal(listed, 2, '两家 provider 各查一次，第二次开卡命中 TTL 缓存不重打宿主')
  const wrong = await callRoute(harness, `${OPS}/catalog`, { method: 'POST', url: `${OPS}/catalog`, headers: {} })
  assert.equal(wrong.status, 405)
})

test('catalog：宿主不供模型清单或查询报错时回空表并标 modelsAvailable=false', async () => {
  const bare = await booted({ providers: [{ id: 'local-35', name: 'local-35' }] })
  const j1 = (await callRoute(bare, `${OPS}/catalog`, { method: 'GET', url: `${OPS}/catalog`, headers: {} })).json()
  assert.equal(j1.providers.length, 1, 'provider 目录照常给')
  assert.equal(j1.providers[0].modelsAvailable, false, '没 listModels 就得告知客户端降级手输')
  assert.deepEqual(j1.providers[0].models, [])

  let calls = 0
  const boom = await booted({
    providers: [{ id: 'x', name: 'x' }],
    models: async () => { calls += 1; throw new Error('adapter-down') },
  })
  const getBoom = async () => (await callRoute(boom, `${OPS}/catalog`, { method: 'GET', url: `${OPS}/catalog`, headers: {} })).json()
  const j2 = await getBoom()
  assert.equal(j2.providers[0].modelsAvailable, false)
  assert.equal(j2.providers[0].models.length, 0)
  await getBoom()
  assert.equal(calls, 2, '失败不进缓存：下次开卡重试，不把一次报错长挂一分钟')

  const none = await booted({ config: { ops: { enabled: true, routeProvider: '', routeModel: '' } } })
  const j3 = (await callRoute(none, `${OPS}/catalog`, { method: 'GET', url: `${OPS}/catalog`, headers: {} })).json()
  assert.deepEqual(j3.providers, [], '宿主没给 llm 目录面时回空集，客户端全行手输')
  assert.deepEqual(j3.routes, [])
})

test('catalog：ops.enabled=false 时目录与已存链照常回（关闭态也要能编链）', async () => {
  const harness = await booted({
    providers: [{ id: 'local', name: 'local' }],
    models: async () => [{ id: 'qwen', name: 'qwen' }],
    config: { ops: { enabled: false, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] } },
  })
  const json = (await callRoute(harness, `${OPS}/catalog`, { method: 'GET', url: `${OPS}/catalog`, headers: {} })).json()
  assert.equal(json.enabled, false, '开关态单独告知，不影响目录')
  assert.equal(json.providers.length, 1)
  assert.equal(json.chain.routeProvider, 'local', '关闭态下已存链仍可回显可编辑')
})

test('ops.enabled=false：providers 报 disabled 且不枚举宿主、refine/mutate/ask 一律 403，validate 照常可用', async () => {
  let listed = 0
  const harness = await booted({
    config: { ops: { enabled: false } },
    providers: [{ id: 'local', models: ['qwen'] }],
  })
  const src = harness.ctx.get('llm')
  const origin = src.listProviders
  src.listProviders = async () => { listed += 1; return origin() }
  const prov = (await callRoute(harness, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })).json()
  assert.equal(prov.disabled, true, '开关关掉必须告知客户端，而不是只给空数组')
  assert.deepEqual(prov.providers, [])
  assert.equal(listed, 0, '关了就不再打宿主 listProviders')
  for (const op of ['refine', 'mutate', 'ask']) {
    const r = await ops(harness, { sessionId: SESSION, op, question: '拆一下' })
    assert.equal(r.status, 403, `${op} 在 ops.enabled=false 时必须 403`)
    assert.match(r.json.error, /关闭|ops\.enabled/)
  }
  const v = await ops(harness, { sessionId: SESSION, op: 'validate' })
  assert.equal(v.status, 200, 'validate 是零 token 的本地体检，不被开关封掉')
  assert.equal(v.json.ok, true)
})

// ── /ops validate：本地活，不进 LLM ────────────────────────────────────

test('op=validate 纯本地跑，一次 llm 调用都不发', async () => {
  const calls = []
  const harness = await booted({ reply: '{"changes":[]}', calls })
  const r = await ops(harness, { sessionId: SESSION, op: 'validate' })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, false)
  assert.equal(r.json.validation.count, 3)
  assert.equal(calls.length, 0, 'validate 不得花 token')
})

// ── /ops refine / mutate：落盘 + 护栏 ──────────────────────────────────

test('op=refine 合规输出落盘 add+edit(order)：thinking / attempts / 自动体检一并回给客户端', async () => {
  let reply = '{}'
  const calls = []
  const harness = await booted({ calls, reply: () => reply })
  const before = await snapshot(harness)
  const target = before.items.find((i) => i.title === '写面板')
  assert.ok(target, '种子板必须有「写面板」项')
  reply = JSON.stringify({
    thinking: '「写面板」偏粗，拆成数据面与展示面两步',
    changes: [
      { kind: 'add', title: '拆：解析 tool/result', status: 'todo', percent: 0 },
      { kind: 'edit', id: target.id, status: 'doing', percent: 40 },
    ],
    answer: '已按数据面拆成两步',
  })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, true)
  assert.equal(r.json.changes.length, 2)
  assert.equal(r.json.answer, '已按数据面拆成两步')
  assert.equal(r.json.thinking, '「写面板」偏粗，拆成数据面与展示面两步', '思考区要原样透出')
  assert.equal(r.json.attempts, 1, '一次就合规不应重试')
  assert.equal(r.json.validation.ok, true, '落盘后的体检结论随回执自动带回')
  assert.deepEqual(r.json.validation.errors, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'local')
  assert.equal(calls[0].model, 'qwen')
  const after = await snapshot(harness)
  assert.equal(after.items.length, before.items.length + 1)
  assert.equal(after.revision, before.revision + 1)
})

test('输出不符格式（幽灵 id + 空 title）→ 打回重问，第两轮合规才落盘', async () => {
  const seq = [
    JSON.stringify({ changes: [{ kind: 'edit', id: 'not-a-real-id', status: 'done' }, { kind: 'add', title: '' }], answer: 'x' }),
    JSON.stringify({ thinking: '上一条用了板上没有的 id', changes: [{ kind: 'add', title: '拆：校验回写' }], answer: '重新给一版' }),
  ]
  const calls = []
  const harness = await booted({ calls, reply: () => seq.shift() })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.applied, true)
  assert.equal(r.json.attempts, 2, '第一轮必须被打回')
  assert.equal(r.json.changes.length, 1)
  assert.equal(r.json.answer, '重新给一版')
  assert.equal(calls.length, 2, '打回要真的再问一次')
  const second = calls[1].messages[0].content[0].text
  assert.match(second, /不符合校验格式/, '打回时要把原提示与错误清单一起喂回')
  assert.match(second, /不在板上/)
  assert.match(second, /缺少 title/)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision + 1, '不允许半应用：只在合规那一轮落盘')
})

test('三轮都不合规 → 502，一次板都未动', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '{"changes":[{"kind":"teleport","id":"x"}]}' })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 502)
  assert.match(r.json.error, /路由链上没有一条给出可用输出/)
  assert.match(r.json.error, /kind 非法/)
  assert.equal(calls.length, 3, '一次原始 + 两次打回')
  assert.equal((await snapshot(harness)).revision, before.revision, '打回失败不许留痕')
})

test('op=ask 没给 answer 也算不合格，打回一轮后取到回答', async () => {
  const seq = ['{"changes":[]}', '{"thinking":"板上只有一项 doing","changes":[],"answer":"只有「接数据面」在做"}']
  const calls = []
  const harness = await booted({ calls, reply: () => seq.shift() })
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: '现在卡在哪' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.attempts, 2)
  assert.match(r.json.answer, /只有「接数据面」/)
  assert.equal(r.json.thinking, '板上只有一项 doing')
  assert.equal(calls.length, 2)
})

test('op=mutate 能把指令翻成删除（只认板上真 id），并触发 R4 队列提醒', async () => {
  let reply = '{}'
  const harness = await booted({ reply: () => reply })
  const snap = await snapshot(harness)
  const last = snap.items.find((i) => i.title === '补测试')
  reply = JSON.stringify({ changes: [{ kind: 'remove', id: last.id }], answer: '删掉了' })
  const r = await ops(harness, { sessionId: SESSION, op: 'mutate', question: '把补测试删掉' })
  assert.equal(r.json.applied, true)
  assert.equal(r.json.attempts, 1, '只给板上真 id 就是一次过')
  assert.deepEqual(r.json.changes, [{ id: last.id, title: '补测试', removed: true }])
  const after = await snapshot(harness)
  assert.equal(after.items.some((i) => i.title === '补测试'), false)
  // R4：删除是结构性变更 → idle 走 followup 落队列
  const notice = harness.followups.at(-1)
  assert.ok(notice, '结构性变更必须落输入队列')
  assert.equal(notice.source.kind, 'user', 'isHumanSteer 只认 kind=user')
  assert.match(notice.content[0].text, /<progress-major-change rev="\d+">/)
  // 回执必须把「已落队列」告知客户端（/ops 与 /action 同一套门控语义）
  assert.equal(r.json.notified, true, 'ops 落盘的结构性变更必须回执 notified=true')
  assert.equal(r.json.noticeMerged, false)
  const before2 = harness.followups.length
  const other = after.items.find((i) => i.title !== '补测试')
  reply = JSON.stringify({ changes: [{ kind: 'remove', id: other.id }] })
  // 0.18.0 R5：删除必须点名对象，所以这里显式给 id（语义见 intent 护栏）。
  const r2 = await ops(harness, { sessionId: SESSION, op: 'mutate', question: '删除 ' + other.id })
  assert.equal(r2.json.applied, true)
  assert.equal(r2.json.notified, false, '同回合第二次 ops 改板被合并，不得假装新投了一条')
  assert.equal(r2.json.noticeMerged, true, '但必须让客户端知道“本回合已经提醒过”，否则它会另发 wake')
  assert.equal(harness.followups.length, before2, '同回合仍只一条队列消息')
})

test('op=mutate/ask 缺 question、未知 op、缺 sessionId 一律 400', async () => {
  const harness = await booted({ reply: '{"changes":[]}' })
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'mutate' })).status, 400)
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'ask' })).status, 400)
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'teleport' })).status, 400)
  assert.equal((await ops(harness, { sessionId: '', op: 'validate' })).status, 400)
})

test('未钉定模型路由 → 403，一帧 token 都不发', async () => {
  const calls = []
  const harness = await booted({ calls, config: { ops: { enabled: true, routeProvider: '', routeModel: '' } }, reply: '{"changes":[{"kind":"add","title":"x"}]}' })
  const before = await snapshot(harness)
  for (const op of ['refine', 'mutate', 'ask']) {
    const r = await ops(harness, { sessionId: SESSION, op, question: '拆一下' })
    assert.equal(r.status, 403, `${op} 在未钉定路由时必须 403`)
    assert.match(r.json.error, /未钉定模型路由|ops\.fallbacks/)
  }
  assert.equal(calls.length, 0, '未钉定不得发出任何一次模型调用')
  assert.equal((await snapshot(harness)).revision, before.revision, '没钉路由就不许动板')
  // 体检不花 token，与路由无关，仍照常可用
  const v = await ops(harness, { sessionId: SESSION, op: 'validate' })
  assert.equal(v.status, 200)
})

test('选了链外的 provider/model → 403，并把链上候选告知回去', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '{"changes":[]}' })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine', provider: 'deepseek-account', model: 'deepseek-v4-pro' })
  assert.equal(r.status, 403)
  assert.match(r.json.error, /不在 ops 允许范围内/)
  assert.match(r.json.error, /local\/qwen/, '必须把链上真值告知回去，否则用户无从改配置')
  assert.equal(calls.length, 0)
})

test('主路由传输失败 → 沿链降级到下一条，routeIndex 告知降级位次', async () => {
  const calls = []
  const harness = await booted({
    calls,
    config: { ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: false, fallbacks: [{ provider: 'backup', model: 'small' }] } },
    reply: () => (calls.length === 1 ? (() => { throw new Error('assistant-empty') })() : JSON.stringify({ thinking: '主路由挂了，这条顶上', changes: [{ kind: 'add', title: '拆项' }], answer: '已落盘' })),
  })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.applied, true, '主路由传输失败不得直接放弃，要沿链降级')
  assert.equal(r.json.routeIndex, 1, '服务的是链上第二条')
  assert.deepEqual(r.json.route, { provider: 'backup', model: 'small', local: false })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].provider, 'backup')
  assert.equal(calls[1].model, 'small')
  assert.equal((await snapshot(harness)).revision, before.revision + 1)
})

test('全链都拉不出可用输出 → 502，逐条路由的失败原因都告知', async () => {
  const calls = []
  const harness = await booted({
    calls,
    config: { ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: false, fallbacks: [{ provider: 'backup', model: 'small' }] } },
    reply: '纯文本，不是 JSON',
  })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 502)
  assert.match(r.json.error, /路由链上没有一条给出可用输出/)
  assert.match(r.json.error, /local\/qwen：/)
  assert.match(r.json.error, /backup\/small：/)
  assert.equal(calls.length, 6, '两条路由各走满三轮格式打回')
  assert.equal((await snapshot(harness)).revision, before.revision)
})

test('模型乱答（无 JSON）→ 三轮都拉不回来，502 且板不变', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '我觉得可以拆成三步，你先看看代码' })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 502)
  assert.match(r.json.error, /无法解析|没有返回|不是可解析/)
  assert.equal(calls.length, 3, '纯文本回答同样走打回，不是一次就放弃')
  assert.equal((await snapshot(harness)).revision, before.revision)
})

test('模型给超过 8 条改动只应用前 8 条', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ kind: 'add', title: '拆项 ' + i }))
  const harness = await booted({ reply: JSON.stringify({ changes: many, answer: 'ok' }) })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.changes.length, 8)
  assert.equal((await snapshot(harness)).items.length, 3 + 8)
})

// ── ask：只回文本 ──────────────────────────────────────────────────────

test('op=ask 只回文本：模型硬塞 changes 也不落盘', async () => {
  const calls = []
  const harness = await booted({
    calls,
    reply: JSON.stringify({ changes: [{ kind: 'add', title: '不该出现' }], answer: '三项里只有「接数据面」在做' }),
  })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: '现在卡在哪' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, false)
  assert.equal(r.json.changes.length, 0)
  assert.match(r.json.answer, /只有「接数据面」/)
  assert.equal(calls.length, 1)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision, 'ask 绝不改板')
})

test('喂给模型的板必须带 id（否则它无法指认 edit/remove 哪一项）', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '{"changes":[],"answer":"x"}' })
  const snap = await snapshot(harness)
  await ops(harness, { sessionId: SESSION, op: 'refine' })
  const user = calls[0].messages[0].content[0].text
  for (const item of snap.items) assert.ok(user.includes(item.id), `提示里必须含板上项 id ${item.id}`)
  assert.match(user, /<progress-board ids="true">/)
})

// ── origin='ops' 不冒充主模型 ──────────────────────────────────────────

test('ops 落盘不重置 stepsSinceModel：催办仍按原步数报滞后', async () => {
  // 用 full 模式的 synced 档位观测 stepsSinceModel（lean 已按新契约不带 synced）。
  const harness = await booted({ config: { observer: { detail: 'full' } }, reply: JSON.stringify({ changes: [{ kind: 'add', title: '拆项' }], answer: 'ok' }) })
  for (let i = 0; i < 4; i += 1) harness.emit('step/start', {})
  const text = () => harness.contexts.get('progress-union-observer')()
  assert.match(text(), /synced="近期"/, '未跨阈值不再报原始步数（防抖）')
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.applied, true)
  assert.match(text(), /synced="近期"/, '侧边栏 LLM 操作不算「模型已同步」：不得回到「本回合」档位')
})

// ── v0.9.0：计划文档进 ops 原料 ────────────────────────────────────
// 真机反馈：用户写「是否可以对 …\.agents\plans\session-exclusion-gate\tasks.md 任务为纲再细化」，
// 模型答“这属于咨询、不执行”——它确实只拿到板子清单，没有任何文件面。
// 本仓早就有 scanPlan/parseChecklistMarkdown 这套原料机器（给观察者用），ops 必须接上。

test('planSlugFromText：只认 .agents/plans/<slug>/ 形态，反斜杠与正斜杠都吃', () => {
  assert.equal(planSlugFromText('按 E:\\test\\repo\\.agents\\plans\\session-exclusion-gate\\tasks.md 为纲细化'), 'session-exclusion-gate')
  assert.equal(planSlugFromText('看 /home/me/.agents/plans/demo-plan/checklist.md 的第 3 项'), 'demo-plan')
  assert.equal(planSlugFromText('把「做点事」拆细一点'), '', '普通英文词不得被当 slug')
  assert.equal(planSlugFromText('.agents/plans/ab/tasks.md'), 'ab')
})

function mkOpsPlan() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-ops-plan-'))
  const dir = path.join(cwd, '.agents', 'plans', 'demo-plan')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'tasks.md'), '## Phase 1: 做点事\n- [x] t01 第一件事\n- [ ] t02 第二件事\n\n## Phase 2: 收尾\n- [ ] t03 第三件事\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'spec.md'), '# Spec: 演示\n\n## 需求\n- 让 ops 读计划\n', 'utf8')
  return cwd
}

test('v0.9.0：ops ask 把点名的计划未完项喂进助手，并在回执报 grounding', async () => {
  const calls = []
  const cwd = mkOpsPlan()
  const harness = await booted({ cwd, calls, reply: '{"thinking":"按纲","changes":[],"answer":"t02 与 t03 还没做"}' })
  const named = path.join(cwd, '.agents', 'plans', 'demo-plan', 'tasks.md')
  const { status, json } = await ops(harness, { sessionId: SESSION, op: 'ask', question: `按 ${named} 为纲，还剩哪些没做` })
  assert.equal(status, 200, JSON.stringify(json))
  const user = calls[0].messages[0].content[0].text
  assert.ok(user.includes('<plan slug="demo-plan"'), '助手输入必须带计划段')
  assert.ok(user.includes('t02 第二件事') && user.includes('t03 第三件事'), '未完项原文与编号必须进原料')
  assert.ok(!user.includes('t01 第一件事'), '已勾选项不再当未完喂入')
  assert.ok(user.includes('Phase 1: 做点事'), 'Phase 分组要在')
  assert.ok(user.includes('spec 大纲'), 'spec 大纲也要在')
  assert.equal(json.plan.ok, true)
  assert.equal(json.plan.slug, 'demo-plan')
  assert.equal(json.plan.asked, 'demo-plan', '点名要如实回报')
  assert.equal(json.plan.pending, 2)
  assert.equal(json.plan.listed, 2)
})

test('v0.9.0：refine 同样拿到计划段，且指令仍在尾部（模型重尾）', async () => {
  const calls = []
  const cwd = mkOpsPlan()
  const harness = await booted({ cwd, calls, reply: '{"changes":[{"kind":"add","title":"Phase 2 · 拆 t03"}],"answer":"ok"}' })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine', question: `以 ${path.join(cwd, '.agents', 'plans', 'demo-plan', 'tasks.md')} 为纲拆分` })
  assert.equal(r.json.applied, true)
  const user = calls[0].messages[0].content[0].text
  const atPlan = user.indexOf('<plan slug="demo-plan"')
  const atCmd = user.indexOf('用户补充：')
  assert.ok(atPlan > 0, '计划段必须在')
  assert.ok(atCmd > atPlan, `指令要排在计划段之后（plan=${atPlan} cmd=${atCmd}）`)
  assert.ok(user.indexOf('<progress-board') < atPlan, '计划段在板子清单之后、指令之前')
})

test('v0.9.0：planSync=off 时不注入计划段，但动作照常并报 reason=disabled', async () => {
  const calls = []
  const cwd = mkOpsPlan()
  const harness = await booted({
    cwd,
    calls,
    config: { planSync: 'off' },
    reply: '{"thinking":"","changes":[],"answer":"ok"}',
  })
  const named = path.join(cwd, '.agents', 'plans', 'demo-plan', 'tasks.md')
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: `${named} 还剩什么` })
  assert.equal(r.status, 200, '计划面关掉不能连带把 ops 动作打死')
  assert.ok(!calls[0].messages[0].content[0].text.includes('<plan'), 'off 时不得注入计划段')
  assert.equal(r.json.plan.ok, false)
  assert.equal(r.json.plan.reason, 'disabled', '要区分“被关掉”与“点名落空”')
  assert.equal(r.json.plan.asked, 'demo-plan')
})

test('v0.9.0：点名不存在的 slug 时回退自动选，不静默抛错', async () => {
  const calls = []
  const cwd = mkOpsPlan()
  const harness = await booted({ cwd, calls, reply: '{"thinking":"","changes":[],"answer":"ok"}' })
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: `按 ${path.join(cwd, '.agents', 'plans', 'no-such-plan', 'tasks.md')} 细化` })
  assert.equal(r.status, 200)
  const user = calls[0].messages[0].content[0].text
  assert.equal(r.json.plan.asked, 'no-such-plan', '点名原值要留着供面板报信')
  assert.equal(r.json.plan.slug, 'demo-plan', '回退到自动选，不空转')
  assert.ok(user.includes('<plan slug="demo-plan"'), '回退后的原料照样喂')
})
