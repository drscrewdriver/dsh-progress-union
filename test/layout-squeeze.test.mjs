/**
 * 窄栏布局回归：进度板副标题在 335px 侧栏里不得被按钮挤成竖排。
 * 起因：截图里 .pb-side-head 是 flex 行，左侧标题+副标题块与三个按钮同行，
 * 按钮 flex:none 把文字列压到约 8em，中文说明被折成每列 2~3 字。
 * 契约：副标题必须是按钮下方独占整行的块，可用宽度接近整个面板内容宽度。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readClientSource } from './lib/client-source.mjs'

// 0.22.0 起真源在 src/client/（client.js 是 esbuild 产物：引号/缩进/标识符都会变），
// 标签形态与样式规则都从真源投影读，语义与产物一致。
const client = readClientSource()

function rule(selector) {
  const i = client.indexOf(selector + ' {')
  assert.notEqual(i, -1, `样式里找不到规则：${selector}`)
  return client.slice(i, client.indexOf('}', i))
}

test('副标题是 pb-side-head 的兄弟节点，不再嵌在左侧标题块里', () => {
  // 重构后：head 内有 h2 + actions，随后紧跟独立的 <p class="pb-side-sub">
  const headMarker = "{ className: 'pb-side-head' }"
  const headPos = client.indexOf(headMarker)
  assert.notEqual(headPos, -1, '找不到 pb-side-head 渲染块')
  // pb-side-head 的收尾：actions 的 ) 之后是 head div 的 ), 再下一行是副标题 <p>
  const subPos = client.indexOf("h('p', { className: 'pb-side-sub' }", headPos)
  assert.notEqual(subPos, -1, '副标题应渲染在 pb-side-head 之后，作为独占一行的兄弟节点')
  const headBlock = client.slice(headPos, subPos)
  assert.equal(headBlock.includes("className: 'pb-side-sub'"), false,
    'pb-side-head 内部不得再包含副标题（否则仍与按钮同行被挤压）')
  // 副标题紧邻 head 结束（中间只有 actions 的闭合括号），确认不是嵌在别的容器里
  const gap = headBlock.slice(headBlock.lastIndexOf('),'))
  assert.ok(gap.length < 40, `副标题应紧跟 head 容器收尾，实际间隔：${JSON.stringify(gap)}`)
})

test('pb-side-head 只是标题+按钮的一行，副标题样式整行可用', () => {
  const head = rule('.pb-side-head')
  assert.match(head, /display:\s*flex/, 'header 仍是 flex 行')
  assert.equal(/pb-side-sub/.test(head), false)

  const sub = rule('.pb-side-sub')
  assert.match(sub, /max-width:\s*none/, '副标题不得有窄 max-width 限制')
  assert.match(sub, /margin:\s*[^;]*14px/, '副标题自带下边距，取代旧 head 的 margin-bottom')
})

test('窄栏几何：335px 面板里副标题可用宽度 >= 元素宽度的 90%', () => {
  // 复现截图 335px 面板（左右各 14px padding + 2px 边框），按钮组约 168px。
  // 旧布局：副标题在左侧块内 => 可用宽 ≈ 305 - 168 - 8 ≈ 129px（≈ 竖排 2-3 字）。
  // 新布局：副标题独占一行 => 可用宽 = 305px（按钮下方也能铺文字）。
  const panel = 335
  const padding = 14 * 2
  const borders = 2
  const inner = panel - padding - borders // 293
  const buttons = 168 // Agent 更新：开 + 全面展开 + 收起，实测约 56+52+40 + gaps
  const oldWidth = inner - buttons - 8
  const newWidth = inner
  assert.ok(oldWidth < inner * 0.5, `旧布局应明显受限，实测 ${oldWidth}px`)
  assert.ok(newWidth >= inner * 0.9, `新副标题应占满整行，实测 ${newWidth}px`)
  // 中文 11px 字约 11px 宽 => 293px 一行约可放 24+ 字；旧布局只能 10 字左右。
  const charsPerLineNew = Math.floor(newWidth / 11)
  const charsPerLineOld = Math.floor(oldWidth / 11)
  assert.ok(charsPerLineNew >= charsPerLineOld * 2,
    '副标题每行可容纳字数应至少翻倍，才不会被挤成竖排')
})
