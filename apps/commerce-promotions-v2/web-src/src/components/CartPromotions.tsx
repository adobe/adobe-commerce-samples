import { useMemo, useState, type ReactNode } from 'react'
import { ActionButton, Button, Cell, Column, Link, Row, TableBody, TableHeader, TableView, Text, Tooltip, TooltipTrigger } from '@react-spectrum/s2'
import Add from '@react-spectrum/s2/icons/Add'
import InfoCircle from '@react-spectrum/s2/icons/InfoCircle'
import MegaphonePromote from '@react-spectrum/s2/illustrations/linear/MegaphonePromote'
import NoSearchResults from '@react-spectrum/s2/illustrations/linear/NoSearchResults'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import type { Rule } from '../../../src/types/rules'
import type { ManagerState } from '../../../src/types/management'
import { offerDefinitions, removedOfferType, type PricingOffer } from '../../../src/types/offers'
import { valueFor } from '../../../src/utils'
import { discountLabel, lifecycle, targetingLabel } from '../management'
import { stackingLabel } from './PromotionInspector'
import { KpiCard, PageHeader, Section, SummaryGrid, Toolbar } from './Layout'
import { Field, Select, Choice } from './SpectrumFields'
import { Detail, EmptyState, Help, Notice, RowActions, Status, type Tone } from './ui'
import { ScopeFilterSelect, inScopeFilter, promotionScopeLabel } from './ScopePicker'

type Campaign = Rule | PricingOffer

export const PROMOTIONS_TITLE = 'Promotions'
export const PROMOTIONS_DESCRIPTION = 'Create and manage discounts for your store. Cart promotions apply at checkout; catalog promotions change product prices.'

const lifecycleTone = (state: string): Tone =>
  state === 'Within window' ? 'positive' : state === 'Scheduled' ? 'informative' : 'neutral'
const dateLabel = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export interface CartPromotionsProps {
  switcher: ReactNode
  campaigns: Campaign[]
  server: ManagerState | null
  currency: string
  defaultStacking: NonNullable<Rule['stacking_mode']>
  now: number
  connected: boolean
  locked: boolean
  busy: boolean
  dirty: boolean
  pending: boolean
  snapshotExpired: boolean
  legacyCampaigns: number
  publication: (campaign: Campaign) => string
  onCreate: () => void
  onEdit: (campaign: Campaign) => void
  onInspect: (campaign: Campaign) => void
  onDuplicate: (campaign: Campaign) => void
  onArchive: (campaign: Campaign) => void
  onApprove: (campaign: Campaign) => void
  onManageCodes: (campaign: Campaign) => void
  onRefresh: () => void
  onSave: () => void
  onRetireLegacy: () => void
}

