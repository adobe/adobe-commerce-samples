import { Checkbox, Button, Heading } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }
import { FieldGrid, Page, PageHeader, Section, Stack } from './Layout'
import { Notice } from './ui'
import { errorText } from '../errors'
import { Field, Select, Choice } from './SpectrumFields'
import { useState, type ReactNode } from 'react'
import { configSchema, type BusinessConfig } from '../../../src/types/config'
import { businessChoices } from '../../../src/config/business-fields'

/** Store-level settings saved with the workspace. Product data always comes from Commerce. */
export interface SetupData { config: BusinessConfig; currency: string }

const message = (error: unknown) => errorText(error, 'Settings could not be saved.')
const choiceLabel = (value: string) => { const text = value.replaceAll('_', ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1) }
const sectionLabels: Record<string, string> = { general: 'General', stacking_behavior: 'Stacking' }
const configLabels: Record<string, string> = {
  enabled: 'Enable promotions at checkout', execution_mode: 'Execution mode', execution_timeout_ms: 'Evaluation budget (ms)',
  default_stacking_mode: 'Default cart stacking policy',
  allow_shipping_discount_override: 'Allow shipping scope after item scope stops (adapter required)'
}

export function Settings({ setup, busy, connected, onSave, connection, testing, children }: {
  setup: SetupData; busy: boolean; connected: boolean; onSave: (setup: SetupData) => Promise<void>
  /** Connection status section, shown first. */
  connection?: ReactNode
  /** Developer testing tools, shown last. */
  testing?: ReactNode
  /** Campaign behavior sections. */
  children?: ReactNode
}) {
  const [error, setError] = useState('')
  return <Page label="Settings">
    <PageHeader title="Settings" description="Connection and pricing behavior for this store. Prices, categories and attributes always come from Commerce." />
    {error && <Notice variant="negative">{error}</Notice>}
    {connection}
    <Section title="Pricing configuration" label="Business configuration"
      description="Valid saves publish automatically; App Management saves alone do not publish workspace changes.">
      <form key={JSON.stringify(setup.config)} onSubmit={async event => {
        event.preventDefault(); setError('')
        try {
          const values = new FormData(event.currentTarget)
          const raw: Record<string, Record<string, unknown>> = {}
          for (const [section, entries] of Object.entries(setup.config)) {
            raw[section] = Object.fromEntries(Object.entries(entries).map(([key, value]) => {
              const input = values.get(`${section}.${key}`)
              return [key, typeof value === 'boolean' ? values.has(`${section}.${key}`) : typeof value === 'number' ? Number(input) : input]
            }))
          }
          await onSave({ ...setup, config: configSchema.parse(raw) })
        } catch (failure) { setError(message(failure)) }
      }}>
        <fieldset disabled={busy} className={style({ borderStyle: 'none', padding: 0, margin: 0, minWidth: 0 })}><Stack gap="loose">
          {Object.entries(setup.config).map(([section, entries]) => <Stack key={section}>
            <Heading level={3} styles={style({ font: 'title', margin: 0 })}>{sectionLabels[section] ?? choiceLabel(section)}</Heading>
            <FieldGrid>{Object.entries(entries).map(([key, value]) =>
              typeof value === 'boolean' ? <Checkbox key={key} name={`${section}.${key}`} defaultSelected={value}>{configLabels[key]}</Checkbox>
                : businessChoices[key] ? <Select key={key} label={configLabels[key]} name={`${section}.${key}`} defaultValue={String(value)}>
                  {businessChoices[key].map(choice => <Choice key={choice} value={choice}>{choiceLabel(choice)}</Choice>)}
                </Select> : <Field key={key} label={configLabels[key]} name={`${section}.${key}`} type="number" step="any" required defaultValue={String(value)} />
            )}</FieldGrid>
          </Stack>)}
          <div><Button type="submit" variant="accent">{connected ? 'Save business configuration' : 'Apply unsaved configuration'}</Button></div>
        </Stack></fieldset>
      </form>
    </Section>
    {children}
    {testing}
  </Page>
}
