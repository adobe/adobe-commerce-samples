import type { ManagementDocument } from '../db/repositories/management'
import type { Rule } from '../types/rules'
import { promotionApprovalsSchema, type ApprovalRequests, type PromotionApproval, type PromotionApprovals } from '../types/approvals'
import { valueFor } from '../utils'
import { stableHash } from '../hash'
import { ManagementError } from '../runtime/management-error'

export function approvalFingerprint(rule: Rule): string {
  const { status: _status, ...content } = rule
  return stableHash(content)
}

export const approvalPending = (rule: Rule, approval: PromotionApproval | undefined) => !!approval
  && (!approval.approved || approval.fingerprint !== approvalFingerprint(rule))

export function canApprove(rule: Rule, approval: PromotionApproval, email?: string): boolean {
  return rule.status !== 'ARCHIVED' && !approval.approved && approval.fingerprint === approvalFingerprint(rule)
    && !!email && approval.approvers.includes(email.toLowerCase())
}

export function approvalStates(document: ManagementDocument, email?: string) {
  const approvals = promotionApprovalsSchema.parse(document.approvals ?? {})
  return Object.fromEntries(document.rules.flatMap(rule => {
    const approval = valueFor(approvals, rule.id)
    return approval ? [[rule.id, { ...approval, canApprove: canApprove(rule, approval, email) }]] : []
  }))
}

export function updateApprovalRequests(
  document: ManagementDocument, rules: Rule[], changes: ApprovalRequests
): PromotionApprovals {
  const previous = promotionApprovalsSchema.parse(document.approvals ?? {})
  const ids = new Set(rules.map(rule => rule.id))
  if (Object.keys(changes).some(id => !ids.has(id))) {
    throw new ManagementError(400, 'Approval requests must refer to a promotion in this workspace.')
  }
  return Object.fromEntries(rules.flatMap(rule => {
    const old = valueFor(previous, rule.id)
    const approvers = valueFor(changes, rule.id) ?? old?.approvers
    if (!approvers) return []
    const fingerprint = approvalFingerprint(rule)
    const same = old && old.fingerprint === fingerprint && JSON.stringify(old.approvers) === JSON.stringify(approvers)
    return [[rule.id, same ? old : {
      approvers, fingerprint, approved: false
    }]]
  }))
}

export function assertApprovedForActivation(document: Pick<ManagementDocument, 'rules' | 'approvals'>) {
  for (const rule of document.rules) {
    if (rule.status === 'ACTIVE' && approvalPending(rule, valueFor(document.approvals, rule.id))) {
      throw new ManagementError(409, `${rule.description}: approval is pending. Save as Draft or Scheduled until one requested approver approves.`)
    }
  }
}

/** Rules checkout may run: schedules and coupon-controlled drafts awaiting approval are held back. */
export function rulesApprovedToRun(document: Pick<ManagementDocument, 'rules' | 'approvals'>): Rule[] {
  // Schedules and coupon-controlled drafts can execute without another save.
  return document.rules.filter(rule => !(rule.status === 'SCHEDULED' || rule.requires_redemption)
    || !approvalPending(rule, valueFor(document.approvals, rule.id)))
}

export function publishableRules(document: Pick<ManagementDocument, 'rules' | 'approvals'>): Rule[] {
  assertApprovedForActivation(document)
  return rulesApprovedToRun(document)
}
