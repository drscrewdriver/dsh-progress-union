/**
 * 设置面契约守卫（2026-11-26 事故回归）。
 *
 * 1) 设置页字段表单靠 **schema 叶子** 的 `.volatile()` 标记生成：整对象标 volatile
 *    时一个字段都不渲染（客户端也就看不到任何可编辑项）。这里逐叶子断言标记存在。
 * 2) 客户端必须把设置卡注册到 `settings.section` 槽，并通过宿主 `configForms`
 *    句柄读写——否则「bundle 页 / 设置页」都没有配置入口。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { readClientSource } from './lib/client-source.mjs'

const clientSource = readClientSource()

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { Config } = await import('../index.js')

/** 递归收集点分键 → 是否带 volatile 标记。 */
function volatileLeaves(node, prefix = '', out = {}) {
  const inner = node && (node.dict || node.inner)
  if (!inner || typeof inner !== 'object') return out
  for (const [key, child] of Object.entries(inner)) {
    const dotted = prefix ? `${prefix}.${key}` : key
    const meta = (child && child.meta) || {}
    const nested = child && (child.dict || child.inner)
    if (nested && typeof nested === 'object') volatileLeaves(child, dotted, out)
    else out[dotted] = meta.volatile !== undefined
  }
  return out
}

test('Config：assistant / observer 的每个叶子都带 volatile（否则设置页不生成字段）', () => {
  const leaves = volatileLeaves(Config)
  const expected = [
    'protocolHint',
    'assistant.mode',
    'assistant.provider',
    'assistant.model',
    'assistant.baseUrl',
    'assistant.apiKey',
    'assistant.authority',
    'assistant.minIntervalMs',
    // 0.13.0：超时可配 + 大幅不符升级 + 停滞阈值配置化（漏一个就设置页无字段）。
    'assistant.timeoutMs',
    'assistant.autoApply',
    'observer.enabled',
    'observer.detail',
    'observer.maxIdleSteps',
    'observer.maxIdleMs',
    'observer.autoSyncCurrent',
    'observer.heartbeatMaxMs',
    'observer.heartbeatSteps',
    'observer.autoSyncThrottleMs',
    'observer.maxItems',
    'observer.refreshMs',
    'observer.emitSalience',
    'observer.escalateMismatchCount',
    // goal 轮检查点三键：漏一个设置页就没有入口。
    'goalCheckpointSteps',
    'goalCheckpointMode',
    'goalCheckpointHistoryGate',
    'goalAutoSteps',
    'goalMaxRounds',
    'segmentSteps',
    'staleMs',
    'idleEndMs',
    'fileStaleMs',
    'todoSync',
    'todo.maxReconcileIntervalMs',
    'todo.mirrorThrottleMs',
    'todo.maxMirrorItems',
    'wrapUpCompact',
    // v0.7.0 新增面：漏一个叶子就不会出现在宿主表单里，也不会热生效。
    'download.enabled',
    'download.ttlMs',
    'download.showSubBar',
    'download.markBackground',
    'toolGloss.enabled',
    'toolGloss.softNarrate',
    'toolGloss.maxLen',
    'notifyMajorChanges',
    'ops.enabled',
  ]
  for (const key of expected) {
    assert.ok(key in leaves, `缺少配置键 ${key}`)
    assert.equal(leaves[key], true, `${key} 必须是叶子级 .volatile()`)
  }
})

test('Config：外层对象不得自己标 volatile（嵌套 volatile 会被宿主拒绝）', () => {
  for (const key of ['assistant', 'observer', 'todo']) {
    const node = (Config.dict || Config.inner || {})[key]
    assert.ok(node, `缺少 ${key} 节点`)
    assert.equal((node.meta || {}).volatile, undefined, `${key} 这层不能标 volatile`)
  }
})

test('goalMaxRounds：volatile 叶子、默认 25、范围 1..100、表单与 zh/en 文案', () => {
  const leaves = volatileLeaves(Config)
  assert.equal(leaves['goalMaxRounds'], true, 'goalMaxRounds 必须是叶子级 .volatile()')
  const node = (Config.dict || Config.inner || {}).goalMaxRounds
  assert.ok(node, 'Config 必须有 goalMaxRounds 字段')
  assert.equal(node.meta.default, 25)
  assert.equal(node.meta.min, 1)
  assert.equal(node.meta.max, 100)
  const read = (input) => {
    const ref = Config(input).goalMaxRounds
    return ref && typeof ref.get === 'function' ? ref.get() : ref
  }
  assert.equal(read({}), 25)
  assert.equal(read({ goalMaxRounds: 1 }), 1)
  assert.equal(read({ goalMaxRounds: 100 }), 100)
  assert.throws(() => Config({ goalMaxRounds: 0 }), '0 必须被 schema 拒绝')
  assert.throws(() => Config({ goalMaxRounds: 101 }), '101 必须被 schema 拒绝')

  const src = clientSource.replace(/\r\n/g, '\n')
  assert.ok(src.includes("topNumberInput('goalMaxRounds', 25, 1, '轮')"), '设置页必须有 goalMaxRounds 数字输入')
  assert.match(src, /\['staleMs',[^\]]*'goalMaxRounds'[^\]]*\]\.some\(\(k\) => scalarDirty\(k\)\)/, 'goalMaxRounds 必须计入 hasDirty')
  const titles = [...src.matchAll(/setGoalMaxRounds:\s*'([^']*)'/g)].map((m) => m[1])
  const hints = [...src.matchAll(/setGoalMaxRoundsHint:\s*'([^']*)'/g)].map((m) => m[1])
  assert.equal(titles.length, 2, 'setGoalMaxRounds 必须 zh/en 各一份')
  assert.equal(hints.length, 2, 'setGoalMaxRoundsHint 必须 zh/en 各一份')
  assert.ok(titles.every((v) => v.trim().length > 0))
  assert.ok(hints.every((v) => /1–100/.test(v)), '两份提示都要写明范围 1–100')
  assert.deepEqual(titles, ['总目标轮次预算上限', 'Total goal round budget cap'], '标题必须是「总目标轮次预算上限」，不能写成「单目标」')
  assert.ok(hints.every((v) => /edit/.test(v) && /budget <n>/.test(v)), '提示必须说明换目标重算预算与 budget <n> 指定数量调整')
  const goalRowAt = src.indexOf("topNumberInput('goalMaxRounds'")
  const segmentRowAt = src.indexOf("topNumberInput('segmentSteps'")
  assert.ok(segmentRowAt >= 0 && goalRowAt > segmentRowAt, 'goalMaxRounds 必须排在段预算步数之后：本卡最后一行')
})