export function CartPromotions(props: CartPromotionsProps) {
  const { campaigns, server, connected, locked, busy, now, currency } = props
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('All')
  const [stacking, setStacking] = useState('ALL')
  const [scope, setScope] = useState('all')
  const stores = server?.stores ?? []
  const home = server?.storeId ?? 1
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase()
    return campaigns.filter(campaign => (status === 'All' || lifecycle(campaign, now) === status)
      && inScopeFilter(campaign, scope, stores, home)
      && (stacking === 'ALL' || 'kind' in campaign && (campaign.stacking_mode ?? props.defaultStacking) === stacking)
      && `${campaign.description} ${campaign.id} ${campaign.skus.join(' ')}`.toLowerCase().includes(query))
      .sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id))
  }, [campaigns, status, stacking, search, now, props.defaultStacking, scope, stores, home])

  const summary = useMemo(() => {
    let live = 0
    let scheduled = 0
    let draft = 0
    let couponControlled = 0
    for (const campaign of campaigns) {
      if (campaign.requires_redemption) couponControlled++
      const state = lifecycle(campaign, now)
      if (state === 'Within window') live++
      else if (state === 'Scheduled') scheduled++
      else if (state === 'Draft') draft++
    }
    return { live, scheduled, draft, couponControlled }
  }, [campaigns, now])

  const create = <Button variant="accent" isDisabled={locked} onPress={props.onCreate}><Add /><Text>Create cart promotion</Text></Button>
  const publicationSummary = server
    ? `Published revision ${server.liveRevision ?? 'none yet'}${server.liveExpiresAt ? ` · Valid through ${dateLabel(server.liveExpiresAt)}` : ''}`
    : 'Changes stay in this tab until a workspace is connected.'
  const attention = !connected ? null
    : server?.rollout && ['QUEUED', 'RUNNING', 'DISPATCH_UNKNOWN'].includes(server.rollout.status)
      ? <Notice variant="notice" title="Rollout in progress">Editing is locked to protect a consistent pricing revision.</Notice>
      : server?.rollout?.status === 'FAILED'
        ? <Notice variant="negative" title="Last rollout failed">Review the run; pricing actions may have mixed revisions.</Notice>
        : props.snapshotExpired
          ? <Notice variant="negative" title="Published pricing has expired">Carts are not receiving these promotions. Save to publish a fresh revision.</Notice>
          : props.dirty
            ? <Notice variant="notice" title="Unsaved changes">Saving publishes valid changes automatically. Drafts stay inactive.</Notice>
            : props.pending
              ? <Notice variant="notice" title="Not yet published">Save to publish these settings. No code deployment is required.</Notice>
              : null

  return <>
    <PageHeader title={PROMOTIONS_TITLE} description={PROMOTIONS_DESCRIPTION} actions={create}>{props.switcher}</PageHeader>
    <SummaryGrid label="Promotion overview">
      <KpiCard label="Live in window" value={summary.live}
        badge={<Status tone={summary.live > 0 ? 'positive' : 'neutral'}>{summary.live > 0 ? 'Active' : 'None'}</Status>}
        detail={`${campaigns.length} total cart ${campaigns.length === 1 ? 'promotion' : 'promotions'} configured`} />
      <KpiCard label="Scheduled & draft" value={`${summary.scheduled} / ${summary.draft}`}
        badge={<Status tone={summary.scheduled > 0 ? 'informative' : 'neutral'}>{summary.scheduled > 0 ? 'Queued' : 'Idle'}</Status>}
        detail={`${summary.scheduled} scheduled · ${summary.draft} draft`} />
      <KpiCard label="Coupon-controlled" value={summary.couponControlled}
        badge={<Status tone={summary.couponControlled > 0 ? 'informative' : 'neutral'}>Coupons</Status>}
        detail="Requires a valid shopper coupon code" />
      <KpiCard label="Publication health"
        value={props.snapshotExpired ? 'Expired' : props.pending ? 'Pending' : connected ? 'Synced' : 'Offline'}
        badge={<Status tone={props.snapshotExpired ? 'negative' : props.pending || !connected ? 'notice' : 'positive'}>
          {props.snapshotExpired ? 'Action needed' : props.pending ? 'Unsaved' : connected ? 'Live' : 'Local'}
        </Status>}
        detail={server?.liveRevision ? `Revision ${server.liveRevision.slice(0, 12)}` : 'Connect a workspace to publish'} />
    </SummaryGrid>
    {attention}
    {props.legacyCampaigns > 0 && <Notice variant="notice" title="Removed promotion types block publishing"
      actions={<Button variant="secondary" isDisabled={locked} onPress={props.onRetireLegacy}>Archive removed types</Button>}>
      {props.legacyCampaigns} {props.legacyCampaigns === 1 ? 'campaign uses a type' : 'campaigns use types'} Commerce now handles natively
      (unit pricing, contracts, fees or quantity safeguards). Archive them before publishing.
    </Notice>}
    <Section title="Cart promotions" description={publicationSummary} label="Promotions"
      actions={<>
        <Button variant="secondary" isDisabled={busy || !connected} onPress={props.onRefresh}>{busy ? 'Working...' : 'Refresh status'}</Button>
        {connected && <Button variant="secondary" isDisabled={locked} onPress={props.onSave}>Save changes</Button>}
      </>}>
      <Toolbar>
        <Field label="Search promotions" type="search" placeholder="Name, ID or SKU" value={search} onChange={setSearch} className="pm-search" />
        <ScopeFilterSelect stores={stores} value={scope} onChange={setScope} />
        <Select label="Status" value={status} onChange={setStatus} className="pm-filter">
          {['All', 'Draft', 'Scheduled', 'Within window', 'Ended', 'Archived'].map(state => <Choice key={state} value={state}>{state}</Choice>)}
        </Select>
        <Select label="Stacking policy" value={stacking} onChange={setStacking} className="pm-filter">
          <Choice value="ALL">All policies</Choice>
          {(['ADDITIVE', 'COMPOUND', 'EXCLUSIVE_GLOBAL', 'BEST_VALUE'] as const).map(mode => <Choice key={mode} value={mode}>{stackingLabel(mode)}</Choice>)}
        </Select>
      </Toolbar>
      {!rows.length ? campaigns.length
        ? <EmptyState illustration={<NoSearchResults />} title="No matching promotions">Try another search or filter.</EmptyState>
        : <EmptyState illustration={<MegaphonePromote />} title="Create your first cart promotion"
          action={<Button variant="accent" isDisabled={locked} onPress={props.onCreate}>Create cart promotion</Button>}>
          Choose a discount, buy-X-get-Y or free-shipping offer.
        </EmptyState>
        : <TableView aria-label="Cart promotions" overflowMode="wrap" styles={style({ width: 'full' })}>
          <TableHeader>
            <Column id="name" isRowHeader minWidth={220}>Promotion</Column>
            <Column id="offer" minWidth={160}>Offer</Column>
            {stores.length > 0 && <Column id="scope" minWidth={150}>Where</Column>}
            <Column id="priority" minWidth={140}>Priority</Column>
            <Column id="status" minWidth={170}>Status</Column>
            <Column id="schedule" minWidth={200}>Schedule</Column>
            <Column id="publication" minWidth={150}>Publication</Column>
            <Column id="approved_by" minWidth={160}>Approved by</Column>
            <Column id="actions" width={56} align="end"><span className="pm-sr-only">Actions</span></Column>
          </TableHeader>
          <TableBody items={rows}>
            {campaign => {
              const removed = 'type' in campaign && removedOfferType(campaign.type)
              const state = lifecycle(campaign, now)
              const published = props.publication(campaign)
              const approval = valueFor(server?.approvals, campaign.id)
              // Approval is the only thing keeping a pending schedule out of checkout, so lead with it.
              const scheduleAwaitingApproval = campaign.status === 'SCHEDULED' && !!approval && !approval.approved
              return <Row id={campaign.id}>
                <Cell>
                  {locked || removed ? <Text>{campaign.description}</Text>
                    : <Link isQuiet onPress={() => props.onEdit(campaign)}>{campaign.description}</Link>}
                  <Detail>{'type' in campaign ? offerDefinitions[campaign.type].label : campaign.scope === 'CART' ? 'Cart offer' : 'Item offer'}
                    {' · '}{'type' in campaign ? campaign.skus.length ? `${campaign.skus.length} eligible SKUs` : 'Family or cart targeting' : targetingLabel(campaign)}</Detail>
                </Cell>
                <Cell>
                  <Text>{discountLabel(campaign, currency)}</Text>
                  <Detail>{campaign.requires_redemption ? 'Requires coupon' : 'Automatic'}
                    {'minimum_subtotal' in campaign && campaign.minimum_subtotal ? ` · Min. spend ${currency} ${campaign.minimum_subtotal.toFixed(2)}` : ''}</Detail>
                </Cell>
                {stores.length > 0 && <Cell><Text>{promotionScopeLabel(campaign, stores, home)}</Text></Cell>}
                <Cell>
                  <Text>{campaign.priority}</Text>
                  <Detail>{'kind' in campaign ? stackingLabel(campaign.stacking_mode ?? props.defaultStacking) : 'Offer pricing stage'}
                    {'kind' in campaign && campaign.stop_further_processing ? ' · Stops later rules' : ''}</Detail>
                </Cell>
                <Cell>{scheduleAwaitingApproval ? <>
                  <Status tone="notice">Awaiting approval</Status>
                  <Detail>{state}</Detail>
                </> : <>
                  <Status tone={campaign.requires_redemption && campaign.status === 'DRAFT' ? 'informative' : lifecycleTone(state)}>
                    {campaign.requires_redemption && campaign.status === 'DRAFT' ? 'Coupon-controlled' : state}</Status>
                  {approval && <Detail>{approval.approved ? 'Approved' : 'Awaiting approval'}</Detail>}
                </>}</Cell>
                <Cell><Text>{dateLabel(campaign.valid_from)}</Text><Detail>to {dateLabel(campaign.valid_to)}</Detail></Cell>
                <Cell><Status tone={published === 'Published' ? 'positive' : 'notice'}>{published}</Status></Cell>
                <Cell>{approval?.approved
                  ? <div className={style({ display: 'flex', alignItems: 'center', gap: 4 })}>
                    <Text>{approval.approvedBy}</Text>
                    {approval.approvedAt && <TooltipTrigger>
                      <ActionButton isQuiet size="XS" aria-label={`Approval time for ${campaign.description}`}><InfoCircle /></ActionButton>
                      <Tooltip>Approved {dateLabel(approval.approvedAt)}</Tooltip>
                    </TooltipTrigger>}
                  </div>
                  : <Text>-</Text>}</Cell>
                <Cell>
                  <RowActions label={`Actions for ${campaign.description}`} actions={[
                    { key: 'details', label: 'View details', onAction: () => props.onInspect(campaign) },
                    { key: 'edit', label: 'Edit', disabled: locked || removed, onAction: () => props.onEdit(campaign) },
                    ...approval?.canApprove ? [{
                      key: 'approve', label: 'Approve', disabled: locked || props.dirty, onAction: () => props.onApprove(campaign)
                    }] : [],
                    ...campaign.requires_redemption ? [{ key: 'codes', label: 'Manage codes', disabled: locked, onAction: () => props.onManageCodes(campaign) }] : [],
                    { key: 'duplicate', label: 'Duplicate', disabled: locked || removed, onAction: () => props.onDuplicate(campaign) },
                    ...campaign.status !== 'ARCHIVED' ? [{ key: 'archive', label: 'Archive', disabled: locked, onAction: () => props.onArchive(campaign) }] : []
                  ]} />
                </Cell>
              </Row>
            }}
          </TableBody>
        </TableView>}
      <Help>Saving publishes valid changes. Checkout refreshes within 5 seconds; existing carts recalculate on their next totals update. Draft promotions stay inactive.</Help>
    </Section>
  </>
}
