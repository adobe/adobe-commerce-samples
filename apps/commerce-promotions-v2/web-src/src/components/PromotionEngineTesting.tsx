import { useEffect, useRef, useState } from 'react'
import { AlertDialog, Button, DialogContainer } from '@react-spectrum/s2'
import type { ManagerState } from '../../../src/types/management'
import { promotionProfileSchema, type PromotionProfile, type EnginePromotion } from '../../../src/promotion-engine/types'
import type { ConnectionSettings } from '../management'
import {
  inspectPromotionOrder, newPromotionProfile, previewPromotionEngine, readPromotionProfile,
  savePromotionTestProfile, splitIds, editPromotionWebsite, type EnginePreviewResult, type PromotionProfileState, type EnginePreviewRequest
} from '../promotion-engine-testing'
import { Field, Select, Choice } from './SpectrumFields'
import { Modal } from './Modal'
import { PromotionEngineEditor } from './PromotionEngineEditor'
import { Help, Notice } from './ui'

const message = (error: unknown) => error instanceof Error ? error.message : 'Promotion Engine testing request failed.'
const json = (value: unknown) => JSON.stringify(value, null, 2)
interface PreviewLine { id: string; sku: string; parentSku: string; quantity: string }

export function PromotionEngineTesting({ settings, workspace, onSaved, onClose }: {
  settings: ConnectionSettings; workspace: ManagerState; onSaved: () => Promise<void>; onClose: () => void
}) {
  const [saved, setSaved] = useState<PromotionProfileState | null>(null)
  const [profile, setProfile] = useState<PromotionProfile>(() => newPromotionProfile(workspace.storeId, workspace.currency))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<{ promotion?: EnginePromotion; index?: number } | null>(null)
  const [confirm, setConfirm] = useState<'activate' | 'disable' | 'reload' | null>(null)
  const [profileJson, setProfileJson] = useState<string | null>(null)
  const [lines, setLines] = useState<PreviewLine[]>(() => [
    { id: crypto.randomUUID(), sku: '', parentSku: '', quantity: '1' }
  ])
  const [time, setTime] = useState('')
  const [group, setGroup] = useState('')
  const [customer, setCustomer] = useState('')
  const [segments, setSegments] = useState('')
  const [authorized, setAuthorized] = useState('')
  const [shipping, setShipping] = useState('[]')
  const [preview, setPreview] = useState<EnginePreviewResult | null>(null)
  const [previewChanged, setPreviewChanged] = useState(false)
  const [lookup, setLookup] = useState('')
  const [inspection, setInspection] = useState<unknown>(null)
  const alive = useRef(true)
  const inFlight = useRef(false)
  const dirty = saved !== null && (json(profile) !== json(saved.profile ?? newPromotionProfile(workspace.storeId, workspace.currency)) || profileJson !== null)
  const website = profile.websites.find(value => value.id === profile.websiteId)
  const disabled = busy || saved === null

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true); setError(''); setNotice('')
    try { await work() }
    catch (failure) { if (alive.current) setError(message(failure)) }
    finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  async function reload() {
    const result = await readPromotionProfile(settings)
    if (!alive.current) return
    setSaved(result); setProfile(result.profile ?? newPromotionProfile(workspace.storeId, workspace.currency))
    setProfileJson(null); setPreview(null); setInspection(null)
  }
  useEffect(() => {
    alive.current = true
    void run(reload)
    return () => { alive.current = false }
  }, [])

  const change = (next: PromotionProfile) => { setProfile(next); setPreview(null); setNotice('') }
  function candidate() {
    const result = promotionProfileSchema.parse(profileJson === null ? profile : JSON.parse(profileJson))
    if (result.enabled !== (saved?.profile?.enabled ?? false)) {
      throw new Error('Use the separate activation/deactivation controls; do not change enabled in JSON.')
    }
    return result
  }
  async function persist(enabled: boolean, activationConfirmed = false) {
    if (!saved) throw new Error('Load the current promotion profile first.')
    const draft = candidate()
    const result = await savePromotionTestProfile(settings, saved, draft, enabled, activationConfirmed)
    if (!alive.current) return
    setSaved(result); setProfile(result.profile); setProfileJson(null); setPreview(null); setInspection(null)
    setNotice(enabled ? 'Promotion profile activated. Live pricing publication was requested by this save; verify native checkout separately.'
      : 'Profile saved disabled. Preview is available; Promotion Engine pricing is not enabled.')
    try { await onSaved() }
    catch (failure) { throw new Error(`Profile save succeeded, but workspace refresh failed: ${message(failure)} Reload the workspace before other edits.`) }
  }
  const editWebsite = (patch: Partial<PromotionProfile['websites'][number]>) => {
    if (!website) return
    change(editPromotionWebsite(profile, patch))
  }
  const previewInputChanged = () => { setPreview(null); setPreviewChanged(true) }
  const blockedPreview = disabled || dirty || !saved?.profile
  return <Modal title="Promotion Engine testing workspace" onClose={onClose} wide hasChanges={dirty} busy={busy}>
    {close => <div className="pm-form-scroll" style={{ maxHeight: 'calc(85vh - 100px)' }}>
      <Help>Administrative test controls for this associated store. Existing promotions remain separate and unchanged. Preview never reserves codes, changes carts or places orders.</Help>
      <Notice variant="notice">Shipping discounts, native special/group/tier arbitration, callback segments, external agent/PPP and downstream bindings are not certified. Automatic cancellation delivery is not ready.</Notice>
      {error && <Notice variant="negative" live="alert">{error}</Notice>}
      {notice && <Notice variant="positive" live="status">{notice}</Notice>}
      <div className="pm-editor-actions">
        <Button type="button" variant="secondary" isDisabled={busy} onPress={() => {
          if (dirty) setConfirm('reload'); else void run(reload)
        }}>Reload promotion profile</Button>
        <Button type="button" variant="secondary" isDisabled={busy} onPress={close}>Close Promotion Engine testing</Button>
      </div>
      <section className="pm-card pm-setup-card" aria-label="Promotion profile configuration">
        <h2>Promotion Engine test profile</h2>
        <p>Store {workspace.storeId} | {workspace.currency} | Saved status: <strong>{saved?.profile ? saved.profile.enabled ? 'Enabled' : 'Disabled' : 'Not configured'}</strong></p>
        {saved && <Help>Workspace version {saved.version} | Profile revision {saved.revision ?? 'None'}</Help>}
        <fieldset disabled={disabled || profileJson !== null} style={{ border: 0, padding: 0, minWidth: 0 }}>
          <div className="pm-form-grid">
            <Select label="Promotion Engine website context" value={profile.websiteId} onChange={websiteId => change({ ...profile, websiteId })}>
              {profile.websites.map(value => <Choice key={value.id} value={value.id}>{value.id} ({value.currency})</Choice>)}
            </Select>
            <Field label="Promotion Engine website ID" value={website?.id ?? ''} required onChange={id => editWebsite({ id })} />
            <Field label="Promotion Engine website time zone" value={website?.timeZone ?? ''} required onChange={timeZone => editWebsite({ timeZone })} />
            <Field label="Promotion Engine website currency" value={website?.currency ?? ''} readOnly />
          </div>
          <Help>Website IDs are profile identifiers, not inferred native Commerce website IDs. The current website must include store {workspace.storeId}. Advanced JSON supports multiple website mappings.</Help>
        </fieldset>
        <div className="pm-table-wrap"><table className="pm-table">
          <thead><tr><th>Promotion</th><th>Status</th><th>Scope / benefit</th><th>Priority</th><th>Actions</th></tr></thead>
          <tbody>{profile.promotions.map((promotion, index) => <tr key={`${index}:${promotion.id}`}>
            <td>{promotion.description}<small>{promotion.id}</small></td><td>{promotion.status}{promotion.requires_redemption ? ' / coupon required' : ''}</td>
            <td>{promotion.scope} / {promotion.benefit.type}</td><td>{promotion.priority}</td>
            <td><Button type="button" variant="secondary" isDisabled={disabled || profileJson !== null} onPress={() => setEditor({ promotion, index })}>Edit {promotion.description}</Button>
              <Button type="button" variant="secondary" isDisabled={disabled || profileJson !== null} onPress={() =>
                change({ ...profile, promotions: profile.promotions.filter((_, position) => position !== index) })}>Remove {promotion.description} from draft</Button></td>
          </tr>)}</tbody>
        </table></div>
        {!profile.promotions.length && <p>No engine promotions. Add a definition, set it Active for preview eligibility and save the profile disabled.</p>}
        <Button type="button" variant="secondary" isDisabled={disabled || profileJson !== null} onPress={() => setEditor({})}>Add engine promotion</Button>
        <details><summary>Advanced profile JSON</summary>
          <Help>Complete profile editing supports every backend field. Do not edit enabled here; activation is confirmed separately.</Help>
          {profileJson === null ? <Button type="button" variant="secondary" isDisabled={disabled}
            onPress={() => setProfileJson(json(profile))}>Edit complete profile JSON</Button> : <>
            <Field label="Complete promotion profile JSON" multiline rows={20} disabled={busy} value={profileJson}
              onChange={value => { setProfileJson(value); setPreview(null) }} />
            <Button type="button" variant="secondary" isDisabled={busy} onPress={() => {
              try { const parsed = candidate(); setProfile(parsed); setProfileJson(null); setError(''); setPreview(null) }
              catch (failure) { setError(message(failure)) }
            }}>Use profile JSON</Button>
            <Button type="button" variant="secondary" isDisabled={busy} onPress={() => setProfileJson(null)}>Discard profile JSON edits</Button>
          </>}
        </details>
        <div className="pm-editor-actions">
          <Button type="button" variant="primary" isDisabled={disabled} onPress={() => {
            if (saved?.profile?.enabled) setConfirm('disable')
            else void run(() => persist(false))
          }}>Save disabled test profile</Button>
          {saved?.profile?.enabled
            ? <Button type="button" variant="secondary" isDisabled={disabled || dirty} onPress={() => setConfirm('disable')}>Deactivate promotion profile</Button>
            : <Button type="button" variant="accent" isDisabled={disabled || dirty || !saved?.profile}
              onPress={() => setConfirm('activate')}>Review live activation</Button>}
        </div>
        {dirty && <p role="status">Unsaved profile changes. Save disabled before preview or live activation.</p>}
      </section>
      <section className="pm-card pm-setup-card" aria-label="Promotion Engine calculation preview">
        <h2>Calculation preview</h2>
        <Help>Uses the saved profile with live Commerce prices, categories and attributes, even when the profile is disabled. Active/scheduled definitions must qualify at the preview time. No native cart mutation. Prices below exclude native checkout shipping/tax.</Help>
        <fieldset disabled={disabled} style={{ border: 0, padding: 0, minWidth: 0 }}>
          {lines.map((line, index) => <div className="pm-form-grid" key={line.id}>
            <Field label={`Promotion Engine preview SKU ${index + 1}`} required value={line.sku} onChange={sku => {
              setLines(values => values.map(value => value.id === line.id ? { ...value, sku: sku.trim() } : value)); previewInputChanged()
            }} />
            <Field label={`Promotion Engine preview parent SKU ${index + 1} (optional)`} value={line.parentSku} onChange={parentSku => {
              setLines(values => values.map(value => value.id === line.id ? { ...value, parentSku: parentSku.trim() } : value)); previewInputChanged()
            }} />
            <Field label={`Promotion Engine preview quantity ${index + 1}`} type="number" min={1} step={1} value={line.quantity} onChange={quantity => {
              setLines(values => values.map(value => value.id === line.id ? { ...value, quantity } : value)); previewInputChanged()
            }} />
            <Button type="button" variant="secondary" isDisabled={lines.length === 1} onPress={() => {
              setLines(values => values.filter(value => value.id !== line.id)); previewInputChanged()
            }}>Remove preview line {index + 1}</Button>
          </div>)}
          <Button type="button" variant="secondary" isDisabled={lines.length >= 1000} onPress={() => {
            setLines(values => [...values, { id: crypto.randomUUID(), sku: '', parentSku: '', quantity: '1' }]); previewInputChanged()
          }}>Add preview line</Button>
          <div className="pm-form-grid">
            <Field label="Promotion Engine preview time (ISO offset)" value={time} placeholder="Blank uses server time" onChange={value => { setTime(value); previewInputChanged() }} />
            <Field label="Promotion Engine preview customer group" value={group} onChange={value => { setGroup(value); previewInputChanged() }} />
            <Field label="Promotion Engine preview customer ID" value={customer} onChange={value => { setCustomer(value); previewInputChanged() }} />
            <Field label="Promotion Engine preview segment IDs" value={segments} onChange={value => { setSegments(value); previewInputChanged() }} />
            <Field label="Authorized promotion IDs (preview only)" value={authorized} onChange={value => { setAuthorized(value); previewInputChanged() }} />
          </div>
          <details><summary>Shipping quotes (preview only)</summary>
            <Help>Array of code, amount in integer cents and rank. These are test inputs, not native selected shipping rates.</Help>
            <Field label="Promotion Engine preview shipping methods JSON" multiline rows={5} value={shipping} onChange={value => { setShipping(value); previewInputChanged() }} />
          </details>
        </fieldset>
        <Button type="button" variant="accent" isDisabled={blockedPreview} onPress={() => void run(async () => {
          setPreview(null)
          const input: EnginePreviewRequest = {
            operation: 'evaluatePromotions', items: lines.map(line => ({
              id: line.id, sku: line.sku, ...(line.parentSku ? { parentSku: line.parentSku } : {}), quantity: Number(line.quantity)
            })),
            authorizedPromotionIds: splitIds(authorized), shippingMethods: JSON.parse(shipping),
            ...(time.trim() ? { time: time.trim() } : {}), ...(group.trim() ? { customerGroup: group.trim() } : {}),
            ...(customer.trim() ? { customerId: customer.trim() } : {}), ...(segments.trim() ? { segmentIds: splitIds(segments) } : {})
          }
          const result = await previewPromotionEngine(settings, input)
          if (alive.current) { setPreview(result); setPreviewChanged(false) }
        })}>Run Promotion Engine preview</Button>
        {!saved?.profile && <p>Save a disabled test profile first.</p>}
        {previewChanged && !preview && <p>Run preview to calculate the current inputs.</p>}
        {preview && <PreviewResult result={preview} />}
      </section>
      <section className="pm-card pm-setup-card" aria-label="Promotion Engine API inspector">
        <h2>Order promotion history</h2>
        <Help>Reads the promotions captured for a placed order. Enter the numeric order entity ID; only captured decisions are available. Cart and product promotions are shown by Commerce itself from the checkout webhook.</Help>
        <div className="pm-form-grid">
          <Field label="Native order entity ID" disabled={disabled} value={lookup}
            onChange={value => { setLookup(value); setInspection(null) }} />
        </div>
        <Button type="button" variant="primary" isDisabled={disabled || !lookup.trim()} onPress={() => void run(async () => {
          setInspection(null)
          const result = await inspectPromotionOrder(settings, lookup)
          if (alive.current) setInspection(result)
        })}>Run API lookup</Button>
        {inspection !== null && <section aria-label="Promotion Engine API lookup result">
          <h3>Verified backend response</h3>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{json(inspection)}</pre>
        </section>}
      </section>
      {editor && <PromotionEngineEditor promotion={editor.promotion} onClose={() => setEditor(null)} onSave={promotion => {
        const index = editor.index
        change({ ...profile, promotions: index === undefined ? [...profile.promotions, promotion]
          : profile.promotions.map((value, position) => position === index ? promotion : value) })
        setEditor(null)
      }} />}
      <DialogContainer onDismiss={() => { if (!busy) setConfirm(null) }}>
        {confirm && <AlertDialog title={confirm === 'activate' ? 'Activate Promotion Engine pricing for this store?' :
          confirm === 'disable' ? 'Save disabled and deactivate Promotion Engine pricing?' : 'Discard edits and reload promotion profile?'}
          variant={confirm === 'reload' ? 'destructive' : 'confirmation'} cancelLabel="Cancel"
          primaryActionLabel={confirm === 'activate' ? 'Confirm live activation' : confirm === 'disable' ? 'Confirm deactivation' : 'Discard and reload'}
          autoFocusButton="cancel" onCancel={() => setConfirm(null)} onPrimaryAction={() => {
            const action = confirm; setConfirm(null)
            void run(() => action === 'reload' ? reload() : persist(action === 'activate', action === 'activate'))
          }}>
          {confirm === 'activate' ? 'This publishes the saved profile and can change real shopper prices for this associated store. Unsupported native definitions will be rejected by the backend. Preview is not native checkout certification.'
            : confirm === 'disable' ? 'This saves your current edits with Promotion Engine disabled and publishes the change. Existing Promotion Engine prices may require native cart recalculation. Other promotions are not deleted.'
              : 'Local Promotion Engine edits will be discarded. The latest saved version will be loaded; other promotions are unchanged.'}
        </AlertDialog>}
      </DialogContainer>
    </div>}
  </Modal>
}

function PreviewResult({ result }: { result: EnginePreviewResult }) {
  const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: result.currency }).format(value / 10 ** result.minorUnitDigits)
  return <section aria-label="Promotion Engine preview result">
    <h3>Preview only - not applied to checkout</h3>
    <p>Subtotal at Commerce prices {money(result.subtotal)} | Cart savings {money(result.cartDiscount)} | Total {money(result.total)}</p>
    <div className="pm-table-wrap"><table className="pm-table">
      <thead><tr><th>Promotion</th><th>Scope</th><th>Outcome</th><th>Reason</th><th>Savings</th></tr></thead>
      <tbody>{result.decisions.map(value => <tr key={value.id}><td>{value.description}</td><td>{value.scope}</td><td>{value.outcome}</td><td>{value.reason}</td><td>{money(value.discount)}</td></tr>)}</tbody>
    </table></div>
    <details><summary>Lines, allocations and shipping quotes (integer cents)</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{json(result)}</pre></details>
  </section>
}
