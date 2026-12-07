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
import { fileURLToPath } from 'node:url'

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
    'assistant.autoApply',
    'observer.enabled',
    'observer.detail',
    'observer.maxIdleSteps',
    'observer.maxIdleMs',
    'observer.autoSyncCurrent',
    'observer.autoSyncThrottleMs',
    'observer.maxItems',
    'observer.refreshMs',
    'observer.emitSalience',
    'todoSync',
    'todo.maxReconcileIntervalMs',
    'todo.mirrorThrottleMs',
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

test('客户端：设置卡双座位（settings.section + plugins.bundle.config）且走 configForms 句柄', () => {
  // fileURLToPath：跨平台取文件路径。`new URL(...).pathname` 在 Linux 上会被
  // `.replace(/^[/]/,'')` 误伤成相对路径（CI 上 ENOENT，本地 Windows 永不暴露）。
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8')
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
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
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
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const leaves = volatileLeaves(Config)
  const paths = new Set()
  for (const m of src.matchAll(/(?:switchInput|segmentInput)\('(\w+)',\s*\w+,\s*'(\w+)'/g)) paths.add(`${m[1]}.${m[2]}`)
  for (const m of src.matchAll(/(?:numberInput|textInput|secretInput)\('(\w+)',\s*'(\w+)'/g)) paths.add(`${m[1]}.${m[2]}`)
  // v0.8.1：路由链编辑器直接拼 mutate 的 path 字面量，这类写点以前扫不到——
  // 不补上就等于开了个绕过本闸的后门（新写点必须同样落在 volatile 叶子上）。
  for (const m of src.matchAll(/path:\s*\['(\w+)',\s*'(\w+)'\]/g)) paths.add(`${m[1]}.${m[2]}`)
  for (const m of src.matchAll(/void commit\('(\w+)'/g)) paths.add(m[1])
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

  const src = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  for (const key of ['routeProvider', 'routeModel', 'fallbacks']) {
    assert.ok(src.includes(`path: ['ops', '${key}']`), `整链提交必须含 ${key} 这一键，不留半截状态`)
  }
  assert.ok(!/void commit\('ops'/.test(src), '嵌套组不得整组铺回（0.7.5 实测会被 settings/rejected 拒）')
  assert.match(src, /fetch\(`\$\{API\}\/ops\/catalog`/, '编辑器必须从宿主目录拉 provider/模型')
  assert.match(src, /bucket\.modelsAvailable === true/, '该家不供模型清单时要降级为手输，不能给一个填不了的空下拉')
  // 真机 0.8.1 实测：手输框只挂 onBlur 不挂 onChange 时，React 把字段当只读，
  // 下一次重渲染就把刚打的字抹回空串（blur 后读回 value=''、链也不动）。
  const manualHandlers = src.match(/placeholder: t\('setOpsChain(?:Provider|Model)Manual'\),\s*\n\s*onChange:/g) || []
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
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const iOps = src.indexOf("title: t('setOpsGroup')")
  const iLlm = src.indexOf("title: t('setLlmGroup')")
  const iObs = src.indexOf("title: t('setObserverGroup')")
  assert.ok(iOps > 0 && iOps < iLlm && iLlm < iObs, `渲染顺序必须是 ops→LLM→观察者（实得 ops=${iOps} llm=${iLlm} obs=${iObs}）`)
  assert.ok(!src.includes("'local-35b'"), 'provider 占位符不得写宿主不存在的 local-35b')
  assert.match(src, /textInput\('assistant', 'provider', '', 'local-35'\)/, '占位符要用宿主真实注册键 local-35')
  assert.match(src, /mode === 'registered' && \(!String\(readField\('assistant', 'provider', ''\)\)\.trim\(\)/, 'registered 但 provider/model 未填全时必须给警示行')
  assert.match(src, /className: 'dsu-warn-line'/, '警示行要有独立样式（沿用既有琥珀档位，不发明令牌）')
})

/**
 * v0.9.0 真机反馈：换 provider 后 model 仍是上一个 provider 的值，配出
 * provider/model 错配串（调用必失败）。写面闸：provider 的 onChange 不得再走
 * 单字段 patchRow，必须走会同时处理 model 的 pickProviderRow。
 */
test('链编辑器：换 provider 必须同时处理 model（预填或清空，不得留旧值）', () => {
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/patchRow\(index, 'provider'/.test(src), "provider 切换不得再走单字段 patchRow（会留下上一个 provider 的 model）")
  assert.match(src, /onChange: \(e\) => pickProviderRow\(index, e\.target\.value\)/, 'provider 下拉必须走 pickProviderRow')
  assert.match(src, /const pickProviderRow = \(index, value\) => \{[\s\S]{0,400}?model: nextModel/, 'pickProviderRow 必须同时写 model')
  assert.match(src, /held && list\.some\(\(m\) => m\.id === held\) \? held : \(list\.length \? list\[0\]\.id : ''\)/, '保留条件：新 provider 清单里有则留，否则预填第一个，拿不到清单则清空')
  assert.match(src, /const models = modelsOf\(row\.provider\)/, '行内模型清单与预填逻辑共用同一个源，不能两套口径')
})

/**
 * v0.7.7 真机回灌：0.7.6 修好写面后，页脚出现「已保存」与「有未保存的改动」并存
 * —— 开关拨完即落盘，但乐观草稿仍按「键存在」计脏。脏位必须按值比对。
 */
test('设置卡：拨完即落盘的开关不再留脏（脏位按值比对）', () => {
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /const dirtyKeys = \(group\) => \{\s*const bucket = buckets\[group\] \|\| \{\}/, 'dirtyKeys 需要拿存储桶做值比对')
  assert.match(src, /\.filter\(\(key\) => draft\[group\]\[key\] !== bucket\[key\]\)/, '脏键必须按「草稿值 ≠ 存值」过滤')
  assert.match(src, /const scalarDirty = \(key\) => Object\.prototype\.hasOwnProperty\.call\(draft, key\) && draft\[key\] !== value\[key\]/, '顶层标量同样按值判脏')
  assert.match(src, /scalarDirty\('todoSync'\) \|\| scalarDirty\('notifyMajorChanges'\)/, 'hasDirty 不得再用「键存在即脏」')
  assert.ok(!src.includes('const dirtyKeys = (group) => Object.keys(draft[group] || {})'), '旧的按键存在判脏必须移除')
})

test('ops 块开关位定期重探，不钉在首帧（热生效无需重挂载）', () => {
  const file = fileURLToPath(new URL('../client.js', import.meta.url))
  const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /const OPS_POLL_MS = \d+/, '需要有重探间隔常量')
  assert.match(src, /setInterval\(probe, OPS_POLL_MS\)/, '必须真的定时重探 providers 面')
  assert.match(src, /if \(data\.disabled\) \{[\s\S]{0,80}?setOff\(true\)[\s\S]{0,40}?return[\s\S]{0,120}?setOff\(false\)/, '关掉要隐块，改回开要自动复现（不能只置 true）')
  assert.match(src, /if \(primed\.current\) return/, '默认 provider/model 只在首次回填，不覆用户手选')
  assert.match(src, /clearInterval\(timer\)/, '卸载必须收定时器')
})