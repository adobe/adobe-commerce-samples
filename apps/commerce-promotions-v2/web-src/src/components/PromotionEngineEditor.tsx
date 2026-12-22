import { useState } from 'react'
import { Button, Checkbox } from '@react-spectrum/s2'
import { enginePromotionSchema, type EnginePromotion } from '../../../src/promotion-engine/types'
import { Field, Select, Choice } from './SpectrumFields'
import { Modal } from './Modal'
import { splitIds, withExcludedSkus } from '../promotion-engine-testing'
import { Help, Notice } from './ui'

type Benefit = EnginePromotion['benefit']
const benefitNames: Record<Benefit['type'], string> = {
  PERCENT: 'Percentage discount', FIXED: 'Fixed discount', TARGET_PRICE: 'Target unit price',
  BOGO: 'Buy one / get units free', BUY_X_GET_Y: 'Buy X / get Y', PRODUCT_SET: 'Product set',
  GROUP_PRICE: 'Group price (Any N for $X)', TIERS: 'All-units tiers', SHIPPING_FREE: 'Free shipping (preview only)'
}
const defaultBenefit = (type: Benefit['type']): Benefit => {
  switch (type) {
    case 'PERCENT': return { type, value: 10 }
    case 'FIXED': return { type, value: 5, per: 'CART' }
    case 'TARGET_PRICE': return { type, value: 50 }
    case 'BOGO': return { type, buy: 1, free: 1 }
    case 'BUY_X_GET_Y': return { type, buy: 1, get: 1, qualifier: {}, discount: { type: 'PERCENT', value: 100 },
      repeat: true, overlap: 'DISALLOW', selection: 'CHEAPEST' }
    case 'PRODUCT_SET': return { type, skus: [], discount: { type: 'PERCENT', value: 10 } }
    case 'GROUP_PRICE': return { type, groupSize: 3, groupPrice: 50, selection: 'MOST_EXPENSIVE' }
    case 'TIERS': return { type, metric: 'QUANTITY', aggregation: 'LINE', mode: 'ALL_UNITS',
      tiers: [{ minimum: 2, discount: { type: 'PERCENT', value: 10 } }] }
    case 'SHIPPING_FREE': return { type, includeSlower: false }
  }
}

