import { useEffect } from 'react'
import { Button, Disclosure, DisclosurePanel, DisclosureTitle, Heading } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Stack } from './Layout'
import type { Rule } from '../../../src/types/rules'
import type { PricingOffer } from '../../../src/types/offers'
import type { CommerceConnection } from '../../../src/types/commerce-data'
import { discountLabel, targetingLabel } from '../management'
import { Help, ReviewList } from './ui'

export const stackingLabel = (mode: Rule['stacking_mode']) => ({
  ADDITIVE: 'Additive', COMPOUND: 'Compound', EXCLUSIVE_GLOBAL: 'Exclusive across the cart', BEST_VALUE: 'Best value'
})[mode ?? 'COMPOUND']

export function PromotionInspector({ promotion, currency, publication, defaultStacking, commerce, onClose, onEdit, locked }: {
  promotion: Rule | PricingOffer; currency: string; publication: string; defaultStacking: NonNullable<Rule['stacking_mode']>
  commerce: CommerceConnection | null; onClose: () => void; onEdit: () => void; locked: boolean
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return <div className="pm-drawer-backdrop" onClick={onClose}>
    <aside role="dialog" aria-modal="true" aria-label="Promotion details" className="pm-drawer" onClick={event => event.stopPropagation()}>
      <header className="pm-drawer-header">
        <Heading level={2} styles={style({ font: 'heading-sm', margin: 0 })}>Promotion details</Heading>
        <Button type="button" variant="secondary" onPress={onClose}>Close</Button>
      </header>
      <section className="pm-form-scroll pm-drawer-body"><Stack>
        <div><Heading level={3} styles={style({ font: 'title-lg', margin: 0 })}>{promotion.description}</Heading><Help>{promotion.id}</Help></div>
        <ReviewList items={[
          ['Benefit', discountLabel(promotion, currency)],
          ['Publication', publication],
          ['Trigger', promotion.requires_redemption ? 'Valid coupon required' : 'Automatic'],
          ['Eligibility', 'kind' in promotion ? targetingLabel(promotion) : promotion.skus.length ? promotion.skus.join(', ') : 'Offer-specific product-family targeting'],
          ['Priority', `${promotion.priority} (lower numbers run first within the pricing stage)`],
          'kind' in promotion && ['Stacking', stackingLabel(promotion.stacking_mode ?? defaultStacking)],
          'kind' in promotion && ['Stop processing', promotion.stop_further_processing ? 'Stop all subsequent discount rules when applied'
            : promotion.stop_scope_processing ? `Stop subsequent ${promotion.scope.toLowerCase()} discount rules when applied` : 'Continue eligible rules'],
          'kind' in promotion && ['Exclusive group', promotion.exclusive_group || 'None'],
          'kind' in promotion && ['Minimum spend', `${currency} ${promotion.minimum_subtotal.toFixed(2)}`],
          ['Starts', new Date(promotion.valid_from).toLocaleString()],
          ['Ends (exclusive)', new Date(promotion.valid_to).toLocaleString()]
        ]} />
        <Disclosure isQuiet><DisclosureTitle>Integration diagnostics</DisclosureTitle><DisclosurePanel><Stack gap="tight">
          <Help>Bindings are store-wide, not per-promotion. These are the registered Commerce hooks.</Help>
          {commerce?.webhooks.length ? <ul>{commerce.webhooks.map(hook => <li key={hook.name}>{hook.name}: {hook.method}</li>)}</ul>
            : <Help>Hook discovery is not available for this connection.</Help>}
        </Stack></DisclosurePanel></Disclosure>
      </Stack></section>
      <footer className="pm-dialog-footer"><Button type="button" variant="secondary" onPress={onClose}>Close details</Button>
        <Button type="button" variant="accent" isDisabled={locked} onPress={onEdit}>Edit promotion</Button></footer>
    </aside>
  </div>
}
