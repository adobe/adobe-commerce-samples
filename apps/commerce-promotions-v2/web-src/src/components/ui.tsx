import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  ActionMenu, AlertDialog, ButtonGroup, Content, DialogContainer, Heading, IllustratedMessage, InlineAlert, LabeledValue, MenuItem,
  StatusLight, Text
} from '@react-spectrum/s2'
import InfoCircle from '@react-spectrum/s2/icons/InfoCircle'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }

type NoticeVariant = 'informative' | 'positive' | 'notice' | 'negative' | 'neutral'

/**
 * Feedback banner. Errors, warnings and confirmations use Spectrum InlineAlert, which is a live
 * alert. Static informative guidance renders as a non-live callout so it is not announced as an
 * alert every time a page or step appears.
 */
export function Notice({ variant = 'informative', title, children, actions }: {
  variant?: NoticeVariant; title?: string; children?: ReactNode; actions?: ReactNode
  /** @deprecated InlineAlert announces itself; kept for call-site compatibility. */
  live?: 'alert' | 'status'
}) {
  const body = <div className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 16 })}>
    <div className={style({ minWidth: 0, flexGrow: 1, flexBasis: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' })}>{children}</div>
    {actions && <div className={style({ display: 'flex', flexWrap: 'wrap', gap: 8 })}>{actions}</div>}
  </div>
  if (variant === 'informative' || variant === 'neutral') {
    return <div role="note" className={style({
      display: 'flex', alignItems: 'start', gap: 12, padding: 16, borderRadius: 'lg', font: 'body-sm',
      backgroundColor: { variant: { informative: 'informative-subtle', neutral: 'neutral-subtle' } }, color: 'neutral'
    })({ variant })}>
      <InfoCircle aria-hidden />
      <div className={style({ display: 'flex', flexDirection: 'column', rowGap: 4, minWidth: 0, flexGrow: 1 })}>
        {title && <Text styles={style({ font: 'title-sm' })}>{title}</Text>}
        {body}
      </div>
    </div>
  }
  return <InlineAlert variant={variant}>
    {title && <Heading>{title}</Heading>}
    <Content>{body}</Content>
  </InlineAlert>
}

export type Tone = 'positive' | 'informative' | 'notice' | 'negative' | 'neutral'

/** Status shown the same way in every list: a Spectrum status light with a text label. */
export function Status({ tone, children }: { tone: Tone; children: string }) {
  return <StatusLight variant={tone}>{children}</StatusLight>
}

export interface RowAction { key: string; label: string; disabled?: boolean; onAction: () => void }

/** Per-row "more actions" menu. Disabled actions stay visible so merchants can see what exists. */
export function RowActions({ label, actions }: { label: string; actions: RowAction[] }) {
  return <ActionMenu aria-label={label} isQuiet align="end"
    disabledKeys={actions.filter(action => action.disabled).map(action => action.key)}
    onAction={key => actions.find(action => action.key === key)?.onAction()}>
    {actions.map(action => <MenuItem key={action.key} id={action.key}>{action.label}</MenuItem>)}
  </ActionMenu>
}

/** Empty state for lists and search results. */
export function EmptyState({ illustration, title, children, action }: {
  illustration: ReactNode; title: string; children?: ReactNode; action?: ReactNode
}) {
  return <div className={style({ display: 'flex', justifyContent: 'center', paddingY: 32 })}>
    <IllustratedMessage>
      {illustration}
      <Heading>{title}</Heading>
      {children && <Content>{children}</Content>}
      {action && <ButtonGroup>{action}</ButtonGroup>}
    </IllustratedMessage>
  </div>
}

/** Secondary line under a table cell's primary value. */
export function Detail({ children }: { children: ReactNode }) {
  return <Text styles={style({ display: 'block', font: 'body-xs', color: 'neutral-subdued', marginTop: 4 })}>{children}</Text>
}

/** Small supporting copy (help, footnotes) with consistent type. */
export function Help({ children }: { children: ReactNode }) {
  return <Text styles={style({ display: 'block', font: 'body-sm', color: 'neutral-subdued' })}>{children}</Text>
}

/** Read-only summary used by every review step: Spectrum labeled values in a two-column grid. */
export function ReviewList({ items }: { items: (readonly [string, ReactNode] | false | null | undefined)[] }) {
  return <div className={style({
    display: 'grid', gridTemplateColumns: { default: ['1fr'], md: ['1fr', '1fr'] }, gap: 16
  })}>
    {items.flatMap(item => item ? [item] : []).map(([label, value]) =>
      <LabeledValue key={label} label={label} value={<span>{value}</span>} />)}
  </div>
}

export interface ConfirmRequest { title: string; body: ReactNode; confirmLabel: string; destructive?: boolean }

/**
 * Promise-based Spectrum confirmation, replacing window.confirm (which is blocked or unstyled inside the
 * Commerce Admin iframe). Render the returned element once; `await confirm(...)` resolves true only when
 * the primary action is pressed.
 */
export function useConfirm(): [(request: ConfirmRequest) => Promise<boolean>, ReactNode] {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  const resolver = useRef<((confirmed: boolean) => void) | null>(null)
  const settle = (confirmed: boolean) => {
    resolver.current?.(confirmed); resolver.current = null; setRequest(null)
  }
  const confirm = useCallback((next: ConfirmRequest) => new Promise<boolean>(resolve => {
    resolver.current?.(false)
    resolver.current = resolve; setRequest(next)
  }), [])
  const dialog = <DialogContainer onDismiss={() => settle(false)}>
    {request && <AlertDialog title={request.title} variant={request.destructive ? 'destructive' : 'confirmation'}
      primaryActionLabel={request.confirmLabel} cancelLabel="Cancel" autoFocusButton="cancel"
      onPrimaryAction={() => settle(true)} onCancel={() => settle(false)}>{request.body}</AlertDialog>}
  </DialogContainer>
  return [confirm, dialog]
}
