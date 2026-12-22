import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertDialog, Button, Cell, Checkbox, Column, DatePicker, DialogContainer, Link, ProgressCircle, Row,
  TableBody, TableHeader, TableView, Text
} from '@react-spectrum/s2'
import Add from '@react-spectrum/s2/icons/Add'
import MegaphonePromote from '@react-spectrum/s2/illustrations/linear/MegaphonePromote'
import NoSearchResults from '@react-spectrum/s2/illustrations/linear/NoSearchResults'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { parseDate, parseDateTime, type CalendarDate, type CalendarDateTime } from '@internationalized/date'
import { ZodError } from 'zod'
import {
  nativeCatalogDraftSchema, type CatalogCondition, type NativeCatalogDraft,
  type NativeCatalogRule, type NativeCatalogState
} from '../../../src/types/native-catalog'
import type { ConnectionSettings } from '../management'
import { catalogActionLabels, readNativeCatalog, saveNativeCatalog, setNativeCatalogStatus } from '../native-catalog'
import { errorText } from '../errors'
import { Field, Select, Choice } from './SpectrumFields'
import { CommercePicker } from './CommercePicker'
import { PromotionFlow } from './PromotionFlow'
import { FieldGrid, PageHeader, Section, Stack, Toolbar } from './Layout'
import { Detail, EmptyState, Help, Notice, ReviewList, RowActions, Status } from './ui'
import { PROMOTIONS_DESCRIPTION, PROMOTIONS_TITLE } from './CartPromotions'
import { ScopeFilterSelect, ScopePicker, inScopeFilter, scopeFromViews } from './ScopePicker'
import { scopeLabel } from '../../../src/types/scope'

const catalogScopeLabel = (websiteIds: readonly number[], state: NativeCatalogState) =>
  state.stores.length ? scopeLabel({ website_ids: websiteIds.map(String) }, state.stores, state.websiteId) : `Website ${websiteIds.join(', ')}`

const message = (error: unknown) => errorText(error, 'Native catalog request failed.')
const emptyCondition = (): NonNullable<NativeCatalogDraft['condition']> => ({ aggregator: 'all', match: true, conditions: [] })
const draftFor = (rule?: NativeCatalogRule): NativeCatalogDraft => nativeCatalogDraftSchema.parse(rule ? {
  name: rule.name, description: rule.description, simple_action: rule.simple_action, discount_amount: rule.discount_amount,
  customer_group_ids: rule.customer_group_ids, sort_order: rule.sort_order, stop_rules_processing: rule.stop_rules_processing,
  from_date: rule.from_date, to_date: rule.to_date, condition: rule.condition, website_ids: rule.website_ids
} : {
  name: '', description: '', simple_action: 'by_percent', discount_amount: 10, customer_group_ids: [0],
  sort_order: 10, stop_rules_processing: 0, from_date: '', to_date: '', condition: emptyCondition()
})
const newDraft = (): NativeCatalogDraft => ({
  name: '', description: '', simple_action: 'by_percent', discount_amount: 10, customer_group_ids: [0],
  sort_order: 10, stop_rules_processing: 0, from_date: '', to_date: '', condition: emptyCondition()
})

/** Draft fields each flow step owns; Continue validates only the current step's fields. */
const STEP_FIELDS: readonly (readonly (keyof NativeCatalogDraft)[])[] = [
  ['name', 'description', 'simple_action', 'discount_amount', 'sort_order', 'stop_rules_processing'],
  ['customer_group_ids', 'condition'],
  ['from_date', 'to_date']
]
function validateStep(draft: NativeCatalogDraft, step: number): string | undefined {
  const result = nativeCatalogDraftSchema.safeParse(draft)
  if (result.success) return undefined
  const fields = STEP_FIELDS[step] ?? []
  const issues = result.error.issues.filter(issue => fields.includes(issue.path[0] as keyof NativeCatalogDraft))
  return issues.length ? errorText(new ZodError(issues)) : undefined
}

// Native boundaries are either a date (Commerce Admin timezone) or an exact UTC timestamp.
const toDateValue = (text: string): CalendarDate | CalendarDateTime | null => {
  if (!text) return null
  try { return text.length > 10 ? parseDateTime(text.replace(' ', 'T')) : parseDate(text) } catch { return null }
}
const fromDateValue = (value: CalendarDate | CalendarDateTime | null) =>
  value ? value.toString().replace('T', ' ').slice(0, 19) : ''
