import { spawnSync } from 'node:child_process'
import { writeFile, rm } from 'node:fs/promises'
import { connectDatabase } from '../src/db/connection-pool'
import { readPublication } from '../src/db/repositories/publications'
import { managementCollection, setupFingerprint } from '../src/db/repositories/management'
import { publicationSchema } from '../src/types/publication'

const { COMMERCE_STORE_ID, ROLLOUT_ID, ROLLOUT_REVISION, AIO_PROJECT_CONFIG } = process.env
if (!COMMERCE_STORE_ID || !ROLLOUT_ID || !ROLLOUT_REVISION || !AIO_PROJECT_CONFIG) {
  throw new Error('Rollout requires database, store, immutable revision, rollout ID and Adobe project configuration.')
}
const storeId = Number(COMMERCE_STORE_ID)
if (!Number.isSafeInteger(storeId) || storeId < 1) throw new Error('Invalid rollout store')
const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined
const db = await connectDatabase(process.env)
const configFile = `${process.cwd()}/.rollout-project.json`
const pricingActions = ['calculate-totals']
  .flatMap(action => ['--action', `promotions/${action}`])
const command = (executable: string, args: string[]) => {
  const result = spawnSync(executable, args, { stdio: 'inherit', env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${executable} exited with ${result.status ?? result.signal}`)
}
let claimed = false
try {
  const collection = managementCollection(db)
  const document = await collection.findOneAndUpdate({
    _id: `store:${storeId}`, 'rollout.id': ROLLOUT_ID, 'rollout.revision': ROLLOUT_REVISION,
    'rollout.status': { $in: ['QUEUED', 'DISPATCH_UNKNOWN'] }
  }, { $set: { 'rollout.status': 'RUNNING', ...(runUrl ? { 'rollout.runUrl': runUrl } : {}) } }, { returnDocument: 'after' })
  if (!document) throw new Error('Rollout is stale, already claimed, or belongs to another store.')
  claimed = true
  const snapshot = await readPublication(db, ROLLOUT_REVISION)
  const { revision: _revision, published_at: _published, ...source } = snapshot
  publicationSchema.parse({ ...source, use_app_management_config: false })
  if (snapshot.revision !== ROLLOUT_REVISION || snapshot.store_id !== storeId || Date.parse(snapshot.expires_at) <= Date.now()) {
    throw new Error('Rollout snapshot is expired or belongs to another store.')
  }
  await writeFile(configFile, AIO_PROJECT_CONFIG, { mode: 0o600 })
  command('aio', ['app', 'use', configFile, '--no-input'])
  command('npm', ['run', 'verify'])
  await writeFile('src/cache/snapshot.json', JSON.stringify(snapshot) + '\n', { mode: 0o600 })
  command('npm', ['run', 'build'])
  command('aio', ['app', 'build', '--force-build', '--no-web-assets', ...pricingActions])
  if (Date.parse(snapshot.expires_at) <= Date.now()) throw new Error('Snapshot expired during the build; deployment was stopped.')
  // Only these four actions contain the immutable pricing snapshot. Never
  // overwrite management credentials, UI or unrelated extensions during activation.
  command('aio', [
    'app', 'deploy', '--no-build', '--no-web-assets', '--no-publish', '--force-deploy',
    ...pricingActions
  ])
  const result = await collection.updateOne({
    _id: document._id, 'rollout.id': ROLLOUT_ID, 'rollout.status': 'RUNNING'
  }, { $set: {
    'rollout.status': 'SUCCEEDED', 'rollout.finishedAt': new Date().toISOString(),
    'rollout.message': 'The pricing action deployed. Tenant acceptance checks remain required.',
    liveRevision: snapshot.revision, liveExpiresAt: snapshot.expires_at, deployedRules: snapshot.rules,
    deployedOffers: snapshot.offers,
    deployedSetupFingerprint: setupFingerprint(snapshot.config, snapshot.base_currency_code)
  }, $inc: { version: 1 } })
  if (result.matchedCount !== 1) throw new Error('Deployment completed but its management record could not be confirmed.')
} catch (error) {
  if (claimed) {
    await managementCollection(db).updateOne({
      _id: `store:${storeId}`, 'rollout.id': ROLLOUT_ID, 'rollout.status': 'RUNNING'
    }, { $set: {
      'rollout.status': 'FAILED', 'rollout.finishedAt': new Date().toISOString(),
      'rollout.message': 'Rollout failed or partially deployed. Inspect the Actions run and reconcile pricing revisions before retrying.'
    } })
  }
  throw error
} finally {
  await rm(configFile, { force: true })
  await db.close()
}
