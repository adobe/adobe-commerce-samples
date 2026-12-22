import { ActionButton } from '@react-spectrum/s2'
import { offerDefinitions, integrationRequired, isOfferType, removedOfferType, type OfferType } from '../../../src/types/offers'
import { Modal } from './Modal'
import { Help } from './ui'

export type DiscountKind = 'PERCENT' | 'FIXED' | 'MILESTONE' | 'STEP' | 'QUANTITY_TIERS' | 'PRODUCT_SET' | 'GROUP_PRICE'
export type TemplateType = OfferType | DiscountKind
export const isDiscountKind = (type: string): type is DiscountKind =>
  type === 'PERCENT' || type === 'FIXED' || type === 'MILESTONE' || type === 'STEP' || type === 'QUANTITY_TIERS' || type === 'PRODUCT_SET' || type === 'GROUP_PRICE'
export const discountTemplates = {
  PERCENT: { label: 'Percentage discount', help: 'Take a percentage off eligible items or the cart.' },
  FIXED: { label: 'Fixed-amount discount', help: 'Take a fixed base-currency amount off qualifying items.' },
  MILESTONE: { label: 'Spend more, save more', help: 'Reward customers at stepped cart-spend milestones.' },
  STEP: { label: 'For every amount spent', help: 'Take a fixed amount off for every step of spend, for example $10 off every $100.' },
  QUANTITY_TIERS: { label: 'Quantity tiers', help: 'Offer deeper per-unit discounts as shoppers buy more units.' },
  PRODUCT_SET: { label: 'Product set', help: 'Price a bundle of specific products together or take a percent off the complete set.' },
  GROUP_PRICE: { label: 'Group price (Any N for $X)', help: 'Price any N eligible items together for a fixed group price, for example any 3 for $50.' }
}

export function OfferTemplates({ onChoose, onClose, couponsOnly = false }: { onChoose: (type: TemplateType) => void; onClose: () => void; couponsOnly?: boolean }) {
  return <Modal title="Choose a promotion type" onClose={onClose} wide>
    <div className="pm-template-body">
      <Help>Choose the benefit first. You'll then set eligibility and schedule, and review before saving.</Help>
      <h3>Discounts</h3>
      <div className="pm-template-grid">{Object.entries(discountTemplates).map(([type, definition]) =>
        <ActionButton key={type} UNSAFE_className={"pm-template"} onPress={() => {
          if (isDiscountKind(type)) onChoose(type)
        }} type="button" UNSAFE_style={{ width: "100%", height: "auto", whiteSpace: "normal", textAlign: "left" }}><strong>{definition.label}</strong><span>{definition.help}</span></ActionButton>)}</div>
      {/* Types that need an integration stay off the picker until they are built; existing drafts remain editable. */}
      {(couponsOnly ? ['Item discounts'] : ['Item discounts', 'Post-purchase rewards', 'Shipping']).map(group => <section key={group}>
        <h3>{group}</h3>
        <div className="pm-template-grid">{Object.keys(offerDefinitions).map(type => {
          if (!isOfferType(type) || removedOfferType(type) || integrationRequired(type) || couponsOnly && type !== 'BOGO') return null
          const offerType = type
          const definition = offerDefinitions[offerType]
          if (definition.group !== group) return null
          return <ActionButton key={type} UNSAFE_className="pm-template" onPress={() => onChoose(offerType)} type="button" UNSAFE_style={{ width: "100%", height: "auto", whiteSpace: "normal", textAlign: "left" }}>
            <strong>{definition.label}</strong><span>{definition.help}</span>
          </ActionButton>
        })}</div>
      </section>)}
      <Help>Discounts and BOGO support Automatic or Requires coupon activation. Generate codes in the promotion editor, then manage usage in Coupons.</Help>
    </div>
  </Modal>
}
