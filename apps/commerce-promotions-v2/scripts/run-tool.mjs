import { build } from 'esbuild'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const tool = process.argv[2]
if (!['export-snapshot', 'publish-snapshot', 'benchmark', 'rollout', 'setup-database'].includes(tool)) throw new Error('Unknown tool')
await mkdir('dist/tools', { recursive: true })
await build({
  entryPoints: [`scripts/${tool}.ts`], outfile: `dist/tools/${tool}.mjs`,
  bundle: true, platform: 'node', format: 'esm', packages: 'external', target: 'node24'
})
process.argv.splice(2, 1)
await import(pathToFileURL(`${process.cwd()}/dist/tools/${tool}.mjs`).href)
