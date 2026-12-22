import { ActionButton, Button, Cell, Checkbox, Column, Row, TableBody, TableHeader, TableView } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Section, Stack } from './Layout'
import { Help, Notice } from './ui'
import { errorText } from '../errors'
import { useState } from 'react'
import type { Rule } from '../../../src/types/rules'
import { offerDefinitions, removedOfferType, type PricingOffer } from '../../../src/types/offers'
import { campaignPolicy, campaignWithPolicy, type CampaignPolicy } from '../promotion-form'
import { Modal } from './Modal'
import { Field, Select, Choice } from './SpectrumFields'

function PolicyEditor({ campaign, busy, onSave, onClose }: {
  campaign: Rule | PricingOffer; busy: boolean; onSave: (campaign: Rule | PricingOffer) => Promise<void>; onClose: () => void
}) {
  const [initial] = useState(() => campaignPolicy(campaign))
  const [policy, setPolicy] = useState(initial)
  const [error, setError] = useState('')
  const update = <K extends keyof CampaignPolicy>(key: K, value: CampaignPolicy[K]) => {
    setPolicy(previous => ({ ...previous, [key]: value })); setError('')
  }
  return <Modal title={`Behavior: ${campaign.description}`} onClose={onClose} busy={busy}
    hasChanges={JSON.stringify(initial) !== JSON.stringify(policy)}>{close =>
    <form className="pm-editor" onSubmit={async event => {
      event.preventDefault(); setError('')
      try { await onSave(campaignWithPolicy(campaign, policy)); onClose() }
      catch (failure) { setError(errorText(failure, 'Campaign settings could not be saved.')) }
    }}>
      <div className="pm-form-scroll"><Stack><fieldset disabled={busy} className={style({ borderStyle: 'none', padding: 0, margin: 0, minWidth: 0 })}><Stack>
        <Field label="Priority" type="number" step="1" required value={policy.priority} onChange={value => update('priority', value)} />
        <Help>Lower numbers run first. Equal priorities are ordered by campaign ID.</Help>
        {'kind' in campaign && <>
          <Select label="Discount scope" value={policy.scope} onChange={value => {
            if (value === 'CART' || value === 'ITEM') update('scope', value)
          }}><Choice value="CART">Cart</Choice><Choice value="ITEM">Eligible items</Choice></Select>
          <Select label="Stacking policy" value={policy.stacking} onChange={value => {
            if (value === '' || value === 'ADDITIVE' || value === 'COMPOUND' || value === 'EXCLUSIVE_GLOBAL' || value === 'BEST_VALUE') update('stacking', value)
          }}>
            <Choice value="">Use store default</Choice><Choice value="ADDITIVE">Add discounts</Choice>
            <Choice value="COMPOUND">Compound discounts</Choice><Choice value="EXCLUSIVE_GLOBAL">Exclusive</Choice>
            <Choice value="BEST_VALUE">Best value</Choice>
          </Select>
          <Field label="Exclusive group (optional)" value={policy.exclusiveGroup} onChange={value => update('exclusiveGroup', value)} />
          <Checkbox isSelected={policy.stopAll} isDisabled={busy} onChange={value => update('stopAll', value)}>Stop subsequent cart discount rules</Checkbox>
          <Checkbox isSelected={policy.stopScope} isDisabled={busy} onChange={value => update('stopScope', value)}>Stop subsequent rules in this scope</Checkbox>
        </>}
      </Stack></fieldset>
      <Help>Saving updates this campaign's behavior and publishes valid changes. Its offer, targeting, state and schedule are not changed.</Help>
      {error && <Notice variant="negative" live="alert">{error}</Notice>}</Stack></div>
      <footer className="pm-dialog-footer"><Button variant="secondary" type="button" isDisabled={busy} onPress={close}>Cancel</Button>
        <Button variant="accent" type="submit" isDisabled={busy}>{busy ? 'Saving...' : 'Save behavior'}</Button></footer>
    </form>
  }</Modal>
}

export function CampaignSettings({ campaigns, busy, onSave }: {
  campaigns: (Rule | PricingOffer)[]; busy: boolean
  onSave: (campaign: Rule | PricingOffer) => Promise<void>
}) {
  const [editing, setEditing] = useState<Rule | PricingOffer | null>(null)
  const configurable = campaigns.filter(campaign => !('type' in campaign) || !removedOfferType(campaign.type))
  return <>
    <Section title="Campaign behavior" label="Campaign behavior"
      description="Priority, discount scope and stacking overrides. New promotions use priority 10 and the store-default stacking policy.">
      {!configurable.length ? <Help>Create a promotion first, then configure any behavior overrides here.</Help> : <TableView aria-label="Campaign behavior" overflowMode="wrap" styles={style({ width: 'full' })}>
        <TableHeader>
          <Column isRowHeader>Campaign</Column><Column>Priority</Column><Column>Scope / policy</Column><Column>Actions</Column>
        </TableHeader>
        <TableBody items={configurable}>{campaign => <Row id={campaign.id}>
          <Cell>{campaign.description}</Cell><Cell>{campaign.priority}</Cell>
          <Cell>{'kind' in campaign ? `${campaign.scope} / ${campaign.stacking_mode ?? 'Store default'}` : offerDefinitions[campaign.type].label}</Cell>
          <Cell><ActionButton isQuiet isDisabled={busy} onPress={() => setEditing(campaign)} aria-label={`Configure ${campaign.description}`}>Configure</ActionButton></Cell>
        </Row>}</TableBody>
      </TableView>}
    </Section>
    {editing && <PolicyEditor campaign={editing} busy={busy} onSave={onSave} onClose={() => setEditing(null)} />}
  </>
}
