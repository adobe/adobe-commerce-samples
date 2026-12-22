import { Button, Cell, Checkbox, Column, Link, Row, TableBody, TableHeader, TableView, Text } from '@react-spectrum/s2'
import Add from '@react-spectrum/s2/icons/Add'
import NoSearchResults from '@react-spectrum/s2/illustrations/linear/NoSearchResults'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Page, PageHeader, Section, Stack, Toolbar } from './Layout'
import { errorText } from '../errors'
import { useEffect, useRef, useState } from 'react'
import type { Rule } from '../../../src/types/rules'
import type { PricingOffer } from '../../../src/types/offers'
import { couponRequestSchema, type CouponPool, type CouponRequest, type CouponResponse } from '../../../src/types/coupons'
import { couponRequest, type ConnectionSettings } from '../management'
import { Field, Select, Choice } from './SpectrumFields'
import { CouponCheckoutNotice } from './CouponCheckoutNotice'
import { Detail, EmptyState, Help, Notice } from './ui'

export interface CouponSelection {
  promotionId?: string
  poolId?: string
  includeHistorical?: boolean
}

const label = (state: string) => ({
  AVAILABLE: 'Available', HELD: 'Reserved in checkout', REDEEMED: 'Fully redeemed',
  DRAFT: 'Inactive draft', SUSPENDED: 'Suspended', EXPIRED: 'Expired',
  CHANGED: 'Promotion changed - review and reactivate', SCHEDULED: 'Scheduled'
})[state] ?? 'Usage not loaded'

