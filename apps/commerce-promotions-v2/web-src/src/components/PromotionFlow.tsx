import { ActionButton, Button } from '@react-spectrum/s2'
import { useEffect, useRef, type ReactNode, type FormEvent } from 'react'
import { Modal } from './Modal'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { Stack } from './Layout'
import { Notice } from './ui'

/** Every create/edit flow, cart or catalog, uses these four steps in this order. */
export const FLOW_STEPS = ['Offer', 'Eligibility', 'Schedule', 'Review'] as const

export function PromotionFlow({ title, step, onStep, onContinue, onSubmit, onClose, busy, dirty, actionLabel, children, error,
  inputsLocked = false, actionDisabled = false, secondaryAction, preview }: {
  title: string; step: number; onStep: (step: number) => void; onContinue: () => void
  onSubmit: () => Promise<void>; onClose: () => void; busy: boolean; dirty: boolean
  actionLabel: string; children: ReactNode; error: string
  inputsLocked?: boolean; actionDisabled?: boolean
  secondaryAction?: { label: string; onPress: () => void }
  preview?: ReactNode
}) {
  const steps = FLOW_STEPS
  const panel = useRef<HTMLFieldSetElement>(null)
  useEffect(() => { if (step > 0) panel.current?.focus() }, [step])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (step < 3) onContinue()
    else void onSubmit()
  }
  return <Modal title={title} onClose={onClose} hasChanges={dirty} busy={busy} wide extraWide={!!preview}>{close =>
    <form className="pm-editor pm-flow" onSubmit={submit}>
      <nav aria-label="Promotion creation progress" className="pm-flow-progress">
        <ol>{steps.map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined}>
          <ActionButton isQuiet isDisabled={busy || inputsLocked || index > step} onPress={() => onStep(index)} type="button">
            {index + 1}. {label}
          </ActionButton>
        </li>)}</ol>
      </nav>
      <div className="pm-form-scroll pm-flow-panel">
        <div className={preview ? 'pm-flow-split' : undefined}>
          <Stack>
            <fieldset ref={panel} tabIndex={-1} disabled={busy || inputsLocked} className={style({
              display: 'flex', flexDirection: 'column', rowGap: 16, borderStyle: 'none', padding: 0, margin: 0, minWidth: 0
            })}>{children}</fieldset>
            {error && <Notice variant="negative" live="alert">{error}</Notice>}
          </Stack>
          {preview}
        </div>
      </div>
      <footer className="pm-dialog-footer">
        <Button variant="secondary" type="button" isDisabled={busy} onPress={close}>Cancel</Button>
        {step > 0 && <Button variant="secondary" type="button" isDisabled={busy || inputsLocked} onPress={() => onStep(step - 1)}>Back</Button>}
        {step === 3 && secondaryAction && <Button variant="secondary" type="button" isDisabled={busy || inputsLocked}
          onPress={secondaryAction.onPress}>{secondaryAction.label}</Button>}
        {/* Remount so Continue's click cannot submit the newly rendered Save button. */}
        {step < 3 ? <Button key="continue" variant="accent" type="button" isDisabled={busy} onPress={onContinue}>Continue</Button>
          : <Button key="save" variant="accent" type="submit" isDisabled={busy || actionDisabled}>{busy ? 'Saving...' : actionLabel}</Button>}
      </footer>
    </form>
  }</Modal>
}
