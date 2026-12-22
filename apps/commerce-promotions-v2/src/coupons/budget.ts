import { AppError } from '../errors'
export async function withinCouponBudget<T>(run: (check: () => void) => Promise<T>, budgetMs = 100): Promise<T> {
  const started = performance.now()
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    if (expired || performance.now() - started >= budgetMs) throw new AppError('COUPON_WEBHOOK_BUDGET_EXCEEDED')
  }
  try {
    return await Promise.race([
      run(check).then(value => { check(); return value }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { expired = true; reject(new AppError('COUPON_WEBHOOK_BUDGET_EXCEEDED')) }, budgetMs)
      })
    ])
  } finally { clearTimeout(timer) }
}
