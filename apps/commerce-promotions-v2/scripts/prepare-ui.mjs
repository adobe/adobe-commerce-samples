import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

let local = {}
try { local = parseEnv(await readFile('.env', 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error }
const env = { ...local, ...process.env }
const namespace = env.AIO_RUNTIME_NAMESPACE || env.AIO_runtime_namespace || ''
if (namespace && !/^[a-z0-9-]+$/i.test(namespace)) throw new Error('Invalid App Builder Runtime namespace.')
const config = {
  endpoint: namespace ? `https://${namespace}.adobeioruntime.net/api/v1/web/promotions/promotions-admin` : '',
  apiKey: env.MANAGEMENT_IMS_CLIENT_ID || ''
}
await mkdir('web-src/src/.generated', { recursive: true })
await writeFile('web-src/src/.generated/connection.json', JSON.stringify(config) + '\n')
