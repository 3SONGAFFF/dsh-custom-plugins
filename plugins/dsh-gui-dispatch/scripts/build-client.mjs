import { build, transform } from 'esbuild'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const main = root('../lib/client.js')
const entry = root('../lib/dispatch-canvas-client.jsx')
const output = root('../lib/client.bundle.js')
const source = await readFile(main, 'utf8')
const bootstrap = 'registerDispatchClient()'
if (!source.trimEnd().endsWith(bootstrap)) throw new Error('Client source bootstrap changed')

// Keep the host's React singleton. React Flow is compiled into our own client
// artifact, never installed into or resolved from the active DSH profile.
const result = await build({
  entryPoints: [entry], outfile: output, bundle: true, write: false,
  platform: 'browser', target: 'es2022', format: 'cjs', jsx: 'transform',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  define: { 'process.env.NODE_ENV': '"production"' }, minify: true, legalComments: 'eof',
  metafile: true,
})
const js = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text
const css = result.outputFiles.find((file) => file.path.endsWith('.css'))?.text
if (!js || !css) throw new Error('Expected both canvas JavaScript and stylesheet')
const imports = Object.values(result.metafile.outputs).flatMap(({ imports }) => imports).filter(({ external }) => external)
if (imports.some(({ path }) => !['react', 'react-dom', 'react/jsx-runtime'].includes(path))) throw new Error('Unexpected browser runtime import')
const scoped = await transform(`@scope (.gui-dispatch-canvas-root) {\n${css}\n}`, { loader: 'css', minify: true, target: 'es2022' })
const wrapped = `${source.trimEnd().slice(0, -bootstrap.length)}registerDispatchClient(function createCanvasClient(hostRequire) {
  const module = { exports: {} };
  const exports = module.exports;
  const require = hostRequire;
${js}
  return { installCanvasClient(ctx, call) { return module.exports.installCanvasClient(ctx, call, ${JSON.stringify(scoped.code)}); } };
});\n`
const vendor = new Map()
for (const input of Object.keys(result.metafile.inputs)) {
  let parent = resolve(dirname(input))
  while (parent.split(/[\\/]/).includes('node_modules')) {
    const raw = await readFile(resolve(parent, 'package.json'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    const info = raw && JSON.parse(raw)
    if (info?.name && info.version) {
      vendor.set(`${info.name}@${info.version}`, parent)
      break
    }
    const above = dirname(parent)
    if (above === parent) break
    parent = above
  }
}
const notices = []
for (const [id, folder] of [...vendor].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
  const files = (await readdir(folder)).filter((name) => /^(licen[cs]e|copying|notice)([-.].*)?$/i.test(name)).sort()
  if (!files.length) throw new Error(`Missing license for bundled dependency ${id}`)
  const texts = await Promise.all(files.map((name) => readFile(resolve(folder, name), 'utf8')))
  notices.push(`--- ${id} ---\n${texts.map((text) => text.trim()).join('\n\n')}`)
}
if (!vendor.has('@xyflow/react@12.12.1')) throw new Error('Missing bundled React Flow in dependency inventory')
await writeFile(root('../lib/client.third-party-notices.txt'), notices.join('\n\n') + '\n')
await writeFile(output, wrapped)
console.log(`Built browser factory: ${Buffer.byteLength(wrapped)} bytes; ${vendor.size} third-party notices`)
