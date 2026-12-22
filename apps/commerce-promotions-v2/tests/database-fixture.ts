import libDb from '@adobe/aio-lib-db'

export const missingDocumentError = () => Object.assign(
  new Error('Request test to collection/records/findOne failed: Document not found'),
  { name: 'DbError', httpStatusCode: 200 }
)

export async function testDatabase() {
  const database = await libDb.init({ token: 'unit-test-only', region: 'amer', ow: { namespace: 'unit-test' } })
  return database.connect()
}
