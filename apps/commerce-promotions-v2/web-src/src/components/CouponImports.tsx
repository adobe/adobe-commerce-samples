import { useEffect, useRef, useState } from 'react'
import { Button, TextArea } from '@react-spectrum/s2'
import { couponRequestSchema, type CouponRequest, type CouponResponse, type CouponPool } from '../../../src/types/coupons'
import { couponRequest, type ConnectionSettings } from '../management'
import { Field, Select, Choice } from './SpectrumFields'
import { Modal } from './Modal'
import { Help, Notice } from './ui'

export function CouponImports({ settings, connected, locked, onClose, onViewCodes, initialPoolId, promotionId }: {
  settings: ConnectionSettings; connected: boolean; locked: boolean; initialPoolId?: string; promotionId?: string
  onClose: () => void; onViewCodes: (pool: CouponPool) => void
}) {
  const [pools, setPools] = useState<CouponPool[]>([])
  const [poolId, setPoolId] = useState('')
  const [source, setSource] = useState('')
  const [codes, setCodes] = useState('')
  const [rows, setRows] = useState<NonNullable<CouponResponse['imports']>>([])
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [completedPool, setCompletedPool] = useState<CouponPool>()
  const attempt = useRef<Extract<CouponRequest, { operation: 'couponImport' }> | undefined>(undefined)
  const generation = useRef(0)
  const selected = pools.find(pool => pool.id === poolId)
  const auditRows = rows.filter(row => !promotionId || pools.some(pool => pool.id === row.poolId && pool.promotionId === promotionId))
  const disabled = busy || locked || !connected
  const loadAudit = async (after?: string) => {
    const version = generation.current
    const result = await couponRequest(settings, { operation: 'couponImports', ...(after ? { after } : {}) })
    if (generation.current !== version) return
    if (!result.imports || result.importsNext === undefined) throw new Error('Import history was not acknowledged by the server.')
    const imports = result.imports
    setRows(previous => after ? [...previous, ...imports] : imports)
    setNext(result.importsNext)
  }
  useEffect(() => {
    generation.current++
    setPools([]); setRows([]); setNext(null); setPoolId(initialPoolId ?? ''); setSource(''); setCodes('')
    setError(''); setNotice(''); setCompletedPool(undefined); attempt.current = undefined; setPending(false)
    if (!connected) return
    const version = generation.current
    setBusy(true)
    void (async () => {
      let page = await couponRequest(settings, { operation: 'couponPools' })
      let found = page.pools
      for (let pages = 1; page.next; pages++) {
        if (pages >= 20) throw new Error('Coupon group loading exceeded its bound. Narrow the workspace before importing.')
        page = await couponRequest(settings, { operation: 'couponPools', after: page.next })
        found = [...found, ...page.pools]
      }
      if (generation.current !== version) return
      setPools(found)
      await loadAudit()
    })().catch(failure => { if (generation.current === version) setError(failure instanceof Error ? failure.message : 'Imports could not be loaded.') })
      .finally(() => { if (generation.current === version) setBusy(false) })
    return () => { generation.current++ }
  }, [connected, settings, initialPoolId, promotionId])
  const submit = async () => {
    const version = generation.current
    setError(''); setNotice('')
    try {
      if (!attempt.current) {
        if (!selected || selected.status !== 'DRAFT' || promotionId && selected.promotionId !== promotionId) {
          throw new Error('Choose an inactive coupon group for this promotion.')
        }
        const parsed = couponRequestSchema.parse({
          operation: 'couponImport', poolId: selected.id, version: selected.version,
          requestId: crypto.randomUUID(), source, codes: codes.split(/\r?\n/).map(code => code.trim()).filter(Boolean)
        })
        if (parsed.operation !== 'couponImport') throw new Error('Invalid import operation.')
        attempt.current = parsed
        setPending(true)
      }
      setBusy(true)
      const result = await couponRequest(settings, attempt.current)
      if (generation.current !== version) return
      const imported = result.pools.find(pool => pool.id === attempt.current?.poolId)
      if (!result.batch || !imported) throw new Error('The import response did not acknowledge its batch and group. Retry the same request.')
      setNotice(`Imported ${result.batch.count} codes. The group is still inactive; review it before activation.`)
      setCompletedPool(imported)
      setCodes(''); attempt.current = undefined; setPending(false)
      setPools(previous => previous.map(pool => result.pools.find(updated => updated.id === pool.id) ?? pool))
      await loadAudit()
    } catch (failure) {
      if (generation.current === version) setError(failure instanceof Error ? failure.message : 'Import failed. Retry unchanged.')
    } finally { if (generation.current === version) setBusy(false) }
  }
  const refreshAudit = async (after?: string) => {
    setBusy(true); setError('')
    try { await loadAudit(after) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Import history could not be loaded.') }
    finally { setBusy(false) }
  }
  return <Modal title="Import coupon codes" wide onClose={onClose} busy={busy} hasChanges={!!codes.trim() || pending}>
    {close => <><div className="pm-form-scroll">
    <Help>
      Bring externally generated codes into an inactive coupon group. Importing does not activate discounts.
    </Help>
    {!connected && <Notice variant="informative">Connect a saved workspace before importing codes.</Notice>}
    {error && <Notice variant="negative" live="alert">{error}</Notice>}
    {notice && <Notice variant="positive" live="status">{notice}</Notice>}
    {completedPool && !codes.trim() && !pending && <Button type="button" variant="accent" isDisabled={disabled}
      onPress={() => onViewCodes(completedPool)}>View imported codes</Button>}
    <section className="pm-card pm-setup-card"><h2>Import batch</h2>
      <Help>One code per line, up to 1,000 codes. Codes are normalized and checked for duplicates.
        Shared groups accept exactly one code. Imported codes are encrypted at rest.</Help>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <Select label="Inactive coupon group" value={poolId} disabled={disabled || pending} onChange={setPoolId}>
          <Choice value="">Choose an inactive group</Choice>
          {pools.filter(pool => pool.status === 'DRAFT' && (!promotionId || pool.promotionId === promotionId))
            .map(pool => <Choice key={pool.id} value={pool.id}>{pool.name}</Choice>)}
        </Select>
        <Field label="Import source" required maxLength={100} value={source} disabled={disabled || pending} onChange={setSource} />
        <TextArea label="External coupon codes (one per line)" value={codes} onChange={setCodes} isDisabled={disabled || pending} />
        {pending && <Help>Request {attempt.current?.requestId}. Retry keeps the exact code list and receipt, so an unknown outcome does not duplicate inventory.
          If you close this dialog, reopen import history and resume the saved batch from its group in Coupon management.</Help>}
        <p><Button type="submit" variant="accent" isDisabled={disabled || !pending && !selected}>{pending ? 'Retry same import' : 'Import codes'}</Button></p>
      </form>
    </section>
    <section className="pm-card pm-setup-card"><h2>Import history</h2>
      <Help>Authenticated App Builder imports only. Provider labels identify the submitted source; they do not imply a verified AJO, Braze, or POS connector.</Help>
      <Button type="button" variant="secondary" isDisabled={disabled} onPress={() => { void refreshAudit() }}>Refresh import history</Button>
      <div className="pm-table-wrap"><table className="pm-table"><thead><tr><th>Source</th><th>Group</th><th>Codes</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>{auditRows.map(row => {
          const group = pools.find(pool => pool.id === row.poolId)
          return <tr key={`${row.poolId}:${row.requestId}`}><td>{row.source}</td><td>{group
            ? <Button type="button" variant="secondary" isDisabled={disabled || pending || !!codes.trim()}
              aria-label={`Manage codes: ${group.name}`} onPress={() => onViewCodes(group)}>{group.name}</Button>
            : 'Historical group'}</td>
          <td>{row.count}</td><td>{row.status === 'COMPLETE' ? 'Imported' : 'Incomplete - resume in Coupon management'}</td><td>{new Date(row.createdAt).toLocaleString()}</td></tr>
        })}</tbody>
      </table></div>
      {!auditRows.length && !busy && <p>No imports recorded{promotionId ? ' for this promotion on this page' : ''}.</p>}
      {next && <Button type="button" variant="secondary" isDisabled={disabled} onPress={() => { void refreshAudit(next) }}>Load more imports</Button>}
    </section>
    </div><footer className="pm-dialog-footer"><Button type="button" variant="secondary" isDisabled={busy} onPress={close}>Close import</Button></footer></>}
  </Modal>
}
