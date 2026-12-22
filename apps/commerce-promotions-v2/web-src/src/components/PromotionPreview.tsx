import { useEffect, useState } from 'react'
import { Button, Cell, Column, Disclosure, DisclosurePanel, DisclosureTitle, Row, TableBody, TableHeader, TableView, Text } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { FieldGrid, Page, PageHeader, Section, Stack } from './Layout'
import { Help, Notice, ReviewList, Status } from './ui'
import { errorText } from '../errors'
import type { ManagerState } from '../../../src/types/management'
import type { CommerceOption } from '../../../src/types/commerce-data'
import { loadPreviewProducts, previewLines, previewPromotions } from '../promotion-preview'
import { localDateTime, productVariants, type ConnectionSettings } from '../management'
import { CommercePicker } from './CommercePicker'
import { isRuleActive } from '../../../src/engine/staging-evaluator'
import { Field, Select, Choice } from './SpectrumFields'

interface PreviewLine {
  sku: string
  parentSku?: string
  quantity: string
  variants?: CommerceOption[]
  variantsLoading?: boolean
  variantsError?: string
}

export function PromotionPreview({ state, settings, commerceAvailable }: {
  state: ManagerState | null; settings: ConnectionSettings; commerceAvailable: boolean
}) {
  const [time, setTime] = useState(localDateTime(new Date().toISOString()))
  const [lines, setLines] = useState<PreviewLine[]>([{ sku: '', quantity: '1' }])
  const [group, setGroup] = useState('0')
  const [customer, setCustomer] = useState('')
  const [storeView, setStoreView] = useState(String(state?.storeId ?? ''))
  const [result, setResult] = useState<ReturnType<typeof previewPromotions>>()
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  useEffect(() => { setResult(undefined); setError('') }, [state])
  const clear = () => { setResult(undefined); setError('') }
  const format = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: state?.currency || 'USD' }).format(value)
  return <Page label="Preview promotions">
    <PageHeader title="Preview promotions" description="Test the saved workspace at a date and time with live Commerce prices and the real pricing engine. Nothing is published and no shopper cart is changed." />
    {!state ? <Notice variant="informative">Connect a saved workspace to preview its promotions.</Notice> : <>
      <Section title="Preview context" description={`Store ${state.storeId} · ${state.currency} · Saved workspace version ${state.version}`}>
        <form onSubmit={async event => {
          event.preventDefault()
          const chosen = lines.map(line => ({ sku: line.sku, ...(line.parentSku ? { parentSku: line.parentSku } : {}), quantity: Number(line.quantity) }))
          setRunning(true); setError(''); setResult(undefined)
          try {
            previewLines(chosen, group, customer)
            const live = await loadPreviewProducts(settings, chosen, group)
            setResult(previewPromotions(state, time, chosen, group, customer, live, Number(storeView) || state.storeId))
          } catch (failure) { setError(errorText(failure, 'Preview failed.')) }
          finally { setRunning(false) }
        }}><fieldset disabled={running} className={style({ borderStyle: 'none', padding: 0, margin: 0, minWidth: 0 })}><Stack>
          <FieldGrid>
            <Field label="Preview date and time (local)" type="datetime-local" required value={time} onChange={value => { setTime(value); clear() }} />
            {state.stores.length > 0 && <Select label="Store view" value={storeView || String(state.storeId)} onChange={value => { setStoreView(value); clear() }}>
              {state.stores.map(view => <Choice key={view.id} value={String(view.id)}>{`${view.websiteName} › ${view.storeName} › ${view.name}`}</Choice>)}
            </Select>}
          </FieldGrid>
          {lines.map((line, index) => <div className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16 })} key={index}>
            <div className={style({ flexGrow: 1, minWidth: 192 })}><CommercePicker entity="products" label={`Product ${index + 1}`} single allowConfigurable
              selected={line.parentSku ? [line.parentSku] : line.sku ? [line.sku] : []} settings={settings} available={commerceAvailable} disabled={running}
              onChange={selected => {
                if (!selected.length) {
                  setLines(previous => previous.map((item, position) => position === index ? { quantity: item.quantity, sku: '' } : item))
                  clear()
                }
              }}
              onSelect={item => {
                clear()
                if (item.productType === 'configurable') {
                  const parentSku = item.sku ?? item.id
                  setLines(previous => previous.map((entry, position) => position === index
                    ? { quantity: entry.quantity, sku: '', parentSku, variantsLoading: true, variantsError: '' } : entry))
                  void productVariants(settings, parentSku).then(variants => {
                    setLines(previous => previous.map((entry, position) => position === index && entry.parentSku === parentSku
                      ? {
                        ...entry, variantsLoading: false, variants,
                        sku: variants.length === 1 ? (variants[0]?.sku ?? variants[0]?.id ?? '') : '',
                        variantsError: variants.length ? '' : 'No variants found for this configurable product.'
                      } : entry))
                  }).catch(failure => {
                    setLines(previous => previous.map((entry, position) => position === index && entry.parentSku === parentSku
                      ? { ...entry, variantsLoading: false, variantsError: errorText(failure, 'Could not load variants.') } : entry))
                  })
                } else {
                  setLines(previous => previous.map((entry, position) => position === index
                    ? { quantity: entry.quantity, sku: item.sku ?? item.id } : entry))
                }
              }} /></div>
            {line.parentSku && (line.variantsLoading ? <Help>Loading variants...</Help>
              : line.variantsError ? <Notice variant="negative">{line.variantsError}</Notice>
              : line.variants?.length ? <div className={style({ minWidth: 220 })}>
                <Select label={`Variant ${index + 1}`} required value={line.sku}
                  onChange={sku => { setLines(previous => previous.map((item, position) => position === index ? { ...item, sku } : item)); clear() }}>
                  <Choice key="" value="">Choose a variant...</Choice>
                  {line.variants.map(variant => <Choice key={variant.id} value={variant.sku ?? variant.id}>{variant.label}</Choice>)}
                </Select>
              </div> : null)}
            <div className={style({ width: 160 })}><Field label={`Quantity ${index + 1}`} type="number" min={0.001} max={1000000} step="any" required value={line.quantity}
              onChange={quantity => { setLines(previous => previous.map((item, position) => position === index ? { ...item, quantity } : item)); clear() }} /></div>
            <Button type="button" variant="secondary" isDisabled={lines.length === 1}
              onPress={() => { setLines(previous => previous.filter((_, position) => position !== index)); clear() }}>Remove product {index + 1}</Button>
          </div>)}
          <div><Button type="button" variant="secondary" isDisabled={lines.length >= 50}
            onPress={() => { setLines(previous => [...previous, { sku: '', quantity: '1' }]); clear() }}>Add product</Button></div>
          <Disclosure isQuiet><DisclosureTitle>Customer eligibility</DisclosureTitle><DisclosurePanel><Stack>
            <Help>Use Commerce identifiers to test customer targeting. Group 0 represents a guest.</Help>
            <FieldGrid>
              <Field label="Customer group ID" value={group} onChange={value => { setGroup(value); clear() }} />
              <Field label="Customer ID (optional)" value={customer} onChange={value => { setCustomer(value); clear() }} />
            </FieldGrid>
          </Stack></DisclosurePanel></Disclosure>
          <div><Button type="submit" variant="accent" isPending={running}>Run preview</Button></div>
        </Stack></fieldset></form>
      </Section>
      {error && <Notice variant="negative">{error}</Notice>}
      {result && <Section title="Predicted merchandise totals" label="Preview result">
        <ReviewList items={[
          ['Subtotal at Commerce prices', format(result.subtotal)], ['Promotion discounts', format(result.discount)],
          ['Total before tax and shipping', format(result.total)]
        ]} />
        {!!result.promotions.length && <ul className={style({ margin: 0, paddingStart: 24 })}>
          {result.promotions.map(promotion => <li key={promotion.id}>{promotion.description}: {format(promotion.amount)}</li>)}</ul>}
        <Help>{result.notice}</Help>
      </Section>}
      {result?.storefront && <Section title="How shoppers see this" description="Preview of the storefront Product card, Mini-cart, and Full cart from the same checkout and GraphQL engines.">
        <div className="pm-sf-grid">
          <div className="pm-sf-surface" aria-label="Product card preview">
            <div className="pm-sf-header">
              <h3>Product card</h3>
              <span className="pm-sf-pill">{result.storefront.lines.length} {result.storefront.lines.length === 1 ? 'item' : 'items'}</span>
            </div>
            <div className="pm-sf-body">
              {result.storefront.lines.map(line => <div className="pm-sf-product" key={line.itemId}>
                <div className="pm-sf-thumb" aria-hidden="true">{line.sku.slice(0, 4).toUpperCase()}</div>
                <div>
                  <div className="pm-sf-title">{line.name}</div>
                  <div className="pm-sf-sku">{line.sku}</div>
                  <div className="pm-sf-price">{format(line.unitPrice)}</div>
                  {line.badges.length > 0 ? <ul className="pm-sf-badges">
                    {line.badges.map(badge => <li className="pm-sf-badge" key={badge.id}>{badge.summary}</li>)}
                  </ul> : <Help>No product-specific promotion badge</Help>}
                </div>
              </div>)}
              <div className="pm-sf-summary">
                <div className="pm-sf-cta" aria-hidden="true">Add to Cart</div>
              </div>
            </div>
          </div>
          <div className="pm-sf-surface" aria-label="Mini-cart preview">
            <div className="pm-sf-header">
              <h3>Mini-cart</h3>
              <span className="pm-sf-pill">{result.storefront.lines.reduce((sum, l) => sum + l.quantity, 0)} in bag</span>
            </div>
            <div className="pm-sf-body">
              {result.storefront.lines.map(line => <div key={line.itemId} className="pm-sf-row pm-sf-row-divider">
                <span><strong>{line.quantity} ×</strong> {line.name}</span>
                <span>{line.discount > 0 ? <><span className="pm-sf-strike">{format(line.rowTotal)}</span><strong>{format(line.netTotal)}</strong></> : <strong>{format(line.rowTotal)}</strong>}</span>
              </div>)}
              {result.storefront.approaching.slice(0, 2).map(item => (
                <div key={item.promotion.id} className="pm-sf-callout">{item.message}</div>
              ))}
              <div className="pm-sf-summary">
                {result.discount > 0 && <div className="pm-sf-row pm-sf-savings">
                  <span>Promotions</span><span>-{format(result.discount)}</span>
                </div>}
                <div className="pm-sf-row pm-sf-total">
                  <span>Estimated subtotal</span><span>{format(result.total)}</span>
                </div>
                <div className="pm-sf-cta" aria-hidden="true">Proceed to Checkout</div>
              </div>
            </div>
          </div>
          <div className="pm-sf-surface" aria-label="Full cart preview">
            <div className="pm-sf-header">
              <h3>Full cart</h3>
              <span className="pm-sf-pill">Order summary</span>
            </div>
            <div className="pm-sf-body">
              {result.storefront.lines.map(line => <div key={line.itemId} className="pm-sf-row-divider">
                <div className="pm-sf-row">
                  <strong>{line.name}</strong>
                  <strong>{format(line.netTotal)}</strong>
                </div>
                <div className="pm-sf-sku">{line.sku} · Qty {line.quantity} × {format(line.unitPrice)}</div>
                {line.discount > 0 && <span className="pm-sf-savings-pill">Saved {format(line.discount)}</span>}
              </div>)}
              {result.promotions.map(promo => <div key={promo.id} className="pm-sf-row pm-sf-savings">
                <span>{promo.description}</span><span>-{format(promo.amount)}</span>
              </div>)}
              {result.storefront.earnedNextOrder.map(reward => (
                <div key={reward.id} className="pm-sf-reward-banner">Earns voucher: {reward.summary}</div>
              ))}
              <div className="pm-sf-summary">
                <div className="pm-sf-row"><span>Merchandise subtotal</span><span>{format(result.subtotal)}</span></div>
                <div className="pm-sf-row pm-sf-savings"><span>Promotion savings</span><span>-{format(result.discount)}</span></div>
                <div className="pm-sf-row pm-sf-total"><span>Cart total (excl. tax &amp; shipping)</span><span>{format(result.total)}</span></div>
              </div>
            </div>
          </div>
        </div>
      </Section>}
      <Section title={result ? 'Why each promotion did or did not apply' : 'At this date and time'}>
        {!state.rules.length && !state.offers.length ? <Help>No promotions in the saved workspace.</Help>
          : <TableView aria-label="Promotion eligibility at this date and time" overflowMode="wrap" styles={style({ width: 'full' })}>
            <TableHeader><Column isRowHeader>Promotion</Column><Column>{result ? 'Result for this cart' : 'Preview eligibility'}</Column></TableHeader>
            <TableBody items={result?.explanations.length ? result.explanations : [...state.rules, ...state.offers].map(promotion => ({
              id: promotion.id, description: promotion.description, applied: false,
              reason: promotion.requires_redemption ? 'Requires an authorized coupon' : isRuleActive(promotion, Date.parse(time))
                ? 'Within active time window; run the preview to check cart conditions' : 'Outside active state or time window'
            }))}>{promotion => <Row id={promotion.id}>
              <Cell>{promotion.description}</Cell>
              <Cell>{result ? <Status tone={promotion.applied ? 'positive' : 'neutral'}>{promotion.reason}</Status> : <Text>{promotion.reason}</Text>}</Cell>
            </Row>}</TableBody>
          </TableView>}
      </Section>
    </>}
  </Page>
}
