/**
 * Returns the value stored under `key` only when it is the record's own property, so keys such as
 * `constructor` or `toString` never resolve to inherited object members.
 */
export function valueFor<T>(record: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}