const offerSummary = (rule: Pick<NativeCatalogDraft, 'simple_action' | 'discount_amount'>, currency: string) =>
  rule.simple_action.endsWith('percent') ? `${catalogActionLabels[rule.simple_action]}: ${rule.discount_amount}%`
    : `${catalogActionLabels[rule.simple_action]}: ${currency} ${rule.discount_amount}`

const operatorLabels: Record<string, string> = {
  '==': 'is', '!=': 'is not', '()': 'is one of', '!()': 'is not one of', '{}': 'contains', '!{}': 'does not contain',
  '>=': 'is at least', '>': 'is more than', '<=': 'is at most', '<': 'is less than', '<=>': 'is undefined'
}
// SKU and category conditions are chosen from Commerce with a picker; Commerce stores them as comma-separated lists.
const pickerEntities: Record<string, 'products' | 'categories'> = { sku: 'products', category_ids: 'categories' }
const listValue = (value?: string) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean)

function Conditions({ node, metadata, onChange, disabled, settings, depth = 0 }: {
  node: CatalogCondition; metadata: NativeCatalogState['metadata']; onChange: (value: CatalogCondition) => void; disabled: boolean
  settings: ConnectionSettings; depth?: number
}) {
  if (node.conditions) return <div className={style({
    display: 'flex', flexDirection: 'column', rowGap: 16, padding: 16, borderRadius: 'lg',
    borderWidth: 1, borderStyle: 'solid', borderColor: 'gray-200'
  })}>
    <Select label={`Condition group ${depth + 1}`} disabled={disabled} value={`${node.aggregator}:${node.match}`}
      onChange={value => onChange({ ...node, aggregator: value.startsWith('all:') ? 'all' : 'any', match: value.endsWith(':true') })}>
      <Choice value="all:true">All conditions match</Choice><Choice value="any:true">Any condition matches</Choice>
      <Choice value="all:false">Not all conditions match</Choice><Choice value="any:false">No condition matches</Choice>
    </Select>
    {node.conditions.map((child, index) => <Stack key={index} gap="tight">
      <Conditions node={child} metadata={metadata} disabled={disabled} settings={settings} depth={depth + 1}
        onChange={value => onChange({ ...node, conditions: node.conditions!.map((item, position) => position === index ? value : item) })} />
      <div><Button variant="secondary" size="S" isDisabled={disabled} onPress={() => onChange({
        ...node, conditions: node.conditions!.filter((_, position) => position !== index)
      })}>Remove condition {index + 1}</Button></div>
    </Stack>)}
    <div className={style({ display: 'flex', flexWrap: 'wrap', gap: 8 })}>
      <Button variant="secondary" isDisabled={disabled || !metadata.condition_attributes.length} onPress={() => {
        const attribute = metadata.condition_attributes.find(value => value.attribute_code === 'sku') ?? metadata.condition_attributes[0]
        if (!attribute) return
        const operator = pickerEntities[attribute.attribute_code] && attribute.operators.includes('()') ? '()' : attribute.operators[0]
        onChange({ ...node, conditions: [...node.conditions!, { attribute_code: attribute.attribute_code, operator, value: '' }] })
      }}>Add product condition</Button>
      <Button variant="secondary" isDisabled={disabled || depth >= 8}
        onPress={() => onChange({ ...node, conditions: [...node.conditions!, emptyCondition()] })}>Add condition group</Button>
    </div>
    {!node.conditions.length && <Help>An empty group matches the entire catalog. Add conditions to restrict eligibility.</Help>}
  </div>
  const attribute = metadata.condition_attributes.find(value => value.attribute_code === node.attribute_code)
  const entity = node.attribute_code ? pickerEntities[node.attribute_code] : undefined
  const operators = entity ? (attribute?.operators ?? []).filter(value => value === '()' || value === '!()') : attribute?.operators ?? []
  return <Stack gap="tight">
    <FieldGrid>
      <Select label="Product attribute" disabled={disabled} value={node.attribute_code} onChange={value => {
        const next = metadata.condition_attributes.find(item => item.attribute_code === value)
        if (!next) return
        const operator = pickerEntities[value] && next.operators.includes('()') ? '()' : next.operators[0]
        onChange({ attribute_code: value, operator, value: '' })
      }}>{metadata.condition_attributes.map(value => <Choice key={value.attribute_code} value={value.attribute_code}>{value.label}</Choice>)}</Select>
      <Select label="Condition operator" disabled={disabled} value={node.operator} onChange={value => onChange({ ...node, operator: value })}>
        {operators.map(value => <Choice key={value} value={value}>{operatorLabels[value] ?? value}</Choice>)}
      </Select>
      {!entity && <Field label={`Condition value${attribute?.input_type === 'select' || attribute?.input_type === 'multiselect' ? ' (native option IDs)' : ''}`}
        disabled={disabled} required value={node.value ?? ''} onChange={value => onChange({ ...node, value })} />}
    </FieldGrid>
    {entity && <CommercePicker entity={entity} label={entity === 'products' ? 'Products' : 'Categories'} required settings={settings} available
      disabled={disabled} selected={listValue(node.value)} onChange={values => onChange({ ...node, value: values.join(',') })} />}
    {!entity && attribute?.value_source && <Help>Native value reference: {attribute.value_source}</Help>}
  </Stack>
}

