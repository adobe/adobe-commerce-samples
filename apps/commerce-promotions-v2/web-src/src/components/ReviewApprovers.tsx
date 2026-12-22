import { ActionButton, Checkbox, Tag, TagGroup, TextField } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { useState } from 'react'
import { Stack } from './Layout'
import { Help, Notice } from './ui'
import { addApproverEmail, type ApprovalDraft } from '../promotion-form'

export function ReviewApprovers({ disabled, visible, value, onChange, previouslyRequested }: {
  disabled: boolean; visible: boolean; value: ApprovalDraft; onChange: (value: ApprovalDraft) => void
  previouslyRequested: boolean
}) {
  const [error, setError] = useState('')
  const [input, setInput] = useState('')
  const addApprover = () => {
    if (!input.trim()) return
    try {
      onChange({ ...value, emails: addApproverEmail(value.emails, input) })
      setInput('')
      setError('')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Approver emails could not be added.') }
  }
  return <div hidden={!visible}><Stack>
    <Checkbox isSelected={value.required} isDisabled={disabled || previouslyRequested}
      onChange={required => onChange({ ...value, required })}>Require approver(s)</Checkbox>
    {value.required && <Stack gap="tight">
      <TextField label="Approvers" placeholder="name@example.com" inputMode="email"
        autoComplete="off" value={input} isDisabled={disabled} isInvalid={!!error}
        onChange={next => { setInput(next); setError('') }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            addApprover()
          }
        }}
        description="Enter one email address, then press Enter or Add approver."
        styles={style({ width: 'full', minWidth: 0 })} />
      {error && <Notice variant="negative" live="alert">{error}</Notice>}
      <div><ActionButton type="button" isDisabled={disabled || !input.trim()} onPress={addApprover}>Add approver</ActionButton></div>
      {value.emails.length > 0 && <TagGroup aria-label="Selected approvers" items={value.emails.map(email => ({ id: email }))}
        disabledKeys={disabled ? value.emails : []} onRemove={keys => onChange({ ...value, emails: value.emails.filter(email => !keys.has(email)) })}>
        {item => <Tag id={item.id}>{item.id}</Tag>}
      </TagGroup>}
      <Help>Scheduled promotions can run only after approval and within their scheduled dates.
        Draft promotions and coupon codes still require activation after approval.
        Changing promotion details or approvers requires a new approval. No email notifications are sent.</Help>
      {previouslyRequested && <Help>Approval remains required once requested. Any one requested approver can approve.</Help>}
    </Stack>}
  </Stack></div>
}
