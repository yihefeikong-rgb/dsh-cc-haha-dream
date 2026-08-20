/**
 * dsh-dream 构建脚本(host-only):
 *   src/index.ts → lib/index.js(ESM bundle,零运行时依赖)
 * 需要 esbuild 作为 devDependency(与 dsh-memory 一致)。
 */
import { mkdir, readFile, rm, copyFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const esbuild = require('esbuild')

await esbuild.build({
  entryPoints: [join(ROOT, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: join(ROOT, 'lib/index.js'),
  sourcemap: true,
  logLevel: 'warning',
  // DSH 宿主服务由 node_modules 链接层提供，避免打包第二份协议类型。
  external: ['@deepseek-ai/schemastery'],
})

// Browser half: the ModuleLoader bundle is authored as plain JS (no build
// step); keep lib/client.js in sync with src/client.js.
await copyFile(join(ROOT, 'src/client.js'), join(ROOT, 'lib/client.js'))

console.log('[dsh-dream] build OK → lib/index.js + lib/client.js')
