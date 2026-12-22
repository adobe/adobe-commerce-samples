import { ZodError } from 'zod'

const sentence = (text: string) => text ? text.charAt(0).toUpperCase() + text.slice(1) : text
const field = (path: PropertyKey[]) => path.filter(part => typeof part === 'string').join(' ').replaceAll('_', ' ')

function issuesText(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  return issues.slice(0, 5).map(issue => {
    const name = field(issue.path)
    return sentence(name ? `${name}: ${issue.message}` : issue.message)
  }).join(' ') + (issues.length > 5 ? ` (${issues.length - 5} more issues)` : '')
}

/**
 * A human-readable message for any failure shown in the UI. Schema validation errors are
 * summarized as sentences instead of exposing serialized JSON.
 */
export function errorText(failure: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (failure instanceof ZodError) return issuesText(failure.issues)
  if (failure instanceof Error) {
    const message = failure.message.trim()
    if (message.startsWith('[') || message.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(message)
        const issues = Array.isArray(parsed) ? parsed : [parsed]
        if (issues.every(issue => issue && typeof issue === 'object' && 'message' in issue)) {
          return issuesText(issues.map(issue => ({ path: Array.isArray(issue.path) ? issue.path : [], message: String(issue.message) })))
        }
      } catch { /* not serialized issues */ }
    }
    return message || fallback
  }
  return fallback
}
