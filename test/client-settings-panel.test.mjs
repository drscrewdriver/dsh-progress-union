/**
 * 真源：src/client/settings-panel.ts —— 「进度板」设置卡本体。
 * 无 configForms scope 时必须显式只读提示（不白屏、不假装能存）；绑定 scope 后表单行出现。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientSource } from './lib/client-module.mjs'

// 组件与 configForms 句柄必须同处一个 bundle 实例，否则绑定对象不是同一个模块状态。
const panel = await loadClientSource(
  "export { ProgressUnionSettings } from './src/client/settings-panel.ts'\nexport { bindUnionConfigForms } from './src/client/settings.ts'",
)

function collect(tree) {
  const types = []
  const labels = []
  const visit = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (typeof node === 'string') { labels.push(node); return }
    if (typeof node !== 'object') return
    const type = node.type
    if (typeof type === 'function') types.push(type.name)
    else if (typeof type === 'string') types.push('tag:' + type)
    const props = node.props || {}
    for (const key of ['label', 'title', 'hint']) if (typeof props[key] === 'string') labels.push(props[key])
    visit(props.children)
    visit(node.children)
  }
  visit(tree)
  return { types, labels }
}

const props = { t: (key) => 'T:' + key }

test('无 configForms scope：显式只读提示 + 保存不可用，不白屏', () => {
  const tree = panel.ProgressUnionSettings(props)
  const { types, labels } = collect(tree)
  assert.ok(types.includes('SettingsCard'), '必须落在宿主设置卡里，实际类型：' + types.slice(0, 8).join(','))
  assert.ok(labels.includes('T:setReadOnly'), '只读标签必须出现')
  assert.ok(labels.includes('T:setNoScope'), '必须给「拿不到配置句柄」的说明')
  assert.equal(labels.includes('T:setLive'), false, '只读态不得自称可写')
})

test('绑定 configForms 后：给可写标签与各组表单行（ops / assistant / observer / todo）', () => {
  const scope = {
    getSnapshot: () => ({ value: {}, writable: true }),
    subscribe: () => () => {},
    set: () => {},
    mutate: () => {},
  }
  panel.bindUnionConfigForms({
    inject(names, fn) {
      assert.deepEqual(names, ['configForms'])
      fn({ configForms: { get: (id) => (id === 'dsh-progress-union' ? scope : undefined) } })
    },
  })
  const { types, labels } = collect(panel.ProgressUnionSettings(props))
  assert.ok(labels.includes('T:setLive'), '可写态标签')
  assert.ok(labels.includes('T:setTopHint'))
  assert.ok(labels.includes('T:setOpsEnabled'))
  assert.ok(labels.includes('T:setObserverEnabled'))
  assert.ok(labels.includes('T:setLlmGroup'), '助手组存在')
  assert.ok(labels.includes('T:setTodoGroup') || labels.includes('T:setTodoHint'), '官方 todo 组存在')
  for (const type of ['SettingsRow', 'SettingsSwitch', 'SettingsSegment', 'SettingsChainEditor']) {
    assert.ok(types.includes(type), '设置卡缺控件 ' + type)
  }
  const rows = types.filter((type) => type === 'SettingsRow').length
  assert.ok(rows >= 10, '表单行数量异常：' + rows)
})
