import { Divider, Heading, Text } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Status } from './ui'

export interface LivePreviewInput {
  name: string
  currency: string
  trigger: 'AUTOMATIC' | 'COUPON'
  benefitSummary: string
  eligibilitySummary: string
  scopeSummary?: string
  sampleLabel?: string
  sampleSubtotal: number
  estimatedDiscount: number
  note?: string
}

const money = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(amount)
  } catch {
    return `${currency || 'USD'} ${amount.toFixed(2)}`
  }
}

export function LiveOfferPreview({ preview }: { preview: LivePreviewInput }) {
  const code = preview.currency || 'USD'
  const discount = Math.max(0, Math.min(preview.sampleSubtotal, preview.estimatedDiscount))
  const total = Math.max(0, preview.sampleSubtotal - discount)

  return <aside aria-label="Live cart impact preview" className="pm-preview-pane">
    <div className={style({
      display: 'flex', flexDirection: 'column', rowGap: 16, padding: 16, borderRadius: 'lg',
      backgroundColor: 'layer-2', borderWidth: 1, borderStyle: 'solid', borderColor: 'gray-200'
    })}>
      <div className={style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 })}>
        <Text styles={style({ font: 'title-sm', color: 'neutral-subdued' })}>LIVE CART PREVIEW</Text>
        <Status tone={preview.trigger === 'COUPON' ? 'informative' : 'positive'}>
          {preview.trigger === 'COUPON' ? 'Coupon' : 'Automatic'}
        </Status>
      </div>

      <div>
        <Heading level={3} styles={style({ font: 'title-lg', margin: 0 })}>
          {preview.name.trim() || 'Untitled promotion'}
        </Heading>
        <Text styles={style({ font: 'body-sm', color: 'neutral-subdued' })}>{preview.benefitSummary}</Text>
      </div>

      <Divider size="S" />

      <div className={style({ display: 'flex', flexDirection: 'column', rowGap: 8 })}>
        <Text styles={style({ font: 'body-xs', color: 'neutral-subdued' })}>
          {preview.sampleLabel ?? 'Sample qualifying cart'}
        </Text>
        <div className={style({ display: 'flex', justifyContent: 'space-between', font: 'body-sm' })}>
          <span>Merchandise subtotal</span>
          <span>{money(preview.sampleSubtotal, code)}</span>
        </div>
        <div className={style({ display: 'flex', justifyContent: 'space-between', font: 'body-sm', color: 'green-900' })}>
          <span>{preview.name.trim() || 'Promotion savings'}</span>
          <span>−{money(discount, code)}</span>
        </div>
        <Divider size="S" />
        <div className={style({ display: 'flex', justifyContent: 'space-between', font: 'title' })}>
          <span>Estimated total</span>
          <span>{money(total, code)}</span>
        </div>
      </div>

      <Divider size="S" />

      <div className={style({ display: 'flex', flexDirection: 'column', rowGap: 4 })}>
        <Text styles={style({ font: 'body-xs', color: 'neutral-subdued' })}>
          <strong>Qualifies:</strong> {preview.eligibilitySummary}
        </Text>
        {preview.scopeSummary && <Text styles={style({ font: 'body-xs', color: 'neutral-subdued' })}>
          <strong>Where:</strong> {preview.scopeSummary}
        </Text>}
        {preview.note && <Text styles={style({ font: 'body-xs', color: 'neutral-subdued' })}>
          {preview.note}
        </Text>}
      </div>
    </div>
  </aside>
}
