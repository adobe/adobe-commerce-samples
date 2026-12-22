import { useEffect, useState } from 'react'
import { Button, Cell, Column, ProgressCircle, Row, TableBody, TableHeader, TableView, Text } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { dashboardRequest, type ConnectionSettings } from '../management'
import type { DashboardResponse } from '../../../src/types/dashboard'
import { KpiCard, Page, PageHeader, Section, SummaryGrid } from './Layout'
import { Detail, Help, Notice, ReviewList, Status } from './ui'

export function Analytics({ settings, connected }: { settings: ConnectionSettings; connected: boolean }) {
  const [data, setData] = useState<DashboardResponse>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    setData(undefined)
    setError('')
    if (!connected) return
    setBusy(true)
    void dashboardRequest(settings)
      .then(result => { if (active) setData(result) })
      .catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'Reporting could not be loaded.') })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [connected, settings, refresh])

  const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: data?.currency || 'USD' }).format(value)
  const orders = data?.orders.result.status === 'COMPLETE' ? data.orders.result.data : undefined
  const linked = data?.couponLinkedOrders.result.status === 'COMPLETE' ? data.couponLinkedOrders.result.data : undefined
  const reservations = data?.reservations.result.status === 'COMPLETE' ? data.reservations.result.data : undefined
  const usage = data?.usageCapacity.result.status === 'COMPLETE' ? data.usageCapacity.result.data : undefined
  const performance = data?.promotionPerformance.result.status === 'COMPLETE' ? data.promotionPerformance.result.data : undefined
  const nextOrderRewards = data?.nextOrderRewards?.result.status === 'COMPLETE' ? data.nextOrderRewards.result.data : undefined

  return <Page label="Promotion analytics">
    <PageHeader title="Analytics"
      description="14-day store order totals, per-promotion discount attribution, and persisted coupon usage."
      actions={<Button variant="secondary" type="button" isDisabled={!connected || busy}
        onPress={() => setRefresh(previous => previous + 1)}>Refresh analytics</Button>} />

    {!connected && <Notice variant="informative">Connect your saved workspace to view reporting.</Notice>}
    {busy && <div className={style({ display: 'flex', alignItems: 'center', gap: 12, paddingY: 16 })}>
      <ProgressCircle aria-label="Loading store reporting" isIndeterminate size="S" />
      <Text styles={style({ font: 'body-sm', color: 'neutral-subdued' })}>Loading store reporting...</Text>
    </div>}
    {error && <Notice variant="negative">{error}</Notice>}

    {data && <>
      <Help>Store {data.storeId} · {data.currency} · Updated {new Date(data.asOf).toLocaleString()} · 14-day window in UTC (today is partial)</Help>

      <SummaryGrid label="Reporting summary">
        <KpiCard label="Merchandise net revenue"
          value={orders ? money(orders.totals.merchandiseNetRevenue) : 'Unavailable'}
          badge={<Status tone={orders ? 'positive' : 'notice'}>{orders ? `${orders.totals.orderCount} orders` : 'Incomplete'}</Status>}
          detail="Store orders; tax and shipping excluded" />
        <KpiCard label="Order discounts"
          value={orders ? money(orders.totals.discountAmount) : 'Unavailable'}
          badge={<Status tone="informative">Discounts</Status>}
          detail="Native order discount amounts" />
        <KpiCard label="Coupon-linked orders"
          value={linked ? linked.totals.orderCount : 'Unavailable'}
          badge={<Status tone={linked ? 'positive' : 'notice'}>{linked ? money(linked.totals.merchandiseNetRevenue) : 'Incomplete'}</Status>}
          detail="Orders with committed App Builder coupons" />
        <KpiCard label="Held coupon capacity"
          value={usage ? usage.held : 'Unavailable'}
          badge={<Status tone={usage ? 'informative' : 'notice'}>{usage ? `${usage.committed} committed` : 'Incomplete'}</Status>}
          detail="Initialized ledger only; includes protected fences" />
      </SummaryGrid>

      {[data.orders.result, data.couponLinkedOrders.result, data.reservations.result, data.usageCapacity.result, data.promotionPerformance.result]
        .filter(result => result.status === 'INCOMPLETE').map((result, index) =>
          <Notice key={index} variant="notice">{result.status === 'INCOMPLETE' && result.reason}</Notice>)}

      <Section title="Promotion performance"
        description={performance ? `${performance.recordedOrders} recorded ${performance.recordedOrders === 1 ? 'order' : 'orders'} in the 14-day window` : 'Per-promotion attribution'}>
        {!performance ? <Help>Per-promotion attribution is unavailable for this read.</Help>
          : !performance.promotions.length ? <Help>No order promotion decisions have been recorded in the last 14 days.</Help>
            : <TableView aria-label="Promotion performance" overflowMode="wrap" styles={style({ width: 'full' })}>
              <TableHeader>
                <Column id="promotion" isRowHeader minWidth={220}>Promotion</Column>
                <Column id="scope" minWidth={100}>Scope</Column>
                <Column id="orders" minWidth={100}>Orders</Column>
                <Column id="coupons" minWidth={120}>Coupon orders</Column>
                <Column id="discount" minWidth={140} align="end">Discount cost</Column>
              </TableHeader>
              <TableBody items={performance.promotions}>
                {item => <Row id={item.promotionId}>
                  <Cell><Text>{item.description}</Text><Detail>{item.promotionId}</Detail></Cell>
                  <Cell><Status tone="informative">{item.scope === 'CART' ? 'Cart' : 'Catalog'}</Status></Cell>
                  <Cell>{item.orderCount}</Cell>
                  <Cell>{item.couponOrderCount}</Cell>
                  <Cell>{money(item.discountAmount)}</Cell>
                </Row>}
              </TableBody>
            </TableView>}
      </Section>

      <Section title="Revenue and discount history"
        description={`${data.definitions.revenue}. Canceled orders are excluded. Coupon-linked revenue is a subset, not incremental revenue.`}>
        {orders ? <TableView aria-label="14-day revenue and discount history" overflowMode="wrap" styles={style({ width: 'full' })}>
          <TableHeader>
            <Column id="date" isRowHeader minWidth={120}>UTC date</Column>
            <Column id="orders" minWidth={90}>Orders</Column>
            <Column id="revenue" minWidth={150}>Net merchandise</Column>
            <Column id="discounts" minWidth={130}>Discounts</Column>
            <Column id="couponRevenue" minWidth={160} align="end">Coupon-linked net</Column>
          </TableHeader>
          <TableBody items={orders.daily}>
            {day => {
              const linkedDay = linked?.daily.find(item => item.date === day.date)
              return <Row id={day.date}>
                <Cell>{day.date}</Cell>
                <Cell>{day.orderCount}</Cell>
                <Cell>{money(day.merchandiseNetRevenue)}</Cell>
                <Cell>{money(day.discountAmount)}</Cell>
                <Cell>{linkedDay ? money(linkedDay.merchandiseNetRevenue) : 'Unavailable'}</Cell>
              </Row>
            }}
          </TableBody>
        </TableView> : <Help>Order reporting is unavailable for this read.</Help>}
      </Section>

      <Section title="Coupon lifecycle"
        description="All persisted dates. A fenced reservation is protected for order verification and is not automatically released.">
        {reservations ? <ReviewList items={Object.entries(reservations.phases).map(([phase, count]) => [
          phase.toLowerCase().replaceAll('_', ' '), String(count)
        ] as const)} /> : <Help>Reservation counts are unavailable.</Help>}
        {usage && <Help>Initialized codes: {usage.initializedCodes} · Committed capacity: {usage.committed} · Unclaimed capacity: {usage.available}</Help>}
        <Help>{data.usageCapacity.coverage}. {data.definitions.consistency}.</Help>
      </Section>

      {nextOrderRewards && <Section title="Next-order rewards"
        description="Post-purchase single-use vouchers across all persisted dates.">
        <ReviewList items={[
          ['Active issued', String(nextOrderRewards.issuedCount)],
          ['Redeemed', String(nextOrderRewards.redeemedCount)],
          ['Expired', String(nextOrderRewards.expiredCount)],
          ['Revoked (cancelled)', String(nextOrderRewards.revokedCount)],
          ['Outstanding fixed value', money(nextOrderRewards.outstandingAmount)]
        ]} />
      </Section>}
    </>}
  </Page>
}
