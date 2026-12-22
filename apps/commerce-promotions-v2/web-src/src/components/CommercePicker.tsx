import { ActionButton, ToggleButton } from '@react-spectrum/s2'
import { Field } from './SpectrumFields'
import { useEffect, useState } from 'react'
import type { CommerceEntity, CommerceOption, CommerceSearchResult } from '../../../src/types/commerce-data'
import { commerceSearch, type ConnectionSettings } from '../management'
import { Help, Notice } from './ui'

export function CommercePicker({ entity, label, selected, onChange, settings, available, required = false, single = false, onSelect, disabled = false, allowConfigurable = false }: {
  entity: CommerceEntity; label: string; selected: string[]; onChange: (values: string[]) => void
  settings: ConnectionSettings; available: boolean; required?: boolean; single?: boolean
  onSelect?: (item: CommerceOption) => void; disabled?: boolean; allowConfigurable?: boolean
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<CommerceSearchResult>()
  const [known, setKnown] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selectionKey = JSON.stringify(selected)
  useEffect(() => {
    if (!available || !selected.length) return
    let active = true
    const resolve = async () => {
      for (let offset = 0; active && offset < selected.length; offset += 100) {
        const result = await commerceSearch(settings, entity, '', 1, selected.slice(offset, offset + 100))
        if (active) setKnown(previous => ({ ...previous, ...Object.fromEntries(result.items.map(item => [item.id, item.label])) }))
      }
    }
    void resolve().catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'Selected Commerce entries could not be resolved.') })
    return () => { active = false }
  }, [available, settings, entity, selectionKey])
  useEffect(() => {
    if (!available || !query.trim()) { setData(undefined); setBusy(false); setError(''); return }
    let active = true
    setBusy(true); setError(''); setData(undefined)
    const timer = setTimeout(() => {
      commerceSearch(settings, entity, query.trim(), page).then(result => {
        if (!active) return
        setData(result)
        setKnown(previous => ({ ...previous, ...Object.fromEntries(result.items.map(item => [item.id, item.label])) }))
      }).catch(failure => {
        if (active) setError(failure instanceof Error ? failure.message : 'Commerce data could not be loaded.')
      }).finally(() => { if (active) setBusy(false) })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [available, settings, entity, query, page])
  return <section className="pm-picker" aria-label={label}>
    <Field label={<>{label}{required && ' (required)'}</>} type={"search"} value={query} disabled={!available || disabled} placeholder={available ? `Type a name or ${entity === 'products' ? 'SKU' : 'ID'} to search...` : 'Connect Commerce in Settings to search'} onChange={value => { setQuery(value); setPage(1) }} />
    <div className="pm-picker-selected">{selected.map(value => <ActionButton type={"button"} UNSAFE_className={"pm-picker-chip"} key={value} isDisabled={disabled} aria-label={`Remove selected ${known[value] ?? value}`} onPress={() => onChange(selected.filter(item => item !== value))}>
      {known[value] ?? value} <span aria-hidden="true">x</span>
    </ActionButton>)}</div>
    {error && <Notice variant="negative" live="alert">{error}</Notice>}
    {busy && <Help>Loading live Commerce data...</Help>}
    {available && !query.trim() && <Help>Start typing to search. Nothing is loaded until you search.</Help>}
    {!available && <Help>Live selection requires an authenticated Commerce connection. Existing saved selections are preserved.</Help>}
    {data && <><div className="pm-picker-options">{data.items.map(item => <ToggleButton key={item.id} isSelected={selected.includes(item.id)} isDisabled={disabled || entity === 'products' && (allowConfigurable ? ['bundle', 'grouped'] : ['configurable', 'bundle', 'grouped']).includes(item.productType ?? '')} onPress={() => {
        const exists = selected.includes(item.id)
        onChange(exists ? selected.filter(value => value !== item.id) : single ? [item.id] : [...selected, item.id])
        if (!exists) onSelect?.(item)
      }}>{item.label}{item.price !== undefined && <small>Price: {item.price.toFixed(2)} | {item.productType}</small>}</ToggleButton>)}</div>
      {!data.items.length && <Help>No matching {label.toLowerCase()}.</Help>}
      <div className="pm-picker-pagination"><span>{data.total} matches | Page {data.page}</span>
        <ActionButton type={"button"} isDisabled={disabled || page === 1 || busy} onPress={() => setPage(page - 1)} isQuiet>Previous</ActionButton>
        <ActionButton type={"button"} isDisabled={disabled || page * data.pageSize >= data.total || busy} onPress={() => setPage(page + 1)} isQuiet>Next</ActionButton>
      </div></>}
  </section>
}
