import { ActionButton, Button, Checkbox } from '@react-spectrum/s2'
import { useState } from 'react'
import type { Rule } from '../../../src/types/rules'
import { lifecycle, type ConnectionSettings } from '../management'
import { approvalRequestFromDraft, cappedKind, promotionDraft, promotionFromDraft, promotionStateChange, promotionDateTime, validatePromotionStep, type PromotionDraft, type ApprovalDraft } from '../promotion-form'
import { Field, Select, Choice } from './SpectrumFields'
import { CommercePicker } from './CommercePicker'
import { PromotionFlow } from './PromotionFlow'
import type { CouponCheckout } from '../../../src/types/coupons'
import { CouponCheckoutNotice } from './CouponCheckoutNotice'
import { couponCreationAttempt, initialCouponSetup, type CouponCreationAttempt } from '../coupon-creation'
import { CouponSetup, couponReviewItem, canActivateCoupons } from './CouponSetup'
import { Help, Notice, ReviewList } from './ui'
import { ruleSchema } from '../../../src/types/rules'
import { withScope } from '../promotion-form'
import type { StoreView } from '../../../src/types/scope'
import { ScopePicker, promotionScopeLabel, scopeFields, selectedViews, validateScope } from './ScopePicker'
import { LiveOfferPreview } from './LiveOfferPreview'
import { ReviewApprovers } from './ReviewApprovers'
import type { PromotionApproval } from '../../../src/types/approvals'

