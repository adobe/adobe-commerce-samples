import { assertDocumentSize } from '../src/db/document-size'

test('documents over the storage budget are rejected with an actionable 413', () => {
  expect(assertDocumentSize('Small', { sku: 'A' }, 100)).toBe(11)
  expect(() => assertDocumentSize('This publication', { catalog: 'x'.repeat(2 * 1048576) }, 1048576))
    .toThrow(expect.objectContaining({ status: 413, message: expect.stringContaining('This publication is 2.0 MB') }))
})
