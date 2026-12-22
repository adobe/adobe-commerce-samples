// Captures the marketing screenshots in docs/marketing/images with demo data and a mocked management API.
// Usage: node scripts/marketing-screenshots.mjs [output-folder]   (needs `npx playwright install chromium` once)
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { defaultConfig } from '../src/types/config.ts'

const out = process.argv[2] ?? 'docs/marketing/images'
const window = { valid_from: '2026-11-01T06:00:00.000Z', valid_to: '2026-12-31T06:00:00.000Z' }
const base = { requires_redemption: false, priority: 10, ...window }
const rule = extra => ({
  status: 'ACTIVE', scope: 'CART', kind: 'PERCENT', value: 10, minimum_subtotal: 0, skus: [], category_ids: [],
  customer_groups: [], customer_ids: [], milestones: [], stop_further_processing: false, stop_scope_processing: false,
  ...base, ...extra
})
const view = (id, name, storeId, storeName, websiteId, websiteName) => ({
  id, code: `view${id}`, name, storeId, storeCode: `store${storeId}`, storeName, websiteId, websiteCode: `site${websiteId}`, websiteName, currency: 'USD'
})
const stores = [view(1, 'English', 1, 'Main Store', 1, 'Main Website'), view(2, 'French', 1, 'Main Store', 1, 'Main Website'),
  view(3, 'English', 2, 'Outlet Store', 2, 'Outlet Website')]
