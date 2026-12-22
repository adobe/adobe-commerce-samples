import { Checkbox } from '@react-spectrum/s2'
import type { StoreView } from '../../../src/types/scope'
import { group, scopeFilterOptions, type ScopeFilter } from '../scope'
export { inScopeFilter, promotionScopeLabel, scopeFields, scopeFromViews, selectedViews, validateScope } from '../scope'
import { Select, Choice } from './SpectrumFields'
import { Help } from './ui'

/** Website → store → store view checkbox tree. `websiteOnly` hides stores and store views (native Commerce rules). */
export function ScopePicker({ stores, selected, onChange, currency, websiteOnly = false, disabled = false }: {
  stores: readonly StoreView[]; selected: readonly number[]; onChange: (views: number[]) => void
  currency: string; websiteOnly?: boolean; disabled?: boolean
}) {
  if (!stores.length) return null
  const chosen = new Set(selected)
  const toggle = (views: readonly StoreView[], on: boolean) => onChange(on
    ? [...new Set([...selected, ...views.map(view => view.id)])]
    : selected.filter(id => !views.some(view => view.id === id)))
  const box = (label: string, views: readonly StoreView[], level: number) => {
    const count = views.filter(view => chosen.has(view.id)).length
    const foreign = views[0]!.currency !== currency
    return <div key={`${level}:${views.map(view => view.id).join(',')}`} style={{ paddingInlineStart: level * 24 }}>
      <Checkbox isSelected={count === views.length} isIndeterminate={count > 0 && count < views.length}
        isDisabled={disabled || foreign && count === 0} onChange={on => toggle(views, on)}>
        {label}{foreign ? ` (${views[0]!.currency})` : ''}
      </Checkbox>
    </div>
  }
  return <fieldset className="pm-scope" aria-label="Where it applies">
    <legend className="pm-scope-legend">Where it applies</legend>
    {group(stores, view => view.websiteId).map(website => <div key={website[0]!.websiteId} role="group" aria-label={website[0]!.websiteName}>
      {box(website[0]!.websiteName, website, 0)}
      {!websiteOnly && group(website, view => view.storeId).map(store => <div key={store[0]!.storeId}>
        {box(store[0]!.storeName, store, 1)}
        {store.map(view => box(view.name, [view], 2))}
      </div>)}
    </div>)}
    <Help>{websiteOnly ? 'Commerce applies this to whole websites.' : 'Choose whole websites, stores or individual store views.'} Websites
      using a currency other than {currency} can't be chosen, because amounts are in {currency}.</Help>
  </fieldset>
}

export function ScopeFilterSelect({ stores, value, onChange }: { stores: readonly StoreView[]; value: ScopeFilter; onChange: (value: ScopeFilter) => void }) {
  if (!stores.length) return null
  return <Select label="Scope" value={value} onChange={onChange} className="pm-filter">
    {scopeFilterOptions(stores).map(option => <Choice key={option.value} value={option.value}>{option.label}</Choice>)}
  </Select>
}

