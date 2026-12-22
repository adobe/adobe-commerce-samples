import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { defaultConfig } from '../src/types/config.ts'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

test('Spectrum promotion authoring and settings', { timeout: 180000 }, async t => {
  const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const address = server.httpServer.address()
  assert.ok(address && typeof address === 'object')
  const uiUrl = process.env.PROMOTION_UI_URL ?? `http://127.0.0.1:${address.port}/`
  let browser
  try {
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('dialog', async dialog => { errors.push(`Unexpected native ${dialog.type()} dialog`); await dialog.dismiss() })
    const rule = {
      id: 'fixture-rule', description: 'Fixture mixed offer', status: 'ACTIVE', kind: 'FIXED', value: 10,
      priority: 7, scope: 'ITEM', stacking_mode: 'COMPOUND', exclusive_group: 'fixture-group',
      stop_further_processing: true, stop_scope_processing: false,
      valid_from: '2025-01-01T12:34:56.789Z', valid_to: '2099-01-01T12:34:56.789Z',
      skus: ['A'], category_ids: ['42'], customer_groups: ['1'], customer_ids: ['7'],
      minimum_subtotal: 25, milestones: [], requires_redemption: false
    }
    const bogo = {
      type: 'BOGO', id: 'fixture-bogo', description: 'Fixture BOGO', buy: 1, free: 1,
      requires_redemption: false,
      status: 'ACTIVE', priority: 12, skus: ['A'],
      valid_from: '2025-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
    }
    let state = {
      version: 1, rules: [rule], offers: [bogo], approvals: {},
      couponCheckout: { state: 'DISABLED', message: 'Fixture checkout is disabled.', testPoolIds: [] },
      config: defaultConfig, storeId: 1, currency: 'USD',
      baselineRevision: null, liveRevision: 'fixture', liveExpiresAt: '2099-01-01T00:00:00Z',
      deployedRules: [rule], deployedOffers: [bogo], deployedSetupFingerprint: 'fixture',
      setupFingerprint: 'fixture', rollout: null, rolloutConfigured: false, updatedAt: null
    }
    const requests = []
    let failSave = false
    let failApprove = false
    let currentUserEmail = 'author@example.com'
    const userNames = { 'approver1@example.com': 'First Reviewer', 'approver2@example.com': 'Second Reviewer' }
    const approvalFingerprint = rule => createHash('sha256').update(JSON.stringify({ ...rule, status: undefined })).digest('hex')
    const approvalState = () => ({
      ...state,
      approvals: Object.fromEntries(Object.entries(state.approvals).map(([id, approval]) => {
        const rule = state.rules.find(item => item.id === id)
        return [id, {
          ...approval, canApprove: !approval.approved && approval.approvers.includes(currentUserEmail) && rule?.status !== 'ARCHIVED'
        }]
      }))
    })
    const publishedRules = (rules, approvals) => rules.filter(rule =>
      !(rule.status === 'SCHEDULED' || rule.requires_redemption) || !approvals[rule.id] || approvals[rule.id].approved)
    let loseSaveResponse = false
    let failCouponActivate = false
    let holdSave
    const couponPools = []
    const couponBatches = new Map()
    const batchPools = new Map()
    const codeUsage = new Map()
    const pendingBatches = new Set()
    let failCouponIssue = false
    let loseImportResponse = false
    const importAudit = new Map()
    let promotionProfile = null
    let promotionProfileRevision = null
    let failPromotionProfileSave = false
    let failPromotionEnginePreview = false
    const nativeCatalogRules = []
    let failNativeCatalogSave = false
    const nativeMetadata = {
      simple_actions: ['by_percent', 'by_fixed', 'to_percent', 'to_fixed'],
      condition_attributes: [
        { attribute_code: 'category_ids', label: 'Category', input_type: 'select', operators: ['()', '!()'], value_source: '/V1/categories' },
        { attribute_code: 'sku', label: 'SKU', input_type: 'text', operators: ['==', '!=', '()', '!()'] }
      ]
    }
    const publicRequests = []
    // Storefront promotion APIs were removed; Commerce shows promotions from the checkout webhook.
    await page.route('https://fixture.invalid/promotion-*', async route => {
      publicRequests.push(route.request().url())
      await route.fulfill({ status: 404, json: { error: 'Not deployed' } })
    })
    await page.route('https://fixture.invalid/promotions-admin', async route => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' }
      if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return }
      const body = route.request().postDataJSON()
      requests.push(body)
      let result
      if (body.operation === 'commerceStatus') {
        result = {
          baseUrl: 'https://fixture.invalid/commerce', source: 'test override', storeCode: 'default',
          currency: 'USD', workspaceAvailable: true, webhooks: [{ name: 'fixture-prices', method: 'fixture.method', fields: [] }]
        }
      } else if (body.operation === 'load') result = approvalState()
      else if (body.operation === 'approvePromotion') {
        if (failApprove) { await route.fulfill({ status: 503, headers, json: { error: 'Fixture approval failed.' } }); return }
        const approval = state.approvals[body.promotionId]
        if (!approval || approval.approved || !approval.approvers.includes(currentUserEmail)) {
          await route.fulfill({ status: 403, headers, json: { error: 'Only a requested approver may approve.' } }); return
        }
        approval.approved = true
        approval.approvedAt = new Date().toISOString()
        approval.approvedBy = userNames[currentUserEmail] ?? currentUserEmail
        state = { ...state, version: state.version + 1, deployedRules: publishedRules(state.rules, state.approvals) }
        result = approvalState()
      }
      else if (body.operation === 'nativeCatalogList') result = {
        websiteId: 1, storeCode: 'default', currency: 'USD', metadata: nativeMetadata,
        rules: nativeCatalogRules, fingerprints: Object.fromEntries(nativeCatalogRules.map(rule => [rule.rule_id, 'a'.repeat(64)])),
        page: 1, pageSize: 25, total: nativeCatalogRules.length, activationReady: true,
        activationMessage: 'Commerce owns catalog pricing. Cart promotions apply to Commerce prices at checkout.'
      }
      else if (body.operation === 'nativeCatalogSave') {
        if (failNativeCatalogSave) {
          await route.fulfill({ status: 502, headers, json: { error: 'Native catalog write was not confirmed. Reload before retrying; it may have been saved.' } }); return
        }
        const saved = { ...body.rule, rule_id: body.ruleId ?? nativeCatalogRules.length + 1, is_active: body.enabled ? 1 : 0, website_ids: [1] }
        const index = nativeCatalogRules.findIndex(rule => rule.rule_id === saved.rule_id)
        if (index >= 0) nativeCatalogRules[index] = saved
        else nativeCatalogRules.push(saved)
        result = { rule: saved, fingerprint: 'a'.repeat(64) }
      } else if (body.operation === 'nativeCatalogStatus') {
        const saved = nativeCatalogRules.find(rule => rule.rule_id === body.ruleId)
        saved.is_active = body.enabled ? 1 : 0
        result = { rule: saved, fingerprint: 'a'.repeat(64) }
      }
      else if (body.operation === 'promotionProfile') result = { storeId: 1, version: state.version, revision: promotionProfileRevision, profile: promotionProfile }
      else if (body.operation === 'savePromotionProfile') {
        if (failPromotionProfileSave || body.version !== state.version) {
          await route.fulfill({ status: 409, headers, json: { error: 'Workspace changed. Reload before retrying.' } }); return
        }
        promotionProfile = body.profile; promotionProfileRevision = '00000000-0000-4000-8000-000000000001'
        state = { ...state, version: state.version + 1 }
        result = { storeId: 1, version: state.version, revision: promotionProfileRevision, profile: promotionProfile }
      } else if (body.operation === 'evaluatePromotions') {
        if (failPromotionEnginePreview) { await route.fulfill({ status: 503, headers, json: { error: 'Fixture preview unavailable.' } }); return }
        result = {
          version: 1, mode: 'PREVIEW', currency: 'USD', moneyUnit: 'MINOR_UNITS', minorUnitDigits: 2, reservesCoupons: false, updatesNativeCart: false,
          subtotal: 10000, cartDiscount: 1000, discount: 1000, total: 9000,
          lines: [{ id: body.items[0].id, sku: 'A', quantity: 1, unitPrice: 10000, cartDiscount: 1000, subtotal: 10000, total: 9000 }],
          shippingMethods: [], applied: [],
          decisions: [{ id: 'engine-fixture', description: 'Promotion Engine test ten percent', scope: 'CART', outcome: 'APPLIED', reason: 'APPLIED', discount: 1000 }]
        }
      } else if (body.operation === 'orderPromotions') result = { orderId: body.orderId, promotions: [], pricingRevision: 'captured-fixture' }
      else if (body.operation === 'commerceSearch') {
        const ids = body.ids ?? [body.entity === 'products' ? body.query?.trim() || 'A' : body.entity === 'categories' ? '42' : body.entity === 'customers' ? '7' : '1']
        result = {
          items: ids.map(id => ({ id, label: `Product ${id}`, price: 100, cost: 20, productType: 'simple', categoryIds: ['42'] })),
          total: ids.length, page: body.page, pageSize: body.pageSize
        }
      } else if (body.operation === 'couponPools') {
        result = { redemptionEnabled: false, pools: couponPools, next: null }
      } else if (body.operation === 'couponImports') {
        result = { redemptionEnabled: false, pools: [], next: null, imports: [...importAudit.values()], importsNext: null }
      } else if (body.operation === 'couponImport') {
        const pool = couponPools.find(item => item.id === body.poolId)
        couponBatches.set(body.requestId, { requestId: body.requestId, count: body.codes.length, codes: body.codes })
        batchPools.set(body.requestId, body.poolId)
        importAudit.set(body.requestId, {
          source: body.source, requestId: body.requestId, poolId: body.poolId, status: 'COMPLETE', count: body.codes.length,
          createdAt: '2026-11-14T18:00:00.000Z'
        })
        if (loseImportResponse) { loseImportResponse = false; await route.fulfill({ status: 503, headers, json: { error: 'Fixture import response lost. Retry unchanged.' } }); return }
        result = { redemptionEnabled: false, pools: [pool], next: null, batch: couponBatches.get(body.requestId) }
      } else if (body.operation === 'couponCreatePool') {
        const pool = couponPools.find(item => item.id === body.id) ?? {
          id: body.id, name: body.name, promotionId: body.promotionId, type: body.type, expiresAt: body.expiresAt,
          maximumUses: body.maximumUses,
          status: 'DRAFT', version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
        }
        if (!couponPools.includes(pool)) couponPools.push(pool)
        result = { redemptionEnabled: false, pools: [pool], next: null }
      } else if (body.operation === 'couponIssue') {
        if (failCouponIssue) { await route.fulfill({ status: 503, headers, json: { error: 'Fixture coupon failure; retry unchanged.' } }); return }
        const pool = couponPools.find(item => item.id === body.poolId)
        if (!couponBatches.has(body.requestId)) couponBatches.set(body.requestId, {
          requestId: body.requestId, count: body.count,
          codes: Array.from({ length: body.count }, (_, index) => pool.type === 'SHARED'
            ? body.sharedCode.toUpperCase() : `${body.prefix || 'TEST'}-${String(index).padStart(8, '0')}-AAAAAAAA-BBBBBBBB-CCCCCCCC`)
        })
        batchPools.set(body.requestId, pool.id)
        result = { redemptionEnabled: false, pools: [pool], next: null, batch: couponBatches.get(body.requestId) }
      } else if (body.operation === 'couponBatches') {
        const ids = [...couponBatches.keys()].filter(id => batchPools.get(id) === body.poolId).sort()
          .filter(id => !body.after || id > body.after)
        result = {
          redemptionEnabled: false, pools: couponPools.filter(pool => pool.id === body.poolId), next: null,
          batches: ids.slice(0, 20)
            .map(requestId => ({ requestId, createdAt: '2026-11-01T12:00:00Z',
              ...(pendingBatches.has(requestId) ? { status: 'PENDING' } : {}) })), batchesNext: ids.length > 20 ? ids[19] : null
        }
      } else if (body.operation === 'couponResumeBatch') {
        pendingBatches.delete(body.requestId)
        result = { redemptionEnabled: false, pools: couponPools.filter(pool => pool.id === body.poolId), next: null,
          batch: couponBatches.get(body.requestId) }
      } else if (body.operation === 'couponViewBatch') {
        const pool = couponPools.find(pool => pool.id === body.poolId)
        const batch = couponBatches.get(body.requestId)
        result = {
          redemptionEnabled: false, pools: couponPools.filter(pool => pool.id === body.poolId), next: null,
          batch, codeUsage: batch.codes.map(code => codeUsage.get(code) ?? {
            state: pool.status === 'ACTIVE' ? 'AVAILABLE' : pool.status,
            committed: 0, available: pool.maximumUses ?? 1, reserved: 0
          })
        }
      } else if (body.operation === 'couponInspect') {
        const found = [...couponBatches.entries()].find(([, batch]) => batch.codes.includes(body.code.toUpperCase()))
        const pool = found && couponPools.find(item => item.id === batchPools.get(found[0]))
        result = { redemptionEnabled: false, pools: pool ? [pool] : [], next: null, inspection: {
          inventoryStatus: pool?.status ?? 'NOT_FOUND', authorized: false, reason: 'CHECKOUT_REDEMPTION_NOT_ENABLED',
          ...(pool ? { usage: codeUsage.get(body.code.toUpperCase()) ?? {
            state: pool.status === 'ACTIVE' ? 'AVAILABLE' : pool.status, committed: 0, available: pool.maximumUses ?? 1, reserved: 0
          } } : {})
        } }
      } else if (body.operation === 'couponActivatePool') {
        if (failCouponActivate) { await route.fulfill({ status: 503, headers, json: { error: 'Fixture activation failure; retry unchanged.' } }); return }
        const pool = couponPools.find(item => item.id === body.poolId)
        pool.status = 'ACTIVE'; pool.maximumUses = body.maximumUses; pool.version = body.version + 1
        result = { redemptionEnabled: true, pools: [pool], next: null }
      } else if (body.operation === 'couponSuspendPool') {
        const pool = couponPools.find(item => item.id === body.poolId)
        pool.status = 'SUSPENDED'; pool.version += 1
        result = { redemptionEnabled: false, pools: [pool], next: null }
      } else if (body.operation === 'previewProducts') {
        result = { products: body.skus.map(sku => ({ sku, name: `Product ${sku}`, price: 100, currency: 'USD', categoryIds: [], attributes: {} })), missing: [] }
      } else if (body.operation === 'save') {
        if (holdSave) await holdSave
        if (failSave) { await route.fulfill({ status: 500, headers, json: { error: 'Fixture save failure' } }); return }
        const approvals = { ...state.approvals }
        for (const rule of body.rules) {
          const previous = approvals[rule.id]
          const approvers = body.approvalRequests?.[rule.id] ?? previous?.approvers
          if (!approvers) continue
          const fingerprint = approvalFingerprint(rule)
          if (!previous || previous.fingerprint !== fingerprint || JSON.stringify(previous.approvers) !== JSON.stringify(approvers)) {
            approvals[rule.id] = { approvers, fingerprint, approved: false }
          }
          if (rule.status === 'ACTIVE' && !approvals[rule.id].approved) {
            await route.fulfill({ status: 409, headers, json: { error: 'Approval is pending. Save as Draft or Scheduled.' } }); return
          }
        }
        state = { ...state, ...body, approvals, version: state.version + 1, deployedRules: publishedRules(body.rules, approvals), deployedOffers: body.offers }
        if (loseSaveResponse) { loseSaveResponse = false; await route.fulfill({ status: 503, headers, json: { error: 'Fixture save response lost' } }); return }
        result = approvalState()
      } else { await route.fulfill({ status: 400, headers, json: { error: 'Unsupported fixture operation' } }); return }
      if (body.operation.startsWith('coupon')) result = {
        ...result, checkout: state.couponCheckout,
        redemptionEnabled: ['READY', 'SANDBOX_READY'].includes(state.couponCheckout.state)
      }
      await route.fulfill({ status: 200, headers, json: result })
    })
    await page.goto(uiUrl)
    const sections = ['Promotions', 'Coupon management', 'Preview', 'Analytics', 'Settings']
    const click = async name => {
      // Empty states repeat their page's primary action; the first match is the page header action.
      if (!sections.includes(name)) return page.getByRole('button', { name, exact: true }).first().click()
      const tab = page.getByRole('tab', { name, exact: true })
      const picker = page.locator('.pm-workspace-tabs').getByRole('button')
      await tab.or(picker).first().click()
      if (await tab.count()) return
      return page.getByRole('option', { name, exact: true }).click()
    }
    // Spectrum menus are role="dialog" popovers. React Aria keeps a popover mounted in data-exiting when its
    // fade-out transition is cancelled (transparent, pointer-events: none), so only a non-exiting menu is open.
    const activeMenu = page.locator('[role="dialog"][data-trigger="MenuTrigger"]:not([data-exiting])')
    const menuClosed = async () => {
      await page.waitForFunction(() => ![...document.querySelectorAll('[role="dialog"][data-trigger="MenuTrigger"]')]
        .some(element => !element.hasAttribute('data-exiting') && element.checkVisibility()))
      const grid = page.getByRole('grid', { name: 'Cart promotions', exact: true })
      if (await grid.count()) await grid.evaluate(element => { element.scrollLeft = 0 })
    }
    const closed = () => page.waitForFunction(() => ![...document.querySelectorAll('[role="dialog"]')]
      .some(element => element.getAttribute('data-trigger') !== 'MenuTrigger' && element.checkVisibility()))
    const saves = () => requests.filter(request => request.operation === 'save')
    const next = () => click('Continue')
    // Row actions live in each row's Spectrum ActionMenu.
    const openRowMenu = async name => {
      const grid = page.getByRole('grid', { name: 'Cart promotions', exact: true })
      if (await grid.count()) await grid.evaluate(element => { element.scrollLeft = element.scrollWidth })
      await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
    }
    const rowAction = async (name, action) => {
      await openRowMenu(name)
      await activeMenu.getByRole('menuitem', { name: action, exact: true }).click()
      await menuClosed()
    }
    // Promotion names in the list are links that open the editor.
    const openPromotion = name => page.getByRole('link', { name, exact: true }).click()
    const assertModalError = message =>
      page.getByRole('dialog').getByRole('alert').filter({ hasText: message }).first().waitFor()
    // Hidden review controls stay mounted, so absence checks must wait until the review step is showing.
    const reviewStep = () => page.getByRole('group', { name: 'Review your promotion', exact: true }).waitFor()
    const promotionType = async label => {
      await page.getByRole('radio', { name: label, exact: true }).click()
      await page.getByRole('heading', { name: label, exact: true }).waitFor()
    }
    await click('Settings')
    await click('Connect backend')
    await page.getByRole('textbox', { name: 'Management action URL' }).fill('https://fixture.invalid/promotions-admin')
    await page.getByRole('textbox', { name: 'Adobe client API key' }).fill('fake-client')
    await page.getByRole('textbox', { name: 'Adobe IMS organization ID' }).fill('fake-org@AdobeOrg')
    await page.getByLabel('Adobe IMS access token').fill('fake-token')
    await click('Connect securely')
    await page.getByRole('region', { name: 'Commerce connection' }).getByText('Available', { exact: true }).waitFor()
    await click('Promotions')

    await t.test('workspace tabs show no connection chrome while the connection is healthy', async () => {
      await page.getByRole('tab', { name: 'Promotions', exact: true }).waitFor()
      assert.equal(await page.locator('.pm-sidebar, .pm-topbar').count(), 0)
      assert.equal(await page.getByText(/Workspace connected|Live data connected|Commerce \/ Promotions/).count(), 0)
      assert.equal(await page.getByRole('alert').count(), 0)
      assert.equal(await page.getByRole('status').filter({ hasText: /connected/i }).count(), 0)
      const tabs = page.getByRole('tablist', { name: 'Workspace sections' })
      assert.deepEqual(await tabs.getByRole('tab').allTextContents(), sections)
      assert.equal(await page.getByRole('tab', { name: /^(Coupons|Imports|Pricing simulator)$/ }).count(), 0)
      const loadedModules = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name))
      assert.equal(loadedModules.some(url => /\/(?:Studio|PromotionPreview|Analytics|Coupons|CouponImports)(?:\.[^/]+)?\.(?:tsx|js)(?:\?|$)/.test(url)), false)
      await page.getByRole('tab', { name: 'Promotions', exact: true }).focus()
      await page.keyboard.press('ArrowRight')
      await page.getByRole('tab', { name: 'Coupon management', exact: true }).waitFor()
      assert.equal(await page.getByRole('tab', { name: 'Coupon management', exact: true }).getAttribute('aria-selected'), 'true')
      await click('Settings')
      const connection = page.getByRole('region', { name: 'Commerce connection' })
      await connection.getByRole('heading', { name: 'Connection', exact: true }).waitFor()
      await connection.getByText('default', { exact: true }).waitFor()
      await click('Promotions')
    })

    await t.test('catalog promotions use the shared 4-step flow, save disabled rules, confirm activation and never change cart campaigns', async () => {
      const before = structuredClone(state)
      const requestStart = requests.length
      await promotionType('Catalog promotions')
      await page.getByRole('heading', { name: 'Create your first catalog promotion' }).waitFor()
      const emptyAction = await page.getByRole('button', { name: 'Create catalog promotion', exact: true }).last().boundingBox()
      const illustration = await page.getByRole('heading', { name: 'Create your first catalog promotion' }).boundingBox()
      assert.ok(emptyAction && emptyAction.height <= 48, 'empty-state action keeps button height')
      assert.ok(illustration && emptyAction.y > illustration.y, 'empty-state action sits below its heading')
      await click('Create catalog promotion')
      const editor = page.getByRole('dialog', { name: 'Create catalog promotion', exact: true })
      const steps = await editor.getByRole('navigation', { name: 'Promotion creation progress' }).getByRole('button').allTextContents()
      assert.deepEqual(steps, ['1. Offer', '2. Eligibility', '3. Schedule', '4. Review'])
      await editor.getByRole('textbox', { name: 'Catalog promotion name', exact: true }).fill('Native catalog ten')
      await next()
      await click('Add product condition')
      await editor.getByRole('searchbox', { name: 'Products (required)' }).fill('A')
      await editor.getByRole('button', { name: /^Product A/ }).click()
      await next(); await next()
      await editor.getByText('sku is one of A', { exact: true }).waitFor()
      await click('Save draft')
      await editor.waitFor({ state: 'hidden' })
      assert.equal(nativeCatalogRules.length, 1)
      assert.equal(nativeCatalogRules[0].is_active, 0)
      assert.deepEqual(nativeCatalogRules[0].condition.conditions, [{ attribute_code: 'sku', operator: '()', value: 'A' }])
      // Enabled promotions stay editable and their state is chosen in the same flow as cart promotions.
      await rowAction('Native catalog ten', 'Edit')
      const enabling = page.getByRole('dialog', { name: 'Edit catalog promotion: Native catalog ten', exact: true })
      await next(); await next()
      await enabling.getByRole('button', { name: /Promotion state/ }).click()
      await page.getByRole('option', { name: 'Enabled', exact: true }).click()
      await next()
      await click('Save promotion')
      await enabling.waitFor({ state: 'hidden' })
      assert.equal(nativeCatalogRules[0].is_active, 1)
      await page.getByText('Subject to schedule', { exact: true }).waitFor()
      await openRowMenu('Native catalog ten')
      assert.equal(await activeMenu.getByRole('menuitem', { name: 'Edit', exact: true }).getAttribute('aria-disabled'), null)
      await activeMenu.getByRole('menuitem', { name: 'Disable', exact: true }).click()
      await click('Disable catalog rule')
      await page.getByRole('grid', { name: 'Catalog promotions' }).getByText('Disabled', { exact: true }).waitFor()
      await rowAction('Native catalog ten', 'Edit')
      const editing = page.getByRole('dialog', { name: 'Edit catalog promotion: Native catalog ten', exact: true })
      await editing.getByRole('textbox', { name: 'Catalog promotion name', exact: true }).fill('Retained catalog draft')
      await next(); await next(); await next()
      failNativeCatalogSave = true
      await click('Save draft')
      await editing.getByRole('alert').filter({ hasText: 'Your entries are kept' }).waitFor()
      await editing.getByText('Retained catalog draft', { exact: true }).waitFor()
      assert.equal(await editing.getByRole('button', { name: 'Save draft', exact: true }).isEnabled(), false)
      await editing.getByRole('button', { name: 'Cancel', exact: true }).click()
      await click('Discard changes')
      failNativeCatalogSave = false
      assert.deepEqual(state, before)
      assert.equal(requests.slice(requestStart).some(body => ['save', 'savePromotionProfile'].includes(body.operation) || body.operation.startsWith('coupon')), false)
      await promotionType('Cart promotions')
    })

    await t.test('Promotion Engine testing saves disabled profiles, guards activation and inspects real API contracts', async () => {
      const beforeRules = structuredClone(state.rules)
      const beforeOffers = structuredClone(state.offers)
      await click('Settings')
      await click('Open Promotion Engine testing workspace')
      const workspace = page.getByRole('dialog', { name: 'Promotion Engine testing workspace', exact: true })
      await workspace.getByText('Not configured', { exact: true }).waitFor()
      assert.equal(await workspace.getByRole('button', { name: 'Run Promotion Engine preview', exact: true }).isEnabled(), false)
      await click('Add engine promotion')
      const editor = page.getByRole('dialog', { name: 'Add engine promotion', exact: true })
      await editor.getByRole('textbox', { name: 'Engine promotion name', exact: true }).fill('Promotion Engine test ten percent')
      await editor.getByRole('button', { name: /Engine promotion status$/ }).click()
      await page.getByRole('option', { name: 'ACTIVE', exact: true }).click()
      await editor.getByRole('textbox', { name: 'Target SKUs (comma separated)', exact: true }).pressSequentially('A, B')
      assert.equal(await editor.getByRole('textbox', { name: 'Target SKUs (comma separated)', exact: true }).inputValue(), 'A, B')
      await editor.getByRole('textbox', { name: 'Target SKUs (comma separated)', exact: true }).fill('A')
      await editor.getByRole('textbox', { name: 'Excluded SKUs', exact: true }).fill('B')
      await editor.getByRole('textbox', { name: 'Excluded SKUs', exact: true }).fill('')
      await click('Use promotion in test profile')
      await editor.waitFor({ state: 'hidden' })
      await click('Close Promotion Engine testing')
      await page.getByRole('alertdialog', { name: 'Discard unsaved changes?', exact: true }).waitFor()
      await click('Keep editing')
      const saveCount = () => requests.filter(body => body.operation === 'savePromotionProfile').length
      await click('Save disabled test profile')
      await workspace.getByText('Disabled', { exact: true }).waitFor()
      assert.equal(promotionProfile.enabled, false)
      assert.equal(promotionProfile.promotions[0].status, 'ACTIVE')
      assert.deepEqual(promotionProfile.promotions[0].target.skus, ['A'])
      assert.equal(promotionProfile.promotions[0].exclude, undefined)
      assert.deepEqual(state.rules, beforeRules)
      assert.deepEqual(state.offers, beforeOffers)
      await workspace.getByRole('textbox', { name: 'Promotion Engine preview SKU 1', exact: true }).fill('A')
      await click('Run Promotion Engine preview')
      await workspace.getByRole('region', { name: 'Promotion Engine preview result', exact: true }).waitFor()
      await workspace.getByText('Preview only - not applied to checkout', { exact: true }).waitFor()
      const previewRequest = requests.findLast(body => body.operation === 'evaluatePromotions')
      assert.equal(previewRequest.items[0].sku, 'A')
      assert.equal(previewRequest.items[0].quantity, 1)
      assert.equal(saveCount(), 1)
      await workspace.getByRole('spinbutton', { name: 'Promotion Engine preview quantity 1', exact: true }).fill('2')
      assert.equal(await workspace.getByRole('region', { name: 'Promotion Engine preview result', exact: true }).count(), 0)
      failPromotionEnginePreview = true
      await click('Run Promotion Engine preview')
      await workspace.getByRole('alert').filter({ hasText: 'Fixture preview unavailable.' }).waitFor()
      assert.equal(await workspace.getByRole('region', { name: 'Promotion Engine preview result', exact: true }).count(), 0)
      failPromotionEnginePreview = false
      const websiteId = workspace.getByRole('textbox', { name: 'Promotion Engine website ID', exact: true })
      await websiteId.fill('')
      await websiteId.pressSequentially('renamed')
      assert.equal(await websiteId.inputValue(), 'renamed')
      await websiteId.fill(promotionProfile.websiteId)
      await click('Review live activation')
      await page.getByRole('alertdialog', { name: 'Activate Promotion Engine pricing for this store?', exact: true }).waitFor()
      await click('Cancel')
      assert.equal(saveCount(), 1)
      assert.equal(promotionProfile.enabled, false)
      await click('Review live activation')
      failPromotionProfileSave = true
      await click('Confirm live activation')
      await workspace.getByRole('alert').filter({ hasText: 'Workspace changed.' }).waitFor()
      assert.equal(promotionProfile.enabled, false)
      assert.equal(await workspace.getByRole('button', { name: 'Deactivate promotion profile', exact: true }).count(), 0)
      failPromotionProfileSave = false
      await click('Review live activation')
      await click('Confirm live activation')
      await workspace.getByText('Enabled', { exact: true }).waitFor()
      assert.equal(promotionProfile.enabled, true)
      await workspace.getByRole('textbox', { name: 'Native order entity ID', exact: true }).fill('123')
      await click('Run API lookup')
      await workspace.getByRole('region', { name: 'Promotion Engine API lookup result', exact: true }).waitFor()
      assert.deepEqual(requests.findLast(body => body.operation === 'orderPromotions'), { operation: 'orderPromotions', orderId: '123' })
      assert.equal(await workspace.getByRole('button', { name: /Promotion Engine inspection type$/ }).count(), 0)
      assert.deepEqual(publicRequests, [])
      await click('Deactivate promotion profile')
      await click('Confirm deactivation')
      await workspace.getByText('Disabled', { exact: true }).waitFor()
      assert.equal(promotionProfile.enabled, false)
      await workspace.getByRole('textbox', { name: 'Promotion Engine website time zone', exact: true }).fill('America/New_York')
      failPromotionProfileSave = true
      await click('Save disabled test profile')
      await workspace.getByRole('alert').filter({ hasText: 'Workspace changed.' }).waitFor()
      assert.equal(await workspace.getByRole('textbox', { name: 'Promotion Engine website time zone', exact: true }).inputValue(), 'America/New_York')
      assert.equal(promotionProfile.websites[0].timeZone, 'UTC')
      failPromotionProfileSave = false
      await click('Reload promotion profile')
      await click('Discard and reload')
      await page.waitForFunction(element => element.value === 'UTC',
        await workspace.getByRole('textbox', { name: 'Promotion Engine website time zone', exact: true }).elementHandle())
      await page.setViewportSize({ width: 390, height: 844 })
      await workspace.getByRole('button', { name: 'Run Promotion Engine preview', exact: true }).scrollIntoViewIfNeeded()
      const bounds = await workspace.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.width <= 390)
      await click('Close Promotion Engine testing')
      await workspace.waitFor({ state: 'hidden' })
      await page.setViewportSize({ width: 1280, height: 900 })
      assert.deepEqual(state.rules, beforeRules)
      assert.deepEqual(state.offers, beforeOffers)
      await click('Promotions')
    })

    await t.test('merchant inspector and saved-workspace preview explain real promotion behavior', async () => {
      await rowAction('Fixture mixed offer', 'View details')
      const dialog = page.getByRole('dialog', { name: 'Promotion details', exact: true })
      await dialog.waitFor()
      await dialog.getByText('Stop all subsequent discount rules when applied', { exact: true }).waitFor()
      await click('Close details')
      await click('Preview')
      await page.getByRole('searchbox', { name: 'Product 1', exact: true }).fill('A')
      await page.getByRole('button', { name: /^Product A/ }).click()
      await page.getByRole('spinbutton', { name: 'Quantity 1', exact: true }).fill('2')
      await page.getByText('Customer eligibility', { exact: true }).click()
      await page.getByRole('textbox', { name: 'Customer group ID', exact: true }).fill('1')
      await page.getByRole('textbox', { name: 'Customer ID (optional)', exact: true }).fill('7')
      const before = saves().length
      await click('Run preview')
      await page.getByRole('region', { name: 'Preview result' }).waitFor()
      assert.equal(saves().length, before)
      assert.deepEqual(requests.findLast(body => body.operation === 'previewProducts'), { operation: 'previewProducts', skus: ['A'], customerGroup: '1' })
      assert.equal(await page.getByRole('region', { name: 'Preview result' }).getByText('Total before tax and shipping', { exact: true }).count(), 1)
      await page.getByRole('region', { name: 'How shoppers see this' }).waitFor()
      await page.getByLabel('Product card preview').getByRole('heading', { name: 'Product card', exact: true }).waitFor()
      await page.getByLabel('Mini-cart preview').getByRole('heading', { name: 'Mini-cart', exact: true }).waitFor()
      await page.getByLabel('Full cart preview').getByRole('heading', { name: 'Full cart', exact: true }).waitFor()
      const explanations = page.getByRole('grid', { name: 'Promotion eligibility at this date and time' })
      await explanations.getByRole('columnheader', { name: 'Result for this cart' }).waitFor()
      assert.ok(await explanations.getByRole('row').count() > 1, 'each saved promotion explains its preview result')
      await click('Promotions')
    })

    await t.test('untouched Cancel, X and Escape close immediately and restore focus', async () => {
      for (const dismiss of ['Cancel', 'X', 'Escape']) {
        await openPromotion('Fixture mixed offer')
        if (dismiss === 'Cancel') await click('Cancel')
        else if (dismiss === 'X') await page.getByRole('dialog').getByRole('button', { name: 'Dismiss', exact: true }).click()
        else await page.getByRole('textbox', { name: 'Promotion name' }).press('Escape')
        await closed()
        assert.equal(await page.getByRole('alertdialog').count(), 0)
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Fixture mixed offer')
        assert.equal(await page.getByRole('link', { name: 'Fixture mixed offer', exact: true }).evaluate(el => el === document.activeElement), true)
      }
    })
    await t.test('dirty cancellation retains edits or discards only the form', async () => {
      await openPromotion('Fixture mixed offer')
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Unsaved name')
      await click('Cancel')
      await page.getByRole('alertdialog').waitFor()
      await click('Keep editing')
      assert.equal(await page.getByRole('textbox', { name: 'Promotion name' }).inputValue(), 'Unsaved name')
      await page.getByRole('textbox', { name: 'Promotion name' }).press('Escape')
      await click('Discard changes')
      await closed()
      assert.equal(saves().length, 0)
    })
    await t.test('search-only product selection supports one-character SKUs and never browses an empty query', async () => {
      const searchesBefore = requests.filter(request => request.operation === 'commerceSearch').length
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      await next()
      await page.getByRole('alert').waitFor()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Fixture new draft')
      await next()
      assert.equal(await page.getByRole('dialog').getByRole('searchbox').count(), 0)
      assert.equal(await page.locator('.pm-flow-panel fieldset').first().evaluate(el => el === document.activeElement), true)
      await click('All products Products')
      await page.getByRole('option', { name: 'Specific products', exact: true }).click()
      await delay(350)
      assert.equal(requests.filter(request => request.operation === 'commerceSearch').length, searchesBefore)
      await page.getByRole('searchbox', { name: 'Eligible products (required)' }).fill('A')
      await page.getByRole('button', { name: /^Product A/ }).click()
      await page.getByRole('searchbox', { name: 'Eligible products (required)' }).fill('   ')
      await delay(350)
      assert.equal(await page.getByRole('dialog').getByRole('button', { name: /^Product A/ }).count(), 0)
      await next()
      await next()
      assert.equal(await page.getByRole('button', { name: 'Save draft', exact: true }).isVisible(), true)
      assert.equal(saves().length, 0, 'Continue must not submit the newly rendered Save button')
      await click('Save draft')
      await closed()
      const saved = saves().at(-1).rules.find(candidate => candidate.description === 'Fixture new draft')
      assert.deepEqual(saved.skus, ['A'])
      assert.deepEqual(saved.category_ids, [])
      assert.deepEqual(saved.customer_ids, [])
      assert.deepEqual(saved.customer_groups, [])
      assert.equal(saved.status, 'DRAFT')
      assert.ok(requests.some(request => request.operation === 'commerceSearch' && request.query === 'A'))
      assert.ok(!requests.some(request => request.operation === 'commerceSearch' && !request.query.trim() && !request.ids?.length))
    })
    await t.test('switching targeting modes renders only the chosen category and audience selectors', async () => {
      await openPromotion('Fixture mixed offer')
      await next()
      await click('Keep existing product combination Products')
      await page.getByRole('option', { name: 'Specific categories', exact: true }).click()
      assert.equal(await page.getByRole('dialog').getByRole('searchbox', { name: 'Eligible products (required)' }).count(), 0)
      assert.equal(await page.getByRole('searchbox', { name: 'Eligible categories (required)' }).isVisible(), true)
      await click('Keep existing audience combination Audience')
      await page.getByRole('option', { name: 'Customer groups', exact: true }).click()
      assert.equal(await page.getByRole('searchbox', { name: 'Customer groups (required)' }).isVisible(), true)
      assert.equal(await page.getByRole('dialog').getByRole('searchbox', { name: 'Individual customers (required)' }).count(), 0)
      await click('Cancel')
      await click('Discard changes')
      await closed()
    })
    await t.test('review precedes save; failure recovery preserves mixed targeting and advanced behavior', async () => {
      await openPromotion('Fixture mixed offer')
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Fixture updated offer')
      await next()
      assert.equal(await page.getByRole('dialog').getByRole('searchbox').count(), 0)
      await next()
      const before = saves().length
      await next()
      assert.equal(saves().length, before)
      const requireApprovers = page.getByRole('checkbox', { name: 'Require approver(s)', exact: true })
      await reviewStep()
      assert.equal(await requireApprovers.count(), 0)
      await click('Back')
      await page.getByRole('dialog').getByRole('button', { name: /Promotion state/ }).click()
      await page.getByRole('option', { name: 'Draft - not active', exact: true }).click()
      await next()
      const requestsBeforeApprovers = requests.length
      assert.equal(await page.getByRole('textbox', { name: 'Approvers', exact: true }).count(), 0)
      await requireApprovers.focus()
      await page.keyboard.press('Space')
      const approvers = page.getByRole('textbox', { name: 'Approvers', exact: true })
      await approvers.fill('valid@example.com, not-an-email')
      await click('Add approver')
      await page.getByRole('alert').filter({ hasText: 'valid approver email addresses' }).waitFor()
      assert.equal(await page.getByRole('grid', { name: 'Selected approvers', exact: true }).count(), 0)
      await approvers.fill('approver2@example.com')
      await approvers.press('Enter')
      assert.equal(saves().length, before, 'Enter adds an approver without submitting the promotion')
      const selectedApprovers = page.getByRole('grid', { name: 'Selected approvers', exact: true })
      await selectedApprovers.getByText('approver2@example.com', { exact: true }).waitFor()
      for (const email of ['approver1@example.com', 'APPROVER2@example.com', 'approver3@example.com']) {
        await approvers.fill(email)
        await click('Add approver')
      }
      assert.equal(await selectedApprovers.getByRole('row').count(), 3)
      await selectedApprovers.getByRole('row').filter({ hasText: 'approver2@example.com' }).getByRole('button').click()
      assert.equal(await selectedApprovers.getByRole('row').count(), 2)
      await requireApprovers.focus()
      await page.keyboard.press('Space')
      assert.equal(await approvers.count(), 0)
      await requireApprovers.focus()
      await page.keyboard.press('Space')
      await selectedApprovers.getByText('approver1@example.com', { exact: true }).waitFor()
      await click('Back')
      await next()
      await selectedApprovers.getByText('approver1@example.com', { exact: true }).waitFor()
      assert.equal(requests.length, requestsBeforeApprovers, 'manual approver entry makes no management requests')
      for (const option of ['Ended', 'Archived', 'Enabled']) {
        await click('Back')
        await page.getByRole('dialog').getByRole('button', { name: /Promotion state/ }).click()
        await page.getByRole('option', { name: option, exact: true }).click()
        await next()
        await reviewStep()
        assert.equal(await requireApprovers.count(), 0)
        assert.equal(await approvers.count(), 0)
      }
      failSave = true
      await click('Save promotion')
      await assertModalError('Fixture save failure')
      assert.equal(await page.getByRole('dialog').getByText('Fixture updated offer', { exact: true }).isVisible(), true)
      failSave = false
      await click('Save promotion')
      await closed()
      assert.equal(saves().at(-1).approvalRequests, undefined, 'hidden unsaved approval selections are not submitted for enabled promotions')
      assert.deepEqual(saves().at(-1).rules.find(candidate => candidate.id === rule.id), { ...rule, description: 'Fixture updated offer' })
    })
    await t.test('only pending requested approvers see Approve, and any one approval permits activation', async () => {
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Approval workflow fixture')
      await next(); await next(); await next()
      const requireApprovers = page.getByRole('checkbox', { name: 'Require approver(s)', exact: true })
      await requireApprovers.focus()
      await page.keyboard.press('Space')
      await click('Save draft')
      await assertModalError('Add at least one approver')
      const approvers = page.getByRole('textbox', { name: 'Approvers', exact: true })
      await approvers.fill('approver1@example.com; approver2@example.com')
      await click('Add approver')
      await page.getByRole('group', { name: 'Review your promotion', exact: true })
        .getByRole('alert').filter({ hasText: 'Add one address at a time.' }).waitFor()
      await approvers.fill('approver1@example.com')
      await approvers.press('Enter')
      await page.getByRole('dialog').getByText('approver1@example.com', { exact: true }).waitFor()
      assert.equal(await approvers.inputValue(), '')
      await approvers.fill('approver2@example.com')
      await click('Add approver')
      await page.getByRole('dialog').getByText('approver2@example.com', { exact: true }).waitFor()
      assert.equal(await approvers.inputValue(), '')
      await click('Save draft')
      await closed()
      const saved = saves().at(-1).rules.find(rule => rule.description === 'Approval workflow fixture')
      assert.deepEqual(saves().at(-1).approvalRequests[saved.id], ['approver1@example.com', 'approver2@example.com'])
      const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: saved.description, exact: true }) })
      await row.getByText('Awaiting approval', { exact: true }).waitFor()
      const promotionsGrid = page.getByRole('grid', { name: 'Cart promotions', exact: true })
      await promotionsGrid.evaluate(element => { element.scrollLeft = element.scrollWidth })
      await promotionsGrid.getByRole('columnheader', { name: 'Actions', exact: true }).waitFor()
      assert.deepEqual((await promotionsGrid.getByRole('columnheader').allTextContents()).slice(-3).map(text => text.trim()),
        ['Publication', 'Approved by', 'Actions'])
      await page.getByRole('columnheader', { name: 'Approved by', exact: true }).waitFor()
      await row.getByRole('gridcell', { name: '-', exact: true }).waitFor()
      await page.getByText('Promotion saved, waiting for approval.', { exact: true }).waitFor()
      const assertNoApprove = async name => {
        await openRowMenu(name)
        await activeMenu.getByRole('menuitem').first().focus()
        assert.equal(await activeMenu.getByRole('menuitem', { name: 'Approve', exact: true }).count(), 0)
        await page.keyboard.press('Escape')
        await menuClosed()
      }
      await assertNoApprove(saved.description)
      await assertNoApprove('Fixture updated offer')
      await openPromotion(saved.description)
      await next(); await next(); await next()
      assert.equal(await requireApprovers.isChecked(), true)
      assert.equal(await requireApprovers.isDisabled(), true)
      assert.equal(await page.getByRole('grid', { name: 'Selected approvers' }).getByRole('row').count(), 2)
      await click('Back')
      await page.getByRole('dialog').getByRole('button', { name: /Promotion state/ }).click()
      await page.getByRole('option', { name: 'Enabled', exact: true }).click()
      await next()
      await reviewStep()
      assert.equal(await requireApprovers.count(), 0)
      assert.equal(await page.getByRole('textbox', { name: 'Approvers', exact: true }).count(), 0)
      await click('Save promotion')
      await assertModalError('Approval is pending. Save as Draft or Scheduled.')
      assert.deepEqual(saves().at(-1).approvalRequests[saved.id], ['approver1@example.com', 'approver2@example.com'])
      assert.equal(state.rules.find(rule => rule.id === saved.id).status, 'DRAFT')
      await click('Cancel')
      await click('Discard changes')
      await closed()
      currentUserEmail = 'approver2@example.com'
      await click('Refresh status')
      failApprove = true
      await rowAction(saved.description, 'Approve')
      await page.getByRole('alert').filter({ hasText: 'Fixture approval failed.' }).waitFor()
      failApprove = false
      await rowAction(saved.description, 'Approve')
      await row.getByText('Approved', { exact: true }).waitFor()
      await row.getByText('Second Reviewer', { exact: true }).waitFor()
      const approvedLabel = await page.evaluate(iso => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
        state.approvals[saved.id].approvedAt)
      await row.getByRole('button', { name: `Approval time for ${saved.description}`, exact: true }).hover()
      await page.getByRole('tooltip').filter({ hasText: `Approved ${approvedLabel}` }).waitFor()
      await page.mouse.move(0, 0)
      await page.getByRole('tooltip').waitFor({ state: 'hidden' })
      assert.equal(state.rules.find(rule => rule.id === saved.id).status, 'DRAFT', 'approval permits activation but does not enable automatically')
      assert.equal(state.approvals[saved.id].approved, true)
      assert.ok(Number.isFinite(Date.parse(state.approvals[saved.id].approvedAt)))
      currentUserEmail = 'approver1@example.com'
      await click('Refresh status')
      await row.getByText('Second Reviewer', { exact: true }).waitFor()
      await assertNoApprove(saved.description)
      await openPromotion(saved.description)
      await next(); await next()
      await page.getByRole('dialog').getByRole('button', { name: /Promotion state/ }).click()
      await page.getByRole('option', { name: 'Enabled', exact: true }).click()
      await next()
      await click('Save promotion')
      await closed()
      assert.equal(state.rules.find(rule => rule.id === saved.id).status, 'ACTIVE')
      currentUserEmail = 'author@example.com'
      await click('Refresh status')
    })
    for (const originalStatus of ['SCHEDULED', 'ACTIVE']) {
      await t.test(`scheduled approvals preserve dates and publish only after approval (${originalStatus})`, async () => {
        const entry = {
          ...rule, id: `scheduled-approval-${originalStatus}`, description: `Scheduled approval ${originalStatus}`,
          status: originalStatus, valid_from: new Date(Date.now() + 86400000).toISOString()
        }
        state = { ...state, rules: [...state.rules, entry], deployedRules: [...state.deployedRules, entry] }
        await click('Refresh status')
        await openPromotion(entry.description)
        await next(); await next(); await next()
        const requireApprovers = page.getByRole('checkbox', { name: 'Require approver(s)', exact: true })
        await requireApprovers.focus()
        await page.keyboard.press('Space')
        await page.getByRole('textbox', { name: 'Approvers', exact: true }).fill('approver2@example.com')
        await page.getByRole('textbox', { name: 'Approvers', exact: true }).press('Enter')
        await click('Save promotion'); await closed()
        const expected = { ...entry, status: 'SCHEDULED' }
        assert.deepEqual(state.rules.find(rule => rule.id === entry.id), expected)
        assert.equal(state.deployedRules.some(rule => rule.id === entry.id), false)
        const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: entry.description, exact: true }) })
        await row.getByText('Awaiting approval', { exact: true }).first().waitFor()
        assert.equal(await row.getByText('Awaiting approval', { exact: true }).count(), 2,
          'a pending schedule leads with approval in both Status and Publication, not a live-looking state')
        assert.equal(await row.getByText('Scheduled', { exact: true }).count(), 1, 'the date state moves to the status detail line')
        assert.equal(await row.getByText('Save to publish', { exact: true }).count(), 0)
        await openRowMenu(entry.description)
        await activeMenu.getByRole('menuitem').first().focus()
        assert.equal(await activeMenu.getByRole('menuitem', { name: 'Approve', exact: true }).count(), 0)
        await page.keyboard.press('Escape'); await menuClosed()
        currentUserEmail = 'approver2@example.com'
        await click('Refresh status')
        await rowAction(entry.description, 'Approve')
        await row.getByText('Approved', { exact: true }).waitFor()
        await page.getByText('Promotion approved. Its original schedule now applies; it will run only within its scheduled dates.', { exact: true }).waitFor()
        assert.deepEqual(state.rules.find(rule => rule.id === entry.id), expected)
        assert.deepEqual(state.deployedRules.find(rule => rule.id === entry.id), expected)
        currentUserEmail = 'author@example.com'
        state = {
          ...state, rules: state.rules.filter(rule => rule.id !== entry.id),
          deployedRules: state.deployedRules.filter(rule => rule.id !== entry.id)
        }
        delete state.approvals[entry.id]
        await click('Refresh status')
      })
    }
    await t.test('BOGO uses only product eligibility and preserves priority on edit', async () => {
      await openPromotion('Fixture BOGO')
      await click('Cancel')
      await closed()
      await openPromotion('Fixture BOGO')
      await page.getByRole('spinbutton', { name: 'Units to buy' }).fill('2')
      await next()
      assert.equal(await page.getByRole('dialog').getByRole('searchbox').count(), 1)
      await next()
      await next()
      const before = saves().length
      assert.equal(await page.getByRole('button', { name: 'Save offer', exact: true }).isVisible(), true)
      assert.equal(saves().length, before)
      await click('Save offer')
      await closed()
      assert.deepEqual(saves().at(-1).offers.find(candidate => candidate.id === bogo.id), { ...bogo, buy: 2 })
    })
    await t.test('buy X get Y rewards different products at a chosen discount', async () => {
      await click('Create cart promotion')
      for (const blocked of ['Freight-density credit', 'Customer frequency cap', 'Single-use coupon']) {
        assert.equal(await page.getByRole('button', { name: new RegExp(`^${blocked}`) }).count(), 0, `${blocked} is not offered until it is built`)
      }
      await page.getByRole('button', { name: /^Buy X, get Y/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Create buy x, get y', exact: true })
      await dialog.getByRole('textbox', { name: 'Offer name' }).fill('Shirts earn a tie')
      await dialog.getByRole('spinbutton', { name: 'Units to buy' }).fill('2')
      await dialog.getByRole('spinbutton', { name: 'Units to get' }).fill('1')
      await dialog.getByRole('button', { name: /What customers get/ }).click()
      await page.getByRole('option', { name: 'Different products', exact: true }).click()
      await dialog.getByRole('button', { name: /Reward/ }).click()
      await page.getByRole('option', { name: 'Percentage off', exact: true }).click()
      await dialog.getByRole('spinbutton', { name: 'Reward discount (%)' }).fill('50')
      await dialog.getByRole('checkbox', { name: 'Limit reward units per order' }).focus()
      await page.keyboard.press('Space')
      await dialog.getByRole('spinbutton', { name: 'Most reward units per order' }).fill('2')
      await next()
      await dialog.getByRole('searchbox', { name: 'Products customers buy (required)' }).fill('SHIRT')
      await dialog.getByRole('button', { name: /^Product SHIRT/ }).click()
      await next()
      await dialog.getByRole('alert').getByText('Select at least one product customers get.').waitFor()
      await dialog.getByRole('searchbox', { name: 'Products customers get (required)' }).fill('TIE')
      await dialog.getByRole('button', { name: /^Product TIE/ }).click()
      await next()
      await next()
      await dialog.getByText('TIE: 50% off', { exact: true }).waitFor()
      await dialog.getByText('2 reward units per order', { exact: true }).waitFor()
      await click('Save draft')
      await closed()
      const saved = saves().at(-1).offers.find(candidate => candidate.description === 'Shirts earn a tie')
      assert.deepEqual([saved.type, saved.skus, saved.reward_skus, saved.reward_percent, saved.maximum_rewards, saved.buy, saved.free],
        ['BOGO', ['SHIRT'], ['TIE'], 50, 2, 2, 1])
      await page.getByRole('row').filter({ hasText: 'Shirts earn a tie' }).getByText('Buy 2, get 1 of TIE 50% off (limit 2)').waitFor()
    })
    await t.test('every-amount-spent promotions take a step and an optional per-order cap', async () => {
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^For every amount spent/ }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('Ten off every hundred')
      await dialog.getByRole('spinbutton', { name: /^Save/ }).fill('10')
      await dialog.getByRole('spinbutton', { name: /^For every/ }).fill('100')
      await dialog.getByRole('checkbox', { name: 'Limit the discount per order' }).focus()
      await page.keyboard.press('Space')
      await dialog.getByRole('spinbutton', { name: /^Maximum discount per order/ }).fill('30')
      await next(); await next(); await next()
      await dialog.getByText(/10 off every .*100 spent$/).waitFor()
      await dialog.getByText(/30 per order$/).waitFor()
      await click('Save draft')
      await closed()
      const saved = saves().at(-1).rules.find(candidate => candidate.description === 'Ten off every hundred')
      assert.deepEqual([saved.kind, saved.value, saved.step_amount, saved.maximum_discount], ['STEP', 10, 100, 30])
      await page.getByRole('row').filter({ hasText: 'Ten off every hundred' }).getByText(/10\.00 off every .*100\.00, up to .*30\.00$/).waitFor()
    })
    await t.test('promotions can target websites and store views, and the list filters by scope', async () => {
      const view = (id, name, storeId, storeName, websiteId, websiteName, currency = 'USD') => ({
        id, code: `view${id}`, name, storeId, storeCode: `store${storeId}`, storeName, websiteId, websiteCode: `site${websiteId}`, websiteName, currency
      })
      state = { ...state, stores: [view(1, 'English', 1, 'Main Store', 1, 'Main Website'), view(2, 'French', 1, 'Main Store', 1, 'Main Website'),
        view(3, 'Outlet', 2, 'Outlet Store', 2, 'Outlet Website'), view(4, 'Europe', 3, 'EU Store', 3, 'EU Website', 'EUR')] }
      await click('Refresh status')
      await page.getByRole('row').filter({ hasText: 'Fixture BOGO' }).getByText('Main Website', { exact: true }).waitFor()
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('French and outlet')
      await next()
      assert.equal(await dialog.getByRole('checkbox', { name: 'EU Website (EUR)', exact: true }).isDisabled(), true)
      for (const name of ['English', 'Outlet Website']) {
        await dialog.getByRole('checkbox', { name, exact: true }).focus()
        await page.keyboard.press('Space')
      }
      await next(); await next()
      await dialog.getByText('2 store views', { exact: true }).waitFor()
      await click('Save draft')
      await closed()
      const saved = saves().at(-1).rules.find(candidate => candidate.description === 'French and outlet')
      assert.deepEqual([saved.website_ids, saved.store_view_ids], [['1', '2'], ['2', '3']])
      await click('All websites Scope')
      await page.getByRole('option', { name: 'Outlet Website', exact: true }).click()
      await page.getByRole('row').filter({ hasText: 'French and outlet' }).waitFor()
      assert.equal(await page.getByRole('row').filter({ hasText: 'Fixture BOGO' }).count(), 0)
      await click('Outlet Website Scope')
      await page.getByRole('option', { name: 'All websites', exact: true }).click()
      state = { ...state, stores: [] }
      await click('Refresh status')
    })
    for (const originalStatus of ['SCHEDULED', 'ACTIVE']) {
      for (const kind of ['rules', 'offers']) {
        await t.test(`enabling future ${originalStatus} ${kind} starts now and preserves the end date`, async () => {
          const entry = {
            ...(kind === 'rules' ? rule : bogo), id: `scheduled-${kind}-${originalStatus}`,
            description: `Future ${kind} ${originalStatus}`, status: originalStatus,
            valid_from: new Date(Date.now() + 86400000).toISOString()
          }
          state = { ...state, [kind]: [...state[kind], entry] }
          await click('Refresh status')
          const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: entry.description, exact: true }) })
          await row.getByText('Scheduled', { exact: true }).waitFor()
          await openPromotion(entry.description); await next(); await next()
          const stateLabel = 'Promotion state'
          await page.getByRole('button', { name: `Scheduled ${stateLabel}`, exact: true }).waitFor()
          const starts = page.getByLabel('Starts', { exact: true })
          const ends = page.getByLabel('Ends (exclusive)', { exact: true })
          const previousStart = await starts.inputValue()
          const previousEnd = await ends.inputValue()
          const enabledAt = Date.now() + 120000
          await page.clock.setFixedTime(new Date(enabledAt))
          await click(`Scheduled ${stateLabel}`)
          await page.getByRole('option', { name: 'Enabled', exact: true }).click()
          assert.notEqual(await starts.inputValue(), previousStart)
          assert.equal(await ends.inputValue(), previousEnd)
          await next()
          await click(kind === 'rules' ? 'Save promotion' : 'Save offer'); await closed()
          const saved = saves().at(-1)[kind].find(candidate => candidate.id === entry.id)
          assert.deepEqual(saved, { ...entry, status: 'ACTIVE', valid_from: saved.valid_from })
          assert.ok(Date.parse(saved.valid_from) >= enabledAt - 60000 && Date.parse(saved.valid_from) <= enabledAt)
          await row.getByText('Within window', { exact: true }).waitFor()
          await openPromotion(entry.description); await next(); await next()
          await page.getByRole('button', { name: `Enabled ${stateLabel}`, exact: true }).waitFor()
          await click('Cancel'); await closed()
          await page.clock.setFixedTime(new Date(Date.now()))
          state = {
            ...state, [kind]: state[kind].filter(candidate => candidate.id !== entry.id),
            deployedRules: state.deployedRules.filter(candidate => candidate.id !== entry.id),
            deployedOffers: state.deployedOffers.filter(candidate => candidate.id !== entry.id)
          }
          await click('Refresh status')
          await row.waitFor({ state: 'hidden' })
        })
      }
    }
    await t.test('saving locks Cancel, the close button and Escape until completion', async () => {
      await openPromotion('Fixture BOGO')
      await page.getByRole('textbox', { name: 'Offer name' }).fill('Fixture updated BOGO')
      await next()
      await next()
      await next()
      let release
      holdSave = new Promise(resolve => { release = resolve })
      try {
        await click('Save offer')
        await page.getByRole('button', { name: 'Saving...', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true)
        assert.equal(await page.getByRole('dialog').getByRole('button', { name: 'Dismiss', exact: true }).count(), 0)
        await page.keyboard.press('Escape')
        assert.equal(await page.getByRole('dialog').isVisible(), true)
      } finally { release(); holdSave = undefined }
      await closed()
      await page.getByRole('link', { name: 'Fixture updated BOGO', exact: true }).waitFor()
    })
    await t.test('settings hold diagnostics and campaign policy, and keep no product data', async () => {
      assert.equal(await page.getByText('Registered webhooks', { exact: false }).count(), 0)
      await click('Settings')
      await page.getByRole('heading', { name: 'Campaign behavior' }).waitFor()
      assert.equal(await page.getByText('Registered webhooks', { exact: false }).count(), 1)
      assert.equal(await page.getByRole('region', { name: 'Catalog', exact: true }).count(), 0)
      assert.equal(await page.getByRole('region', { name: 'Product safeguards', exact: true }).count(), 0)
      assert.equal(await page.getByText(/margin|COGS|price basis/i).count(), 0)
      await page.getByRole('button', { name: 'Configure Fixture updated offer', exact: true }).click()
      await page.getByRole('spinbutton', { name: 'Priority' }).fill('9')
      await click('Save behavior')
      await closed()
      assert.deepEqual(saves().at(-1).rules.find(candidate => candidate.id === rule.id), { ...rule, description: 'Fixture updated offer', priority: 9 })
      await click('Manage connection')
      await click('Disconnect')
      await page.getByRole('alertdialog', { name: 'Disconnect and clear this tab?', exact: true }).waitFor()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
      assert.equal(await page.getByRole('dialog', { name: 'Connect your workspace', exact: true }).isVisible(), true)
      await page.getByRole('dialog', { name: 'Connect your workspace', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click()
      await closed()
      await click('Promotions')
      await click('Create cart promotion')
      assert.equal(await page.getByRole('dialog').getByRole('button', { name: /Minimum order quantity|Case.pack|Minimum advertised price/ }).count(), 0)
      await page.getByRole('dialog', { name: 'Choose a promotion type', exact: true }).locator('button[slot="close"]').click()
      await closed()
    })
    await t.test('free shipping is created, scheduled and listed like every other cart promotion', async () => {
      await click('Promotions')
      await click('Create cart promotion')
      const chooser = page.getByRole('dialog', { name: 'Choose a promotion type', exact: true })
      assert.equal(await chooser.getByRole('button', { name: /Shipping discount \/ free shipping/ }).count(), 0)
      await chooser.getByRole('button', { name: /^Free shipping over a threshold/ }).click()
      const editor = page.getByRole('dialog', { name: 'Create free shipping over a threshold', exact: true })
      const steps = await editor.getByRole('navigation', { name: 'Promotion creation progress' }).getByRole('button').allTextContents()
      assert.equal(steps.length, 4)
      await editor.getByRole('textbox', { name: 'Offer name' }).fill('Ship free over 75')
      await editor.getByRole('spinbutton', { name: 'Minimum cart subtotal' }).fill('75')
      await next()
      assert.equal(await editor.getByRole('searchbox').count(), 0, 'free shipping covers the whole cart')
      await next()
      await editor.getByRole('button', { name: /Promotion state/ }).click()
      await page.getByRole('option', { name: 'Enabled', exact: true }).click()
      await next()
      await editor.getByText('Whole cart', { exact: true }).waitFor()
      await click('Save offer')
      await closed()
      const saved = saves().at(-1).offers.find(offer => offer.description === 'Ship free over 75')
      assert.deepEqual([saved.type, saved.minimum_subtotal, saved.status, saved.skus], ['FREE_SHIPPING', 75, 'ACTIVE', []])
      await page.getByRole('row').filter({ hasText: 'Ship free over 75' }).getByText('Free shipping over USD 75.00').waitFor()
    })
    await t.test('the flow and settings remain usable on a narrow viewport', async () => {
      await page.setViewportSize({ width: 375, height: 700 })
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      const footerButton = await page.getByRole('button', { name: 'Continue', exact: true }).boundingBox()
      assert.ok(footerButton && footerButton.y >= 0 && footerButton.y + footerButton.height <= 700)
      await click('Cancel')
      await closed()
      await click('Settings')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    })
    await t.test('Archive uses a Spectrum confirmation, supports cancel and failure recovery, and publishes rule and BOGO archives', async () => {
      await page.setViewportSize({ width: 1280, height: 900 })
      await click('Promotions')
      for (const description of ['Fixture updated offer', 'Fixture updated BOGO']) {
        const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: description, exact: true }) })
        const before = saves().length
        await rowAction(description, 'Archive')
        await page.getByRole('dialog', { name: 'Archive promotion?' }).waitFor()
        await click('Cancel')
        await closed()
        assert.equal(saves().length, before)
        await rowAction(description, 'Archive')
        failSave = true
        await click('Archive promotion')
        await page.getByRole('dialog').getByRole('alert').waitFor()
        assert.match(await page.getByRole('dialog').getByRole('alert').innerText(), /Fixture save failure/)
        failSave = false
        await click('Archive promotion')
        await closed()
        const archived = [...saves().at(-1).rules, ...saves().at(-1).offers].find(candidate => candidate.description === description)
        assert.equal(archived.status, 'ARCHIVED')
        await openRowMenu(description)
        await activeMenu.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor()
        assert.equal(await activeMenu.getByRole('menuitem', { name: 'Archive', exact: true }).count(), 0)
        await page.keyboard.press('Escape')
        assert.equal(await row.count(), 1)
      }
    })
    await t.test('Coupon management combines code operations and links to the unified creation flow', async () => {
      await click('Coupon management')
      await page.getByRole('heading', { name: 'Coupon management', exact: true }).waitFor()
      assert.equal(await page.getByText(/This is not a second setup step/).isVisible(), true)
      assert.equal(await page.getByRole('button', { name: 'Create coupons', exact: true }).count(), 0)
      const loadedModules = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name))
      assert.equal(loadedModules.some(url => /\/CouponImports(?:\.[^/]+)?\.(?:tsx|js)(?:\?|$)/.test(url)), false)
      await click('Import codes')
      await page.getByRole('dialog', { name: 'Import coupon codes', exact: true }).waitFor()
      await page.getByRole('heading', { name: 'Import history', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Close import', exact: true }).waitFor({ state: 'visible' })
      await page.getByRole('button', { name: 'Close import', exact: true }).click()
      await closed()
      await click('Create promotion with coupons')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      assert.equal(await page.getByRole('button', { name: 'Requires coupon Activation', exact: true }).isVisible(), true)
      await click('Cancel'); await closed()
    })
    await t.test('coupon activation saves draft percentage and BOGO promotions without permitting enabled states', async () => {
      await click('Promotions')
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Coupon percentage draft')
      await click('Automatic Activation')
      await page.getByRole('option', { name: 'Requires coupon', exact: true }).click()
      assert.equal(await page.getByRole('dialog').getByText('Coupon checkout is turned off. Generated codes cannot authorize discounts.', { exact: true }).isVisible(), true)
      await next(); await next()
      await page.getByRole('button', { name: 'Controlled by coupon codes Promotion state', exact: true }).click()
      assert.equal(await page.getByRole('option', { name: 'Enabled', exact: true }).count(), 0)
      await page.getByRole('option', { name: 'Controlled by coupon codes', exact: true }).click()
      await page.getByRole('textbox', { name: 'Coupon code', exact: true }).fill('PERCENT10')
      await next()
      assert.equal(await page.getByRole('button', { name: 'Create & activate', exact: true }).isDisabled(), true)
      assert.ok(await page.getByRole('dialog').getByText('Requires coupon', { exact: true }).isVisible())
      await click('Save draft'); await closed()
      assert.equal(saves().at(-1).rules.find(item => item.description === 'Coupon percentage draft').requires_redemption, true)
      await click('Promotions')
      await openPromotion('Coupon percentage draft')
      assert.equal(await page.getByRole('button', { name: 'Requires coupon Activation', exact: true }).isVisible(), true)
      await click('Cancel'); await closed()
      state.couponCheckout = { state: 'SANDBOX', message: 'Fixture private sandbox checkout only.', testPoolIds: [] }
      await click('Refresh status')
      await page.getByText('Coupon - private sandbox only', { exact: true }).first().waitFor()
      await openPromotion('Fixture updated BOGO')
      await click('Automatic Activation')
      await page.getByRole('option', { name: 'Requires coupon', exact: true }).click()
      assert.equal(await page.getByRole('dialog').getByText('Only designated sandbox carts and coupon groups can redeem codes.', { exact: true }).isVisible(), true)
      await next(); await next()
      await page.getByRole('textbox', { name: 'Coupon code', exact: true }).fill('BOGO10')
      await next()
      await click('Save draft'); await closed()
      const saved = saves().at(-1).offers.find(item => item.id === bogo.id)
      assert.equal(saved.requires_redemption, true)
      assert.equal(saved.status, 'DRAFT')
    })
    await t.test('one-step coupon creation retries unchanged without duplicate setup, downloads and suspends codes', async () => {
      await page.setViewportSize({ width: 375, height: 900 })
      await click('Coupon management')
      await click('Create promotion with coupons')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Unique coupon codes')
      await next(); await next()
      await click('One shared code Code type')
      await page.getByRole('option', { name: 'Unique single-use codes', exact: true }).click()
      await page.getByRole('spinbutton', { name: 'How many codes?', exact: true }).fill('3')
      await page.getByRole('textbox', { name: 'Prefix (optional)', exact: true }).fill('BAD-PREFIX')
      const beforeInvalid = requests.filter(item => item.operation === 'couponCreatePool').length
      await next()
      await page.getByRole('alert').filter({ hasText: 'alphanumeric prefix' }).waitFor()
      assert.equal(requests.filter(item => item.operation === 'couponCreatePool').length, beforeInvalid)
      assert.equal(await page.getByRole('textbox', { name: 'Prefix (optional)', exact: true }).isEnabled(), true)
      await page.getByRole('textbox', { name: 'Prefix (optional)', exact: true }).fill('VIP')
      await next()
      const savedBefore = saves().length
      const createdBefore = requests.filter(item => item.operation === 'couponCreatePool').length
      failCouponIssue = true
      await click('Save draft')
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Fixture coupon failure' }).waitFor()
      const failedId = requests.filter(item => item.operation === 'couponIssue').at(-1).requestId
      assert.equal(await page.getByRole('button', { name: 'Back', exact: true }).isDisabled(), true)
      failCouponIssue = false
      await click('Retry coupon setup')
      await closed()
      await page.getByRole('button', { name: 'Download codes', exact: true }).waitFor()
      assert.equal(requests.filter(item => item.operation === 'couponIssue').at(-1).requestId, failedId)
      assert.equal(requests.filter(item => item.operation === 'couponCreatePool').length, createdBefore + 1)
      assert.equal(saves().length, savedBefore + 1)
      const downloading = page.waitForEvent('download')
      await click('Download codes')
      const download = await downloading
      const codes = (await readFile(await download.path(), 'utf8')).trim().split('\n')
      assert.equal(codes.length, 3)
      assert.ok(codes.every(code => code.startsWith('VIP-')))
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), codes.join('\n'))
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).getAttribute('readonly'), '')
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await click('Copy codes')
      await page.getByText('Codes copied.', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), codes.join('\n'))
      assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])).then(value => value.includes(codes[0])), false)
      await page.getByRole('textbox', { name: 'Code to inspect', exact: true }).fill(codes[0])
      await click('Check code')
      await page.getByText(/Inactive draft. Redeemed: 0. Reserved: 0. Remaining: 1./).waitFor()
      await click('Generate more codes')
      await page.getByRole('spinbutton', { name: 'Additional codes', exact: true }).fill('2')
      await page.getByRole('textbox', { name: 'Additional prefix (optional)', exact: true }).fill('MORE')
      await click('Generate additional codes')
      await page.getByRole('textbox', { name: 'Additional prefix (optional)', exact: true }).waitFor({ state: 'hidden' })
      assert.equal((await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue()).split('\n').length, 2)
      assert.equal(requests.filter(item => item.operation === 'couponCreatePool').length, createdBefore + 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      await click('Hide codes')
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).count(), 0)
      await click('Suspend coupons')
      await page.getByText('Coupons suspended. New applications and order validation are blocked.', { exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Generate more codes', exact: true }).count(), 0)
      const issuedBeforeView = requests.filter(item => item.operation === 'couponIssue').length
      await click('Promotions'); await click('Coupon management')
      await page.getByRole('link', { name: 'View codes: Unique coupon codes', exact: true }).click()
      const poolId = couponPools.find(item => item.name === 'Unique coupon codes').id
      const orderedIds = [...couponBatches.keys()].filter(id => batchPools.get(id) === poolId).sort()
      const originalIndex = orderedIds.findIndex(id => couponBatches.get(id).codes[0] === codes[0])
      await page.getByRole('button', { name: new RegExp(`^View saved codes ${originalIndex + 1} `) }).click()
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), codes.join('\n'))
      assert.equal(requests.filter(item => item.operation === 'couponIssue').length, issuedBeforeView)
      await page.getByRole('textbox', { name: 'Code to inspect', exact: true }).fill(codes[0])
      await click('Check code')
      await page.getByText(/Suspended. Redeemed: 0. Reserved: 0. Remaining: 1./).waitFor()
      await page.setViewportSize({ width: 1280, height: 900 })
    })
    await t.test('shared coupon pools issue one fixed code and do not offer repeated new-batch generation', async () => {
      await click('Create promotion with coupons')
      await page.getByRole('button', { name: /^Fixed-amount discount/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Shared coupon codes')
      await next(); await next()
      assert.equal(await page.getByRole('spinbutton', { name: 'How many codes?', exact: true }).count(), 0)
      await page.getByRole('textbox', { name: 'Coupon code', exact: true }).fill('SUMMER20')
      await page.getByRole('spinbutton', { name: 'Total uses allowed', exact: true }).fill('25')
      await next(); await click('Save draft'); await closed()
      await page.getByRole('button', { name: 'Download codes', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Start another batch', exact: true }).count(), 0)
      assert.equal(requests.filter(item => item.operation === 'couponIssue').at(-1).count, 1)
      assert.equal(requests.filter(item => item.operation === 'couponIssue').at(-1).sharedCode, 'SUMMER20')
      assert.equal(couponPools.at(-1).maximumUses, 25)
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), 'SUMMER20')
      assert.equal(await page.getByRole('button', { name: 'Generate more codes', exact: true }).count(), 0)
      await click('Promotions')
      await click('Coupon management')
      await page.getByRole('heading', { name: 'Coupon management', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Download codes', exact: true }).count(), 0)
      assert.equal(await page.getByRole('textbox', { name: 'Code to inspect', exact: true }).inputValue(), '')
      await page.getByRole('link', { name: 'View codes: Shared coupon codes', exact: true }).click()
      await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), 'SUMMER20')
    })
    await t.test('an identical preexisting promotion does not acknowledge a failed save without a version advance', async () => {
      await click('Promotions'); await openPromotion('Shared coupon codes')
      await next(); await next()
      await page.getByRole('checkbox', { name: 'Generate new codes with this save', exact: true }).focus()
      await page.keyboard.press('Space')
      await page.getByRole('textbox', { name: 'Coupon code', exact: true }).fill('RETRY20')
      await next()
      const savedBefore = saves().length
      const poolsBefore = couponPools.length
      failSave = true
      await click('Save draft')
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Fixture save failure' }).waitFor()
      const intended = saves().at(-1).rules.find(item => item.description === 'Shared coupon codes')
      assert.deepEqual(intended, state.rules.find(item => item.id === intended.id))
      failSave = false
      await click('Retry coupon setup'); await closed()
      await page.getByRole('textbox', { name: 'Generated coupon codes' }).waitFor()
      assert.equal(saves().length, savedBefore + 2)
      assert.equal(couponPools.length, poolsBefore + 1)
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes' }).inputValue(), 'RETRY20')
      couponPools.at(-1).name = 'Retry response group'
    })
    await t.test('create and activate recovers a lost promotion save and failed activation without duplicating setup', async () => {
      state.couponCheckout = { state: 'SANDBOX_READY', message: 'Fixture sandbox checkout ready.', testPoolIds: [] }
      await click('Promotions'); await click('Refresh status')
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Spend more, save more/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Activated spend tiers')
      await click('Automatic Activation')
      await page.getByRole('option', { name: 'Requires coupon', exact: true }).click()
      await page.getByRole('spinbutton', { name: 'Spend at least', exact: true }).fill('100')
      await page.getByRole('spinbutton', { name: 'Save', exact: true }).fill('10')
      await next(); await next()
      await page.getByRole('textbox', { name: 'Coupon code', exact: true }).fill('SPEND10')
      await page.getByRole('spinbutton', { name: 'Total uses allowed', exact: true }).fill('20')
      await next()
      const savedBefore = saves().length
      const poolsBefore = couponPools.length
      const issuedBefore = requests.filter(item => item.operation === 'couponIssue').length
      loseSaveResponse = true
      await click('Create & activate')
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Fixture save response lost' }).waitFor()
      const failedSave = saves().at(-1)
      const intendedConfig = state.config
      state = { ...state, config: { ...state.config, general: { ...state.config.general, execution_timeout_ms: 30 } } }
      await click('Retry coupon setup')
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'The workspace changed during setup' }).waitFor()
      assert.equal(couponPools.length, poolsBefore)
      state = { ...state, config: intendedConfig }
      failCouponActivate = true
      await click('Retry coupon setup')
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Fixture activation failure' }).waitFor()
      failCouponActivate = false
      await click('Retry coupon setup'); await closed()
      await page.getByRole('textbox', { name: 'Generated coupon codes' }).waitFor()
      assert.equal(saves().length, savedBefore + 1)
      assert.equal(couponPools.length, poolsBefore + 1)
      assert.equal(requests.filter(item => item.operation === 'couponIssue').length, issuedBefore + 1)
      const campaign = state.rules.find(item => item.description === 'Activated spend tiers')
      assert.equal(campaign.id, failedSave.rules.find(item => item.description === 'Activated spend tiers').id)
      assert.equal(campaign.status, 'DRAFT')
      assert.equal(couponPools.at(-1).status, 'ACTIVE')
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes' }).inputValue(), 'SPEND10')
    })
    await t.test('management distinguishes redeemed codes from an enabled group, supports filters and exact lookup', async () => {
      codeUsage.set('SPEND10', { state: 'REDEEMED', committed: 20, available: 0, reserved: 0 })
      await click('Refresh code usage')
      await page.getByRole('gridcell', { name: 'Fully redeemed', exact: true }).waitFor()
      await page.getByRole('textbox', { name: 'Code to inspect' }).fill('SPEND10')
      await click('Check code')
      await page.getByText(/Fully redeemed. Redeemed: 20. Reserved: 0. Remaining: 0./).waitFor()
      await click('Promotions')
      const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Activated spend tiers', exact: true }) })
      assert.equal(await row.getByText('Coupon-controlled', { exact: true }).isVisible(), true)
      await rowAction('Activated spend tiers', 'Manage codes')
      await page.getByRole('link', { name: 'View codes: Activated spend tiers', exact: true }).waitFor()
      assert.equal(await page.getByRole('link', { name: /^View codes:/ }).count(), 1)
      await page.getByRole('searchbox', { name: 'Search coupon groups' }).fill('no-match')
      assert.equal(await page.getByRole('link', { name: /^View codes:/ }).count(), 0)
      await page.getByRole('searchbox', { name: 'Search coupon groups' }).fill('')
      await page.getByRole('link', { name: 'View codes: Activated spend tiers', exact: true }).click()
      await page.getByRole('gridcell', { name: 'Fully redeemed', exact: true }).waitFor()
    })
    await t.test('management recovers interrupted generation after reopening and blocks empty group activation', async () => {
      const pool = couponPools.find(item => item.name === 'Shared coupon codes')
      const requestId = [...batchPools.entries()].find(([, id]) => id === pool.id)[0]
      pendingBatches.add(requestId)
      await click('Promotions'); await click('Coupon management')
      await page.getByRole('link', { name: 'View codes: Shared coupon codes', exact: true }).click()
      await page.getByText(/Generation was interrupted/).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Activate coupons', exact: true }).count(), 0)
      const issuedBefore = requests.filter(item => item.operation === 'couponIssue').length
      await page.getByRole('button', { name: /^Resume unfinished generation/ }).click()
      await page.getByRole('textbox', { name: 'Generated coupon codes' }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes' }).inputValue(), 'SUMMER20')
      assert.equal(requests.filter(item => item.operation === 'couponIssue').length, issuedBefore)
      assert.equal(await page.getByRole('spinbutton', { name: 'Shared code total uses' }).inputValue(), '25')
      const empty = { ...pool, id: crypto.randomUUID(), name: 'Empty group fixture', status: 'DRAFT' }
      couponPools.push(empty)
      await click('Refresh coupons')
      await page.getByRole('link', { name: 'View codes: Empty group fixture', exact: true }).click()
      await page.getByText(/No completed codes in this group/).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Activate coupons', exact: true }).count(), 0)
    })
    await t.test('activation checks unfinished generation beyond the first batch page', async () => {
      const pool = {
        ...couponPools.find(item => item.name === 'Shared coupon codes'),
        id: crypto.randomUUID(), name: 'Paginated readiness', type: 'UNIQUE', maximumUses: 1, status: 'DRAFT'
      }
      couponPools.push(pool)
      const ids = Array.from({ length: 21 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
      for (const requestId of ids) {
        couponBatches.set(requestId, { requestId, count: 1, codes: [`PAGE-${requestId}`] })
        batchPools.set(requestId, pool.id)
      }
      pendingBatches.add(ids[20])
      await click('Refresh coupons'); await page.getByRole('link', { name: 'View codes: Paginated readiness', exact: true }).click()
      await page.getByText(/Generation was interrupted/).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Activate coupons', exact: true }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Generate more codes', exact: true }).count(), 0)
      assert.equal(await page.getByRole('button', { name: /^Resume unfinished generation/ }).count(), 0)
      await click('Load more code sets')
      await page.getByRole('button', { name: /^Resume unfinished generation/ }).click()
      await page.getByRole('button', { name: 'Activate coupons', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Load more code sets', exact: true }).isVisible(), true)
      assert.equal(await page.getByRole('button', { name: 'Generate more codes', exact: true }).isVisible(), true)
    })
    await t.test('external-code imports retry an identical receipt after an unknown outcome and retain audit history', async () => {
      await click('Coupon management')
      const issuedBefore = requests.filter(request => request.operation === 'couponIssue').length
      const activatedBefore = requests.filter(request => request.operation === 'couponActivatePool').length
      await click('Create promotion with coupons')
      await page.getByRole('button', { name: /^Percentage discount/ }).click()
      await page.getByRole('textbox', { name: 'Promotion name' }).fill('Import fixture')
      await next(); await next()
      await click('Generate codes now Code source')
      await page.getByRole('option', { name: 'Import external codes later', exact: true }).click()
      await click('One shared code Code type')
      await page.getByRole('option', { name: 'Unique single-use codes', exact: true }).click()
      assert.equal(await page.getByRole('spinbutton', { name: 'How many codes?', exact: true }).count(), 0)
      await next()
      assert.equal(await page.getByRole('button', { name: 'Create & activate', exact: true }).count(), 0)
      await click('Create import group')
      await page.getByRole('dialog', { name: 'Import coupon codes', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Import fixture Inactive coupon group', exact: true }).waitFor()
      assert.equal(requests.filter(request => request.operation === 'couponIssue').length, issuedBefore)
      assert.equal(requests.filter(request => request.operation === 'couponActivatePool').length, activatedBefore)
      assert.equal(couponPools.find(pool => pool.name === 'Import fixture').status, 'DRAFT')
      await page.getByRole('textbox', { name: 'Import source', exact: true }).fill('External test provider')
      await page.getByRole('textbox', { name: 'External coupon codes (one per line)', exact: true }).fill('EXTERNAL-1111\nEXTERNAL-2222')
      loseImportResponse = true
      await page.getByRole('dialog', { name: 'Import coupon codes', exact: true })
        .getByRole('button', { name: 'Import codes', exact: true }).click()
      await page.getByRole('alert').filter({ hasText: 'Fixture import response lost.' }).waitFor()
      await page.setViewportSize({ width: 375, height: 900 })
      assert.equal(await page.getByRole('textbox', { name: 'External coupon codes (one per line)', exact: true }).isDisabled(), true)
      assert.equal(await page.getByRole('textbox', { name: 'External coupon codes (one per line)', exact: true }).inputValue(), 'EXTERNAL-1111\nEXTERNAL-2222')
      const first = requests.filter(request => request.operation === 'couponImport').at(-1)
      await click('Close import'); await click('Keep editing')
      await click('Retry same import')
      await page.getByRole('alert').filter({ hasText: 'Imported 2 codes.' }).waitFor()
      assert.deepEqual(requests.filter(request => request.operation === 'couponImport').at(-1), first)
      assert.equal(importAudit.size, 1)
      await page.getByRole('cell', { name: 'External test provider', exact: true }).waitFor()
      await click('View imported codes'); await closed()
      await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), 'EXTERNAL-1111\nEXTERNAL-2222')
      assert.equal(await page.getByRole('button', { name: 'Activate coupons', exact: true }).isEnabled(), true)
      assert.equal(requests.filter(request => request.operation === 'couponActivatePool').length, activatedBefore)
      await click('Import codes into this group')
      await page.getByRole('button', { name: 'Import fixture Inactive coupon group', exact: true }).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
      await page.getByRole('button', { name: 'Manage codes: Import fixture', exact: true }).click()
      await closed()
      await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).waitFor()
      await click('Promotions')
      await page.setViewportSize({ width: 1280, height: 900 })
    })
    await t.test('promotion-specific management scopes import groups and preserves codes when imports are canceled', async () => {
      await rowAction('Import fixture', 'Manage codes')
      await page.getByRole('link', { name: 'View codes: Import fixture', exact: true }).waitFor()
      assert.equal(await page.getByRole('link', { name: 'View codes: Shared coupon codes', exact: true }).count(), 0)
      await click('Import codes')
      await page.getByRole('button', { name: 'Choose an inactive group Inactive coupon group', exact: true }).click()
      await page.getByRole('option', { name: 'Import fixture', exact: true }).waitFor()
      assert.equal(await page.getByRole('option', { name: 'Shared coupon codes', exact: true }).count(), 0)
      await page.getByRole('option', { name: 'Import fixture', exact: true }).click()
      await page.getByRole('textbox', { name: 'External coupon codes (one per line)', exact: true }).fill('UNSAVED-1234')
      await click('Close import')
      await page.getByRole('alertdialog', { name: 'Discard unsaved changes?', exact: true }).waitFor()
      await click('Keep editing')
      assert.equal(await page.getByRole('textbox', { name: 'External coupon codes (one per line)', exact: true }).inputValue(), 'UNSAVED-1234')
      await click('Close import'); await click('Discard changes'); await closed()
      await page.getByRole('link', { name: 'View codes: Import fixture', exact: true }).click()
      await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Generated coupon codes', exact: true }).inputValue(), 'EXTERNAL-1111\nEXTERNAL-2222')
      await click('Promotions')
    })
    await t.test('quantity tiers, product set, next-order reward, GWP, and group price templates create valid promotions', async () => {
      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Quantity tiers/ }).click()
      let dialog = page.getByRole('dialog')
      await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('Volume tiers')
      await next(); await next(); await next()
      await click('Save draft')
      await closed()
      const savedTier = saves().at(-1).rules.find(candidate => candidate.description === 'Volume tiers')
      assert.equal(savedTier.kind, 'QUANTITY_TIERS')
      assert.equal(savedTier.quantity_tiers.length, 1)

      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Product set/ }).click()
      dialog = page.getByRole('dialog')
      await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('Phone bundle')
      await dialog.getByRole('spinbutton', { name: /^Set price/ }).fill('999')
      await dialog.getByRole('textbox', { name: 'Set product SKU 1' }).fill('PHONE')
      await next(); await next(); await next()
      await click('Save draft')
      await closed()
      const savedSet = saves().at(-1).rules.find(candidate => candidate.description === 'Phone bundle')
      assert.equal(savedSet.kind, 'PRODUCT_SET')
      assert.equal(savedSet.value, 999)
      assert.deepEqual(savedSet.set_items, [{ sku: 'PHONE', quantity: 1 }])

      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Next-order reward/ }).click()
      dialog = page.getByRole('dialog', { name: 'Create next-order reward', exact: true })
      await dialog.getByRole('textbox', { name: 'Offer name' }).fill('Come back for 15% off')
      await dialog.getByRole('spinbutton', { name: 'Voucher discount (%)' }).fill('15')
      await dialog.getByRole('spinbutton', { name: 'Validity window (days)' }).fill('45')
      await next(); await next(); await next()
      await click('Save draft')
      await closed()
      const savedNr = saves().at(-1).offers.find(candidate => candidate.description === 'Come back for 15% off')
      assert.deepEqual([savedNr.type, savedNr.reward_type, savedNr.reward_value, savedNr.validity_days], ['NEXT_ORDER', 'PERCENT', 15, 45])

      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Gift with purchase/ }).click()
      dialog = page.getByRole('dialog', { name: 'Create gift with purchase', exact: true })
      await dialog.getByRole('textbox', { name: 'Offer name' }).fill('Free sample over 100')
      await dialog.getByRole('spinbutton', { name: 'Minimum cart spend (0 for none)' }).fill('100')
      await next()
      await dialog.getByRole('searchbox', { name: 'Free gift or bonus product choices (required)' }).fill('A')
      await dialog.getByRole('button', { name: /^Product A/ }).click()
      await next(); await next()
      await click('Save draft')
      await closed()
      const savedGwp = saves().at(-1).offers.find(candidate => candidate.description === 'Free sample over 100')
      assert.deepEqual([savedGwp.type, savedGwp.gift_sku, savedGwp.minimum_subtotal], ['GWP', 'A', 100])

      await click('Create cart promotion')
      await page.getByRole('button', { name: /^Group price/ }).click()
      dialog = page.getByRole('dialog')
      await dialog.getByRole('textbox', { name: 'Promotion name' }).fill('Any 3 for 50')
      await dialog.getByRole('spinbutton', { name: 'Group size (N)' }).fill('3')
      await dialog.getByRole('spinbutton', { name: /^Group price/ }).fill('50')
      await next(); await next(); await next()
      await click('Save draft')
      await closed()
      const savedGroup = saves().at(-1).rules.find(candidate => candidate.description === 'Any 3 for 50')
      assert.deepEqual([savedGroup.kind, savedGroup.group_size, savedGroup.value], ['GROUP_PRICE', 3, 50])
    })
    assert.deepEqual(errors, [])
    assert.equal(requests.some(request => request.operation === 'dashboard'), false)
    await t.test('a failed deferred view reports an actionable error without disabling other sections', async () => {
      const isolated = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      try {
        await isolated.route(/\/PromotionPreview(?:\.[^/]+)?\.(?:tsx|js)(?:\?.*)?$/, route => route.abort('failed'))
        await isolated.goto(uiUrl)
        await isolated.getByRole('tab', { name: 'Preview', exact: true }).click()
        await isolated.getByRole('alert').filter({ hasText: 'This view could not be loaded.' }).waitFor()
        await isolated.getByRole('tab', { name: 'Promotions', exact: true }).click()
        await isolated.getByRole('button', { name: 'Create cart promotion', exact: true }).first().waitFor()
        assert.equal(await isolated.getByRole('alert').count(), 0)
      } finally { await isolated.close() }
    })
  } finally {
    if (browser) await browser.close()
    await server.close()
  }
})
