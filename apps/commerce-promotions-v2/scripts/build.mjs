import { build } from 'esbuild'
import { build as buildUI } from 'vite'

await build({
  entryPoints: [
    'actions/calculate-totals/index.ts',
    'actions/config-sync/index.ts', 'actions/promotions-admin/index.ts',
    'actions/shopper-coupons/index.ts', 'actions/storefront-promotions/index.ts',
    'actions/coupon-order-guard/index.ts', 'actions/coupon-order-confirm/index.ts', 'actions/coupon-order-cancel/index.ts',
    'actions/coupon-reconcile/index.ts', 'actions/coupon-latency-probe/index.ts',
    'actions/coupon-cart-identity/index.ts', 'actions/coupon-acceptance-totals/index.ts'
  ],
  outdir: 'dist/actions', entryNames: '[dir]', outbase: 'actions',
  outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node',
  target: 'node24', format: 'cjs', packages: 'external', sourcemap: true
})
await buildUI()
