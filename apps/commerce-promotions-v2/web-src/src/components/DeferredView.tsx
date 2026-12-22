import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react'
import { Help, Notice } from './ui'

export class DeferredView extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Merchant view failed to load or render.', error, info.componentStack)
  }

  render() {
    if (this.state.failed) return <Notice variant="negative" live="alert">
      This view could not be loaded. Save any work in other sections, then reload the app to retry.
    </Notice>
    return <Suspense fallback={<Help>Loading view...</Help>}>
      {this.props.children}
    </Suspense>
  }
}
