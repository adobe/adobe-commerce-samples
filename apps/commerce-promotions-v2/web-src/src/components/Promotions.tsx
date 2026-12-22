import {
  AlertDialog, Button, DialogContainer, Disclosure, DisclosurePanel, DisclosureTitle, LabeledValue,
  ProgressCircle, SegmentedControl, SegmentedControlItem, Tab, TabList, TabPanel, Tabs, Text
} from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Field } from './SpectrumFields'
import { lazy, useEffect, useMemo, useRef, useState } from 'react'
import type { Rule } from '../../../src/types/rules'
import { defaultConfig } from '../../../src/types/config'
import { integrationRequired, removedOfferType, type PricingOffer, type OfferType } from '../../../src/types/offers'
import { rolloutInProgress, type ManagerState } from '../../../src/types/management'
import { valueFor } from '../../../src/utils'
import { managementRequest, couponRequest, commerceStatus, sameRule, type ConnectionSettings } from '../management'
import { finishCouponCreation, type CouponCreationAttempt } from '../coupon-creation'
import type { CommerceConnection } from '../../../src/types/commerce-data'
import { PromotionEditor } from './PromotionEditor'
import { Modal } from './Modal'
import { OfferTemplates, isDiscountKind, type TemplateType } from './OfferTemplates'
import { PricingOfferEditor } from './PricingOfferEditor'
import type { SetupData } from './Settings'
import { PromotionInspector } from './PromotionInspector'
import { DeferredView } from './DeferredView'
import { CartPromotions } from './CartPromotions'
import { FieldGrid, Page, PageFeedback, Section, Stack } from './Layout'
import { Help, Notice, useConfirm } from './ui'
import { errorText } from '../errors'
import type { CouponSelection } from './Coupons'
import type { ApprovalRequests } from '../../../src/types/approvals'

const Settings = lazy(() => import('./Settings').then(module => ({ default: module.Settings })))
const CampaignSettings = lazy(() => import('./CampaignSettings').then(module => ({ default: module.CampaignSettings })))
const Coupons = lazy(() => import('./Coupons').then(module => ({ default: module.Coupons })))
const CouponImports = lazy(() => import('./CouponImports').then(module => ({ default: module.CouponImports })))
const PromotionPreview = lazy(() => import('./PromotionPreview').then(module => ({ default: module.PromotionPreview })))
const PromotionEngineTesting = lazy(() => import('./PromotionEngineTesting').then(module => ({ default: module.PromotionEngineTesting })))
const NativeCatalogPromotions = lazy(() => import('./NativeCatalogPromotions').then(module => ({ default: module.NativeCatalogPromotions })))
const Analytics = lazy(() => import('./Analytics').then(module => ({ default: module.Analytics })))

const failureMessage = (failure: unknown) => errorText(failure, 'Request failed.')

