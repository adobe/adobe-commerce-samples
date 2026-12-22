import { writeFile, rename } from 'node:fs/promises'
import { connectDatabase } from '../src/db/connection-pool'
import { readPublication } from '../src/db/repositories/publications'

const revision = process.argv[2]
if (!revision) throw new Error('Pass the exact committed revision as the first argument')
const db = await connectDatabase(process.env)
try {
  const snapshot = await readPublication(db, revision)
  if (snapshot.store_id !== Number(process.env.COMMERCE_STORE_ID)) throw new Error('Snapshot store does not match deployment')
  if (Date.parse(snapshot.expires_at) <= Date.now()) throw new Error('Snapshot has expired')
  const destination = new URL('../src/cache/snapshot.json', `file://${process.cwd()}/scripts/`).pathname
  await writeFile(`${destination}.tmp`, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 })
  await rename(`${destination}.tmp`, destination)
  console.log(`Exported revision ${snapshot.revision}; rebuild and redeploy to activate.`)
} finally {
  await db.close()
}
