import { Disclosure, DisclosurePanel, DisclosureTitle, Text } from '@react-spectrum/s2'
import type { CouponCheckout } from '../../../src/types/coupons'
import { Stack } from './Layout'
import { Notice } from './ui'

export function CouponCheckoutNotice({ checkout }: { checkout?: CouponCheckout }) {
  const messages = {
    READY: 'Coupon checkout is available.',
    SANDBOX_READY: 'Coupon checkout is available for sandbox testing, not production certification.',
    SANDBOX: 'Only designated sandbox carts and coupon groups can redeem codes.',
    BLOCKED: 'Coupon checkout needs administrator attention. Codes can still be created, but cannot authorize discounts until setup is complete.',
    DISABLED: 'Coupon checkout is turned off. Generated codes cannot authorize discounts.'
  }
  return <Notice variant={checkout?.state === 'READY' || checkout?.state === 'SANDBOX_READY' ? 'informative' : 'notice'}>
    <Stack gap="tight">
      <Text>{checkout ? messages[checkout.state] : 'Connect your workspace to check coupon availability.'}</Text>
      <Text>Save draft keeps new codes inactive. Create &amp; activate makes eligible codes available.</Text>
      {checkout && <Disclosure isQuiet><DisclosureTitle>Checkout setup details</DisclosureTitle><DisclosurePanel><Text>{checkout.message}</Text></DisclosurePanel></Disclosure>}
    </Stack>
  </Notice>
}
