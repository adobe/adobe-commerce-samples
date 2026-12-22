import { writeFile } from 'node:fs/promises'

try {
  await writeFile('src/cache/snapshot.json', 'null\n', { flag: 'wx', mode: 0o600 })
} catch (error) {
  if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error
}