export function Coupons({ settings, connected, campaigns, locked, initialSelection, onEditPromotion, onCreatePromotion, onImportCodes }: {
  settings: ConnectionSettings; connected: boolean; campaigns: (Rule | PricingOffer)[]; locked: boolean
  initialSelection: CouponSelection
  onEditPromotion: (campaign: Rule | PricingOffer) => void; onCreatePromotion: () => void
  onImportCodes: (selection: CouponSelection) => void
}) {
  const [pools, setPools] = useState<CouponPool[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [selected, setSelected] = useState('')
  const [search, setSearch] = useState('')
  const [promotionId, setPromotionId] = useState(initialSelection.promotionId ?? '')
  const [status, setStatus] = useState('ALL')
  const [includeHistorical, setIncludeHistorical] = useState(false)
  const [codeStatus, setCodeStatus] = useState('ALL')
  const [visibleCodes, setVisibleCodes] = useState(50)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [count, setCount] = useState('10')
  const [prefix, setPrefix] = useState('')
  const [inspectCode, setInspectCode] = useState('')
  const [inspection, setInspection] = useState<CouponResponse['inspection']>()
  const [batch, setBatch] = useState<CouponResponse['batch']>()
  const [usage, setUsage] = useState<CouponResponse['codeUsage']>()
  const [batches, setBatches] = useState<NonNullable<CouponResponse['batches']>>([])
  const [batchesNext, setBatchesNext] = useState<string | null>(null)
  const [readiness, setReadiness] = useState<{ poolId: string; complete: boolean; pending: boolean }>()
  const [generatingMore, setGeneratingMore] = useState(false)
  const [redemptionEnabled, setRedemptionEnabled] = useState(false)
  const [checkout, setCheckout] = useState<CouponResponse['checkout']>()
  const [maximumUses, setMaximumUses] = useState('1000')
  const issueAttempt = useRef<Extract<CouponRequest, { operation: 'couponIssue' }> | null>(null)
  const [issuePending, setIssuePending] = useState(false)
  const connectionVersion = useRef(0)
  const pool = pools.find(item => item.id === selected)
  const parent = campaigns.find(item => item.id === pool?.promotionId)
  const poolCanActivate = redemptionEnabled || !!pool && !!checkout?.testPoolIds.includes(pool.id)
  const disabled = busy || locked || !connected
  const clearCodes = () => { setBatch(undefined); setUsage(undefined); setCodeStatus('ALL'); setVisibleCodes(50) }
  const apply = (result: CouponResponse) => {
    setPools(previous => [...previous.filter(item => !result.pools.some(updated => updated.id === item.id)), ...result.pools])
    setRedemptionEnabled(result.redemptionEnabled); setCheckout(result.checkout)
  }
  const execute = async (request: CouponRequest, message = '') => {
    const version = connectionVersion.current
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await couponRequest(settings, request)
      if (version !== connectionVersion.current) return undefined
      apply(result); setNotice(message)
      return result
    } catch (failure) {
      if (version === connectionVersion.current) setError(errorText(failure, 'Coupon request failed. Retry unchanged.'))
      return undefined
    } finally { if (version === connectionVersion.current) setBusy(false) }
  }
  const viewBatch = async (poolId: string, requestId: string) => {
    clearCodes()
    const result = await execute({ operation: 'couponViewBatch', poolId, requestId })
    if (result?.batch) { setBatch(result.batch); setUsage(result.codeUsage) }
  }
  const openCoupons = async (id: string, after?: string) => {
    if (!after) {
      setSelected(id); clearCodes(); setBatches([]); setBatchesNext(null); setReadiness(undefined); setGeneratingMore(false)
      issueAttempt.current = null; setIssuePending(false)
    }
    const result = await execute({ operation: 'couponBatches', poolId: id, ...(after ? { after } : {}) })
    if (result) {
      setBatches(previous => after ? [...previous, ...result.batches ?? []] : result.batches ?? [])
      setBatchesNext(result.batchesNext ?? null)
      if (!after) {
        let page = result
        let complete = false
        let pending = false
        for (;;) {
          complete ||= !!page.batches?.some(item => item.status !== 'PENDING')
          pending ||= !!page.batches?.some(item => item.status === 'PENDING')
          if (pending || !page.batchesNext) break
          const following = await execute({ operation: 'couponBatches', poolId: id, after: page.batchesNext })
          if (!following) return
          page = following
        }
        setReadiness({ poolId: id, complete, pending })
      }
      if (!after && result.batches?.length === 1 && !result.batchesNext && result.batches[0]!.status !== 'PENDING') {
        await viewBatch(id, result.batches[0]!.requestId)
      }
    }
  }
  useEffect(() => {
    connectionVersion.current++
    setPools([]); setNext(null); setSelected(''); clearCodes(); setInspection(undefined)
    setPromotionId(initialSelection.promotionId ?? ''); setSearch(''); setStatus('ALL')
    setIncludeHistorical(initialSelection.includeHistorical ?? false)
    setBatches([]); setBatchesNext(null); setReadiness(undefined); setGeneratingMore(false)
    setInspectCode(''); setError(''); setNotice(''); setRedemptionEnabled(false); setCheckout(undefined)
    issueAttempt.current = null; setIssuePending(false)
    if (!connected) return
    let active = true
    setBusy(true)
    void couponRequest(settings, { operation: 'couponPools' }).then(async result => {
      if (!active) return
      apply(result); setNext(result.next); setBusy(false)
      if (initialSelection.poolId) await openCoupons(initialSelection.poolId)
    }).catch(failure => {
      if (active) setError(errorText(failure, 'Coupons could not be loaded.'))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false; connectionVersion.current++ }
  }, [connected, settings, initialSelection])

  const download = () => {
    if (!batch) return
    const url = URL.createObjectURL(new Blob([`${batch.codes.join('\n')}\n`], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = `coupon-batch-${batch.requestId}.txt`; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const visible = pools.filter(item => (includeHistorical || campaigns.some(campaign => campaign.id === item.promotionId))
    && (!promotionId || item.promotionId === promotionId)
    && (status === 'ALL' || (Date.parse(item.expiresAt) <= Date.now() ? 'EXPIRED' : item.status) === status)
    && `${item.name} ${campaigns.find(campaign => campaign.id === item.promotionId)?.description ?? ''}`.toLowerCase().includes(search.toLowerCase()))
  const rows = batch?.codes.map((code, index) => ({ code, usage: usage?.[index] }))
    .filter(row => codeStatus === 'ALL' || row.usage?.state === codeStatus) ?? []
  return <Page label="Coupon management">
    <PageHeader title="Coupon management" description="View, download and manage codes created with your promotions. This is not a second setup step."
      actions={<>
        <Button variant="secondary" isDisabled={disabled || issuePending}
          onPress={() => onImportCodes({
            promotionId: promotionId || undefined,
            poolId: pool?.status === 'DRAFT' && (!promotionId || pool.promotionId === promotionId) ? pool.id : undefined
          })}>Import codes</Button>
        <Button variant="accent" isDisabled={disabled || issuePending} onPress={onCreatePromotion}><Add /><Text>Create promotion with coupons</Text></Button>
      </>} />
    <CouponCheckoutNotice checkout={checkout} />
    {locked && connected && <Notice variant="informative">Save workspace changes and wait for pending operations before changing codes.</Notice>}
    {error && <Notice variant="negative" live="alert">{error}</Notice>}
    {notice && <Notice variant="positive" live="status">{notice}</Notice>}
    <Section title="Your coupon groups" label="Your coupon groups"
      description="Each group belongs to one promotion. Enabled is the group setting, not proof a code is unused. Open a group to see whether individual codes are available, reserved, or redeemed."
      actions={<Button variant="secondary" isDisabled={disabled || issuePending} onPress={() => {
        void execute({ operation: 'couponPools' }, 'Coupons refreshed.').then(result => {
          if (result) {
            setPools(result.pools); setNext(result.next); setSelected(''); clearCodes(); setBatches([]); setBatchesNext(null)
          }
        })
      }}>Refresh coupons</Button>}>
      <Toolbar>
        <Field label="Search coupon groups" type="search" value={search} onChange={setSearch} className="pm-search" />
        <Select label="Promotion" value={promotionId} onChange={setPromotionId} className="pm-filter">
          <Choice value="">All promotions</Choice>
          {campaigns.filter(item => item.requires_redemption).map(item => <Choice key={item.id} value={item.id}>{item.description}</Choice>)}
        </Select>
        <Select label="Group status" value={status} onChange={setStatus} className="pm-filter">
          <Choice value="ALL">All statuses</Choice><Choice value="DRAFT">Inactive draft</Choice>
          <Choice value="ACTIVE">Enabled</Choice><Choice value="SUSPENDED">Suspended</Choice><Choice value="EXPIRED">Expired</Choice>
        </Select>
      </Toolbar>
      <Checkbox isSelected={includeHistorical} onChange={setIncludeHistorical}>Include historical groups from deleted promotions</Checkbox>
      {!visible.length ? !busy && <EmptyState illustration={<NoSearchResults />} title="No matching coupon groups">
        Create codes with a promotion, change filters, or load more groups.</EmptyState>
        : <TableView aria-label="Coupon groups" overflowMode="wrap" styles={style({ width: 'full' })}>
          <TableHeader>
            <Column isRowHeader minWidth={220}>Promotion / group</Column><Column minWidth={160}>Code type</Column>
            <Column minWidth={180}>Group setting</Column><Column minWidth={180}>Expiry</Column>
          </TableHeader>
          <TableBody items={visible}>{item => <Row id={item.id}>
            <Cell><Text>{campaigns.find(campaign => campaign.id === item.promotionId)?.description ?? 'Missing promotion'}</Text>
              <Detail>{disabled || issuePending ? item.name
                : <Link isQuiet aria-label={`View codes: ${item.name}`} onPress={() => { setInspection(undefined); void openCoupons(item.id) }}>{item.name}</Link>}</Detail></Cell>
            <Cell>{item.type === 'SHARED' ? 'Shared code' : 'Unique single-use codes'}</Cell>
            <Cell>{Date.parse(item.expiresAt) <= Date.now() ? 'Expired' : item.status === 'ACTIVE' ? 'Enabled - check code usage' : label(item.status)}</Cell>
            <Cell>{new Date(item.expiresAt).toLocaleString()}</Cell>
          </Row>}</TableBody>
        </TableView>}
      {next && <div><Button variant="secondary" isDisabled={disabled || issuePending} onPress={() => {
        void execute({ operation: 'couponPools', after: next }).then(result => { if (result) setNext(result.next) })
      }}>Load more coupons</Button></div>}
    </Section>
    {pool && <Section title={`${parent?.description ?? pool.name}: codes`} label={`Codes for ${pool.name}`}
      description={`Group: ${pool.name}. Codes follow the promotion's eligibility and dates. A redeemed code cannot be reused, even while the group is enabled.`}
      actions={<>
        {parent && <Button variant="secondary" isDisabled={disabled || issuePending}
          onPress={() => onEditPromotion(parent)}>Edit promotion / generate new codes</Button>}
        {pool.status === 'DRAFT' && <Button variant="secondary" isDisabled={disabled || issuePending}
          onPress={() => onImportCodes({ poolId: pool.id, promotionId: pool.promotionId })}>Import codes into this group</Button>}
      </>}>
      {!batches.length && !busy && <Notice variant="notice" live="status">No completed codes in this group.
        It cannot authorize discounts. Retry the original unfinished setup, or edit the promotion to generate a replacement group.</Notice>}
      {batches.map((item, index) => <Button key={item.requestId} type="button" variant="secondary" isDisabled={disabled || issuePending}
        onPress={() => {
          if (item.status !== 'PENDING') { void viewBatch(pool.id, item.requestId); return }
          void execute({
            operation: 'couponResumeBatch', poolId: pool.id, requestId: item.requestId, version: pool.version
          }).then(async result => {
            if (result?.batch) { await openCoupons(pool.id); await viewBatch(pool.id, item.requestId) }
          })
        }}>{item.status === 'PENDING' ? 'Resume unfinished generation' : `View saved codes ${index + 1}`} ({new Date(item.createdAt).toLocaleString()})</Button>)}
      {readiness?.poolId === pool.id && readiness.pending && <Notice variant="notice">Generation was interrupted.
        Resume the saved request to finish the same codes without duplicates. Activation is blocked until every code set is complete.</Notice>}
      {batchesNext && <Button type="button" variant="secondary" isDisabled={disabled || issuePending}
        onPress={() => { void openCoupons(pool.id, batchesNext) }}>Load more code sets</Button>}
      {batch && <Stack>
        <p role="status">{batch.count} {batch.count === 1 ? 'code' : 'codes'} generated.
          {pool.status !== 'ACTIVE' ? ' Not active at checkout.' : !poolCanActivate ? ' Checkout is unavailable.' : ' Check usage below before sharing.'}
          {' '}Treat codes as credentials. Exports include all codes in this set, including redeemed codes.</p>
        <Field label="Generated coupon codes" multiline rows={Math.min(batch.count, 10)} readOnly value={batch.codes.join('\n')} />
        <div className={style({ display: 'flex', flexWrap: 'wrap', gap: 8 })}>
        <Button type="button" variant="secondary" onPress={() => {
          const version = connectionVersion.current
          const copying = navigator.clipboard ? navigator.clipboard.writeText(batch.codes.join('\n'))
            : Promise.reject(new Error('CLIPBOARD_UNAVAILABLE'))
          void copying.then(() => {
            if (version === connectionVersion.current) { setNotice('Codes copied.'); setError('') }
          }).catch(() => {
            if (version === connectionVersion.current) setError('Codes could not be copied. Select the field or download instead.')
          })
        }}>Copy codes</Button>
        <Button type="button" variant="secondary" onPress={download}>Download codes</Button>
        <Button type="button" variant="secondary" onPress={clearCodes}>Hide codes</Button>
        <Button type="button" variant="secondary" isDisabled={disabled || issuePending}
          onPress={() => { void viewBatch(pool.id, batch.requestId) }}>Refresh code usage</Button>
        </div>
        <Select label="Code status" value={codeStatus} onChange={value => { setCodeStatus(value); setVisibleCodes(50) }} className="pm-filter">
          <Choice value="ALL">All codes</Choice>
          {['AVAILABLE', 'HELD', 'REDEEMED', 'DRAFT', 'SUSPENDED', 'EXPIRED', 'CHANGED', 'SCHEDULED'].map(state =>
            <Choice key={state} value={state}>{label(state)}</Choice>)}
        </Select>
        {!!rows.length && <TableView aria-label="Code usage" density="compact" styles={style({ width: 'full' })}>
          <TableHeader>
            <Column isRowHeader>Code</Column><Column>Status</Column><Column>Redeemed uses</Column><Column>Reserved uses</Column><Column>Remaining uses</Column>
          </TableHeader>
          <TableBody items={rows.slice(0, visibleCodes).map(row => ({ ...row, id: row.code }))}>{row => <Row id={row.id}>
            <Cell><code>{row.code}</code></Cell><Cell>{label(row.usage?.state ?? '')}</Cell>
            <Cell>{row.usage?.committed ?? '-'}</Cell><Cell>{row.usage?.reserved ?? '-'}</Cell><Cell>{row.usage?.available ?? '-'}</Cell>
          </Row>}</TableBody>
        </TableView>}
        {rows.length > visibleCodes && <div><Button variant="secondary" type="button" onPress={() => setVisibleCodes(value => value + 50)}>Show more codes</Button></div>}
        <Help>Usage is a snapshot, not a reservation or guarantee that a shopper qualifies.
          Reserved uses stay unavailable until checkout releases or commits them.</Help>
      </Stack>}
      {pool.type === 'UNIQUE' && pool.status === 'DRAFT' && readiness?.poolId === pool.id && !readiness.pending && Date.parse(pool.expiresAt) > Date.now() && <form onSubmit={async event => {
        event.preventDefault()
        try {
          const request = couponRequestSchema.parse({
            operation: 'couponIssue', poolId: pool.id, version: pool.version, requestId: crypto.randomUUID(),
            count: Number(count), prefix
          })
          if (request.operation !== 'couponIssue') throw new Error('Invalid generation request.')
          issueAttempt.current ??= request
          setIssuePending(true)
          const result = await execute(issueAttempt.current)
          if (result?.batch) {
            setGeneratingMore(false); issueAttempt.current = null; setIssuePending(false)
            await openCoupons(pool.id)
            await viewBatch(pool.id, result.batch.requestId)
          }
        } catch (failure) { setError(errorText(failure, 'Check code quantity and prefix.')) }
      }}>
        <Button type="button" variant="secondary" isDisabled={disabled || generatingMore}
          onPress={() => setGeneratingMore(true)}>Generate more codes</Button>
        {generatingMore && <>
          <Field label="Additional codes" type="number" required min={1} max={1000} step={1} disabled={disabled || issuePending} value={count} onChange={setCount} />
          <Field label="Additional prefix (optional)" maxLength={12} disabled={disabled || issuePending} value={prefix} onChange={setPrefix} />
          <Button type="submit" variant="accent" isDisabled={disabled}>{issuePending ? 'Retry generating codes' : 'Generate additional codes'}</Button>
        </>}
      </form>}
      {poolCanActivate && pool.status !== 'ACTIVE' && readiness?.poolId === pool.id
        && readiness.complete && !readiness.pending && Date.parse(pool.expiresAt) > Date.now() && <>
        <Help>Activation uses the promotion's current benefit and eligibility. Review the promotion before reactivating after changes.</Help>
        {pool.type === 'SHARED' && <Field label="Shared code total uses" type="number" min={1} max={1000000000} step={1}
          disabled={disabled || pool.maximumUses !== undefined} value={pool.maximumUses === undefined ? maximumUses : String(pool.maximumUses)} onChange={setMaximumUses} />}
        <Button type="button" variant="accent" isDisabled={disabled || issuePending} onPress={() => {
          void execute({
            operation: 'couponActivatePool', poolId: pool.id, version: pool.version,
            maximumUses: pool.type === 'UNIQUE' ? 1 : pool.maximumUses ?? Number(maximumUses)
          }, 'Coupons activated. Usage limits are fixed after activation.').then(async result => {
            if (result && batch) await viewBatch(pool.id, batch.requestId)
          })
        }}>Activate coupons</Button>
      </>}
      {pool.status === 'ACTIVE' && <Help>To generate additional codes, edit the promotion and create a new group.
        Existing codes and their usage are preserved.</Help>}
      <Button type="button" variant="negative" isDisabled={disabled || issuePending || pool.status === 'SUSPENDED'} onPress={() => {
        void execute({ operation: 'couponSuspendPool', poolId: pool.id, version: pool.version },
          'Coupons suspended. New applications and order validation are blocked.').then(result => { if (result) clearCodes() })
      }}>Suspend coupons</Button>
    </Section>}
    <Section title="Look up a code" label="Look up a code" description="Check an exact code's usage without applying or consuming it. This does not test cart eligibility.">
      <form className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16 })} onSubmit={async event => {
        event.preventDefault(); setInspection(undefined)
        const result = await execute({ operation: 'couponInspect', code: inspectCode })
        if (result) setInspection(result.inspection)
      }}>
        <Field label="Code to inspect" disabled={disabled || issuePending} autoComplete="off" required minLength={4} maxLength={64}
          value={inspectCode} onChange={value => { setInspectCode(value); setInspection(undefined) }} />
        <Button type="submit" variant="secondary" isDisabled={disabled || issuePending}>Check code</Button>
      </form>
      {inspection && <p role="status">{inspection.inventoryStatus === 'NOT_FOUND' ? 'Code not found.'
        : inspection.usage ? `${label(inspection.usage.state)}. Redeemed: ${inspection.usage.committed}. Reserved: ${inspection.usage.reserved}. Remaining: ${inspection.usage.available}.`
          : 'Code exists; usage was not returned. Refresh to check availability.'}
        {' '}Cart eligibility and checkout readiness still apply.</p>}
      {inspection?.poolId && <Button type="button" variant="secondary" isDisabled={disabled || issuePending}
        onPress={() => { void openCoupons(inspection.poolId!) }}>Open this code's group</Button>}
    </Section>
  </Page>
}
