import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const sourceFile = process.argv[2]
if (!sourceFile) throw new Error('Pass the publication JSON file as the first argument')
const { PUBLISH_URL, PUBLISH_PRIVATE_KEY_FILE, PUBLISH_IMS_TOKEN, PUBLISH_API_KEY } = process.env
if (!PUBLISH_URL || !PUBLISH_PRIVATE_KEY_FILE || !PUBLISH_IMS_TOKEN || !PUBLISH_API_KEY) {
  throw new Error('Configure the publisher URL, private key file, IMS token and API key in .env')
}
const url = new URL(PUBLISH_URL)
if (url.protocol !== 'https:') throw new Error('Publisher URL must use HTTPS')
const source = await readFile(sourceFile, 'utf8')
const body = JSON.stringify(JSON.parse(source))
const signer = createSign('SHA256')
signer.update(Buffer.from(body).toString('base64'))
const signature = signer.sign(await readFile(PUBLISH_PRIVATE_KEY_FILE, 'utf8'), 'base64')
const result = await fetch(url, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
  headers: {
    'Content-Type': 'application/json', Authorization: `Bearer ${PUBLISH_IMS_TOKEN}`,
    'x-api-key': PUBLISH_API_KEY, 'x-adobe-commerce-webhook-signature': signature
  },
  body
})
const data: unknown = await result.json()
if (!result.ok) throw new Error(`Publisher returned HTTP ${result.status}; inspect action logs and any committed revision before retrying`)
if (!data || typeof data !== 'object' || !('revision' in data) || typeof data.revision !== 'string'
  || !('status' in data) || data.status !== 'PUBLISHED_PENDING_DEPLOYMENT') {
  throw new Error('Unexpected publisher response; no rollout will be performed')
}
console.log(`Published ${data.revision}; export this exact revision, build and redeploy to activate.`)
