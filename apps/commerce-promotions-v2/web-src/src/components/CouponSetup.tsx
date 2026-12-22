import { Checkbox } from '@react-spectrum/s2'
import type { CouponCheckout } from '../../../src/types/coupons'
import type { CouponSetupDraft } from '../coupon-creation'
import { Field, Select, Choice } from './SpectrumFields'
import { Help } from './ui'

export const canActivateCoupons = (checkout?: CouponCheckout) =>
  checkout?.state === 'READY' || checkout?.state === 'SANDBOX_READY'

export function CouponSetup({ value, onChange, existing, disabled }: {
  value: CouponSetupDraft; onChange: (value: CouponSetupDraft) => void; existing: boolean; disabled: boolean
}) {
  return <section aria-label="Coupon setup">
    <h3>Coupon codes</h3>
    <Help>The promotion defines the discount and who qualifies. Codes let eligible shoppers redeem it.
      After saving, use Coupon management to view codes and track usage; no second setup is required.</Help>
    {existing && <Checkbox isSelected={value.generate} isDisabled={disabled}
      onChange={generate => onChange({ ...value, generate })}>Generate new codes with this save</Checkbox>}
    {value.generate ? <>
      <Select label="Code source" value={value.method} disabled={disabled}
        onChange={method => { if (method === 'GENERATE' || method === 'IMPORT') onChange({ ...value, method }) }}>
        <Choice value="GENERATE">Generate codes now</Choice><Choice value="IMPORT">Import external codes later</Choice>
      </Select>
      <Select label="Code type" value={value.type} disabled={disabled}
        onChange={type => { if (type === 'SHARED' || type === 'UNIQUE') onChange({ ...value, type }) }}>
        <Choice value="SHARED">One shared code</Choice><Choice value="UNIQUE">Unique single-use codes</Choice>
      </Select>
      {value.type === 'SHARED' ? <>
        {value.method === 'GENERATE' && <Field label="Coupon code" required autoComplete="off" minLength={4} maxLength={64}
          disabled={disabled} value={value.code} onChange={code => onChange({ ...value, code })} />
        }
        <Field label="Total uses allowed" type="number" required min={1} max={1000000000} step={1}
          disabled={disabled} value={value.maximumUses} onChange={maximumUses => onChange({ ...value, maximumUses })} />
      </> : value.method === 'GENERATE' && <>
        <Field label="How many codes?" type="number" required min={1} max={1000} step={1}
          disabled={disabled} value={value.count} onChange={count => onChange({ ...value, count })} />
        <Field label="Prefix (optional)" maxLength={12} disabled={disabled}
          value={value.prefix} onChange={prefix => onChange({ ...value, prefix })} />
        <Help>Each unique code can be redeemed once. Up to 1,000 codes per save.</Help>
      </>}
      <Help>{value.method === 'IMPORT'
        ? "Saving creates an empty, inactive group and opens Import codes in Coupon management. No codes are generated or activated."
        : "Codes inherit this promotion's end date. Save draft creates inactive codes; Create & activate makes them available to eligible shoppers within the promotion dates."}</Help>
    </> : <Help>Existing codes are preserved. Manage codes from the promotion list.
      Changing the benefit or eligibility invalidates previously activated groups until reviewed and reactivated.</Help>}
  </section>
}

/** Review-step summary of the coupon setup, as a ReviewList item. */
export function couponReviewItem(value: CouponSetupDraft): readonly [string, string] {
  return ['Codes', !value.generate ? 'Keep existing codes' : value.method === 'IMPORT'
    ? `Empty ${value.type === 'SHARED' ? 'shared' : 'unique'} group for external imports` : value.type === 'SHARED'
    ? `Shared code: ${value.code.trim().toUpperCase()} (${value.maximumUses} total uses)`
    : `${value.count} unique single-use codes${value.prefix ? `, prefix ${value.prefix.toUpperCase()}` : ''}`]
}