test('客户端：设置卡双座位（settings.section + plugins.bundle.config）且走 configForms 句柄', () => {
  // fileURLToPath：跨平台取文件路径。`new URL(...).pathname` 在 Linux 上会被
  // `.replace(/^[/]/,'')` 误伤成相对路径（CI 上 ENOENT，本地 Windows 永不暴露）。
  const src = clientSource
  assert.match(src, /registerSettingsSeat\('settings\.section'/, '必须注册 settings.section 槽')
  assert.match(src, /id: 'dsh-progress-union'/, '分节 id 必须固定')
  assert.match(src, /registerSettingsSeat\('plugins\.bundle\.config'/, 'bundle 详情页也要有配置卡（keyed by 包名）')
  assert.match(src, /key: 'dsh-progress-union'/, 'bundle 座位 key 必须是包名')
  assert.match(src, /configForms/, '必须经宿主 configForms 读写配置')
  assert.match(src, /function ProgressUnionSettings\(/, '设置卡组件必须在')
  assert.match(src, /scope\.subscribe/, '设置卡要订阅句柄快照')
  assert.match(src, /function ensureUnionSettingsStyle\(/, '样式要注入 document.head，否则设置页里裸奔')
})

/**
 * v0.7.5 真机回灌：0.7.2 就把 ops.enabled 做成了「整块开关」，但设置卡只渲染
 * assistant/observer/todo 三组——宿主不会为外部插件另生成通用表单，于是这个开关
 * 根本没有用户可达的入口（实测：两个座位都是那 4 组 10 个控件，搜不到 ops）。
 * download 组、toolGloss 组、notifyMajorChanges 同病。这里钉住「有 volatile 就必须有表单」。
 */
test('设置卡：v0.7.0 四组开关真的有表单入口（不能只存 schema）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  for (const call of [
    "switchInput('download', download, 'enabled'",
    "switchInput('download', download, 'showSubBar'",
    "switchInput('download', download, 'markBackground'",
    "numberInput('download', 'ttlMs'",
    "switchInput('toolGloss', toolGloss, 'enabled'",
    "switchInput('toolGloss', toolGloss, 'softNarrate'",
    "numberInput('toolGloss', 'maxLen'",
    "switchInput('ops', ops, 'enabled'",
    "segmentInput('observer', observer, 'detail'",
    "commit('notifyMajorChanges', v)",
    // goal 轮检查点三键：只有 schema 没有表单 = 用户永远改不到。
    "topNumberInput('goalCheckpointSteps'",
    "topNumberInput('goalAutoSteps'",
    "topNumberInput('goalMaxRounds', 25, 1, '轮')",
    "topNumberInput('segmentSteps'",
    "commit('goalCheckpointMode', v)",
    "commit('goalCheckpointHistoryGate', v)",
  ]) {
    assert.ok(src.includes(call), `设置卡缺少表单接线：${call}`)
  }
  // 读值必须按组路由（旧实现写死三元，新组会全读到 observer 的桶里去）。
  assert.match(src, /const buckets = \{ assistant, observer, todo, download, toolGloss, ops \}/, 'readField 需要组查表')
  assert.match(src, /\(buckets\[group\] \|\| observer\)\[key\]/, 'readField 必须走组查表取值')
  // 保存通道也得把新组写回去（不写 = 拨了开关但从未落盘，看着像“配置不下发”）。
  for (const line of [
    "const canMutate = () => Boolean(scope) && typeof scope.mutate === 'function'",
    'const writeOps = async (ops) => {',
    "if (canMutate()) return void writeOps([{ op: 'set', path: [group, key], value: next }])",
    "await writeOps(keys.map((key) => ({ op: 'set', path: [group, key], value: draft[group][key] })))",
  ]) {
    assert.ok(src.includes(line), `写面缺少叶路径接线：${line}`)
  }
  for (const dead of [
    "await commit('ops', { ...ops, ...draft.ops })",
    "await commit('download', { ...download, ...draft.download })",
    "await commit('assistant', { ...assistant, ...draft.assistant })",
  ]) {
    assert.ok(!src.includes(dead), `嵌套组不得再整对象铺回（会被 settings/rejected 拒）：${dead}`)
  }
  // 双语齐（本插件只注册 zh/en，其余语种按设计回退英文）
  assert.equal((src.match(/setOpsEnabled:/g) || []).length, 2, 'setOpsEnabled 需 zh/en 两份')
  assert.equal((src.match(/setDlEnabled:/g) || []).length, 2, 'setDlEnabled 需 zh/en 两份')
})

/**
 * v0.7.6 真机回灌：设置卡此前把嵌套组整对象铺回（scope.set('ops', {...})），
 * 而宿主 ConfigForm.set 只接受顶层标量、Config 的 volatile 又是逐叶子标的，
 * 于是每一次组写都被 settings/rejected 拒（Config field "ops" is not volatile）。
 * 这条把“设置卡实际写的每条路径 ∈ volatile 叶子”钉成回归闸。
 */
test('设置卡：每条写路径必须是 Config 里的 volatile 叶子', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const leaves = volatileLeaves(Config)
  const paths = new Set()
  for (const m of src.matchAll(/(?:switchInput|segmentInput)\('(\w+)',\s*\w+,\s*'(\w+)'/g)) paths.add(`${m[1]}.${m[2]}`)
  for (const m of src.matchAll(/(?:numberInput|textInput|secretInput)\('(\w+)',\s*'(\w+)'/g)) paths.add(`${m[1]}.${m[2]}`)
  // v0.8.1：路由链编辑器直接拼 mutate 的 path 字面量，这类写点以前扫不到——
  // 不补上就等于开了个绕过本闸的后门（新写点必须同样落在 volatile 叶子上）。
  for (const m of src.matchAll(/path:\s*\['(\w+)',\s*'(\w+)'\]/g)) paths.add(`${m[1]}.${m[2]}`)
  for (const m of src.matchAll(/void commit\('(\w+)'/g)) paths.add(m[1])
  // 顶层数字输入按变量 key 走 commit(key,next)，字面量扫描补上，避免绕过 volatile 叶子闸。
  for (const m of src.matchAll(/topNumberInput\('(\w+)'/g)) paths.add(m[1])
  assert.ok(paths.size >= 27, `扫到的写路径只有 ${paths.size} 条，正则可能失效`)
  for (const p of [...paths].sort()) {
    assert.ok(p in leaves, `设置卡要写 ${p}，但 Config 里没这个键`)
    assert.equal(leaves[p], true, `设置卡要写 ${p}，但它不是 volatile 叶子 → 宿主 settings/rejected`)
  }
})

/**
 * v0.8.1：降级链从「只能手写 yml」改成面板可编。本闸钉住四件事：
 * fallbacks 必须是 volatile 叶子（否则编辑器拨了不落盘）；整链一次提交
 * 三个键；不得再开整组铺回的分支；目录拉不到时要能降级手输。
 */
test('v0.8.1：路由链编辑器的写面与降级形态', () => {
  const leaves = volatileLeaves(Config)
  assert.equal(leaves['ops.fallbacks'], true, 'ops.fallbacks 必须是 volatile 叶子，否则面板编不了链')
  assert.equal(leaves['ops'], undefined, 'ops 节本身不得被标 volatile（嵌套 volatile 宿主直接拒）')

  const src = clientSource.replace(/\r\n/g, '\n')
  for (const key of ['routeProvider', 'routeModel', 'fallbacks']) {
    assert.ok(src.includes(`path: ['ops', '${key}']`), `整链提交必须含 ${key} 这一键，不留半截状态`)
  }
  assert.ok(!/void commit\('ops'/.test(src), '嵌套组不得整组铺回（0.7.5 实测会被 settings/rejected 拒）')
  assert.match(src, /fetch\(`\$\{API\}\/ops\/catalog`/, '编辑器必须从宿主目录拉 provider/模型')
  assert.match(src, /bucket\.modelsAvailable === true/, '该家不供模型清单时要降级为手输，不能给一个填不了的空下拉')
  // 真机 0.8.1 实测：手输框只挂 onBlur 不挂 onChange 时，React 把字段当只读，
  // 下一次重渲染就把刚打的字抹回空串（blur 后读回 value=''、链也不动）。
  // 0.12.0：编辑器文案改成 label('x','setOpsChainX') 间接层（辅助链复用同一编辑器、
  // 用自己那套说法），闸仍钉「两个手输框都带 onChange」，但按新形状扫。
  const manualHandlers = src.match(/placeholder: label\('(?:providerManual|modelManual)', 'setOpsChain(?:Provider|Model)Manual'\),\s*\n\s*onChange:/g) || []
  assert.equal(manualHandlers.length, 2, '两个手输框都必须带 onChange（打字走本地草稿，blur 才提交）')
  assert.match(src, /const editRow = \(index, key, value\) => \{\s*setDraft\(/, '打字只写本地草稿，不能逐字符落盘')
  // 预览行必须跟快照重取：只挂 tick 时重取与写盘并发，拿到的是写前快照
  assert.match(src, /\}, \[tick, storedSig\]\)/, '目录重取要同时跟 tick 与快照签名')
  assert.match(src, /rows\.length >= maxChain/, '添加按钮到链长上限要禁用')
  assert.match(src, /const move = \(index, delta\) =>/, '行序必须能在面板调（降级链语义就是顺序）')
  assert.match(src, /chainRowsOf\(props\.ops\)/, '行初值必须从已存配置回显，不能从空表开始')
  assert.ok(!src.includes('setOpsFallbackNote'), '「fallbacks 只能改 yml」的旧说法必须从文案里消失')
  // v0.8.3 真机反馈：用户滚遍设置页后判定「没有主+fallback」——实为卡片默认折叠把编辑器藏了。
  // SettingsCard 的默认值是 `defaultOpen !== false`，即省略才展开；这里钉住不得再写 false。
  assert.match(src, /title: t\('setOpsGroup'\), badge: t\('setOpsBadge'\), hint: t\('setOpsHint'\) \}/, '路由链卡必须默认展开（省略 defaultOpen）')
  assert.ok(!/setOpsGroup'[^}]*defaultOpen: false/.test(src), 'ops 卡不得再默认折叠，主+fallback 要一眼可见')
})

/**
 * v0.8.4 真机回灌：取消折叠只是第一步——卡仍在第 4 张，不滚就看不到；
 * 而 provider 输入框的占位符写的是宿主并不存在的 `local-35b`，用户会把
 * 灰色占位当已存值（本轮我就误判过一次），而 registered + 空 provider
 * 会让 assistantReady() 直接返回 false，观察者静默不跑。
 */
test('设置页：路由链卡排第一，且占位符不误导、未填全要给警示', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  const iOps = src.indexOf("title: t('setOpsGroup')")
  const iLlm = src.indexOf("title: t('setLlmGroup')")
  const iObs = src.indexOf("title: t('setObserverGroup')")
  assert.ok(iOps > 0 && iOps < iLlm && iLlm < iObs, `渲染顺序必须是 ops→LLM→观察者（实得 ops=${iOps} llm=${iLlm} obs=${iObs}）`)
  assert.ok(!src.includes("'local-35b'"), 'provider 占位符不得写宿主不存在的 local-35b')
  // v0.12.0（R6）：registered 模式的 provider 从 textInput 换成 ProviderModelPicker，
  // 但手输降级时仍要用宿主真实注册键 local-35 做占位，不写不存在的键。
  assert.match(src, /providerPlaceholder: 'local-35'/, '降级手输的占位符要用宿主真实注册键 local-35')
  assert.match(src, /mode === 'registered' && \(!String\(readField\('assistant', 'provider', ''\)\)\.trim\(\)/, 'registered 但 provider/model 未填全时必须给警示行')
  assert.match(src, /className: 'dsu-warn-line'/, '警示行要有独立样式（沿用既有琥珀档位，不发明令牌）')
})

/**
 * v0.9.0 真机反馈：换 provider 后 model 仍是上一个 provider 的值，配出
 * provider/model 错配串（调用必失败）。写面闸：provider 的 onChange 不得再走
 * 单字段 patchRow，必须走会同时处理 model 的 pickProviderRow。
 */
test('链编辑器：换 provider 必须同时处理 model（预填或清空，不得留旧值）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.ok(!/patchRow\(index, 'provider'/.test(src), "provider 切换不得再走单字段 patchRow（会留下上一个 provider 的 model）")
  assert.match(src, /onChange: \(e\) => pickProviderRow\(index, e\.target\.value\)/, 'provider 下拉必须走 pickProviderRow')
  assert.match(src, /const pickProviderRow = \(index, value\) => \{[\s\S]{0,400}?model: nextModel/, 'pickProviderRow 必须同时写 model')
  // v0.12.0（R6）：「保留 or 预填第一个」的逻辑抽成公共 pickerModelFor，三处共用同一口径。
  assert.match(src, /const nextModel = pickerModelFor\(providers, value, rows\[index\]\.model\)/, '换家带模型必须走公共 pickerModelFor')
  assert.match(src, /const models = pickerModelsOf\(providers, row\.provider\)/, '行内模型清单与预填逻辑共用同一个源，不能两套口径')
})

/**
 * v0.7.7 真机回灌：0.7.6 修好写面后，页脚出现「已保存」与「有未保存的改动」并存
 * —— 开关拨完即落盘，但乐观草稿仍按「键存在」计脏。脏位必须按值比对。
 */
test('设置卡：拨完即落盘的开关不再留脏（脏位按值比对）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /const dirtyKeys = \(group\) => \{\s*const bucket = buckets\[group\] \|\| \{\}/, 'dirtyKeys 需要拿存储桶做值比对')
  assert.match(src, /\.filter\(\(key\) => draft\[group\]\[key\] !== bucket\[key\]\)/, '脏键必须按「草稿值 ≠ 存值」过滤')
  assert.match(src, /const scalarDirty = \(key\) => Object\.prototype\.hasOwnProperty\.call\(draft, key\) && draft\[key\] !== value\[key\]/, '顶层标量同样按值判脏')
  assert.match(src, /scalarDirty\('todoSync'\) \|\| scalarDirty\('notifyMajorChanges'\)/, 'hasDirty 不得再用「键存在即脏」')
  assert.ok(!src.includes('const dirtyKeys = (group) => Object.keys(draft[group] || {})'), '旧的按键存在判脏必须移除')
})

test('ops 块开关位定期重探，不钉在首帧（热生效无需重挂载）', () => {
  const src = clientSource.replace(/\r\n/g, '\n')
  assert.match(src, /const OPS_POLL_MS = \d+/, '需要有重探间隔常量')
  assert.match(src, /setInterval\(probe, OPS_POLL_MS\)/, '必须真的定时重探 providers 面')
  assert.match(src, /if \(data\.disabled\) \{[\s\S]{0,80}?setOff\(true\)[\s\S]{0,40}?return[\s\S]{0,120}?setOff\(false\)/, '关掉要隐块，改回开要自动复现（不能只置 true）')
  assert.match(src, /if \(primed\.current\) return/, '默认 provider/model 只在首次回填，不覆用户手选')
  assert.match(src, /clearInterval\(timer\)/, '卸载必须收定时器')
})

/* ─────────────────────────────────────────────────────────────────────────
 * v0.12.0（R6）：监控/审查 LLM 配置面的行为断言。
 *
 * 本仓没有 react / react-dom 依赖，前面那些守卫只能读源码文本；R6 要钉的是
 * 「registered 渲染两个 select」「换家自动带模型」「目录 500 降级手输」这类
 * 真实组件行为，文本断不出来。下面这段是一个够用的函数组件渲染器
 * （useState / useEffect / useMemo / useRef / useCallback + 函数组件 + 宿主元素），
 * 在 vm 里按真实宿主形状物化 client.js，再经 ctx.slots.register 取回
 * ProgressUnionSettings 直接挂载。改动被回退（换回两个 textInput）时这些用例必红。
 * ───────────────────────────────────────────────────────────────────────── */

const CLIENT_FILE = fileURLToPath(new URL('../client.js', import.meta.url))
const nothing = () => {}
const tick = () => new Promise((resolve) => setImmediate(resolve))

function sameDeps(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false
  return true
}

function findNodes(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findNodes(child, predicate, out)
  return out
}

function textOf(node) {
  if (!node) return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node.text === 'string') return node.text
  return (node.children || []).map(textOf).join(' ')
}

function createMiniReact() {
  const stateStore = new Map()
  const refStore = new Map()
  const effectStore = new Map()
  let currentPath = ''
  let hookIndex = 0
  let pendingEffects = []
  let dirty = false
  let rendering = false
  let tree = null
  let root = null
  const hookKey = () => `${currentPath}#${hookIndex++}`

  const React = {
    Fragment: '__fragment__',
    createElement(type, props, ...children) {
      const flat = []
      const push = (child) => {
        if (Array.isArray(child)) {
          child.forEach(push)
          return
        }
        if (child === null || child === undefined || child === false || child === true) return
        flat.push(child)
      }
      children.forEach(push)
      return { type, props: props || {}, children: flat }
    },
    useState(initial) {
      const key = hookKey()
      if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? initial() : initial)
      return [stateStore.get(key), (next) => {
        const value = typeof next === 'function' ? next(stateStore.get(key)) : next
        if (Object.is(value, stateStore.get(key))) return
        stateStore.set(key, value)
        dirty = true
        if (!rendering) flush()
      }]
    },
    useEffect(fn, deps) {
      const key = hookKey()
      const prev = effectStore.get(key)
      if (!prev || !deps || !sameDeps(prev.deps, deps)) pendingEffects.push({ key, fn, deps })
    },
    useMemo(factory) {
      return factory()
    },
    useCallback(fn) {
      return fn
    },
    useRef(initial) {
      const key = hookKey()
      if (!refStore.has(key)) refStore.set(key, { current: initial })
      return refStore.get(key)
    },
    Component: class {},
    memo: (component) => component,
    forwardRef: (component) => component,
    createContext: () => ({ Provider: 'provider', Consumer: 'consumer' }),
  }

  function renderNode(node, path) {
    if (node === null || node === undefined || node === false || node === true) return null
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${path}.${index}`)).filter(Boolean)
    if (typeof node === 'string' || typeof node === 'number') return { text: String(node), children: [] }
    if (typeof node.type === 'function') {
      const savedPath = currentPath
      const savedIndex = hookIndex
      currentPath = path
      hookIndex = 0
      const out = node.type({ ...node.props, children: node.children.length === 1 ? node.children[0] : node.children })
      currentPath = savedPath
      hookIndex = savedIndex
      return renderNode(out, `${path}/`)
    }
    const children = []
    node.children.forEach((child, index) => {
      const rendered = renderNode(child, `${path}.${index}`)
      if (Array.isArray(rendered)) rendered.forEach((entry) => entry && children.push(entry))
      else if (rendered) children.push(rendered)
    })
    return { tag: node.type === '__fragment__' ? '#fragment' : String(node.type), props: node.props, children }
  }

  function flushEffects() {
    const effects = pendingEffects
    pendingEffects = []
    for (const effect of effects) {
      const prev = effectStore.get(effect.key)
      if (prev && typeof prev.cleanup === 'function') {
        try {
          prev.cleanup()
        } catch (_error) {
          // 卸载期失败无关紧要
        }
      }
      let cleanup
      try {
        cleanup = effect.fn()
      } catch (_error) {
        cleanup = undefined
      }
      effectStore.set(effect.key, { deps: effect.deps, cleanup })
    }
  }

  function flush() {
    if (rendering) return
    rendering = true
    try {
      let guard = 0
      while (dirty && guard < 50) {
        guard += 1
        dirty = false
        pendingEffects = []
        tree = root ? renderNode(React.createElement(root.type, root.props), 'root') : null
        flushEffects()
      }
    } finally {
      rendering = false
    }
  }

  function mount(Component, props) {
    root = { type: Component, props: props || {} }
    dirty = true
    flush()
    return {
      get tree() {
        return tree
      },
      find(predicate) {
        return findNodes(tree, predicate)
      },
      text() {
        return textOf(tree)
      },
    }
  }

  return { React, mount }
}

function createRuntime(options = {}) {
  const definitions = []
  const dicts = {}
  const seats = new Map()
  const writes = []
  const fetchCalls = []
  const snapshot = { writable: options.writable !== false, value: options.value || {} }
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: () => nothing,
    mutate: async (entries) => {
      for (const entry of Array.isArray(entries) ? entries : [entries]) writes.push(entry)
      return true
    },
    set: async () => true,
  }
  const { React, mount } = createMiniReact()
  const storage = { getItem: () => null, setItem: nothing, removeItem: nothing }
  const windowStub = {
    __ModuleLoader__: { load: (definition) => definitions.push(definition) },
    localStorage: storage,
    sessionStorage: storage,
    addEventListener: nothing,
    removeEventListener: nothing,
    matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
    location: { href: 'http://127.0.0.1/' },
    navigator: { language: 'zh-CN' },
  }
  const documentStub = {
    createElement: () => ({ style: {}, setAttribute: nothing, appendChild: nothing, classList: { add: nothing, remove: nothing } }),
    createTextNode: () => ({}),
    head: { appendChild: nothing, removeChild: nothing },
    body: { appendChild: nothing, removeChild: nothing },
    documentElement: { dataset: {}, style: {} },
    addEventListener: nothing,
    removeEventListener: nothing,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  }
  const sandbox = {
    window: windowStub,
    document: documentStub,
    localStorage: storage,
    sessionStorage: storage,
    navigator: { language: 'zh-CN' },
    fetch: (url, init) => {
      fetchCalls.push(String(url))
      if (typeof options.fetch === 'function') {
        try {
          return Promise.resolve(options.fetch(String(url), init))
        } catch (error) {
          return Promise.reject(error)
        }
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    setImmediate,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail } },
    Event: class { constructor(type) { this.type = type } },
    crypto: { randomUUID: () => 'stub-uuid' },
  }
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  const ctx = {
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : nothing
    },
    get: () => undefined,
    locale: {
      register: (_ns, packs) => {
        Object.assign(dicts, packs || {})
        return nothing
      },
      bind: () => (key) => (dicts.zh || {})[key] || key,
    },
    slots: {
      inject: (_seat, callback) => {
        const dispose = callback()
        return typeof dispose === 'function' ? dispose : nothing
      },
      register: (seat, component) => {
        if (seat && seat.name) seats.set(seat.name, component)
        return nothing
      },
    },
    sidebarRight: { openTab: nothing, focus: nothing, active: () => undefined, isExpanded: () => false, toggleExpanded: nothing, close: nothing },
    sidebarRightTabs: { register: () => nothing },
    sessions: { binding: () => undefined },
    inject: (deps, callback) => {
      if (Array.isArray(deps) && deps.includes('configForms')) return callback({ configForms: { get: () => scope } })
      return callback({})
    },
  }
  const context = vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync(CLIENT_FILE, 'utf8'), context, { filename: 'client.js' })
  const exported = definitions[0].factory((specifier) => (specifier === 'react' ? React : {}))
  exported.apply(ctx)
  return {
    dicts,
    writes,
    fetchCalls,
    window: windowStub,
    mount: (props) => mount(seats.get('settings.section'), props || {}),
    mountSeat: (seat, props) => mount(seats.get(seat), props || {}),
  }
}

const PICKER_CATALOG = {
  maxChain: 6,
  routes: [],
  providers: [
    { id: 'p1', label: 'Provider One', modelsAvailable: true, models: [{ id: 'p1-m1', label: 'P1 M1' }, { id: 'p1-m2', label: 'P1 M2' }] },
    { id: 'p2', label: 'Provider Two', modelsAvailable: true, models: [{ id: 'p2-m1', label: 'P2 M1' }, { id: 'p2-m2', label: 'P2 M2' }] },
  ],
}

function configValue(assistant = {}, ops = {}) {
  return {
    assistant: { mode: 'registered', provider: 'p1', model: 'p1-m1', ...assistant },
    observer: {},
    todo: {},
    download: {},
    toolGloss: {},
    ops: { enabled: true, routeProvider: '', routeModel: '', fallbacks: [], ...ops },
  }
}

const catalogOk = () => ({ ok: true, status: 200, json: async () => PICKER_CATALOG })
const catalogDown = () => ({ ok: false, status: 500, json: async () => null })

function pickerNode(ui, role) {
  return ui.find((node) => node.props && node.props['data-dsu-picker'] === role)[0]
}

test('v0.12.0（R6）：registered 渲染 provider/model 两个下拉，direct 仍手输', async () => {
  const runtime = createRuntime({ value: configValue(), fetch: catalogOk })
  const ui = runtime.mount({})
  await tick()
  const pickers = ui.find((node) => node.props && node.props['data-dsu-picker'])
  assert.deepEqual(pickers.map((node) => node.tag), ['select', 'select'], 'registered 模式下两级都必须是下拉，不再是两个 textInput')
  assert.deepEqual([...new Set(pickers.map((node) => node.props['data-dsu-picker']))].sort(), ['model', 'provider'])
  const provider = pickerNode(ui, 'provider')
  assert.deepEqual(provider.children.map((child) => child.props.value), ['p1', 'p2'], 'provider 选项来自 /ops/catalog（与路由链同源）')
  const model = pickerNode(ui, 'model')
  assert.deepEqual(model.children.map((child) => child.props.value), ['p1-m1', 'p1-m2'], 'model 选项是当前 provider 的清单')
  assert.ok(runtime.fetchCalls.some((url) => url.endsWith('/ops/catalog')), '监控卡挂载时必须拉 /ops/catalog（与路由链同源）')

  const direct = createRuntime({ value: configValue({ mode: 'direct', provider: '', model: 'qwen2.5-3b', baseUrl: 'http://127.0.0.1:8000/v1' }), fetch: catalogOk })
  const directUi = direct.mount({})
  await tick()
  assert.equal(directUi.find((node) => node.props && node.props['data-dsu-picker']).length, 0, 'direct 模式不做注册校验，不给目录下拉')
  assert.ok(directUi.find((node) => node.tag === 'input' && node.props && node.props.placeholder === 'qwen2.5-3b').length >= 1, 'direct 模式 model 仍是手输')
})

test('v0.12.0（R6）：目录 500 → 降级手输 + 可见标记，且不误判「未注册」', async () => {
  const runtime = createRuntime({ value: configValue({ provider: 'ghost', model: 'ghost-m' }), fetch: catalogDown })
  const ui = runtime.mount({})
  await tick()
  const pickers = ui.find((node) => node.props && node.props['data-dsu-picker'])
  assert.deepEqual(pickers.map((node) => node.tag), ['input', 'input'], '目录读不到时两级降级为手输，不白屏也不留填不了的空下拉')
  assert.match(ui.text(), /目录不可用，已切手输/, '降级必须在行内可见')
  assert.doesNotMatch(ui.text(), /未注册：/, '目录读不到不得误判未注册（否则网络抖一下就把合法配置标红）')
  assert.equal(pickerNode(ui, 'provider').props.value, 'ghost', '手输框要回显已存值')
})

test('v0.12.0（R6）：换 provider 后 model 自动变成该家第一个', async () => {
  const runtime = createRuntime({ value: configValue(), fetch: catalogOk })
  const ui = runtime.mount({})
  await tick()
  pickerNode(ui, 'provider').props.onChange({ target: { value: 'p2' } })
  assert.equal(pickerNode(ui, 'provider').props.value, 'p2')
  assert.equal(pickerNode(ui, 'model').props.value, 'p2-m1', '换家后 model 必须是新家第一个，不得留着上一家的 p1-m1')
})

test('v0.12.0（R6）：目录里没有的 provider/model → 字段行内「未注册」，不叠顶部泛化 callout', async () => {
  const runtime = createRuntime({ value: configValue({ provider: 'ghost', model: 'ghost-m' }), fetch: catalogOk })
  const ui = runtime.mount({})
  await tick()
  const text = ui.text()
  assert.match(text, /未注册：Settings → 模型 里没有这个 provider\/model/, '不在目录里必须给字段级提示')
  assert.equal((text.match(/未注册：/g) || []).length, 1, '字段提示只出现一次，不重复')
  assert.doesNotMatch(text, /提供方或模型还没填/, '已填值就不该再出泛化 callout（同一问题不提示两遍）')
  assert.equal(ui.find((node) => node.props && node.props.className === 'dsu-field-error').length, 1, '校验落在字段行内（红字样式）')
  assert.match(text, /ghost · 未注册/, '当前值不在目录里也要作为额外 option 回显并标注')
})

test('v0.12.0（R6）：「用路由链主路由」一键回填，且走与表单相同的写入路径', async () => {
  const runtime = createRuntime({
    value: configValue({ provider: '', model: '' }, { routeProvider: 'p1', routeModel: 'p1-m2' }),
    fetch: catalogOk,
  })
  const ui = runtime.mount({})
  await tick()
  const button = ui.find((node) => node.tag === 'button' && textOf(node) === '用路由链主路由')[0]
  assert.ok(button, '监控卡需要有「用路由链主路由」按钮')
  button.props.onClick()
  await tick()
  assert.equal(pickerNode(ui, 'provider').props.value, 'p1', '按钮把链主路由的 provider 填进监控卡')
  assert.equal(pickerNode(ui, 'model').props.value, 'p1-m2', '按钮把链主路由的 model 填进监控卡')
  const paths = runtime.writes.filter((entry) => entry && entry.path).map((entry) => entry.path.join('.'))
  assert.ok(paths.includes('assistant.provider') && paths.includes('assistant.model'), '写入必须走与设置表单相同的 mutate 叶路径')
})

test('v0.12.0（R6）：新增文案 zh/en 成对，键集不缺', () => {
  const runtime = createRuntime({})
  const zh = runtime.dicts.zh || {}
  const en = runtime.dicts.en || {}
  for (const key of ['setUnregistered', 'setAssistantUnregistered', 'setAssistantCatalogDown', 'setUseRoute']) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh 缺 ${key}`)
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en 缺 ${key}`)
    assert.ok(String(zh[key]).trim() !== '' && String(en[key]).trim() !== '', `${key} 不能是空串`)
  }
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh/en 键集必须一致（缺键会回落成键名）')
})
/* ─────────────────────────────────────────────────────────────────────────
 * 0.12.0：辅助 LLM 的有序回退链（监控卡第二处链编辑器）。
 * 与 ops 链同形态但各自独立：文案可覆盖、写入落 assistant.* 三个键、
 * 快照里的 fallbacks 行数决定编辑器的初始行。
 * ───────────────────────────────────────────────────────────────────────── */

test('0.12.0：监控卡 registered 分支挂出第二处链编辑器，ops 卡文案不受影响', async () => {
  const runtime = createRuntime({
    value: configValue({ fallbacks: [{ provider: 'p2', model: 'p2-m1' }] }, { routeProvider: 'p1', routeModel: 'p1-m1', fallbacks: [{ provider: 'p2', model: 'p2-m2' }] }),
    fetch: catalogOk,
  })
  const ui = runtime.mount({})
  await tick()
  const chains = ui.find((node) => node.props && node.props.className === 'dsu-chain')
  assert.equal(chains.length, 2, 'ops 卡与监控卡各有一处链编辑器（同一份组件、两套文案）')
  const text = ui.text()
  assert.match(text, /模型路由链/, 'ops 卡的标题文案不受 labels 覆盖影响')
  assert.match(text, /回退链/, '监控卡要有自己的回退链标题')
  assert.match(text, /清空回退链/, '监控卡用自己的「清空回退链」，不跟 ops 的「清空链」混')
  assert.match(text, /主路由传输失败才切下一条/, 'hint 要说清切换时机（传输失败才切）')
  assert.match(text, /与「模型路由链」互相独立/, 'hint 要说明两条链互不影响')
  // 行初值各按各的配置回显：ops = 主路由 + 1 条回退，assistant = 主路由 + 1 条回退 = 共 4 行
  const rows = ui.find((node) => node.props && node.props.className === 'dsu-chain-row')
  assert.equal(rows.length, 4, '两张卡的编辑行各按各的配置回显（不得串链）')
})

test('0.12.0：commitAssistantChain 一次写 assistant 的三个键，不留半截状态', async () => {
  const runtime = createRuntime({
    value: configValue({ fallbacks: [{ provider: 'p2', model: 'p2-m1' }] }),
    fetch: catalogOk,
  })
  const ui = runtime.mount({})
  await tick()
  const clear = ui.find((node) => node.tag === 'button' && textOf(node) === '清空回退链')[0]
  assert.ok(clear, '监控卡要有自己的「清空回退链」按钮（与 ops 的「清空链」区分开）')
  clear.props.onClick()
  await tick()
  const paths = runtime.writes.filter((entry) => entry && entry.path).map((entry) => entry.path.join('.'))
  for (const key of ['assistant.provider', 'assistant.model', 'assistant.fallbacks']) {
    assert.ok(paths.includes(key), `整链提交必须含 ${key}，否则会出现「主路由改了、回退链还是旧的」`)
  }
  const fallbacksWrite = runtime.writes.filter((entry) => entry && entry.path && entry.path.join('.') === 'assistant.fallbacks').pop()
  // 跨 realm 的数组在 strict deepEqual 下原型不同，按内容断言
  assert.equal(Array.isArray(fallbacksWrite.value), true, 'fallbacks 必须写数组')
  assert.equal(fallbacksWrite.value.length, 0, '清空链后 fallbacks 落空数组')
  assert.ok(!paths.includes('ops.routeProvider'), '改辅助链不得顺手动 ops 链')
})

test('0.12.0：direct 模式不挂回退链编辑器', async () => {
  const runtime = createRuntime({
    value: configValue({ mode: 'direct', provider: '', model: 'qwen2.5-3b', baseUrl: 'http://127.0.0.1:8000/v1' }),
    fetch: catalogOk,
  })
  const ui = runtime.mount({})
  await tick()
  assert.equal(ui.find((node) => node.props && node.props.className === 'dsu-chain').length, 1, 'direct 模式只有 ops 卡那一处链编辑器')
  assert.doesNotMatch(ui.text(), /清空回退链/, 'direct 端点自建、无目录，不该出现辅助回退链')
  assert.doesNotMatch(ui.text(), /与「模型路由链」互相独立/)
})

test('0.12.0：辅助链文案 zh/en 成对且非空', () => {
  const runtime = createRuntime({})
  const zh = runtime.dicts.zh || {}
  const en = runtime.dicts.en || {}
  for (const key of ['setAssistantChain', 'setAssistantChainHint', 'setAssistantChainPrimary', 'setAssistantChainAdd', 'setAssistantChainClear', 'setAssistantChainEmpty', 'setAssistantChainMax']) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh 缺 ${key}`)
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en 缺 ${key}`)
    assert.ok(String(zh[key]).trim() !== '' && String(en[key]).trim() !== '', `${key} 不能是空串`)
  }
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh/en 键集必须一致')
})

/* progress-union-settings-star-and-ladder task_3：设置卡 star 挂载点。
 * 挂载点必须是 `key: 'dsh-star-settings'` 的宿主节点（不是文本），ref 幂等；
 * 删掉 client.js 里那 5 行挂载节点 → 本组用例必红。 */
test('R1/R2：设置卡返回树含 dsh-star-settings 挂载点', async () => {
  const runtime = createRuntime({ value: configValue(), fetch: catalogOk })
  const ui = runtime.mount({})
  await tick()
  const nodes = ui.find((node) => node.props && node.props.key === 'dsh-star-settings')
  assert.equal(nodes.length, 1, '设置卡必须渲染唯一的 dsh-star-settings 挂载点')
  assert.equal(nodes[0].tag, 'div', '挂载点应是 div 容器')
  assert.equal(typeof nodes[0].props.ref, 'function', '挂载点必须用 ref 挂载（本仓无 react 依赖）')
})

test('R2：dsh-star-settings 的 ref 把 star 面板挂进容器，且重复调用幂等', async () => {
  const runtime = createRuntime({ value: configValue(), fetch: catalogOk })
  const ui = runtime.mount({})
  await tick()
  const node = ui.find((n) => n.props && n.props.key === 'dsh-star-settings')[0]
  assert.ok(node, '缺 dsh-star-settings 挂载点')

  // 迷你 DOM 下把 window.__StarPanel 打桩计数（真实 mount 需要完整 document）。
  let mounts = 0
  const star = { className: 'dsh-star-foot' }
  runtime.window.__StarPanel = { mount: () => { mounts += 1; return star } }
  const container = { firstChild: null, appendChild(child) { this.firstChild = child } }

  node.props.ref(container)
  assert.equal(mounts, 1, 'ref 必须调用 window.__StarPanel.mount() 一次')
  assert.equal(container.firstChild, star, 'ref 必须把 star 面板 append 进挂载点')

  node.props.ref(container)
  assert.equal(mounts, 1, '已有子节点时不得重复挂载（幂等守卫 !n.firstChild）')

  delete runtime.window.__StarPanel
  const noPanel = { firstChild: null, appendChild() { throw new Error('无 __StarPanel 时不得挂载') } }
  node.props.ref(noPanel)
  assert.equal(noPanel.firstChild, null, '无 __StarPanel 时 ref 必须静默跳过')
})

test('R1：bundle 详情页配置卡（plugins.bundle.config）渲染同一个 star 挂载点', async () => {
  const runtime = createRuntime({ value: configValue(), fetch: catalogOk })
  const card = runtime.mountSeat('plugins.bundle.config', {})
  await tick()
  const nodes = card.find((node) => node.props && node.props.key === 'dsh-star-settings')
  assert.equal(nodes.length, 1, 'bundle 卡与主设置页共用组件，必须同样渲染 star 挂载点')
})