const rules = [
  rule({ id: 'weekend', description: 'Weekend sale', value: 20, maximum_discount: 50, priority: 5 }),
  rule({ id: 'tiers', description: 'Spend more, save more', kind: 'MILESTONE', value: 0, milestones: [{ threshold: 100, discount: 10 }, { threshold: 200, discount: 25 }], priority: 20 }),
  rule({ id: 'every100', description: 'Holiday $10 off every $100', kind: 'STEP', value: 10, step_amount: 100, maximum_discount: 30, status: 'SCHEDULED', valid_from: '2026-12-15T06:00:00.000Z', priority: 30 }),
  rule({ id: 'vip', description: 'VIP members 15% off', value: 15, customer_groups: ['2'], priority: 8 }),
  rule({ id: 'outlet', description: 'Outlet extra 10% off', value: 10, website_ids: ['2'], priority: 12 }),
  rule({ id: 'french', description: 'Accessoires -10%', value: 10, category_ids: ['9'], website_ids: ['1'], store_view_ids: ['2'], status: 'DRAFT', priority: 15 })
]
const offers = [
  { id: 'tie', description: 'Buy 2 shirts, get a tie for $9.99', type: 'BOGO', status: 'ACTIVE', skus: ['SHIRT-BLUE', 'SHIRT-WHITE'], reward_skus: ['TIE-SILK'],
    buy: 2, free: 1, reward_type: 'FIXED_PRICE', reward_amount: 9.99, maximum_rewards: 2, ...base, priority: 11 },
  { id: 'socks', description: 'Socks: buy 2, get 1 free', type: 'BOGO', status: 'ACTIVE', skus: ['SOCKS'], buy: 2, free: 1, ...base, priority: 13 },
  { id: 'ship', description: 'Free shipping over $75', type: 'FREE_SHIPPING', status: 'ACTIVE', skus: [], minimum_subtotal: 75, ...base, priority: 40 }
]
const state = {
  version: 7, rules, offers, stores, couponCheckout: { state: 'DISABLED', message: 'Coupon checkout is not enabled.', testPoolIds: [] },
  config: defaultConfig, storeId: 1, currency: 'USD', baselineRevision: null, liveRevision: 'r-2026-11-27', liveExpiresAt: '2027-01-31T00:00:00Z',
  deployedRules: rules, deployedOffers: offers, deployedSetupFingerprint: 'demo', setupFingerprint: 'demo', rollout: null, rolloutConfigured: false, updatedAt: null
}
const products = {
  'SHIRT-BLUE': ['Blue Oxford Shirt', 45], 'SHIRT-WHITE': ['White Oxford Shirt', 45], 'TIE-SILK': ['Silk Tie', 30], SOCKS: ['Merino Socks', 8], 'JACKET': ['Field Jacket', 60]
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(15000)
  await page.route('https://demo.invalid/promotions-admin', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' }
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return }
    const body = route.request().postDataJSON()
    let result
    if (body.operation === 'commerceStatus') result = { baseUrl: 'https://demo.invalid/commerce', source: 'association', storeCode: 'default', currency: 'USD', workspaceAvailable: true, webhooks: [] }
    else if (body.operation === 'load') result = state
    else if (body.operation === 'commerceSearch') {
      const ids = body.ids ?? Object.keys(products).filter(sku => sku.toLowerCase().includes((body.query ?? '').trim().toLowerCase()))
      result = { items: ids.map(id => ({ id, sku: id, label: `${products[id]?.[0] ?? id} (${id})`, price: products[id]?.[1] ?? 10, productType: 'simple', categoryIds: [] })), total: ids.length, page: body.page, pageSize: body.pageSize }
    } else if (body.operation === 'previewProducts') {
      result = { products: body.skus.map(sku => ({ sku, name: products[sku][0], price: products[sku][1], currency: 'USD', categoryIds: [], attributes: {} })), missing: [] }
    } else if (body.operation === 'couponPools') result = { redemptionEnabled: false, pools: [], next: null, checkout: state.couponCheckout }
    else result = {}
    await route.fulfill({ status: 200, headers, json: result })
  })
  const address = server.httpServer.address()
  await page.goto(`http://127.0.0.1:${address.port}/`)
  const button = name => page.getByRole('button', { name, exact: true }).first()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await button('Connect backend').click()
  await page.getByRole('textbox', { name: 'Management action URL' }).fill('https://demo.invalid/promotions-admin')
  await page.getByRole('textbox', { name: 'Adobe client API key' }).fill('demo')
  await page.getByRole('textbox', { name: 'Adobe IMS organization ID' }).fill('demo@AdobeOrg')
  await page.getByLabel('Adobe IMS access token').fill('demo')
  await button('Connect securely').click()
  await page.getByRole('region', { name: 'Commerce connection' }).getByText('Available', { exact: true }).waitFor()
  await page.getByRole('tab', { name: 'Promotions', exact: true }).click()
  await page.getByRole('row').filter({ hasText: 'Weekend sale' }).waitFor()
  await page.mouse.move(0, 0)
  await page.screenshot({ path: `${out}/promotions-list.png`, fullPage: true })

  await button('Create cart promotion').click()
  const templates = page.getByRole('dialog', { name: 'Choose a promotion type' })
  await templates.getByRole('button', { name: /^Percentage discount/ }).waitFor()
  await page.waitForTimeout(800)
  await templates.screenshot({ path: `${out}/templates.png` })
  await page.getByRole('button', { name: /^Percentage discount/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('Weekend sale')
  await dialog.getByRole('spinbutton', { name: 'Discount (%)' }).fill('20')
  await dialog.getByRole('checkbox', { name: 'Limit the discount per order' }).focus()
  await page.keyboard.press('Space')
  await dialog.getByRole('spinbutton', { name: /^Maximum discount per order/ }).fill('50')
  await page.waitForTimeout(500)
  await dialog.screenshot({ path: `${out}/editor-offer.png` })
  await button('Continue').click()
  for (const name of ['French', 'Outlet Website']) {
    await dialog.getByRole('checkbox', { name, exact: true }).focus()
    await page.keyboard.press('Space')
  }
  await dialog.getByRole('checkbox', { name: 'Outlet Website', exact: true }).scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await dialog.screenshot({ path: `${out}/scope-picker.png` })
  await button('Continue').click()
  await button('Continue').click()
  await dialog.screenshot({ path: `${out}/editor-review.png` })
  await button('Cancel').click()
  await button('Discard changes').click().catch(() => {})

  await page.getByRole('tab', { name: 'Preview', exact: true }).click()
  const lines = [['SHIRT-BLUE', '2'], ['TIE-SILK', '1'], ['JACKET', '1']]
  for (const [index, [sku, quantity]] of lines.entries()) {
    if (index) await button('Add product').click()
    await page.getByRole('searchbox', { name: `Product ${index + 1}`, exact: true }).fill(sku)
    await page.getByRole('button', { name: new RegExp(sku) }).first().click()
    await page.getByRole('spinbutton', { name: `Quantity ${index + 1}`, exact: true }).fill(quantity)
  }
  await button('Run preview').click()
  await page.getByRole('region', { name: 'Preview result' }).waitFor()
  await page.mouse.move(0, 0)
  await page.screenshot({ path: `${out}/preview.png`, fullPage: true })
} catch (error) {
  const pages = browser.contexts().flatMap(context => context.pages())
  if (pages[0]) await pages[0].screenshot({ path: '/tmp/shots-fail.png', fullPage: true })
  throw error
} finally {
  await browser.close()
  await server.close()
}
