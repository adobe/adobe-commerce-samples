import * as z from 'zod'

export const approverEmailsSchema = z.array(z.string().trim().pipe(z.email()).transform(email => email.toLowerCase()))
  .min(1).max(100).transform(emails => [...new Set(emails)].sort())

export const promotionApprovalSchema = z.object({
  approvers: approverEmailsSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  approved: z.boolean(),
  approvedBy: z.string().trim().min(1).optional(),
  approvedAt: z.iso.datetime({ offset: true }).optional()
}).strict().refine(value => value.approved === (value.approvedAt !== undefined), {
  message: 'Approval time is required only when the promotion is approved.', path: ['approvedAt']
}).refine(value => value.approved === (value.approvedBy !== undefined), {
  message: 'Approving user is required only when the promotion is approved.', path: ['approvedBy']
})

export const promotionApprovalsSchema = z.record(z.string().min(1).max(100), promotionApprovalSchema)
export const approvalRequestsSchema = z.record(z.string().min(1).max(100), approverEmailsSchema)
export const promotionApprovalStateSchema = promotionApprovalSchema.safeExtend({ canApprove: z.boolean() })

export type PromotionApproval = z.infer<typeof promotionApprovalSchema>
export type PromotionApprovalState = z.infer<typeof promotionApprovalStateSchema>
export type PromotionApprovals = z.infer<typeof promotionApprovalsSchema>
export type ApprovalRequests = z.infer<typeof approvalRequestsSchema>