export function PromotionEngineEditor({ promotion, onSave, onClose }: {
  promotion?: EnginePromotion; onSave: (promotion: EnginePromotion) => void; onClose: () => void
}) {
  const [draft, setDraft] = useState<EnginePromotion>(() => promotion ?? {
    id: crypto.randomUUID(), description: '', status: 'DRAFT', requires_redemption: false,
    valid_from: null, valid_to: null, priority: 10, scope: 'CART',
    benefit: defaultBenefit('PERCENT'), stop: false, percentageBasis: 'COMPOUND'
  })
  const [initial] = useState(() => JSON.stringify(draft))
  const [advanced, setAdvanced] = useState<string | null>(null)
  const [benefitJson, setBenefitJson] = useState<string | null>(null)
  const [error, setError] = useState('')
  const update = (patch: Partial<EnginePromotion>) => { setDraft(value => ({ ...value, ...patch })); setError('') }
  const benefit = draft.benefit
  const setBenefit = (type: Benefit['type']) => {
    update({ benefit: defaultBenefit(type), scope: type === 'SHIPPING_FREE' ? 'SHIPPING' : 'CART', catalogGroup: undefined })
    setBenefitJson(null)
  }
  const complex = !['PERCENT', 'FIXED', 'TARGET_PRICE', 'BOGO'].includes(benefit.type)
  return <Modal title={promotion ? 'Edit engine promotion' : 'Add engine promotion'} onClose={onClose} wide
    hasChanges={JSON.stringify(draft) !== initial || advanced !== null || benefitJson !== null}>
    {close => <form className="pm-form-scroll" style={{ maxHeight: 'calc(85vh - 100px)' }} onSubmit={event => {
      event.preventDefault()
      try {
        const source = advanced === null ? {
          ...draft, ...(benefitJson === null ? {} : { benefit: JSON.parse(benefitJson) })
        } : JSON.parse(advanced)
        const parsed = enginePromotionSchema.parse(source)
        onSave(parsed)
      } catch (failure) { setError(failure instanceof Error ? failure.message : 'Invalid engine promotion.') }
    }}>
      <Help>Edits stay in the test profile until you save it. Amounts use the store currency. Free gifts are not supported.</Help>
      {error && <Notice variant="negative" live="alert">{error}</Notice>}
      <fieldset disabled={advanced !== null} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <div className="pm-form-grid">
          <Field label="Engine promotion name" value={draft.description} required onChange={description => update({ description })} />
          <Field label="Engine promotion ID" value={draft.id} required readOnly={!!promotion} onChange={id => update({ id })} />
          <Select label="Engine promotion status" value={draft.status} onChange={status => {
            const parsed = enginePromotionSchema.shape.status.parse(status); update({ status: parsed })
          }}>{['DRAFT', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'ARCHIVED'].map(value => <Choice key={value} value={value}>{value}</Choice>)}</Select>
          <Field label="Promotion Engine priority" type="number" step={1} value={draft.priority} onChange={value => update({ priority: Number(value) })} />
          <Field label="Starts (local date or ISO offset)" value={draft.valid_from ?? ''} placeholder="Blank means no start date"
            onChange={value => update({ valid_from: value || null })} />
          <Field label="Ends (local date or ISO offset)" value={draft.valid_to ?? ''} placeholder="Blank means no end date"
            onChange={value => update({ valid_to: value || null })} />
          <Select label="Promotion Engine benefit" value={benefit.type} onChange={value => {
            const type = enginePromotionSchema.shape.benefit.options.find(option => option.shape.type.value === value)?.shape.type.value
            if (type) setBenefit(type)
          }}>{Object.entries(benefitNames).map(([value, name]) => <Choice key={value} value={value}>{name}</Choice>)}</Select>
          <Select label="Promotion Engine scope" value={draft.scope} onChange={value => {
            const scope = enginePromotionSchema.shape.scope.parse(value)
            update({ scope, ...(scope === 'CATALOG' && benefit.type === 'FIXED'
              ? { benefit: { ...benefit, per: 'UNIT' } } : {}) })
          }}>{/* Native catalog price rules own catalog pricing; CATALOG stays only to display existing drafts. */}
            {[...draft.scope === 'CATALOG' ? ['CATALOG'] : [], 'CART', 'SHIPPING'].map(value => <Choice key={value} value={value}>{value}</Choice>)}</Select>
          {'value' in benefit && <Field label={benefit.type === 'PERCENT' ? 'Promotion Engine percentage' : 'Promotion Engine amount'}
            type="number" min={0} step="any" value={benefit.value}
            onChange={value => update({ benefit: { ...benefit, value: Number(value) } })} />}
          {benefit.type === 'FIXED' && <Select label="Fixed discount basis" value={benefit.per}
            onChange={value => update({ benefit: { ...benefit, per: zFixedBasis(value) } })}>
            {['UNIT', 'LINE', 'CART'].map(value => <Choice key={value} value={value}>{value}</Choice>)}
          </Select>}
          {benefit.type === 'BOGO' && <>
            <Field label="BOGO buy quantity" type="number" min={1} step={1} value={benefit.buy} onChange={value => update({ benefit: { ...benefit, buy: Number(value) } })} />
            <Field label="BOGO free quantity" type="number" min={1} step={1} value={benefit.free} onChange={value => update({ benefit: { ...benefit, free: Number(value) } })} />
          </>}
          <IdList label="Target SKUs (comma separated)" values={draft.target?.skus} onChange={skus =>
            update({ target: { ...draft.target, skus } })} />
          <IdList label="Target category IDs" values={draft.target?.categoryIds} onChange={categoryIds =>
            update({ target: { ...draft.target, categoryIds } })} />
          <IdList label="Excluded SKUs" values={draft.exclude?.skus} onChange={skus =>
            update({ exclude: withExcludedSkus(draft.exclude, skus) })} />
          <IdList label="Customer group IDs" values={draft.customer?.groupIds} onChange={groupIds =>
            update({ customer: { ...draft.customer, groupIds } })} />
          <IdList label="Customer segment IDs" values={draft.customer?.segmentIds} onChange={segmentIds =>
            update({ customer: { ...draft.customer, segmentIds } })} />
          <Field label="Promotion Engine minimum subtotal" type="number" min={0} step="any" value={draft.conditions?.minimumSubtotal ?? ''}
            onChange={value => update({ conditions: { ...draft.conditions, minimumSubtotal: value === '' ? undefined : Number(value) } })} />
          <Field label="Maximum promotion discount" type="number" min={0} step="any" value={draft.maximumDiscount ?? ''}
            onChange={value => update({ maximumDiscount: value === '' ? undefined : Number(value) })} />
          <Select label="Percentage basis" value={draft.percentageBasis} onChange={value =>
            update({ percentageBasis: value === 'ORIGINAL' ? 'ORIGINAL' : 'COMPOUND' })}>
            <Choice value="ORIGINAL">Original</Choice><Choice value="COMPOUND">Compound</Choice>
          </Select>
        </div>
        <Checkbox isSelected={draft.requires_redemption} onChange={requires_redemption => update({ requires_redemption })}>Requires coupon authorization</Checkbox>
        <Checkbox isSelected={draft.stop} onChange={stop => update({ stop })}>Stop subsequent promotions for matching items</Checkbox>
      </fieldset>
      {complex && advanced === null && <div>
        <Help>Configure {benefitNames[benefit.type]} using its validated benefit fields below. Shipping is preview-only; live activation is blocked by the backend.</Help>
        <Field label="Promotion Engine benefit configuration JSON" multiline rows={12} value={benefitJson ?? JSON.stringify(benefit, null, 2)}
          onChange={setBenefitJson} />
      </div>}
      <details><summary>Advanced promotion fields</summary>
        <Help>Edit the complete definition for attribute filters, replacement groups, website thresholds and other advanced targeting. Applying this JSON takes precedence over the fields above.</Help>
        {advanced === null ? <Button type="button" variant="secondary" onPress={() => {
          try { setAdvanced(JSON.stringify({ ...draft, ...(benefitJson === null ? {} : { benefit: JSON.parse(benefitJson) }) }, null, 2)) }
          catch (failure) { setError(failure instanceof Error ? failure.message : 'Invalid benefit JSON.') }
        }}>Edit advanced promotion JSON</Button> : <>
          <Field label="Complete engine promotion JSON" multiline rows={18} value={advanced} onChange={setAdvanced} />
          <Button type="button" variant="secondary" onPress={() => { setAdvanced(null); setError('') }}>Discard advanced JSON edits</Button>
        </>}
      </details>
      <div className="pm-editor-actions">
        <Button type="button" variant="secondary" onPress={close}>Cancel promotion edit</Button>
        <Button type="submit" variant="accent">Use promotion in test profile</Button>
      </div>
    </form>}
  </Modal>
}

function IdList({ label, values, onChange }: { label: string; values?: string[]; onChange: (values: string[]) => void }) {
  const [text, setText] = useState(values?.join(', ') ?? '')
  return <Field label={label} value={text} onChange={value => { setText(value); onChange(splitIds(value)) }} />
}

function zFixedBasis(value: string): 'UNIT' | 'LINE' | 'CART' {
  if (value !== 'UNIT' && value !== 'LINE' && value !== 'CART') throw new Error('Invalid fixed discount basis.')
  return value
}