export function Promotions({ embedded = false, hostSettings, hostError }: {
  embedded?: boolean; hostSettings?: ConnectionSettings; hostError?: string
}) {
  const [tab, setTab] = useState<'promotions' | 'setup' | 'coupons' | 'preview' | 'analytics'>('promotions')
  const [promotionCategory, setPromotionCategory] = useState<'cart' | 'catalog'>('cart')
  const [settings, setSettings] = useState<ConnectionSettings>({ endpoint: '', apiKey: '', token: '', orgId: '' })
  const [connectionDraft, setConnectionDraft] = useState<ConnectionSettings>(settings)
  const [connectionOpen, setConnectionOpen] = useState(false)
  const [server, setServer] = useState<ManagerState | null>(null)
  const [commerce, setCommerce] = useState<CommerceConnection | null>(null)
  const [rules, setRules] = useState<Rule[]>([])
  const [offers, setOffers] = useState<PricingOffer[]>([])
  const [setup, setSetup] = useState<SetupData>({ config: defaultConfig, currency: '' })
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [couponTemplate, setCouponTemplate] = useState(false)
  const [editor, setEditor] = useState<{ rule?: Rule; kind?: Rule['kind']; coupon?: boolean } | null>(null)
  const [offerEditor, setOfferEditor] = useState<{ type: OfferType; offer?: PricingOffer; coupon?: boolean } | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Rule | PricingOffer | null>(null)
  const [archiveError, setArchiveError] = useState('')
  const [retireLegacy, setRetireLegacy] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const [inspected, setInspected] = useState<Rule | PricingOffer | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, confirmDialog] = useConfirm()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [couponSelection, setCouponSelection] = useState<CouponSelection>({})
  const [couponImportSelection, setCouponImportSelection] = useState<CouponSelection | null>(null)
  const [engineTestingOpen, setEngineTestingOpen] = useState(false)
  const [now, setNow] = useState(Date.now())
  const mounted = useRef(true)
  const [connectionAttempt, setConnectionAttempt] = useState(0)
  const completedConnectionAttempt = useRef<number | null>(null)
  const connected = server !== null
  const savedRules = server?.rules ?? []
  const dirty = useMemo(() => {
    const serverSetup = server ? { config: server.config, currency: server.currency }
      : { config: defaultConfig, currency: '' }
    return JSON.stringify([rules, offers, setup]) !== JSON.stringify([savedRules, server?.offers ?? [], serverSetup])
  }, [rules, offers, setup, server, savedRules])
  const locked = busy || (embedded && !hostSettings) || rolloutInProgress(server?.rollout)
  const snapshotExpired = !!server?.liveExpiresAt && Date.parse(server.liveExpiresAt) <= now
  const setupPending = !!server && server.setupFingerprint !== server.deployedSetupFingerprint
  const campaigns = useMemo(() => [...rules, ...offers], [rules, offers])
  const removedCampaigns = useMemo(() => offers.filter(offer => removedOfferType(offer.type) && offer.status !== 'ARCHIVED'), [offers])
  const savedCampaigns = useMemo(() => new Map<string, Rule | PricingOffer>(
    [...savedRules, ...server?.offers ?? []].map(item => [item.id, item])
  ), [server, savedRules])
  const deployedCampaigns = useMemo(() => new Map<string, Rule | PricingOffer>(
    [...server?.deployedRules ?? [], ...server?.deployedOffers ?? []].map(item => [item.id, item])
  ), [server])
  const pending = useMemo(() => server ? !server.liveRevision || snapshotExpired || setupPending
    || JSON.stringify(savedRules) !== JSON.stringify(server.deployedRules)
    || JSON.stringify(server.offers) !== JSON.stringify(server.deployedOffers) : true, [server, savedRules, snapshotExpired, setupPending])

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    mounted.current = true
    const timer = setInterval(() => setNow(Date.now()), 60000)
    return () => { mounted.current = false; clearInterval(timer) }
  }, [])

  useEffect(() => {
    if (!server || !rolloutInProgress(server.rollout)) return
    let active = true
    const timer = setInterval(() => {
      managementRequest(settings, { operation: 'load' }).then(state => {
        if (active && mounted.current) accept(state)
      }).catch(failure => {
        if (active && mounted.current) setError(`Could not refresh publication status: ${failureMessage(failure)}`)
      })
    }, 10000)
    return () => { active = false; clearInterval(timer) }
  }, [server, settings])

  const accept = (state: ManagerState) => {
    setNow(Date.now())
    setServer(state); setRules(state.rules); setOffers(state.offers)
    setSetup({ config: state.config, currency: state.currency })
  }
  useEffect(() => {
    if (!embedded) return
    if (hostError || !hostSettings) {
      setConnectionError(hostError ?? '')
      setCommerce(null); setBusy(!hostError); setNotice('')
      return
    }
    let active = true
    setBusy(true); setError(''); setNotice(''); setConnectionError('')
    setSettings(hostSettings)
    const connect = async () => {
      const live = await commerceStatus(hostSettings)
      if (!active) return
      setCommerce(live)
      if (completedConnectionAttempt.current !== connectionAttempt) {
        setSetup(previous => ({ ...previous, currency: live.currency }))
        if (live.workspaceAvailable) {
          const state = await managementRequest(hostSettings, { operation: 'load' })
          if (!active) return
          accept(state)
        }
        completedConnectionAttempt.current = connectionAttempt
      }
    }
    void connect().catch(failure => {
      if (active) setConnectionError(failureMessage(failure))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [embedded, hostSettings, hostError, connectionAttempt])
  const chooseTemplate = (type: TemplateType) => {
    if (!isDiscountKind(type) && removedOfferType(type)) {
      setError('This B2B-specific promotion type has been removed.'); return
    }
    setTemplatesOpen(false)
    if (isDiscountKind(type)) setEditor({ kind: type, coupon: couponTemplate })
    else setOfferEditor({ type, coupon: couponTemplate })
    setCouponTemplate(false)
  }
  const editCampaign = (campaign: Rule | PricingOffer) => {
    if ('type' in campaign && removedOfferType(campaign.type)) {
      setError('This B2B-specific campaign is read-only and may only be archived.'); return
    }
    if ('type' in campaign) setOfferEditor({ type: campaign.type, offer: campaign })
    else setEditor({ rule: campaign })
  }
  const openConnection = async () => {
    if (embedded) {
      if (dirty && !await confirm({
        title: 'Reload the saved workspace?', confirmLabel: 'Reload workspace', destructive: true,
        body: 'Reconnecting reloads the saved workspace and replaces unsaved changes in this tab.'
      })) return
      setConnectionAttempt(previous => previous + 1); return
    }
    setConnectionDraft(settings); setConnectionOpen(true)
  }
  const refresh = async () => {
    if (dirty && !await confirm({
      title: 'Reload the saved workspace?', confirmLabel: 'Reload workspace', destructive: true,
      body: 'Reloading replaces unsaved changes in this tab.'
    })) return
    setBusy(true); setError(''); setNotice('')
    try { accept(await managementRequest(settings, { operation: 'load' })) }
    catch (failure) { setError(failureMessage(failure)) }
    finally { setBusy(false) }
  }
  const save = async (next: Rule[], nextOffers = offers, nextSetup = setup, coupons?: CouponCreationAttempt, approvalRequests?: ApprovalRequests) => {
    if (!server) {
      setNow(Date.now())
      setRules(next); setOffers(nextOffers); setSetup(nextSetup)
      setNotice('Added to this tab only. Connect App Builder database storage to save these changes.'); return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      if (!coupons?.saved) {
        let state: ManagerState | undefined
        if (coupons?.saveStarted) {
          const current = await managementRequest(settings, { operation: 'load' })
          const intended = JSON.stringify([next, nextOffers, nextSetup])
          const actual = JSON.stringify([current.rules, current.offers, { config: current.config, currency: current.currency }])
          if (current.version > (coupons.saveVersion ?? server.version) && intended === actual) state = current
          else if (current.version !== (coupons.saveVersion ?? server.version)) throw new Error('The workspace changed during setup. Refresh and review the saved promotion before continuing.')
        }
        if (coupons) { coupons.saveStarted = true; coupons.saveVersion ??= server.version }
        state ??= await managementRequest(settings, {
          operation: 'save', version: server.version, rules: next, offers: nextOffers,
          ...(approvalRequests ? { approvalRequests } : {}),
          ...nextSetup, currency: nextSetup.currency || undefined
        })
        accept(state)
        if (coupons) coupons.saved = true
        setNotice(approvalRequests && state.rules.some(rule => Object.hasOwn(approvalRequests, rule.id) && !valueFor(state.approvals, rule.id)?.approved)
          ? 'Promotion saved, waiting for approval.'
          : state.liveRevision
          ? 'Saved and published. Checkout refreshes within 5 seconds. Draft promotions stay inactive.'
          : 'Drafts saved. They remain inactive until saved as Active or Scheduled.')
      }
      if (coupons) {
        const pool = await finishCouponCreation(coupons, request => couponRequest(settings, request))
        setCouponSelection({ promotionId: pool.promotionId, poolId: pool.id })
        setCouponImportSelection(coupons.issue ? null : { promotionId: pool.promotionId, poolId: pool.id })
        setTab('coupons')
      }
    } catch (failure) {
      setError(failureMessage(failure))
      throw failure
    } finally { setBusy(false) }
  }
  const saveEditor = async (rule: Rule, coupons?: CouponCreationAttempt, approvers?: string[]) => {
    const next = rules.some(item => item.id === rule.id) ? rules.map(item => item.id === rule.id ? rule : item) : [...rules, rule]
    await save(next, offers, setup, coupons, approvers ? { [rule.id]: approvers } : undefined); setEditor(null)
  }
  const approvePromotion = async (campaign: Rule | PricingOffer) => {
    if (!server || dirty || locked) {
      setError('Save or reload workspace changes before approving a promotion.'); return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      const state = await managementRequest(settings, { operation: 'approvePromotion', promotionId: campaign.id, version: server.version })
      accept(state)
      setNotice(state.rules.find(rule => rule.id === campaign.id)?.status === 'SCHEDULED'
        ? 'Promotion approved. Its original schedule now applies; it will run only within its scheduled dates.'
        : 'Promotion approved. It stays inactive until you enable it or activate its coupon codes.')
    } catch (failure) { setError(failureMessage(failure)) }
    finally { setBusy(false) }
  }
  const saveOffer = async (offer: PricingOffer, coupons?: CouponCreationAttempt) => {
    const next = offers.some(item => item.id === offer.id) ? offers.map(item => item.id === offer.id ? offer : item) : [...offers, offer]
    await save(rules, next, setup, coupons); setOfferEditor(null)
  }
  const archive = async (rule: Rule | PricingOffer) => {
    setArchiveError('')
    try { await save(
      rules.map(item => item.id === rule.id ? { ...item, status: 'ARCHIVED' } : item),
      offers.map(item => item.id === rule.id ? { ...item, status: 'ARCHIVED' } : item)
    ); setArchiveTarget(null) }
    catch (failure) { setArchiveError(failureMessage(failure)) }
  }
  const changed = (rule: Rule | PricingOffer) => {
    if (rule.requires_redemption) return server?.couponCheckout?.state === 'READY' ? 'Requires active coupon codes'
      : server?.couponCheckout?.state === 'SANDBOX_READY' ? 'Coupon - sandbox checkout enabled'
        : server?.couponCheckout?.state === 'SANDBOX' ? 'Coupon - private sandbox only' : 'Coupon - checkout unavailable'
    if ('type' in rule && removedOfferType(rule.type)) return rule.status === 'ARCHIVED' ? 'Removed type - archived' : 'Removed type - retire before publishing'
    if ('type' in rule && integrationRequired(rule.type)) return 'Draft only - integration required'
    const saved = savedCampaigns.get(rule.id)
    if (!saved || !sameRule(saved, rule)) return 'Unsaved'
    if (rule.status === 'DRAFT') return 'Saved draft'
    const approval = valueFor(server?.approvals, rule.id)
    if (rule.status === 'SCHEDULED' && approval && !approval.approved) return 'Awaiting approval'
    if (snapshotExpired) return 'Publication expired'
    if (!server?.liveRevision || (server.rollout && ['RUNNING', 'FAILED', 'DISPATCH_UNKNOWN'].includes(server.rollout.status))) {
      return 'Awaiting publication'
    }
    if (setupPending) return 'Save settings to publish'
    const deployed = deployedCampaigns.get(rule.id)
    return server?.liveRevision && deployed && sameRule(deployed, rule) ? 'Published' : 'Save to publish'
  }

  // Inside Commerce Admin the connection is implicit: show nothing while healthy, and one actionable alert on failure.
  const connectionNotice = embedded
    ? connectionError
      ? <Notice variant="negative" title="Can't reach the promotions service" live="alert"
        actions={<Button variant="secondary" isDisabled={busy} onPress={openConnection}>Retry</Button>}>
        {connectionError} Retry, or ask your administrator to check the app installation if the problem continues.
      </Notice>
      : commerce && !commerce.workspaceAvailable
        ? <Notice variant="notice" title="Saving is unavailable">App Builder database storage is unavailable. Changes stay in this tab and cannot be published.</Notice>
        : null
    : !connected
      ? <Notice variant="informative" title={commerce ? 'Saved workspace unavailable' : 'Not connected'}
        actions={tab !== 'setup' && <Button variant="secondary" isDisabled={busy} onPress={() => setTab('setup')}>Open Settings</Button>}>
        Changes exist only in this tab until a saved workspace is connected.
      </Notice>
      : null
  const pageFeedback = <>
    {connectionNotice}
    {error && <Notice variant="negative" live="alert">{error}</Notice>}
    {notice && <Notice variant={connected ? 'positive' : 'notice'} live="status">{notice}</Notice>}
  </>
  const switcher = <SegmentedControl aria-label="Promotion type" selectedKey={promotionCategory}
    onSelectionChange={key => { if (key === 'cart' || key === 'catalog') setPromotionCategory(key) }}>
    <SegmentedControlItem id="cart">Cart promotions</SegmentedControlItem>
    <SegmentedControlItem id="catalog">Catalog promotions</SegmentedControlItem>
  </SegmentedControl>
  const connectionSection = <Section title="Connection" label="Commerce connection"
    description={embedded ? 'This app uses your Commerce Admin session. No separate sign-in is needed.' : 'Connect the saved workspace and live Commerce search for standalone development.'}
    actions={<Button variant="secondary" onPress={openConnection} isDisabled={busy}>
      {embedded ? 'Refresh connection' : connected || commerce ? 'Manage connection' : 'Connect backend'}</Button>}>
    {commerce ? <>
      <FieldGrid>
        <LabeledValue label="Store view" value={commerce.storeCode} />
        <LabeledValue label="Base currency" value={commerce.currency} />
        <LabeledValue label="Commerce URL" value={commerce.baseUrl} />
        <LabeledValue label="Saved workspace" value={connected ? 'Available' : commerce.workspaceAvailable ? 'Not loaded' : 'Storage unavailable'} />
      </FieldGrid>
      <Disclosure isQuiet>
        <DisclosureTitle>Registered webhooks ({commerce.webhooks.length})</DisclosureTitle>
        <DisclosurePanel><Stack gap="tight">
          {commerce.webhooks.map(hook => <Text key={hook.name}>{hook.name}: {hook.method}</Text>)}
          <Help>Install pricing hooks through App Management. Discovery never modifies existing hooks.</Help>
        </Stack></DisclosurePanel>
      </Disclosure>
    </> : <Help>{embedded ? 'Connection details appear once Commerce responds.' : 'Not connected.'}</Help>}
  </Section>

  return <div className="pm-app">
    {confirmDialog}
    <Tabs aria-label="Workspace sections" density="compact" selectedKey={tab} onSelectionChange={key => {
      if (key === 'promotions' || key === 'coupons' || key === 'preview' || key === 'analytics' || key === 'setup') {
        if (key === 'coupons') setCouponSelection({})
        setTab(key)
      }
    }}>
      <div className={`pm-workspace-tabs ${style({ paddingX: { default: 16, lg: 32 }, maxWidth: 1600, marginX: 'auto', boxSizing: 'border-box' })}`}><TabList>
        <Tab id="promotions">Promotions</Tab>
        <Tab id="coupons">Coupon management</Tab>
        <Tab id="preview">Preview</Tab>
        <Tab id="analytics">Analytics</Tab>
        <Tab id="setup">Settings</Tab>
      </TabList></div>
      <TabPanel id={tab}>
        <PageFeedback.Provider value={pageFeedback}>
          {embedded && !server && !commerce && busy ? <div className={style({ display: 'flex', justifyContent: 'center', paddingY: 64 })}>
            <ProgressCircle aria-label="Loading promotions" isIndeterminate />
          </div> : <DeferredView key={tab}>
            {tab === 'coupons' ? <Coupons settings={settings} connected={connected} campaigns={[...rules, ...offers]} locked={locked || dirty}
              initialSelection={couponSelection} onEditPromotion={editCampaign}
              onImportCodes={setCouponImportSelection}
              onCreatePromotion={() => { setCouponTemplate(true); setTemplatesOpen(true) }} />
              : tab === 'preview' ? <PromotionPreview state={server} settings={settings} commerceAvailable={commerce !== null} />
              : tab === 'analytics' ? <Analytics settings={settings} connected={connected} />
              : tab === 'setup' ? <Settings setup={setup} busy={locked} connected={connected} onSave={next => save(rules, offers, next)}
                connection={connectionSection}
                testing={<Section title="Promotion Engine testing" label="Promotion Engine backend testing"
                  description="Edit an opt-in profile, preview calculations, and inspect live product, deals, cart and order APIs. Live activation requires separate confirmation."
                  actions={<Button variant="secondary" isDisabled={!connected || locked || dirty || !server.currency}
                    onPress={() => setEngineTestingOpen(true)}>Open Promotion Engine testing workspace</Button>} />}>
                <CampaignSettings campaigns={[...rules, ...offers]} busy={locked}
                  onSave={async campaign => {
                    if ('kind' in campaign) await save(rules.map(item => item.id === campaign.id ? campaign : item))
                    else await save(rules, offers.map(item => item.id === campaign.id ? campaign : item))
                  }} />
              </Settings>
              : <Page label="Promotions">
                {promotionCategory === 'catalog'
                  ? <NativeCatalogPromotions settings={settings} connected={connected} locked={locked || dirty} switcher={switcher} />
                  : <CartPromotions switcher={switcher} campaigns={campaigns} server={server} currency={setup.currency}
                    defaultStacking={setup.config.stacking_behavior.default_stacking_mode} now={now}
                    connected={connected} locked={locked} busy={busy} dirty={dirty} pending={pending} snapshotExpired={snapshotExpired}
                    legacyCampaigns={removedCampaigns.length} publication={changed}
                    onCreate={() => setTemplatesOpen(true)} onEdit={editCampaign} onInspect={setInspected}
                    onDuplicate={campaign => editCampaign({ ...campaign, id: crypto.randomUUID(), description: `${campaign.description} (copy)`, status: 'DRAFT' })}
                    onArchive={campaign => { setArchiveError(''); setArchiveTarget(campaign) }}
                    onApprove={campaign => { void approvePromotion(campaign) }}
                    onManageCodes={campaign => { setCouponSelection({ promotionId: campaign.id }); setTab('coupons') }}
                    onRefresh={() => { void refresh() }}
                    onSave={() => { save(rules).catch(failure => setError(errorText(failure))) }}
                    onRetireLegacy={() => setRetireLegacy(true)} />}
              </Page>}
          </DeferredView>}
        </PageFeedback.Provider>
      </TabPanel>
    </Tabs>
    {/* Keep in-flight import receipts mounted when Spectrum swaps responsive tab panels. */}
    {engineTestingOpen && server && <DeferredView><PromotionEngineTesting settings={settings} workspace={server}
      onClose={() => setEngineTestingOpen(false)}
      onSaved={async () => accept(await managementRequest(settings, { operation: 'load' }))} /></DeferredView>}
    {tab === 'coupons' && couponImportSelection && <DeferredView>
      <CouponImports settings={settings} connected={connected} locked={locked || dirty}
        initialPoolId={couponImportSelection.poolId} promotionId={couponImportSelection.promotionId}
        onClose={() => setCouponImportSelection(null)} onViewCodes={pool => {
          const historical = !rules.some(rule => rule.id === pool.promotionId) && !offers.some(offer => offer.id === pool.promotionId)
          setCouponImportSelection(null)
          setCouponSelection({ poolId: pool.id, promotionId: historical ? undefined : pool.promotionId, includeHistorical: historical })
        }} />
    </DeferredView>}
    {inspected && <PromotionInspector promotion={inspected} currency={setup.currency} publication={changed(inspected)}
      defaultStacking={setup.config.stacking_behavior.default_stacking_mode} commerce={commerce} locked={locked}
      onClose={() => setInspected(null)} onEdit={() => { editCampaign(inspected); setInspected(null) }} />}
    {templatesOpen && <OfferTemplates couponsOnly={couponTemplate} onChoose={chooseTemplate} onClose={() => { setTemplatesOpen(false); setCouponTemplate(false) }} />}
    {archiveTarget && <Modal title="Archive promotion?" onClose={() => setArchiveTarget(null)} busy={busy}>{close =>
      <div>
        <div className="pm-form-scroll"><Stack>
          <Text>Archive <strong>{archiveTarget.description}</strong>?</Text>
          <Help>{connected ? 'This saves and publishes the change. The promotion stops applying on the next cart recalculation, within 5 seconds.'
            : 'This only changes the promotion in this tab. Connect your workspace to save and publish.'} The promotion remains in your workspace as Archived.</Help>
          {archiveError && <Notice variant="negative" live="alert">{archiveError}</Notice>}
        </Stack></div>
        <footer className="pm-dialog-footer">
          <Button variant="secondary" type="button" isDisabled={busy} onPress={close}>Cancel</Button>
          <Button variant="negative" type="button" isDisabled={busy} onPress={() => { void archive(archiveTarget) }}>
            {busy ? 'Archiving...' : 'Archive promotion'}
          </Button>
        </footer>
      </div>
    }</Modal>}
    {offerEditor && <PricingOfferEditor initialCoupon={offerEditor.coupon} couponCheckout={server?.couponCheckout} type={offerEditor.type} offer={offerEditor.offer} currency={setup.currency} connected={connected} busy={busy} onSave={saveOffer} onClose={() => setOfferEditor(null)}
      settings={settings} commerceAvailable={commerce !== null} stores={server?.stores ?? []} homeStoreViewId={server?.storeId ?? 1} />}
    {editor && <PromotionEditor initialCoupon={editor.coupon} couponCheckout={server?.couponCheckout} rule={editor.rule} initialKind={editor.kind} currency={setup.currency} connected={connected} busy={busy}
      approval={editor.rule ? valueFor(server?.approvals, editor.rule.id) : undefined}
      onSave={saveEditor} onClose={() => setEditor(null)} settings={settings} commerceAvailable={commerce !== null}
      stores={server?.stores ?? []} homeStoreViewId={server?.storeId ?? 1} />}
    {!embedded && connectionOpen && <Modal title="Connect your workspace" onClose={() => setConnectionOpen(false)}
      busy={busy} hasChanges={JSON.stringify(connectionDraft) !== JSON.stringify(settings)}>{close =>
      <form onSubmit={async event => {
        event.preventDefault()
        if (dirty && !await confirm({
          title: 'Replace unsaved changes?', confirmLabel: 'Connect and replace', destructive: true,
          body: 'Connecting loads the saved workspace and replaces unsaved changes in this tab.'
        })) return
        setBusy(true); setError('')
        try {
          const live = await commerceStatus(connectionDraft)
          if (live.workspaceAvailable) accept(await managementRequest(connectionDraft, { operation: 'load' }))
          else {
            setServer(null); setRules([]); setOffers([])
            setSetup({ config: defaultConfig, currency: live.currency })
          }
          setCommerce(live)
          setSettings(connectionDraft)
          setConnectionOpen(false); setNotice(live.workspaceAvailable ? ''
            : 'Commerce REST connected. App Builder database storage is unavailable: drafts remain in this tab and cannot be published.')
        } catch (failure) { setError(failureMessage(failure)) }
        finally { setBusy(false) }
      }}>
        <div className="pm-form-scroll"><Stack>
        <Help>Connect to the authenticated promotions-admin Runtime action. Your Adobe administrator must configure access, App Builder database storage and the allowed UI origin first.</Help>
        <Field label={<>Management action URL</>} type={"url"} required placeholder={"https://...adobeioruntime.net/api/v1/web/promotions/promotions-admin"} value={connectionDraft.endpoint} onChange={value => setConnectionDraft({ ...connectionDraft, endpoint: value })} />
        <Field label={<>Adobe client API key</>} required autoComplete={"off"} value={connectionDraft.apiKey} onChange={value => setConnectionDraft({ ...connectionDraft, apiKey: value })} />
        <Field label={<>Adobe IMS organization ID</>} required autoComplete={"off"} placeholder={"...@AdobeOrg"} value={connectionDraft.orgId} onChange={value => setConnectionDraft({ ...connectionDraft, orgId: value })} />
        <Help>Use the IMS organization ID from Developer Console or AIO_COMMERCE_AUTH_IMS_ORG_ID, including @AdobeOrg. This is not the numeric Console organization ID.</Help>
        <Field label={<>Adobe IMS access token</>} type={"password"} required autoComplete={"off"} value={connectionDraft.token} onChange={value => setConnectionDraft({ ...connectionDraft, token: value })} />
        <Help>Credentials stay in memory, never browser storage. This manual connection is for standalone development; Commerce Admin uses its host IMS session automatically.</Help>
        {error && <Notice variant="negative" live="alert">{error}</Notice>}
        </Stack></div>
        <footer className="pm-dialog-footer">
          <Button variant="secondary" type="button" isDisabled={busy} onPress={close}>Cancel</Button>
          {(connected || commerce) && <Button type={"button"} isDisabled={busy} onPress={async () => {
            if (!await confirm({
              title: 'Disconnect and clear this tab?', confirmLabel: 'Disconnect', destructive: true,
              body: 'Unsaved changes in this tab will be lost. Saved promotions are not affected.'
            })) return
            setServer(null); setCommerce(null); setRules([]); setOffers([])
            setSetup({ config: defaultConfig, currency: '' })
            setSettings({ endpoint: '', apiKey: '', token: '', orgId: '' })
            setConnectionDraft({ endpoint: '', apiKey: '', token: '', orgId: '' }); setConnectionOpen(false); setError(''); setNotice('')
          }} variant="secondary">Disconnect</Button>}
          <Button isDisabled={busy} type="submit" variant="accent">{busy ? 'Connecting...' : 'Connect securely'}</Button>
        </footer>
      </form>
    }</Modal>}
    <DialogContainer onDismiss={() => setRetireLegacy(false)}>
      {retireLegacy && <AlertDialog title="Archive removed promotion types?" variant="destructive" cancelLabel="Cancel"
        primaryActionLabel="Retire and publish" autoFocusButton="cancel" onCancel={() => setRetireLegacy(false)}
        onPrimaryAction={() => {
          setRetireLegacy(false)
          save(rules, offers.map(offer => removedOfferType(offer.type) ? { ...offer, status: 'ARCHIVED' } : offer))
            .catch(failure => setError(failureMessage(failure)))
        }}>
        Unit pricing, contract, fee, quantity safeguard and payment-terms campaigns are archived. Commerce handles these natively. Saving publishes this change to live pricing.
      </AlertDialog>}
    </DialogContainer>
  </div>
}
