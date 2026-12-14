#!/usr/bin/env node
/**
 * bundle-client.mjs —— 把 `src/client/index.tsx` 打成一个宿主可加载的 `client.js`。
 *
 * 为什么是 esbuild 单文件 bundle：宿主注入的 `require` 是受限加载器，**不解析相对路径**，
 * 所以客户端半无法像宿主半那样由 tsc 分出多个 ESM 文件；`window.__ModuleLoader__.load`
 * 的薄壳必须自己写，子模块必须内联到同一个 factory 里。
 *
 * 产物形态（宿主契约，不许改）：
 *   window.__ModuleLoader__.load({ id: 'dsh-progress-union', factory(require) { … } })
 *
 * 依赖：esbuild 只在 devDependencies；react / react-dom 标 external（宿主提供）。
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = path.join(ROOT, 'src', 'client', 'index.tsx')

async function main() {
  await build({
    entryPoints: [ENTRY],
    outfile: path.join(ROOT, 'client.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    legalComments: 'none',
    logLevel: 'warning',
  })
  console.log('bundle-client: client.js <- src/client/index.tsx')
}

main().catch((err) => {
  console.error(`bundle-client failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
