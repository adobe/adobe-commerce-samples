import { createContext, useContext, type ReactNode } from 'react'
import { Heading, Text } from '@react-spectrum/s2'
import { style } from '@react-spectrum/s2/style' with { type: 'macro' }

/** Page body: consistent Spectrum padding, max width and vertical rhythm for every section. */
export function Page({ children, label }: { children: ReactNode; label?: string }) {
  return <main aria-label={label} className={style({
    display: 'flex', flexDirection: 'column', rowGap: 24, boxSizing: 'border-box',
    paddingX: { default: 16, lg: 32 }, paddingY: 24, maxWidth: 1600, marginX: 'auto', width: 'full'
  })}>{children}</main>
}

/** App-wide feedback (connection problems, save results) rendered under every page header. */
export const PageFeedback = createContext<ReactNode>(null)

/** Page title, description and primary actions, aligned the same way on every page. */
export function PageHeader({ title, description, actions, children }: {
  title: string; description?: ReactNode; actions?: ReactNode; children?: ReactNode
}) {
  const feedback = useContext(PageFeedback)
  return <><header className={style({ display: 'flex', flexDirection: 'column', rowGap: 16 })}>
    <div className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'start', justifyContent: 'space-between', gap: 16 })}>
      <div className={style({ display: 'flex', flexDirection: 'column', rowGap: 4, minWidth: 0 })}>
        <Heading level={1} styles={style({ font: 'heading-xl', margin: 0 })}>{title}</Heading>
        {description && <Text styles={style({ font: 'body', color: 'neutral-subdued' })}>{description}</Text>}
      </div>
      {actions && <div className={style({ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' })}>{actions}</div>}
    </div>
    {children}
  </header>{feedback}</>
}

/** A titled content region. Sections are separated by the page's row gap, never by ad-hoc margins. */
export function Section({ title, description, actions, children, label }: {
  title?: string; description?: ReactNode; actions?: ReactNode; children?: ReactNode; label?: string
}) {
  return <section aria-label={label ?? title} className={style({
    display: 'flex', flexDirection: 'column', rowGap: 16, padding: 24, borderRadius: 'lg',
    backgroundColor: 'layer-2', borderWidth: 1, borderStyle: 'solid', borderColor: 'gray-200', minWidth: 0
  })}>
    {(title || actions) && <div className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'start', justifyContent: 'space-between', gap: 16 })}>
      <div className={style({ display: 'flex', flexDirection: 'column', rowGap: 4, minWidth: 0 })}>
        {title && <Heading level={2} styles={style({ font: 'title-lg', margin: 0 })}>{title}</Heading>}
        {description && <Text styles={style({ font: 'body-sm', color: 'neutral-subdued' })}>{description}</Text>}
      </div>
      {actions && <div className={style({ display: 'flex', flexWrap: 'wrap', gap: 8 })}>{actions}</div>}
    </div>}
    {children}
  </section>
}

/** Horizontal row of controls (search, filters) with consistent spacing and wrapping. */
export function Toolbar({ children }: { children: ReactNode }) {
  return <div className={style({ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16 })}>{children}</div>
}

/** Vertical stack for form content inside dialogs and sections. */
export function Stack({ children, gap = 'regular' }: { children: ReactNode; gap?: 'tight' | 'regular' | 'loose' }) {
  return <div className={style({
    display: 'flex', flexDirection: 'column', minWidth: 0,
    rowGap: { gap: { tight: 8, regular: 16, loose: 24 } }
  })({ gap })}>{children}</div>
}

/** Two-column responsive grid for paired form fields. */
export function FieldGrid({ children }: { children: ReactNode }) {
  return <div className={style({
    display: 'grid', gridTemplateColumns: { default: ['1fr'], md: ['1fr', '1fr'] }, gap: 16, alignItems: 'start'
  })}>{children}</div>
}

/** Responsive 4-column executive summary grid for command-center KPIs. */
export function SummaryGrid({ children, label }: { children: ReactNode; label?: string }) {
  return <div role="region" aria-label={label ?? 'Summary metrics'} className={style({
    display: 'grid', gridTemplateColumns: { default: ['1fr'], sm: ['1fr', '1fr'], lg: ['1fr', '1fr', '1fr', '1fr'] }, gap: 16
  })}>{children}</div>
}

/** Compact Spectrum KPI card with title, primary metric, optional badge, and subtitle. */
export function KpiCard({ label, value, detail, badge }: {
  label: string; value: ReactNode; detail?: ReactNode; badge?: ReactNode
}) {
  return <div className={style({
    display: 'flex', flexDirection: 'column', rowGap: 8, padding: 16, borderRadius: 'lg',
    backgroundColor: 'layer-2', borderWidth: 1, borderStyle: 'solid', borderColor: 'gray-200', minWidth: 0
  })}>
    <div className={style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 })}>
      <Text styles={style({ font: 'title-sm', color: 'neutral-subdued' })}>{label}</Text>
      {badge}
    </div>
    <div className={style({ font: 'heading-lg', color: 'neutral' })}>{value}</div>
    {detail && <Text styles={style({ font: 'body-xs', color: 'neutral-subdued' })}>{detail}</Text>}
  </div>
}