function conditionSummary(node: CatalogCondition): string {
  if (!node.conditions) return `${node.attribute_code} ${operatorLabels[node.operator ?? ''] ?? node.operator} ${node.value ?? ''}`.trim()
  if (!node.conditions.length) return 'All products'
  const joiner = node.aggregator === 'all' ? ' and ' : ' or '
  const inner = node.conditions.map(conditionSummary).join(joiner)
  return node.match ? inner : `not (${inner})`
}

function CatalogPromotionFlow({ source, state, settings, onSaved, onClose }: {
  source?: NativeCatalogRule; state: NativeCatalogState; settings: ConnectionSettings
  onSaved: () => Promise<void>; onClose: () => void
}) {
  const initial = useRef(source ? draftFor(source) : newDraft())
  const [draft, setDraft] = useState<NativeCatalogDraft>(initial.current)
  const [enabled, setEnabled] = useState(!!source?.is_active)
  const [step, setStep] = useState(0)
  const [exactTime, setExactTime] = useState(() => initial.current.from_date.length > 10 || initial.current.to_date.length > 10)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const inFlight = useRef(false)
  const update = (patch: Partial<NativeCatalogDraft>) => { setDraft(value => ({ ...value, ...patch })); setError('') }
  const websites = draft.website_ids ?? [state.websiteId]
  const views = state.stores.filter(view => websites.includes(view.websiteId)).map(view => view.id)
  const percent = draft.simple_action.endsWith('percent')
  const dateField = (key: 'from_date' | 'to_date', label: string) => <DatePicker label={label}
    granularity={exactTime ? 'second' : 'day'} hourCycle={24} isDisabled={busy || uncertain}
    value={toDateValue(draft[key])} onChange={value => update({ [key]: fromDateValue(value) })} />
  const submit = async () => {
    if (inFlight.current || uncertain) return
    setError('')
    let candidate: NativeCatalogDraft
    try { candidate = nativeCatalogDraftSchema.parse(draft) } catch (failure) { setError(message(failure)); return }
    inFlight.current = true; setBusy(true)
    try {
      await saveNativeCatalog(settings, candidate, enabled, source?.rule_id, source ? state.fingerprints[String(source.rule_id)] : undefined)
      try { await onSaved(); onClose() }
      catch (failure) { setUncertain(true); setError(`The promotion was saved, but the list could not refresh. Close and reload before editing again. ${message(failure)}`) }
    } catch (failure) {
      setUncertain(true)
      setError(`${message(failure)} Close and reload the list before saving again. Your entries are kept.`)
    } finally { inFlight.current = false; setBusy(false) }
  }
  return <PromotionFlow title={source ? `Edit catalog promotion: ${source.name}` : 'Create catalog promotion'}
    step={step} onStep={next => { setError(''); setStep(next) }} busy={busy} error={error}
    dirty={JSON.stringify(draft) !== JSON.stringify(initial.current) || enabled !== !!source?.is_active} inputsLocked={uncertain} actionDisabled={uncertain}
    onContinue={() => {
      const problem = validateStep(draft, step) ?? (step === 1 && state.stores.length && !websites.length ? 'Choose at least one website.' : undefined)
      if (problem) setError(problem)
      else { setError(''); setStep(step + 1) }
    }}
    onSubmit={submit} onClose={onClose} actionLabel={enabled ? 'Save promotion' : 'Save draft'}>
    {step === 0 && <>
      <legend>What are you offering?</legend>
      <Help>Commerce applies catalog promotions to product prices before the cart. Amounts are in {state.currency}.</Help>
      <Field label="Catalog promotion name" autoFocus value={draft.name} required maxLength={255} onChange={name => update({ name })} />
      <FieldGrid>
        <Select label="Catalog discount action" value={draft.simple_action} onChange={value => {
          if (value === 'by_percent' || value === 'by_fixed' || value === 'to_percent' || value === 'to_fixed') update({ simple_action: value })
        }}>
          {state.metadata.simple_actions.filter(value => value in catalogActionLabels).map(value =>
            <Choice key={value} value={value}>{catalogActionLabels[value]}</Choice>)}
        </Select>
        <Field label={percent ? 'Catalog discount amount (%)' : `Catalog discount amount (${state.currency})`} type="number" min={0} max={percent ? 100 : undefined}
          step="any" required value={draft.discount_amount} onChange={value => update({ discount_amount: value === '' ? NaN : Number(value) })} />
        <Field label="Catalog priority" type="number" min={0} step="1" required value={draft.sort_order}
          onChange={value => update({ sort_order: value === '' ? NaN : Number(value) })} />
      </FieldGrid>
      <Help>Lower priority numbers run first.</Help>
      <Checkbox isSelected={draft.stop_rules_processing === 1} onChange={value => update({ stop_rules_processing: value ? 1 : 0 })}>
        Stop later native catalog rules</Checkbox>
      <Field label="Catalog description" multiline value={draft.description} onChange={description => update({ description })} />
    </>}
    {step === 1 && <>
      <legend>Who and what qualifies?</legend>
      <CommercePicker entity="customer-groups" label="Catalog customer groups" settings={settings} available selected={draft.customer_group_ids.map(String)}
        disabled={busy || uncertain} required onChange={values => update({ customer_group_ids: values.map(Number) })} />
      <Help>Group 0 is NOT LOGGED IN. Select every eligible group explicitly.</Help>
      <ScopePicker stores={state.stores} selected={views} currency={state.currency} websiteOnly disabled={busy || uncertain}
        onChange={value => update({ website_ids: (scopeFromViews(value, state.stores, true).website_ids ?? []).map(Number) })} />
      <Help>Choose products or categories from Commerce, or target other product attributes this store offers.</Help>
      <Conditions node={draft.condition} metadata={state.metadata} settings={settings} disabled={busy || uncertain} onChange={value => update({
        condition: { aggregator: value.aggregator ?? 'all', match: value.match ?? true, conditions: value.conditions ?? [] }
      })} />
    </>}
    {step === 2 && <>
      <legend>When should it run?</legend>
      <Select label="Promotion state" value={enabled ? 'ENABLED' : 'DRAFT'} onChange={value => { setEnabled(value === 'ENABLED'); setError('') }}>
        <Choice value="DRAFT">Draft</Choice>
        {state.activationReady || enabled ? <Choice value="ENABLED">Enabled</Choice> : null}
      </Select>
      {!state.activationReady && <Help>{state.activationMessage}</Help>}
      <Select label="Date boundaries" value={exactTime ? 'time' : 'day'} onChange={value => {
        const time = value === 'time'
        setExactTime(time)
        update({
          from_date: draft.from_date ? time ? `${draft.from_date.slice(0, 10)} 00:00:00` : draft.from_date.slice(0, 10) : '',
          to_date: draft.to_date ? time ? `${draft.to_date.slice(0, 10)} 23:59:59` : draft.to_date.slice(0, 10) : ''
        })
      }}>
        <Choice value="day">Whole days (Commerce Admin timezone)</Choice>
        <Choice value="time">Exact time (UTC)</Choice>
      </Select>
      <FieldGrid>
        {dateField('from_date', 'Catalog start (optional)')}
        {dateField('to_date', 'Catalog end (optional)')}
      </FieldGrid>
      <Help>Leave dates empty for an open start or end. Native scheduling and catalog propagation must be verified on this store.</Help>
    </>}
    {step === 3 && <>
      <legend>Review your catalog promotion</legend>
      <ReviewList items={[
        ['Name', draft.name],
        ['Offer', offerSummary(draft, state.currency)],
        ['Priority', `${draft.sort_order}${draft.stop_rules_processing ? ' · stops later catalog rules' : ''}`],
        ['Customer groups', draft.customer_group_ids.join(', ')],
        state.stores.length > 0 && ['Where it applies', catalogScopeLabel(websites, state)],
        ['Products', conditionSummary(draft.condition)],
        ['Dates', `${draft.from_date || 'Open start'} to ${draft.to_date || 'Open end'}`],
        ['State', enabled ? 'Enabled' : 'Draft']
      ]} />
      <Notice variant="informative">{enabled ? 'Saving changes catalog prices for the selected customer groups, subject to the schedule. Commerce updates prices asynchronously.'
        : 'Your draft will be saved but will not change prices.'}</Notice>
    </>}
  </PromotionFlow>
}