export function PromotionEditor({ rule, initialKind, currency, connected, busy, onSave, onClose, settings, commerceAvailable, couponCheckout, initialCoupon = false, stores = [], homeStoreViewId = 1, approval }: {
  initialKind?: Rule['kind']; rule?: Rule; currency: string; connected: boolean; busy: boolean
  stores?: StoreView[]; homeStoreViewId?: number
  initialCoupon?: boolean
  onSave: (rule: Rule, coupons?: CouponCreationAttempt, approvers?: string[]) => Promise<void>; onClose: () => void
  settings: ConnectionSettings; commerceAvailable: boolean
  couponCheckout?: CouponCheckout
  approval?: PromotionApproval
}) {
  const [initial] = useState(() => ({ ...promotionDraft(rule, initialKind), ...(initialCoupon && !rule ? { requiresRedemption: true } : {}) }))
  const [draft, setDraft] = useState(initial)
  const [initialApproval] = useState<ApprovalDraft>(() => ({ required: !!approval, emails: approval?.approvers ?? [] }))
  const [approvalDraft, setApprovalDraft] = useState(initialApproval)
  const [initialViews] = useState(() => selectedViews(rule ?? {}, stores, homeStoreViewId))
  const [views, setViews] = useState(initialViews)
  // An existing promotion keeps its scope as saved unless the merchant changes it.
  const scopeChanged = !rule || JSON.stringify(views) !== JSON.stringify(initialViews)
  const scoped = (promotion: Rule) => scopeChanged ? ruleSchema.parse(withScope(promotion, scopeFields(views, stores))) : promotion
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [id] = useState(() => rule?.id ?? crypto.randomUUID())
  const [coupons, setCoupons] = useState(() => initialCouponSetup(!rule?.requires_redemption))
  const [attempt, setAttempt] = useState<CouponCreationAttempt>()
  const generating = connected && draft.requiresRedemption && coupons.generate
  const importing = generating && coupons.method === 'IMPORT'
  const scheduleState = lifecycle({ status: draft.status,
    valid_from: promotionDateTime(draft.starts, rule?.valid_from), valid_to: promotionDateTime(draft.ends, rule?.valid_to) }) === 'Scheduled'
    ? 'SCHEDULED' : draft.status
  const approvalAvailable = scheduleState === 'DRAFT' || scheduleState === 'SCHEDULED'
  const reviewApproval = approvalAvailable ? approvalDraft : initialApproval
  const unit = currency || 'base currency'
  const update = <K extends keyof PromotionDraft>(key: K, value: PromotionDraft[K]) => {
    setDraft(previous => ({ ...previous, [key]: value }))
    setError('')
  }
  const go = (next: number) => { setError(''); setStep(next) }
  const continueFlow = () => {
    try {
      validatePromotionStep(draft, step)
      if (step === 1) validateScope(views, stores, currency)
      if (step === 2 && generating) couponCreationAttempt(coupons, scoped(promotionFromDraft(draft, id, rule)), false)
      go(step + 1)
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Check your promotion details.') }
  }
  const save = async (activate: boolean) => {
    setError('')
    try {
      validateScope(views, stores, currency)
      const approvers = approvalRequestFromDraft(reviewApproval)
      // Future Enabled promotions also appear as Scheduled in the editor.
      const promotion = scoped(promotionFromDraft(approvers && scheduleState === 'SCHEDULED'
        ? { ...draft, status: 'SCHEDULED' } : draft, id, rule))
      if (approvers && !connected) throw new Error('Connect a workspace before requesting approval.')
      if (generating && promotion.status !== 'DRAFT') throw new Error('Restore the promotion before generating codes.')
      if (generating && activate && !attempt && !canActivateCoupons(couponCheckout)) throw new Error('Checkout is unavailable. Save draft instead.')
      const creation = attempt ?? (generating ? couponCreationAttempt(coupons, promotion, activate) : undefined)
      if (creation) setAttempt(creation)
      await onSave(promotion, creation, approvers)
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Promotion could not be saved.') }
  }
  const productSummary = draft.kind === 'PRODUCT_SET'
    ? draft.setItems.map(item => `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.sku || 'SKU'}`).join(' + ')
    : draft.productMode === 'all' ? 'All products'
      : draft.productMode === 'products' ? draft.skus.join(', ')
        : draft.productMode === 'categories' ? `${draft.categories.length} selected categories`
          : `${draft.skus.join(', ')} or ${draft.categories.length} selected categories`
  const audienceSummary = draft.audienceMode === 'all' ? 'Everyone'
    : draft.audienceMode === 'groups' ? `${draft.groups.length} selected customer groups`
      : draft.audienceMode === 'customers' ? `${draft.customers.length} selected customers`
        : `${draft.groups.length} customer groups or ${draft.customers.length} individual customers`
  const sampleSubtotal = (() => {
    const min = Number(draft.minimum)
    if (draft.kind === 'MILESTONE') {
      const highest = [...draft.tiers].sort((a, b) => a.threshold - b.threshold)[0]?.threshold ?? 100
      return Math.max(100, Number.isFinite(highest) ? highest : 100, Number.isFinite(min) ? min : 0)
    }
    if (draft.kind === 'STEP') {
      const stepAmt = Number(draft.step)
      return Math.max(100, Number.isFinite(stepAmt) && stepAmt > 0 ? stepAmt * 2 : 100, Number.isFinite(min) ? min : 0)
    }
    if (draft.kind === 'QUANTITY_TIERS') {
      const highest = [...draft.quantityTiers].sort((a, b) => b.minimum - a.minimum)[0]?.minimum ?? 2
      return Math.max(100, highest * 25, Number.isFinite(min) ? min : 0)
    }
    if (draft.kind === 'PRODUCT_SET') {
      const val = Number(draft.value)
      return Math.max(100, draft.setDiscountType === 'SET_PRICE' && Number.isFinite(val) ? val + 50 : 100, Number.isFinite(min) ? min : 0)
    }
    if (draft.kind === 'GROUP_PRICE') {
      const val = Number(draft.value)
      return Math.max(100, Number.isFinite(val) ? val + 25 : 100, Number.isFinite(min) ? min : 0)
    }
    return Math.max(100, Number.isFinite(min) ? min : 0)
  })()
  const estimatedDiscount = (() => {
    const val = Number(draft.value)
    const cap = draft.capEnabled && Number.isFinite(Number(draft.cap)) ? Number(draft.cap) : Infinity
    if (draft.kind === 'PERCENT') return Math.min(cap, Number.isFinite(val) ? (sampleSubtotal * Math.max(0, Math.min(100, val))) / 100 : 0)
    if (draft.kind === 'FIXED') return Number.isFinite(val) ? Math.max(0, val) : 0
    if (draft.kind === 'STEP') {
      const stepAmt = Number(draft.step)
      if (!Number.isFinite(val) || !Number.isFinite(stepAmt) || stepAmt <= 0) return 0
      return Math.min(cap, Math.floor(sampleSubtotal / stepAmt) * Math.max(0, val))
    }
    if (draft.kind === 'QUANTITY_TIERS') {
      const top = [...draft.quantityTiers].sort((a, b) => b.minimum - a.minimum)[0]
      if (!top || !Number.isFinite(top.value)) return 0
      return top.discount_type === 'PERCENT' ? (sampleSubtotal * Math.max(0, Math.min(100, top.value))) / 100 : Math.max(0, top.value * top.minimum)
    }
    if (draft.kind === 'PRODUCT_SET') {
      if (!Number.isFinite(val)) return 0
      return draft.setDiscountType === 'SET_PRICE' ? Math.max(0, sampleSubtotal - Math.max(0, val)) : (sampleSubtotal * Math.max(0, Math.min(100, val))) / 100
    }
    if (draft.kind === 'GROUP_PRICE') {
      return Number.isFinite(val) ? Math.max(0, sampleSubtotal - Math.max(0, val)) : 0
    }
    const tier = [...draft.tiers].filter(t => Number.isFinite(t.threshold) && sampleSubtotal >= t.threshold).sort((a, b) => b.threshold - a.threshold)[0]
    return tier && Number.isFinite(tier.discount) ? Math.max(0, tier.discount) : 0
  })()
  const benefitSummary = draft.kind === 'PERCENT' ? `${draft.value || 0}% off`
    : draft.kind === 'FIXED' ? `${currency || 'USD'} ${draft.value || 0} off`
      : draft.kind === 'STEP' ? `${currency || 'USD'} ${draft.value || 0} off every ${currency || 'USD'} ${draft.step || 0}`
        : draft.kind === 'QUANTITY_TIERS' ? `${draft.quantityTiers.length} quantity ${draft.quantityTiers.length === 1 ? 'tier' : 'tiers'}`
          : draft.kind === 'PRODUCT_SET' ? (draft.setDiscountType === 'SET_PRICE' ? `Set for ${currency || 'USD'} ${draft.value || 0}` : `${draft.value || 0}% off set`)
            : draft.kind === 'GROUP_PRICE' ? `Any ${draft.groupSize || 3} for ${currency || 'USD'} ${draft.value || 0}`
              : `${draft.tiers.length} spend ${draft.tiers.length === 1 ? 'tier' : 'tiers'}`
  return <PromotionFlow title={rule ? 'Edit promotion' : 'Create promotion'} step={step} onStep={go}
    onContinue={continueFlow} onSubmit={() => save(!importing && !reviewApproval.required)} onClose={onClose} busy={busy}
    dirty={!!attempt || JSON.stringify(reviewApproval) !== JSON.stringify(initialApproval) || JSON.stringify(draft) !== JSON.stringify(initial) || JSON.stringify(views) !== JSON.stringify(initialViews) || JSON.stringify(coupons) !== JSON.stringify(initialCouponSetup(!rule?.requires_redemption))} error={error}
    inputsLocked={!!attempt} actionDisabled={generating && !reviewApproval.required && !importing && !attempt && !canActivateCoupons(couponCheckout)}
    secondaryAction={generating && !reviewApproval.required && !importing && !attempt ? { label: 'Save draft', onPress: () => { void save(false) } } : undefined}
    preview={step < 3 ? <LiveOfferPreview preview={{
      name: draft.name, currency, trigger: draft.requiresRedemption ? 'COUPON' : 'AUTOMATIC',
      benefitSummary, eligibilitySummary: `${productSummary} · ${audienceSummary}`,
      scopeSummary: stores.length > 0 ? promotionScopeLabel(scopeFields(views, stores), stores, homeStoreViewId) : undefined,
      sampleSubtotal, estimatedDiscount,
      note: draft.capEnabled && cappedKind(draft.kind) ? `Capped at ${currency || 'USD'} ${draft.cap || 0} per order.` : undefined
    }} /> : undefined}
    actionLabel={attempt ? 'Retry coupon setup' : importing ? 'Create import group' : generating ? reviewApproval.required ? 'Save draft' : 'Create & activate' : !connected ? 'Add to this tab' : draft.status === 'DRAFT' ? 'Save draft' : 'Save promotion'}>
    {step === 0 && <>
      <legend>What are you offering?</legend>
      <Select label="Activation" value={draft.requiresRedemption ? 'COUPON' : 'AUTOMATIC'} onChange={value => {
        setDraft(previous => ({ ...previous, requiresRedemption: value === 'COUPON', status: 'DRAFT' }))
        setError('')
      }}>
        <Choice value="AUTOMATIC">Automatic</Choice><Choice value="COUPON">Requires coupon</Choice>
      </Select>
      {draft.requiresRedemption && <CouponCheckoutNotice checkout={couponCheckout} />}
      <Help>Start with the benefit. You will choose products and customers next.</Help>
      <Field label="Promotion name" autoFocus required maxLength={500} value={draft.name}
        placeholder="e.g. Summer essentials" onChange={value => update('name', value)} />
      <Select label="Offer" value={draft.kind} onChange={value => {
        if (value === 'PERCENT' || value === 'FIXED' || value === 'MILESTONE' || value === 'STEP' || value === 'QUANTITY_TIERS' || value === 'PRODUCT_SET' || value === 'GROUP_PRICE') update('kind', value)
      }}>
        <Choice value="PERCENT">Percentage off</Choice><Choice value="FIXED">Fixed amount off</Choice>
        <Choice value="MILESTONE">Spend more, save more</Choice><Choice value="STEP">For every amount spent</Choice>
        <Choice value="QUANTITY_TIERS">Quantity tiers</Choice><Choice value="PRODUCT_SET">Product set</Choice>
        <Choice value="GROUP_PRICE">Group price (Any N for $X)</Choice>
      </Select>
      {draft.kind === 'STEP' ? <div className="pm-form-grid">
        <Field label={`Save (${unit})`} type="number" required min="0.01" step="0.01"
          value={draft.value} onChange={value => update('value', value)} />
        <Field label={`For every (${unit}) spent`} type="number" required min="0.01" step="0.01"
          value={draft.step} onChange={value => update('step', value)} />
      </div> : draft.kind === 'QUANTITY_TIERS' ? <div>
        <Help>The highest qualifying quantity tier applies to all eligible units. Amounts are in {unit}.</Help>
        <Select label="Count units" value={draft.tierAggregation} onChange={value => {
          if (value === 'TARGET' || value === 'LINE') update('tierAggregation', value)
        }}>
          <Choice value="TARGET">Across selected products</Choice>
          <Choice value="LINE">Per product</Choice>
        </Select>
        {draft.quantityTiers.map((tier, index) => <div className="pm-tier" key={index}>
          <Field label="Minimum units" type="number" min={1} step={1} required value={tier.minimum}
            onChange={value => update('quantityTiers', draft.quantityTiers.map((item, i) => i === index ? { ...item, minimum: value.trim() ? Number(value) : NaN } : item))} />
          <Select label="Discount type" value={tier.discount_type} onChange={value => {
            if (value === 'PERCENT' || value === 'AMOUNT_OFF') {
              update('quantityTiers', draft.quantityTiers.map((item, i) => i === index ? { ...item, discount_type: value } : item))
            }
          }}>
            <Choice value="PERCENT">Percent off</Choice>
            <Choice value="AMOUNT_OFF">Amount off each</Choice>
          </Select>
          <Field label={tier.discount_type === 'PERCENT' ? 'Discount (%)' : `Discount each (${unit})`} type="number" min="0.01" max={tier.discount_type === 'PERCENT' ? 100 : 1000000000} step="0.01" required value={tier.value}
            onChange={value => update('quantityTiers', draft.quantityTiers.map((item, i) => i === index ? { ...item, value: value.trim() ? Number(value) : NaN } : item))} />
          <ActionButton type="button" isDisabled={busy || draft.quantityTiers.length === 1} aria-label={`Remove quantity tier ${index + 1}`} isQuiet
            onPress={() => update('quantityTiers', draft.quantityTiers.filter((_, i) => i !== index))}>Remove</ActionButton>
        </div>)}
        <Button type="button" variant="secondary" isDisabled={busy}
          onPress={() => update('quantityTiers', [...draft.quantityTiers, { minimum: (draft.quantityTiers.at(-1)?.minimum ?? 1) + 1, discount_type: 'PERCENT', value: 10 }])}>Add quantity tier</Button>
      </div> : draft.kind === 'PRODUCT_SET' ? <div>
        <Help>Discount repeats for every complete set in the cart. A set price above the items&apos; total gives no discount.</Help>
        <Select label="Set reward" value={draft.setDiscountType} onChange={value => {
          if (value === 'SET_PRICE' || value === 'PERCENT') update('setDiscountType', value)
        }}>
          <Choice value="SET_PRICE">Fixed set price</Choice>
          <Choice value="PERCENT">Percent off the set</Choice>
        </Select>
        <Field label={draft.setDiscountType === 'SET_PRICE' ? `Set price (${unit})` : 'Set discount (%)'}
          type="number" required min={draft.setDiscountType === 'PERCENT' ? '0.01' : 0} max={draft.setDiscountType === 'PERCENT' ? 100 : 1000000000} step="0.01"
          value={draft.value} onChange={value => update('value', value)} />
        {draft.setItems.map((item, index) => <div className="pm-tier" key={index}>
          <Field label={`Set product SKU ${index + 1}`} required value={item.sku}
            onChange={sku => update('setItems', draft.setItems.map((entry, i) => i === index ? { ...entry, sku: sku.trim() } : entry))} />
          <Field label="Required quantity" type="number" min={1} step={1} required value={item.quantity}
            onChange={quantity => update('setItems', draft.setItems.map((entry, i) => i === index ? { ...entry, quantity: quantity.trim() ? Number(quantity) : NaN } : entry))} />
          <ActionButton type="button" isDisabled={busy || draft.setItems.length === 1} aria-label={`Remove set product ${index + 1}`} isQuiet
            onPress={() => update('setItems', draft.setItems.filter((_, i) => i !== index))}>Remove</ActionButton>
        </div>)}
        <Button type="button" variant="secondary" isDisabled={busy}
          onPress={() => update('setItems', [...draft.setItems, { sku: '', quantity: 1 }])}>Add set product</Button>
        <Checkbox isSelected={draft.setLimitEnabled} isDisabled={busy} onChange={value => update('setLimitEnabled', value)}>Limit sets per order</Checkbox>
        {draft.setLimitEnabled && <Field label="Maximum sets per order" type="number" required min={1} step={1}
          value={draft.setLimit} onChange={value => update('setLimit', value)} />}
      </div> : draft.kind === 'GROUP_PRICE' ? <div>
        <Help>Groups eligible units into sets of N at a fixed group price. Leftover units stay at regular price.</Help>
        <div className="pm-form-grid">
          <Field label="Group size (N)" type="number" required min={2} step={1}
            value={draft.groupSize} onChange={value => update('groupSize', value)} />
          <Field label={`Group price (${unit})`} type="number" required min={0} step="0.01"
            value={draft.value} onChange={value => update('value', value)} />
        </div>
        <Select label="Which units to group first" value={draft.groupSelection} onChange={value => {
          if (value === 'MOST_EXPENSIVE' || value === 'CHEAPEST') update('groupSelection', value)
        }}>
          <Choice value="MOST_EXPENSIVE">Most expensive units first (best deal for shopper)</Choice>
          <Choice value="CHEAPEST">Cheapest units first</Choice>
        </Select>
        <Checkbox isSelected={draft.groupLimitEnabled} isDisabled={busy} onChange={value => update('groupLimitEnabled', value)}>Limit groups per order</Checkbox>
        {draft.groupLimitEnabled && <Field label="Maximum groups per order" type="number" required min={1} step={1}
          value={draft.groupLimit} onChange={value => update('groupLimit', value)} />}
      </div> : draft.kind !== 'MILESTONE' ? <Field label={draft.kind === 'PERCENT' ? 'Discount (%)' : `Discount amount (${unit})`}
        type="number" required min={0} max={draft.kind === 'PERCENT' ? 100 : 1000000000} step="0.01"
        value={draft.value} onChange={value => update('value', value)} />
        : <div>
          <Help>The highest qualifying spend tier applies. Amounts are in {unit}.</Help>
          {draft.tiers.map((tier, index) => <div className="pm-tier" key={index}>
            <Field label="Spend at least" type="number" min="0.01" step="0.01" required value={tier.threshold}
              onChange={value => update('tiers', draft.tiers.map((item, i) => i === index ? { ...item, threshold: Number(value) } : item))} />
            <Field label="Save" type="number" min={0} step="0.01" required value={tier.discount}
              onChange={value => update('tiers', draft.tiers.map((item, i) => i === index ? { ...item, discount: value.trim() ? Number(value) : NaN } : item))} />
            <ActionButton type="button" isDisabled={busy} aria-label={`Remove tier ${index + 1}`} isQuiet
              onPress={() => update('tiers', draft.tiers.filter((_, i) => i !== index))}>Remove</ActionButton>
          </div>)}
          <Button type="button" variant="secondary" isDisabled={busy}
            onPress={() => update('tiers', [...draft.tiers, { threshold: 0, discount: 0 }])}>Add spend tier</Button>
        </div>}
      {draft.kind === 'STEP' && <Help>Spend on eligible products counts, after earlier promotions. For example, {unit} 250 earns two steps.</Help>}
      {cappedKind(draft.kind) && <>
        <Checkbox isSelected={draft.capEnabled} isDisabled={busy} onChange={value => update('capEnabled', value)}>Limit the discount per order</Checkbox>
        {draft.capEnabled && <Field label={`Maximum discount per order (${unit})`} type="number" required min="0.01" step="0.01"
          value={draft.cap} onChange={value => update('cap', value)} />}
      </>}
    </>}
    {step === 1 && <>
      <legend>Who and what qualifies?</legend>
      {draft.kind === 'PRODUCT_SET' ? <Help>Set products are configured in Offer: {productSummary}.</Help> : <>
      <Select label="Products" value={draft.productMode} onChange={value => {
        if (value !== 'all' && value !== 'products' && value !== 'categories' && value !== 'combined') return
        setDraft(previous => ({ ...previous, productMode: value,
          skus: value === 'combined' ? [...rule?.skus ?? []] : value === 'products' ? previous.skus : [],
          categories: value === 'combined' ? [...rule?.category_ids ?? []] : value === 'categories' ? previous.categories : [] }))
        setError('')
      }}>
        <Choice value="all">All products</Choice><Choice value="products">Specific products</Choice>
        <Choice value="categories">Specific categories</Choice>
        {initial.productMode === 'combined' && <Choice value="combined">Keep existing product combination</Choice>}
      </Select>
      {draft.productMode === 'products' && <CommercePicker key="products" entity="products" label="Eligible products"
        selected={draft.skus} onChange={value => update('skus', value)} settings={settings} available={commerceAvailable} required disabled={busy} />}
      {draft.productMode === 'categories' && <CommercePicker key="categories" entity="categories" label="Eligible categories"
        selected={draft.categories} onChange={value => update('categories', value)} settings={settings} available={commerceAvailable} required disabled={busy} />}
      {draft.productMode === 'combined' && <Help>Existing eligibility is preserved: {productSummary}. Choose a new product mode to replace this combination.</Help>}
      </>}
      <Select label="Audience" value={draft.audienceMode} onChange={value => {
        if (value !== 'all' && value !== 'groups' && value !== 'customers' && value !== 'combined') return
        setDraft(previous => ({ ...previous, audienceMode: value,
          groups: value === 'combined' ? [...rule?.customer_groups ?? []] : value === 'groups' ? previous.groups : [],
          customers: value === 'combined' ? [...rule?.customer_ids ?? []] : value === 'customers' ? previous.customers : [] }))
        setError('')
      }}>
        <Choice value="all">Everyone</Choice><Choice value="groups">Customer groups</Choice>
        <Choice value="customers">Specific customers</Choice>
        {initial.audienceMode === 'combined' && <Choice value="combined">Keep existing audience combination</Choice>}
      </Select>
      {draft.audienceMode === 'groups' && <CommercePicker key="groups" entity="customer-groups" label="Customer groups"
        selected={draft.groups} onChange={value => update('groups', value)} settings={settings} available={commerceAvailable} required disabled={busy} />}
      {draft.audienceMode === 'customers' && <CommercePicker key="customers" entity="customers" label="Individual customers"
        selected={draft.customers} onChange={value => update('customers', value)} settings={settings} available={commerceAvailable} required disabled={busy} />}
      {draft.audienceMode === 'combined' && <Help>Existing eligibility is preserved: {audienceSummary}. Choose a new audience mode to replace this combination.</Help>}
      <ScopePicker stores={stores} selected={views} currency={currency} disabled={busy} onChange={value => { setViews(value); setError('') }} />
      <Checkbox isSelected={draft.minimumEnabled} isDisabled={busy} onChange={value => update('minimumEnabled', value)}>Require a minimum cart spend</Checkbox>
      {draft.minimumEnabled && <Field label={`Minimum cart spend (${unit})`} type="number" min={0} step="0.01"
        required value={draft.minimum} onChange={value => update('minimum', value)} />}
    </>}
    {step === 2 && <>
      <legend>When should it run?</legend>
      <Select label="Promotion state" value={scheduleState} onChange={value => {
        if (value === 'DRAFT' || value === 'SCHEDULED' || value === 'ACTIVE' || value === 'EXPIRED' || value === 'ARCHIVED') {
          setDraft(previous => ({ ...previous, ...promotionStateChange(value, previous.starts, Date.now(), rule?.valid_from) }))
          setError('')
        }
      }}>
        <Choice value="DRAFT">{draft.requiresRedemption ? 'Controlled by coupon codes' : 'Draft - not active'}</Choice>
        {!draft.requiresRedemption && <><Choice value="SCHEDULED">Scheduled</Choice>
          <Choice value="ACTIVE">Enabled</Choice><Choice value="EXPIRED">Ended</Choice></>}
        <Choice value="ARCHIVED">Archived</Choice>
      </Select>
      <div className="pm-form-grid">
        <Field label="Starts" type="datetime-local" required value={draft.starts} onChange={value => update('starts', value)} />
        <Field label="Ends (exclusive)" type="datetime-local" required value={draft.ends} onChange={value => update('ends', value)} />
      </div>
      <Help>Dates use {Intl.DateTimeFormat().resolvedOptions().timeZone}. Choosing Enabled moves a future start to now and keeps the end date.
        Enabled promotions only apply within these dates. Saving a draft never activates it.</Help>
      {draft.requiresRedemption && <CouponSetup value={coupons} onChange={setCoupons} existing={!!rule?.requires_redemption} disabled={busy || !!attempt} />}
    </>}
    {step === 3 && <>
      <legend>Review your promotion</legend>
      <ReviewList items={[
        ['Name', draft.name],
        ['Activation', draft.requiresRedemption ? 'Requires coupon' : 'Automatic'],
        ['Offer', draft.kind === 'MILESTONE' ? draft.tiers.map(tier => `Spend ${unit} ${tier.threshold}, save ${unit} ${tier.discount}`).join('; ')
          : draft.kind === 'QUANTITY_TIERS' ? `${draft.tierAggregation === 'LINE' ? 'Per product: ' : 'Across selection: '}${draft.quantityTiers.map(tier => `Buy ${tier.minimum}+, save ${tier.discount_type === 'PERCENT' ? `${tier.value}%` : `${unit} ${tier.value} each`}`).join('; ')}`
            : draft.kind === 'PRODUCT_SET' ? `${productSummary} ${draft.setDiscountType === 'SET_PRICE' ? `for ${unit} ${draft.value}` : `${draft.value}% off`}${draft.setLimitEnabled ? ` (limit ${draft.setLimit} sets)` : ''}`
              : draft.kind === 'GROUP_PRICE' ? `Any ${draft.groupSize} for ${unit} ${draft.value}${draft.groupLimitEnabled ? ` (limit ${draft.groupLimit} groups)` : ''}`
                : draft.kind === 'STEP' ? `${unit} ${draft.value} off every ${unit} ${draft.step} spent`
                : draft.kind === 'PERCENT' ? `${draft.value}% off` : `${unit} ${draft.value} off`],
        cappedKind(draft.kind) && ['Maximum discount', draft.capEnabled ? `${unit} ${draft.cap} per order` : 'No limit'],
        ['Products', productSummary], ['Audience', audienceSummary],
        stores.length > 0 && ['Where it applies', promotionScopeLabel(scopeFields(views, stores), stores, homeStoreViewId)],
        ['Minimum spend', draft.minimumEnabled ? `${unit} ${draft.minimum}` : 'None'],
        draft.requiresRedemption && couponReviewItem(coupons),
        ['State', draft.requiresRedemption && draft.status === 'DRAFT' ? 'Controlled by coupon codes' : scheduleState],
        ['Dates', `${draft.starts.replace('T', ' ')} to ${draft.ends.replace('T', ' ')}`]
      ]} />
      <Help>Priority, stacking and discount scope are managed in Settings. Existing behavior is preserved.</Help>
      <Notice variant={connected ? 'informative' : 'notice'}>{!connected ? 'This promotion will remain unsaved in this tab until a workspace is connected.'
        : generating ? attempt ? 'Setup started. Retry unchanged to finish without duplicate promotions or codes. Completed steps are preserved.'
          : canActivateCoupons(couponCheckout) ? 'Save draft creates inactive codes. Create & activate saves the promotion, generates codes and activates them. Codes will be shown next.'
            : 'Checkout is unavailable. Save draft to generate inactive codes; activate them later when checkout is ready.'
          : draft.requiresRedemption ? 'Existing codes are preserved. Review their status in Manage codes after changing this promotion.'
            : reviewApproval.required && scheduleState === 'SCHEDULED' ? 'Your schedule will be saved. The promotion can run only after approval and within its scheduled dates.'
            : draft.status === 'DRAFT' ? 'Your draft will be saved but will not apply to carts.' : 'Saving publishes valid changes automatically. Eligibility and dates determine when the promotion applies.'}</Notice>
    </>}
    <ReviewApprovers disabled={busy || !!attempt} visible={step === 3 && approvalAvailable} value={reviewApproval}
      onChange={setApprovalDraft} previouslyRequested={!!approval} />
  </PromotionFlow>
}
