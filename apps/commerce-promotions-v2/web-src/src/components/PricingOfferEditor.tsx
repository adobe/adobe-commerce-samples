import { Checkbox } from '@react-spectrum/s2'
import { Field, Select, Choice } from './SpectrumFields'
import { useState } from 'react'
import { pricingOfferSchema, offerDefinitions, integrationRequired, type OfferType, type PricingOffer } from '../../../src/types/offers'
import { lifecycle, localDateTime, type ConnectionSettings } from '../management'
import { promotionStateChange, promotionDateTime } from '../promotion-form'
import { PromotionFlow } from './PromotionFlow'
import { CommercePicker } from './CommercePicker'
import type { CouponCheckout } from '../../../src/types/coupons'
import { CouponCheckoutNotice } from './CouponCheckoutNotice'
import { couponCreationAttempt, initialCouponSetup, type CouponCreationAttempt } from '../coupon-creation'
import { CouponSetup, couponReviewItem, canActivateCoupons } from './CouponSetup'
import { Help, Notice, ReviewList } from './ui'
import { withScope } from '../promotion-form'
import type { StoreView } from '../../../src/types/scope'
import { ScopePicker, promotionScopeLabel, scopeFields, selectedViews, validateScope } from './ScopePicker'
import { LiveOfferPreview } from './LiveOfferPreview'

interface OfferField { key: string; label: string; kind?: 'number' | 'textarea'; min?: number; max?: number; integer?: boolean }
// Removed types (unit pricing, contracts, fees, quantity safeguards) are read-only and never open this editor.
const fields: Partial<Record<OfferType, OfferField[]>> = {
  BOGO: [{ key: 'buy', label: 'Units to buy', kind: 'number', min: 1, integer: true }, { key: 'free', label: 'Units to get', kind: 'number', min: 1, integer: true }],
  GWP: [
    { key: 'buy_quantity', label: 'Qualifying quantity', kind: 'number', min: 1, integer: true },
    { key: 'gift_quantity', label: 'Free gift quantity', kind: 'number', min: 1, integer: true },
    { key: 'minimum_subtotal', label: 'Minimum cart spend (0 for none)', kind: 'number', min: 0 }
  ],
  FREIGHT_CREDIT: [{ key: 'eligibility_definition', label: 'Business formula, thresholds and authoritative data source', kind: 'textarea' }, { key: 'amount', label: 'Proposed credit amount', kind: 'number', min: 0 }, { key: 'maximum_credit', label: 'Maximum credit per cart', kind: 'number', min: 0 }],
  PAYMENT_REBATE: [{ key: 'payment_terms', label: 'Eligible payment terms' }, { key: 'eligibility_definition', label: 'Authoritative eligibility source and conditions', kind: 'textarea' }, { key: 'percent', label: 'Proposed rebate (%)', kind: 'number', min: 0, max: 100 }, { key: 'maximum_credit', label: 'Maximum rebate per cart', kind: 'number', min: 0 }],
  FREE_SHIPPING: [{ key: 'minimum_subtotal', label: 'Minimum cart subtotal', kind: 'number', min: 0.01 }],
  SHIPPING: [{ key: 'percent', label: 'Shipping discount (%) - 100 for free shipping', kind: 'number', min: 0, max: 100 }, { key: 'minimum_subtotal', label: 'Minimum cart subtotal', kind: 'number', min: 0 }],
  SINGLE_USE_COUPON: [{ key: 'coupon_code', label: 'Coupon code' }, { key: 'promotion_id', label: 'Discount promotion ID to protect' }, { key: 'reservation_seconds', label: 'Proposed reservation lifetime (seconds)', kind: 'number', min: 1, max: 86400, integer: true }],
  FREQUENCY_CAP: [{ key: 'promotion_id', label: 'Discount promotion ID to protect' }, { key: 'maximum_uses', label: 'Maximum uses per customer', kind: 'number', min: 1, integer: true }, { key: 'window_days', label: 'Rolling window (days)', kind: 'number', min: 1, integer: true }]
}

type RewardChoice = 'FREE' | 'PERCENT' | 'AMOUNT_OFF' | 'FIXED_PRICE'
const rewardLabel = (type: RewardChoice, percent: string, amount: string, currency: string) =>
  type === 'FREE' ? 'free' : type === 'PERCENT' ? `${percent}% off` : type === 'AMOUNT_OFF' ? `${currency} ${amount} off each` : `${currency} ${amount} each`