export function NativeCatalogPromotions({ settings, connected, locked, switcher }: {
  settings: ConnectionSettings; connected: boolean; locked: boolean; switcher: ReactNode
}) {
  const [state, setState] = useState<NativeCatalogState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<{ source?: NativeCatalogRule } | null>(null)
  const [confirm, setConfirm] = useState<NativeCatalogRule | null>(null)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('All')
  const [scope, setScope] = useState('all')
  const alive = useRef(true)
  const inFlight = useRef(false)
  const disabled = locked || busy || !connected
  const reload = async (page = state?.page ?? 1) => {
    const result = await readNativeCatalog(settings, page)
    if (alive.current) setState(result)
  }
  const run = async (work: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    try { await work() } catch (failure) { if (alive.current) setError(message(failure)) }
    finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  useEffect(() => {
    alive.current = true
    if (connected) void run(() => reload(1))
    return () => { alive.current = false }
  }, [settings, connected])
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (state?.rules ?? []).filter(rule => (status === 'All' || (status === 'Enabled') === !!rule.is_active)
      && inScopeFilter({ website_ids: rule.website_ids.map(String) }, scope, state?.stores ?? [], 0)
      && `${rule.name} ${rule.rule_id}`.toLowerCase().includes(query))
  }, [state, search, status, scope])

  return <>
    <PageHeader title={PROMOTIONS_TITLE} description={PROMOTIONS_DESCRIPTION}
      actions={<Button variant="accent" isDisabled={disabled || !state} onPress={() => setEditor({})}><Add /><Text>Create catalog promotion</Text></Button>}>
      {switcher}
    </PageHeader>
    {error && <Notice variant="negative" live="alert">{error}</Notice>}
    {notice && <Notice variant="positive" live="status">{notice}</Notice>}
    {state && !state.activationReady && <Notice variant="notice" title="Catalog promotions can't be enabled yet">{state.activationMessage}</Notice>}
    <Section title="Catalog promotions" label="Catalog promotions"
      description={state ? `Amounts in ${state.currency}. Commerce updates catalog prices asynchronously; verify storefront prices after enabling.`
        : 'Native Commerce catalog price rules for this store.'}
      actions={<Button variant="secondary" isDisabled={disabled} onPress={() => void run(() => reload())}>{busy ? 'Working...' : 'Refresh status'}</Button>}>
      <Toolbar>
        <Field label="Search promotions" type="search" placeholder="Name or rule ID" value={search} onChange={setSearch} className="pm-search" />
        <ScopeFilterSelect stores={state?.stores ?? []} value={scope} onChange={setScope} />
        <Select label="Status" value={status} onChange={setStatus} className="pm-filter">
          {['All', 'Enabled', 'Disabled'].map(value => <Choice key={value} value={value}>{value}</Choice>)}
        </Select>
      </Toolbar>
      {!state ? busy ? <div className={style({ display: 'flex', justifyContent: 'center', paddingY: 32 })}>
        <ProgressCircle aria-label="Loading catalog promotions" isIndeterminate />
      </div> : <Help>Connect the workspace to manage native catalog promotions.</Help>
        : !rows.length ? state.rules.length
          ? <EmptyState illustration={<NoSearchResults />} title="No matching promotions">Try another search or filter.</EmptyState>
          : <EmptyState illustration={<MegaphonePromote />} title="Create your first catalog promotion"
            action={<Button variant="accent" isDisabled={disabled} onPress={() => setEditor({})}>Create catalog promotion</Button>}>
            Catalog promotions change product prices for selected customer groups.
          </EmptyState>
          : <TableView aria-label="Catalog promotions" overflowMode="wrap" styles={style({ width: 'full' })}>
            <TableHeader>
              <Column id="name" isRowHeader minWidth={220}>Promotion</Column>
              <Column id="offer" minWidth={180}>Offer</Column>
              {state.stores.length > 0 && <Column id="scope" minWidth={150}>Where</Column>}
              <Column id="priority" minWidth={120}>Priority</Column>
              <Column id="status" minWidth={140}>Status</Column>
              <Column id="schedule" minWidth={200}>Schedule</Column>
              <Column id="actions" width={56} align="end"><span className="pm-sr-only">Actions</span></Column>
            </TableHeader>
            <TableBody items={rows}>
              {rule => {
                const allowed = state.allowedWebsiteIds.length ? state.allowedWebsiteIds : [state.websiteId]
                const shared = !rule.website_ids.every(id => allowed.includes(id))
                const editable = !disabled && !shared
                return <Row id={rule.rule_id}>
                  <Cell>
                    {editable ? <Link isQuiet onPress={() => setEditor({ source: rule })}>{rule.name}</Link> : <Text>{rule.name}</Text>}
                    <Detail>Native rule #{rule.rule_id}{shared ? ` · Includes a website not in ${state.currency}: read-only` : ''}</Detail>
                  </Cell>
                  <Cell><Text>{offerSummary(rule, state.currency)}</Text><Detail>{rule.customer_group_ids.length} customer groups</Detail></Cell>
                  {state.stores.length > 0 && <Cell><Text>{catalogScopeLabel(rule.website_ids, state)}</Text></Cell>}
                  <Cell><Text>{rule.sort_order}</Text>{rule.stop_rules_processing ? <Detail>Stops later catalog rules</Detail> : null}</Cell>
                  <Cell><Status tone={rule.is_active ? 'positive' : 'neutral'}>{rule.is_active ? 'Enabled' : 'Disabled'}</Status>
                    {rule.is_active ? <Detail>Subject to schedule</Detail> : null}</Cell>
                  <Cell><Text>{rule.from_date || 'Open start'}</Text><Detail>to {rule.to_date || 'open end'}</Detail></Cell>
                  <Cell>{shared ? null : <RowActions label={`Actions for ${rule.name}`} actions={[
                    { key: 'edit', label: 'Edit', disabled: !editable, onAction: () => setEditor({ source: rule }) },
                    { key: 'status', label: rule.is_active ? 'Disable' : 'Enable', disabled: disabled || !rule.is_active && !state.activationReady,
                      onAction: () => setConfirm(rule) }
                  ]} />}</Cell>
                </Row>
              }}
            </TableBody>
          </TableView>}
      {state && state.total > state.pageSize && <Toolbar>
        <Help>Page {state.page} · {state.total} native rules across all websites; rules for websites in {state.currency} are listed.</Help>
        <Button variant="secondary" isDisabled={disabled || state.page === 1} onPress={() => void run(() => reload(state.page - 1))}>Previous page</Button>
        <Button variant="secondary" isDisabled={disabled || state.page * state.pageSize >= state.total} onPress={() => void run(() => reload(state.page + 1))}>Next page</Button>
      </Toolbar>}
      <Help>Changes made outside this app are detected before saving and rejected.</Help>
    </Section>
    {editor && state && <CatalogPromotionFlow source={editor.source} state={state} settings={settings}
      onClose={() => setEditor(null)} onSaved={async () => { await reload(); setNotice('Catalog promotion saved.') }} />}
    <DialogContainer onDismiss={() => { if (!busy) setConfirm(null) }}>
      {confirm && state && <AlertDialog title={`${confirm.is_active ? 'Disable' : 'Enable'} "${confirm.name}"?`}
        variant={confirm.is_active ? 'destructive' : 'confirmation'} cancelLabel="Cancel"
        primaryActionLabel={confirm.is_active ? 'Disable catalog rule' : 'Enable catalog rule'} autoFocusButton="cancel"
        onCancel={() => setConfirm(null)} onPrimaryAction={() => {
          const target = confirm
          setConfirm(null)
          void run(async () => {
            await setNativeCatalogStatus(settings, target, state.fingerprints[String(target.rule_id)]!, !target.is_active)
            setState(null)
            await reload(state.page)
            setNotice('Status saved. Allow time for catalog prices to update, then verify storefront and cart prices.')
          })
        }}>This changes catalog prices for the selected customer groups on {catalogScopeLabel(confirm.website_ids, state)}, subject to the schedule. Empty product conditions affect the entire catalog. Cart promotions and coupons are not changed.</AlertDialog>}
    </DialogContainer>
  </>
}
