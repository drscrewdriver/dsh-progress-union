#!/usr/bin/env node
/**
 * bundle-client.mjs —— 把 `src/client/` 打成一个宿主可加载的 `client.js`。
 *
 * 为什么是 bundle：宿主注入的 `require` 是受限加载器，**不解析相对路径**，
 * 客户端半边无法像宿主半边那样由 tsc 分出多个 ESM 文件；子模块必须内联。
 *
 * 产物形态（宿主契约，不许改）：
 *   window.__ModuleLoader__.load({ id: 'dsh-progress-union', factory(require) { … } })
 *
 * 关键约束：**模块初始化必须在 factory 体内**。各面在模块作用域就写
 * `class HeaderEntryBoundary extends React.Component`、解构 hooks、`h(...)`，
 * 而 `require('react')` 只有 factory 拿得到。故用 banner/footer 把整份 bundle
 * 包进 factory —— require 成为闭包变量，模块初始化时才解析，天然延后到物化阶段。
 * （只把 React 做 live-binding 也不行：`extends React.Component` 仍在模块作用域求值。）
 *
 * 依赖：esbuild 只在 devDependencies；react / react-dom 标 external（宿主提供）。
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = path.join(ROOT, 'src', 'client', 'index.ts')
const OUTFILE = path.join(ROOT, 'client.js')

// banner/footer 原文直通（esbuild 不重排），所以 ID 与 factory 形态保持与原文件逐字一致。
const BANNER = `window.__ModuleLoader__.load({
  id: 'dsh-progress-union',
  factory(require) {`
const FOOTER = `    return __dshProgressUnion.default
  },
})`

async function main() {
  await build({
    entryPoints: [ENTRY],
    outfile: OUTFILE,
    bundle: true,
    format: 'iife',
    globalName: '__dshProgressUnion',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    legalComments: 'none',
    logLevel: 'warning',
    banner: { js: BANNER },
    footer: { js: FOOTER },
  })
  console.log('bundle-client: client.js <- src/client/index.ts')
}

main().catch((err) => {
  console.error(`bundle-client failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