export function PricingOfferEditor({ type, offer, currency, connected, busy, onSave, onClose, settings, commerceAvailable, couponCheckout, initialCoupon = false, stores = [], homeStoreViewId = 1 }: {
  stores?: StoreView[]; homeStoreViewId?: number
  type: OfferType; offer?: PricingOffer; currency: string; connected: boolean; busy: boolean
  onSave: (offer: PricingOffer, coupons?: CouponCreationAttempt) => Promise<void>; onClose: () => void
  settings: ConnectionSettings; commerceAvailable: boolean
  couponCheckout?: CouponCheckout
  initialCoupon?: boolean
}) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...(type === 'GWP' ? { buy_quantity: '1', gift_quantity: '1', minimum_subtotal: '0' } : {}),
    ...Object.fromEntries(
      Object.entries(offer ?? {}).filter(([, value]) => typeof value === 'string' || typeof value === 'number').map(([key, value]) => [key, String(value)])
    )
  }))
  const [name, setName] = useState(offer?.description ?? '')
  const [skus, setSkus] = useState(offer?.skus ?? [])
  const [rewardSkus, setRewardSkus] = useState<string[]>(offer?.type === 'BOGO' ? offer.reward_skus ?? [] : [])
  const [giftSkus, setGiftSkus] = useState<string[]>(offer?.type === 'GWP' ? (offer.gift_skus?.length ? offer.gift_skus : [offer.gift_sku]) : [])
  const [crossReward, setCrossReward] = useState(offer?.type === 'BOGO' && !!offer.reward_skus)
  const bogo = offer?.type === 'BOGO' ? offer : undefined
  const nextOrder = offer?.type === 'NEXT_ORDER' ? offer : undefined
  const [poolAcrossProducts, setPoolAcrossProducts] = useState(!!bogo?.pool_across_products)
  const [selection, setSelection] = useState<'CHEAPEST' | 'MOST_EXPENSIVE'>(bogo?.selection ?? 'CHEAPEST')
  const [rewardType, setRewardType] = useState<RewardChoice>(bogo?.reward_type === 'AMOUNT_OFF' || bogo?.reward_type === 'FIXED_PRICE'
    ? bogo.reward_type : (bogo?.reward_percent ?? 100) < 100 ? 'PERCENT' : 'FREE')
  const [nextOrderRewardType, setNextOrderRewardType] = useState<'PERCENT' | 'AMOUNT_OFF'>(nextOrder?.reward_type ?? 'PERCENT')
  const [nextOrderRewardValue, setNextOrderRewardValue] = useState(String(nextOrder?.reward_value ?? 10))
  const [validityDays, setValidityDays] = useState(String(nextOrder?.validity_days ?? 30))
  const [earnMinSubtotal, setEarnMinSubtotal] = useState(String(nextOrder?.minimum_subtotal ?? 0))
  const [redeemMinSubtotal, setRedeemMinSubtotal] = useState(String(nextOrder?.redeem_minimum_subtotal ?? 0))
  const [rewardPercent, setRewardPercent] = useState(String(bogo?.reward_percent !== undefined && bogo.reward_percent < 100 ? bogo.reward_percent : 50))
  const [rewardAmount, setRewardAmount] = useState(String(bogo?.reward_amount ?? 10))
  const [limitRewards, setLimitRewards] = useState(bogo?.maximum_rewards !== undefined)
  const [maximumRewards, setMaximumRewards] = useState(String(bogo?.maximum_rewards ?? 1))
  const [capDiscount, setCapDiscount] = useState(bogo?.maximum_discount !== undefined)
  const [maximumDiscount, setMaximumDiscount] = useState(String(bogo?.maximum_discount ?? 50))
  const [status, setStatus] = useState<PricingOffer['status']>(offer?.status ?? 'DRAFT')
  const [requiresRedemption, setRequiresRedemption] = useState(offer?.requires_redemption ?? (initialCoupon && type === 'BOGO'))
  const [starts, setStarts] = useState(localDateTime(offer?.valid_from ?? new Date().toISOString()))
  const [ends, setEnds] = useState(localDateTime(offer?.valid_to ?? new Date(Date.now() + 30 * 86400000).toISOString()))
  const [restrictProducts, setRestrictProducts] = useState(!!offer?.skus.length)
  const [densityUnit, setDensityUnit] = useState<string>(offer?.type === 'FREIGHT_CREDIT' ? offer.density_unit : 'KG_PER_M3')
  const [error, setError] = useState('')
  const [step, setStep] = useState(0)
  const websiteOnly = type === 'FREE_SHIPPING'
  const [initialViews] = useState(() => {
    const chosen = selectedViews(offer ?? {}, stores, homeStoreViewId)
    // Free shipping is website-wide: widen any partial website to all of its store views.
    return websiteOnly ? stores.filter(view => chosen.some(id => stores.find(value => value.id === id)?.websiteId === view.websiteId)).map(view => view.id) : chosen
  })
  const [views, setViews] = useState(initialViews)
  const [id] = useState(() => offer?.id ?? crypto.randomUUID())
  const [coupons, setCoupons] = useState(() => initialCouponSetup(!offer?.requires_redemption))
  const [attempt, setAttempt] = useState<CouponCreationAttempt>()
  const generating = connected && requiresRedemption && coupons.generate
  const importing = generating && coupons.method === 'IMPORT'
  const scheduleState = lifecycle({ status, valid_from: promotionDateTime(starts, offer?.valid_from),
    valid_to: promotionDateTime(ends, offer?.valid_to) }) === 'Scheduled' ? 'SCHEDULED' : status
  const current = JSON.stringify([views, values, name, skus, rewardSkus, giftSkus, crossReward, poolAcrossProducts, selection, rewardType, rewardPercent, rewardAmount, nextOrderRewardType, nextOrderRewardValue, validityDays, earnMinSubtotal, redeemMinSubtotal, limitRewards, maximumRewards, capDiscount, maximumDiscount, status, starts, ends, densityUnit, restrictProducts, requiresRedemption, coupons])
  const [initial] = useState(current)
  const blocked = integrationRequired(type)
  const offerFields = fields[type] ?? []
  const wholeCart = type === 'FREE_SHIPPING'
  const requiresSkus = !wholeCart && type !== 'NEXT_ORDER' && type !== 'GWP' && !blocked
  const validate = (index: number) => {
    if (index === 0) {
      if (!name.trim()) throw new Error('Give your offer a name.')
      for (const field of offerFields.filter(field => field.key !== 'gift_sku')) {
        const value = values[field.key]?.trim()
        if (!value) throw new Error(`Enter ${field.label.toLowerCase()}.`)
        if (field.kind === 'number' && (!Number.isFinite(Number(value)) || Number(value) < (field.min ?? 0)
          || field.max !== undefined && Number(value) > field.max || field.integer && !Number.isInteger(Number(value)))) {
          throw new Error(`Enter a valid value for ${field.label.toLowerCase()}.`)
        }
      }
      if (type === 'BOGO') {
        if (rewardType === 'PERCENT' && !(Number(rewardPercent) >= 1 && Number(rewardPercent) <= 100)) throw new Error('Enter a reward discount between 1 and 100 percent.')
        if (rewardType === 'AMOUNT_OFF' && !(Number(rewardAmount) > 0)) throw new Error('Enter a positive amount off each reward unit.')
        if (rewardType === 'FIXED_PRICE' && !(rewardAmount.trim() && Number(rewardAmount) >= 0)) throw new Error('Enter the price customers pay for each reward unit.')
        if (limitRewards && !(Number.isInteger(Number(maximumRewards)) && Number(maximumRewards) >= 1)) throw new Error('Enter a whole number of reward units per order.')
        if (capDiscount && !(Number(maximumDiscount) > 0)) throw new Error('Enter a positive maximum discount.')
      }
      if (type === 'NEXT_ORDER') {
        if (!(Number(nextOrderRewardValue) > 0)) throw new Error('Enter a positive reward value.')
        if (nextOrderRewardType === 'PERCENT' && Number(nextOrderRewardValue) > 100) throw new Error('Percentage reward cannot exceed 100.')
        if (!(Number.isInteger(Number(validityDays)) && Number(validityDays) >= 1 && Number(validityDays) <= 365)) {
          throw new Error('Enter a validity window between 1 and 365 days.')
        }
        if (!(Number(earnMinSubtotal) >= 0) || !(Number(redeemMinSubtotal) >= 0)) {
          throw new Error('Minimum spend values cannot be negative.')
        }
      }
    }
    if (index === 1) {
      if ((requiresSkus || restrictProducts) && !skus.length) throw new Error('Search for and select at least one eligible product.')
      if (crossReward && !rewardSkus.length) throw new Error('Select at least one product customers get.')
      if (crossReward && rewardSkus.some(sku => skus.includes(sku))) throw new Error('Products customers get must differ from the products they buy.')
      if (type === 'GWP' && !giftSkus.length) throw new Error('Select at least one gift product.')
      if (type === 'GWP' && giftSkus.some(sku => skus.includes(sku))) throw new Error('Gift products must differ from qualifying products.')
      validateScope(views, stores, currency)
    }
    if (index === 2) {
      if (requiresRedemption && !['DRAFT', 'ARCHIVED'].includes(status)) throw new Error('Keep coupon BOGO as Draft or Archived; activate its codes in Coupon management.')
      if (!Number.isFinite(Date.parse(starts)) || !Number.isFinite(Date.parse(ends))) throw new Error('Choose valid start and end dates.')
      if (Date.parse(ends) <= Date.parse(starts)) throw new Error('The end date must be after the start date.')
      if (generating) couponCreationAttempt(coupons, { id, description: name.trim(), valid_to: new Date(ends).toISOString() }, false)
    }
  }
  const go = (index: number) => { setError(''); setStep(index) }
  const continueFlow = () => {
    try { validate(step); go(step + 1) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Check your offer details.') }
  }
  const submit = async (activate: boolean) => {
    setError('')
    try {
      for (let index = 0; index < 3; index++) validate(index)
      const specific = Object.fromEntries(offerFields.map(field => [
        field.key, field.kind === 'number' ? Number(values[field.key]) : values[field.key]?.trim()
      ]))
      // An existing offer keeps its scope as saved unless the merchant changes it.
      const scope = !offer ? scopeFields(views, stores, websiteOnly)
        : JSON.stringify(views) === JSON.stringify(initialViews) ? offer : withScope(offer, scopeFields(views, stores, websiteOnly))
      const result = pricingOfferSchema.safeParse({
        ...('website_ids' in scope && scope.website_ids ? { website_ids: scope.website_ids } : {}),
        ...('store_view_ids' in scope && scope.store_view_ids ? { store_view_ids: scope.store_view_ids } : {}),
        ...specific, type, id, description: name.trim(), status, requires_redemption: requiresRedemption,
        valid_from: offer && starts === localDateTime(offer.valid_from) ? offer.valid_from : new Date(starts).toISOString(),
        valid_to: offer && ends === localDateTime(offer.valid_to) ? offer.valid_to : new Date(ends).toISOString(), priority: offer?.priority ?? 10,
        skus,
        ...(type === 'BOGO' ? {
          ...crossReward ? { reward_skus: rewardSkus } : poolAcrossProducts ? { pool_across_products: true, selection } : {},
          ...rewardType === 'AMOUNT_OFF' || rewardType === 'FIXED_PRICE' ? { reward_type: rewardType, reward_amount: Number(rewardAmount) }
            : rewardType === 'PERCENT' ? { reward_percent: Number(rewardPercent) } : crossReward ? { reward_percent: 100 } : {},
          ...limitRewards ? { maximum_rewards: Number(maximumRewards) } : {},
          ...capDiscount ? { maximum_discount: Number(maximumDiscount) } : {}
        } : {}),
        ...(type === 'GWP' ? {
          gift_sku: giftSkus[0],
          ...(giftSkus.length > 1 ? { gift_skus: giftSkus } : {})
        } : {}),
        ...(type === 'NEXT_ORDER' ? {
          reward_type: nextOrderRewardType,
          reward_value: Number(nextOrderRewardValue),
          validity_days: Number(validityDays),
          minimum_subtotal: Number(earnMinSubtotal) || 0,
          redeem_minimum_subtotal: Number(redeemMinSubtotal) || 0
        } : {}),
        ...(type === 'FREIGHT_CREDIT' ? { density_unit: densityUnit } : {})
      })
      if (!result.success) throw new Error(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('\n'))
      if (generating && status !== 'DRAFT') throw new Error('Restore the promotion before generating codes.')
      if (generating && activate && !attempt && !canActivateCoupons(couponCheckout)) throw new Error('Checkout is unavailable. Save draft instead.')
      const creation = attempt ?? (generating ? couponCreationAttempt(coupons, result.data, activate) : undefined)
      if (creation) setAttempt(creation)
      await onSave(result.data, creation)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Offer could not be saved.') }
  }
  const previewProps = (() => {
    const code = currency || 'USD'
    if (type === 'BOGO') {
      const buy = Math.max(1, Number(values.buy) || 1)
      const free = Math.max(1, Number(values.free) || 1)
      const unitPrice = 25
      const units = crossReward ? buy + free : buy + free
      const sampleSubtotal = unitPrice * units
      const cap = capDiscount && Number.isFinite(Number(maximumDiscount)) ? Number(maximumDiscount) : Infinity
      const rewardUnits = limitRewards && Number.isFinite(Number(maximumRewards)) ? Math.min(free, Math.max(1, Number(maximumRewards))) : free
      const perUnit = rewardType === 'FREE' ? unitPrice
        : rewardType === 'PERCENT' ? unitPrice * (Math.max(0, Math.min(100, Number(rewardPercent) || 0)) / 100)
          : rewardType === 'AMOUNT_OFF' ? Math.min(unitPrice, Math.max(0, Number(rewardAmount) || 0))
            : Math.max(0, unitPrice - Math.max(0, Number(rewardAmount) || 0))
      return {
        benefitSummary: `Buy ${buy}, get ${free} ${rewardLabel(rewardType, rewardPercent, rewardAmount, code)}`,
        eligibilitySummary: skus.length ? `${skus.length} selected ${skus.length === 1 ? 'SKU' : 'SKUs'}` : 'Select qualifying SKUs',
        sampleLabel: `Sample ${units} units @ ${code} ${unitPrice.toFixed(2)} each`,
        sampleSubtotal,
        estimatedDiscount: Math.min(cap, rewardUnits * perUnit),
        note: capDiscount ? `Capped at ${code} ${maximumDiscount || 0} per order.` : undefined
      }
    }
    if (type === 'FREE_SHIPPING') {
      const min = Math.max(50, Number(values.minimum_subtotal) || 100)
      return {
        benefitSummary: `Free shipping over ${code} ${(Number(values.minimum_subtotal) || 0).toFixed(2)}`,
        eligibilitySummary: 'All products · Commerce shipping method',
        sampleLabel: 'Sample qualifying cart (free shipping)',
        sampleSubtotal: min,
        estimatedDiscount: 0,
        note: 'Applies Commerce native free shipping once subtotal meets the threshold.'
      }
    }
    if (type === 'NEXT_ORDER') {
      const val = Number(nextOrderRewardValue) || 0
      const min = Number(earnMinSubtotal) || 0
      return {
        benefitSummary: `${nextOrderRewardType === 'PERCENT' ? `${val}% off` : `${code} ${val.toFixed(2)} off`} next order`,
        eligibilitySummary: skus.length ? `${skus.length} selected ${skus.length === 1 ? 'SKU' : 'SKUs'}` : 'All products',
        sampleLabel: min > 0 ? `Earning order (${code} ${min.toFixed(2)}+)` : 'Earning order',
        sampleSubtotal: Math.max(100, min),
        estimatedDiscount: 0,
        note: `Issues a single-use voucher valid for ${validityDays || 30} days after order confirmation.`
      }
    }
    return {
      benefitSummary: offerDefinitions[type].label,
      eligibilitySummary: skus.length ? `${skus.length} selected ${skus.length === 1 ? 'SKU' : 'SKUs'}` : 'Whole cart / offer rules',
      sampleSubtotal: 100,
      estimatedDiscount: 0,
      note: blocked ? 'Specification draft only — requires Commerce integration.' : undefined
    }
  })()

  return <PromotionFlow title={`${offer ? 'Edit' : 'Create'} ${offerDefinitions[type].label.toLowerCase()}`}
    step={step} onStep={go} onContinue={continueFlow} onSubmit={() => submit(!importing)} onClose={onClose} busy={busy}
    dirty={!!attempt || current !== initial} error={error} inputsLocked={!!attempt}
    actionDisabled={generating && !importing && !attempt && !canActivateCoupons(couponCheckout)}
    secondaryAction={generating && !importing && !attempt ? { label: 'Save draft', onPress: () => { void submit(false) } } : undefined}
    preview={step < 3 ? <LiveOfferPreview preview={{
      name, currency, trigger: requiresRedemption ? 'COUPON' : 'AUTOMATIC',
      scopeSummary: stores.length > 0 ? promotionScopeLabel(scopeFields(views, stores, websiteOnly), stores, homeStoreViewId) : undefined,
      ...previewProps
    }} /> : undefined}
    actionLabel={attempt ? 'Retry coupon setup' : importing ? 'Create import group' : generating ? 'Create & activate' : !connected ? 'Add to this tab' : status === 'DRAFT' ? 'Save draft' : 'Save offer'}>
      {step === 0 && <>
        <legend>What are you offering?</legend>
        <Help>{offerDefinitions[type].help}</Help>
        {blocked && <Notice variant="notice">Integration required. This is a specification draft, not an executable promotion. It cannot be enabled, scheduled, or applied to carts. {offerDefinitions[type].help}</Notice>}
          {type === 'BOGO' && <>
            <Select label="Activation" value={requiresRedemption ? 'COUPON' : 'AUTOMATIC'} onChange={value => {
              setRequiresRedemption(value === 'COUPON'); setStatus('DRAFT')
            }}>
              <Choice value="AUTOMATIC">Automatic</Choice><Choice value="COUPON">Requires coupon</Choice>
            </Select>
            {requiresRedemption && <CouponCheckoutNotice checkout={couponCheckout} />}
            <Select label="What customers get" value={crossReward ? 'OTHER' : poolAcrossProducts ? 'POOL' : 'SAME'} onChange={value => {
              setCrossReward(value === 'OTHER')
              setPoolAcrossProducts(value === 'POOL')
            }}>
              <Choice value="SAME">More of the same product</Choice>
              <Choice value="POOL">Cheapest or most expensive across selected products</Choice>
              <Choice value="OTHER">Different products</Choice>
            </Select>
            {poolAcrossProducts && <Select label="Which item gets discounted" value={selection} onChange={value => {
              if (value === 'CHEAPEST' || value === 'MOST_EXPENSIVE') setSelection(value)
            }}>
              <Choice value="CHEAPEST">Cheapest item</Choice>
              <Choice value="MOST_EXPENSIVE">Most expensive item</Choice>
            </Select>}
          </>}
          <Field label={<>Offer name</>} autoFocus required maxLength={500} value={name} onChange={value => setName(value)} />
          {offerFields.filter(field => type !== 'GWP' || field.key !== 'gift_sku').map(field => <Field key={field.key}
            label={field.label} required multiline={field.kind === 'textarea'} rows={3}
            type={field.kind === 'number' ? 'number' : 'text'} min={field.min} max={field.max}
            step={field.integer ? '1' : field.kind === 'number' ? 'any' : undefined}
            value={values[field.key] ?? ''} onChange={value => setValues({ ...values, [field.key]: value })} />)}
          {type === 'BOGO' && <>
            <Select label="Reward" value={rewardType} onChange={value => {
              if (value === 'FREE' || value === 'PERCENT' || value === 'AMOUNT_OFF' || value === 'FIXED_PRICE') setRewardType(value)
            }}>
              <Choice value="FREE">Free</Choice><Choice value="PERCENT">Percentage off</Choice>
              <Choice value="AMOUNT_OFF">Amount off each unit</Choice><Choice value="FIXED_PRICE">Fixed price per unit</Choice>
            </Select>
            {rewardType === 'PERCENT' && <Field label="Reward discount (%)" type="number" min={1} max={100} step="any" required value={rewardPercent}
              onChange={value => setRewardPercent(value)} />}
            {(rewardType === 'AMOUNT_OFF' || rewardType === 'FIXED_PRICE') && <Field
              label={rewardType === 'AMOUNT_OFF' ? `Amount off each reward unit (${currency || 'base currency'})` : `Price of each reward unit (${currency || 'base currency'})`}
              type="number" min={0} step="0.01" required value={rewardAmount} onChange={value => setRewardAmount(value)} />}
            <Help>The cheapest reward units in the cart are discounted first. A reward never costs more than its regular price.</Help>
            <Checkbox isSelected={limitRewards} isDisabled={busy} onChange={setLimitRewards}>Limit reward units per order</Checkbox>
            {limitRewards && <Field label="Most reward units per order" type="number" min={1} step="1" required value={maximumRewards}
              onChange={value => setMaximumRewards(value)} />}
            <Checkbox isSelected={capDiscount} isDisabled={busy} onChange={setCapDiscount}>Limit the discount per order</Checkbox>
            {capDiscount && <Field label={`Maximum discount per order (${currency || 'base currency'})`} type="number" min="0.01" step="0.01" required
              value={maximumDiscount} onChange={value => setMaximumDiscount(value)} />}
          </>}
          {type === 'NEXT_ORDER' && <>
            <Select label="Voucher reward" value={nextOrderRewardType} onChange={value => {
              if (value === 'PERCENT' || value === 'AMOUNT_OFF') setNextOrderRewardType(value)
            }}>
              <Choice value="PERCENT">Percentage off</Choice>
              <Choice value="AMOUNT_OFF">Fixed amount off</Choice>
            </Select>
            <Field label={nextOrderRewardType === 'PERCENT' ? 'Voucher discount (%)' : `Voucher amount (${currency || 'base currency'})`}
              type="number" min="0.01" max={nextOrderRewardType === 'PERCENT' ? 100 : 1000000000} step="0.01" required
              value={nextOrderRewardValue} onChange={setNextOrderRewardValue} />
            <Field label="Validity window (days)" type="number" min={1} max={365} step={1} required
              value={validityDays} onChange={setValidityDays} />
            <div className="pm-form-grid">
              <Field label={`Minimum earning order (${currency || 'base currency'})`} type="number" min={0} step="0.01"
                value={earnMinSubtotal} onChange={setEarnMinSubtotal} />
              <Field label={`Minimum redeeming order (${currency || 'base currency'})`} type="number" min={0} step="0.01"
                value={redeemMinSubtotal} onChange={setRedeemMinSubtotal} />
            </div>
          </>}
          {type === 'FREIGHT_CREDIT' && <Select label={<>Density unit</>} value={densityUnit} onChange={value => setDensityUnit(value)}>
            <Choice value={"KG_PER_M3"}>kg per cubic metre</Choice><Choice value={"LB_PER_FT3"}>lb per cubic foot</Choice>
          </Select>}
          <Help>Monetary values use {currency || 'the store base currency'}. Discounts apply to Commerce's own prices at checkout.</Help>
      </>}
      {step === 1 && <>
        <legend>{wholeCart ? "Which carts qualify?" : "Choose eligible products"}</legend>
        <Help>{wholeCart ? 'Free shipping applies to the whole cart and every shipping method once the minimum subtotal is reached.'
          : requiresSkus ? 'Only the selected products qualify. No category or customer selection is needed.' : 'Choose whether to restrict this specification to specific products.'}</Help>
        {!requiresSkus && !wholeCart && <Checkbox isSelected={restrictProducts} isDisabled={busy} onChange={selected => {
          setRestrictProducts(selected); if (!selected) setSkus([])
        }}>Limit to specific products</Checkbox>}
        {(requiresSkus || restrictProducts) && <CommercePicker entity="products" label={type === 'BOGO' && crossReward ? 'Products customers buy' : 'Eligible products'} required
          selected={skus} onChange={setSkus} settings={settings} available={commerceAvailable} disabled={busy} />}
        {type === 'BOGO' && crossReward && <CommercePicker entity="products" label="Products customers get" required
          selected={rewardSkus} onChange={setRewardSkus} settings={settings} available={commerceAvailable} disabled={busy} />}
        {type === 'BOGO' && crossReward && <Help>Customers add the reward products to their cart themselves; the discount applies once the purchase qualifies.</Help>}
        <ScopePicker stores={stores} selected={views} currency={currency} websiteOnly={websiteOnly} disabled={busy}
          onChange={value => { setViews(value); setError('') }} />
        {type === 'GWP' && <CommercePicker entity="products" label="Free gift or bonus product choices" required
          selected={giftSkus} onChange={setGiftSkus} settings={settings} available={commerceAvailable} disabled={busy} />}
      </>}
      {step === 2 && <>
          <legend>When should it run?</legend>
          <Select label="Promotion state" value={scheduleState} onChange={value => {
            if (value === 'DRAFT' || value === 'SCHEDULED' || value === 'ACTIVE' || value === 'EXPIRED' || value === 'ARCHIVED') {
              const next = promotionStateChange(value, starts, Date.now(), offer?.valid_from)
              setStatus(next.status); setStarts(next.starts); setError('')
            }
          }}>
            <Choice value={"DRAFT"}>{requiresRedemption ? 'Controlled by coupon codes' : 'Draft'}</Choice>
            {!blocked && !requiresRedemption && <><Choice value={"SCHEDULED"}>Scheduled</Choice><Choice value={"ACTIVE"}>Enabled</Choice><Choice value={"EXPIRED"}>Ended</Choice></>}
            <Choice value={"ARCHIVED"}>Archived</Choice>
          </Select>
          <div className="pm-form-grid">
            <Field label={<>Starts</>} type={"datetime-local"} required value={starts} onChange={value => setStarts(value)} />
            <Field label={<>Ends (exclusive)</>} type={"datetime-local"} required value={ends} onChange={value => setEnds(value)} />
          </div>
          <Help>Dates use {Intl.DateTimeFormat().resolvedOptions().timeZone}. Choosing Enabled moves a future start to now and keeps the end date.
            Enabled offers only apply within these dates. Priority is managed in Settings.</Help>
          {requiresRedemption && <CouponSetup value={coupons} onChange={setCoupons} existing={!!offer?.requires_redemption} disabled={busy || !!attempt} />}
      </>}
      {step === 3 && <>
        <legend>Review your offer</legend>
        <ReviewList items={[
          ['Name', name], ['Offer', offerDefinitions[type].label],
          type === 'BOGO' && ['Activation', requiresRedemption ? 'Requires coupon' : 'Automatic'],
          type === 'NEXT_ORDER' && ['Voucher reward', nextOrderRewardType === 'PERCENT' ? `${nextOrderRewardValue}% off` : `${currency || 'USD'} ${nextOrderRewardValue} off`],
          type === 'NEXT_ORDER' && ['Validity window', `${validityDays} days`],
          type === 'NEXT_ORDER' && Number(earnMinSubtotal) > 0 && ['Minimum earning order', `${currency || 'USD'} ${earnMinSubtotal}`],
          type === 'NEXT_ORDER' && Number(redeemMinSubtotal) > 0 && ['Minimum redeeming order', `${currency || 'USD'} ${redeemMinSubtotal}`],
          ...offerFields.filter(field => field.key !== 'gift_sku').map(field => [field.label, values[field.key]] as const),
          [type === 'BOGO' && crossReward ? 'Customers buy' : 'Products', wholeCart ? 'Whole cart' : skus.length ? skus.join(', ') : 'All products'],
          type === 'BOGO' && ['Customers get', `${crossReward ? rewardSkus.join(', ') : 'More of the same product'}: ${rewardLabel(rewardType, rewardPercent, rewardAmount, currency)}`],
          type === 'BOGO' && ['Limits', [limitRewards ? `${maximumRewards} reward unit${maximumRewards === '1' ? '' : 's'} per order` : '',
            capDiscount ? `up to ${currency} ${maximumDiscount} off per order` : ''].filter(Boolean).join(', ') || 'None'],
          type === 'GWP' && ['Gift products', giftSkus.join(', ')],
          stores.length > 0 && ['Where it applies', promotionScopeLabel(scopeFields(views, stores, websiteOnly), stores, homeStoreViewId)],
          requiresRedemption && couponReviewItem(coupons),
          ['State', requiresRedemption && status === 'DRAFT' ? 'Controlled by coupon codes' : scheduleState],
          ['Dates', `${starts.replace('T', ' ')} to ${ends.replace('T', ' ')}`]
        ]} />
        <Notice variant={!connected || blocked ? 'notice' : 'informative'}>
          {!connected ? 'This offer will remain unsaved in this tab until a workspace is connected.'
            : blocked ? 'Specification draft only. This offer cannot apply to carts without the required integration.'
              : generating ? attempt ? 'Setup started. Retry unchanged to finish without duplicate promotions or codes. Completed steps are preserved.'
                : canActivateCoupons(couponCheckout) ? 'Save draft creates inactive codes. Create & activate saves the promotion, generates codes and activates them. Codes will be shown next.'
                  : 'Checkout is unavailable. Save draft to generate inactive codes; activate them later when checkout is ready.'
                : requiresRedemption ? 'Existing codes are preserved. Review their status in Manage codes after changing this promotion.'
                  : status === 'DRAFT' ? 'Your draft will be saved but will not apply to carts.' : 'Saving publishes valid changes automatically. Eligibility and dates determine when the offer applies.'}
        </Notice>
        <Help>Priority is managed in Settings → Campaign behavior. Existing priority is preserved.</Help>
      </>}
  </PromotionFlow>
}
