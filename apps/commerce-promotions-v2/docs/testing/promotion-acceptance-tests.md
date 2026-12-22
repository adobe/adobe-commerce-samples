# Promotion acceptance tests

## Purpose and execution record

Shareable manual scenarios and an automation specification for the promotion
cases exercised during sandbox testing on **2026-11-18 and 2026-11-19**.
The [machine-readable cases](./promotion-acceptance-tests.json) contain the same
case IDs, fixture references, actions, and monetary assertions.
They are a specification, **not an implemented live-test runner**. The CI-safe
regression suite below now executes their backend assertions with fixtures.

### CI-safe automated regressions

Run **`npm run test:acceptance`**. It runs the recorded backend scenarios,
native catalog API contract tests, promotion-display contract tests and the
existing Playwright merchant UI fixture suite. No sandbox credentials, promotions,
cart mutations, deployments or orders are used.

- **TEST-01 through TEST-33:** Real evaluator execution checks the specified
  amounts, SKU targeting, emitted discount patches, allocation conservation,
  quantity changes, lifecycle, boundaries and composition. Native catalog prices
  are supplied as authoritative quote fixtures, not calculated or propagated by
  this app. Existing native API tests separately check disabled creation,
  scoped activation/deactivation and write contracts.
- **TEST-36 through TEST-45:** Real shopper coupon action, ledger, reconciliation
  and authorization run against isolated database/native-cart fixtures. Checks
  cover apply/remove retries, eligibility, invalid additional codes, suspension,
  reactivation and their financial effects. TEST-45 runs as an automated regression
  without changing its historical manual no-repeat disposition.
- **TEST-26–32 and TEST-46–48:** Skipped since the app stopped keeping product
  data: Commerce owns unit/quantity-tier pricing, family pricing and product fees.
  Their reasons are listed in `ci_automation.skipped_cases`; recorded results are
  kept as history.
- **TEST-34/35:** Explicitly skipped because they were deferred/retired, not
  confirmed manual scenarios. They are not manufactured automated passes.

**Coverage limits:** The runner does not implement native propagation waits,
merchant-to-live-storefront transport, or real mini/full-cart rendering. Literal
cart-message, mini-cart-message, equal-price-strikethrough and fee-row visibility
assertions are outside this backend runner; the merchant fixture browser suite
is not a substitute for those shopper assertions. Promotion-display response
amounts/allocations are checked separately against the real display builder.
TEST-08 runs only its post-mutation backend assertions; refresh-only native
repricing remains an explicit Jest todo. The deferred shipping-TBD issue is unchanged. Tests do
not certify latency, order persistence or nontrivial family UOM conversion.

These automated results do not overwrite the tester-reported results below.

Results below are shopper observations reported by the tester, not independently
captured browser assertions or a certification of the tenant. No orders were
placed. Existing unit and fixture-based browser tests are separate evidence.

| Case | Scenario | Recorded result |
| --- | --- | --- |
| TEST-01 | Automatic cart discount on one eligible item | Passed, tester reported |
| TEST-02 | Quantity recalculation and refresh idempotence | Passed, tester reported |
| TEST-03 | Cart discount excludes unrelated product | Passed, tester reported |
| TEST-04 | Removing eligible items removes the discount | Passed, tester reported |
| TEST-05 | Cart promotion enable/disable lifecycle | Passed, tester reported |
| TEST-06 | Native catalog pricing without a second cart discount | Passed for cart pricing, tester reported |
| TEST-07 | Native catalog rule excludes unrelated product | Passed, tester reported |
| TEST-08 | Native catalog disable lifecycle | Passed after cart mutation; refresh-only repricing limitation |
| TEST-09 | Intentional catalog + cart discount stacking | Passed, tester reported |
| TEST-10 | Disabling cart discount preserves catalog pricing | Passed, tester reported on 2026-11-19 |
| TEST-11 | Automatic fixed-amount cart discount | Passed, tester reported on 2026-11-19 |
| TEST-12 | Fixed discount quantity and refresh idempotence | Passed, tester reported on 2026-11-19 |
| TEST-13 | Fixed discount below minimum spend | Passed, tester reported on 2026-11-19 |
| TEST-14 | Fixed discount at exact minimum spend | Passed, tester reported on 2026-11-19 |
| TEST-15 | Fixed discount one cent below minimum spend | Passed, tester reported on 2026-11-19 |
| TEST-16 | Fixed discount capped at merchandise value | Passed, tester reported on 2026-11-19 |
| TEST-17 | Spend-tier discount selects first qualifying tier | Passed, tester reported on 2026-11-19 |
| TEST-18 | Highest qualifying spend tier replaces lower tier | Passed, tester reported on 2026-11-19 |
| TEST-19 | Dropping below all spend tiers removes discount | Passed, tester reported on 2026-11-19 |
| TEST-20 | BOGO below required eligible bundle quantity | Passed, tester reported on 2026-11-19 |
| TEST-21 | BOGO one complete bundle and refresh idempotence | Passed, tester reported on 2026-11-19 |
| TEST-22 | Incomplete second BOGO bundle stays paid | Passed, tester reported on 2026-11-19 |
| TEST-23 | Repeated complete BOGO bundles | Passed, tester reported on 2026-11-19 |
| TEST-24 | Percentage discount applies only to paid BOGO remainder | Passed, tester reported on 2026-11-19 |
| TEST-25 | Disabling BOGO retains independent percentage discount | Passed, tester reported on 2026-11-19 |
| TEST-26 | Highest qualifying UOM quantity tier | Passed with line-discount presentation, tester reported on 2026-11-19 |
| TEST-27 | Dropping quantity selects lower UOM tier | Passed, tester reported on 2026-11-19 |
| TEST-28 | Below all quantity tiers restores regular pricing | Passed, tester reported on 2026-11-19 |
| TEST-29 | Exact first quantity threshold qualifies | Passed, tester reported on 2026-11-19 |
| TEST-30 | Exact higher quantity threshold qualifies | Passed, tester reported on 2026-11-19 |
| TEST-31 | Percentage discount follows quantity-tier savings | Passed, tester reported on 2026-11-19 |
| TEST-32 | Disabling quantity tiers retains percentage discount | Passed, tester reported on 2026-11-19 |
| TEST-33 | Native catalog fixed discount per unit | Passed, tester reported on 2026-11-19 |
| TEST-34 | Native catalog fixed final unit price | Deferred; isolated targeting required, rule not created |
| TEST-35 | Native catalog final price as percentage of regular price | Retired by tester decision; not executed to a confirmed result |
| TEST-36 | Shared coupon gates a plan-only percentage discount | Passed, tester reported on 2026-11-19 |
| TEST-37 | Removing a coupon removes its discount | Passed, tester reported on 2026-11-19 |
| TEST-38 | Reapplying the same coupon after removal | No duplicate discount confirmed; non-blocking repeat-apply feedback observation |
| TEST-39 | Plan-only coupon rejects a battery-only cart | Passed, tester reported on 2026-11-19; cart latency noted separately |
| TEST-40 | Coupon becomes eligible after adding a matching product | Passed, tester reported on 2026-11-19 |
| TEST-41 | Invalid code preserves an already-applied valid coupon | Passed, tester reported on 2026-11-19 |
| TEST-42 | Suspended coupon group blocks new application | Passed, tester reported on 2026-11-19 |
| TEST-43 | Reactivated coupon group accepts its original code | Passed, tester reported on 2026-11-19 |
| TEST-44 | Suspending a group revokes its already-applied coupon | Passed, tester reported on 2026-11-19 |
| TEST-45 | Shared coupon authorizes a fixed-amount discount | Already covered; do not repeat, see coverage review |
| TEST-46 | Hazardous-packaging fee on an eligible product | Partially confirmed; fee included in total, fee row/message missing |
| TEST-47 | Different SKUs jointly qualify for family-volume pricing | Passed for shared-family threshold and fallback; tester confirmed |
| TEST-48 | Pallet fee rounds up at a started-pallet boundary | Fee behavior works, tester reported; separate fee row/message missing |

TEST-01 and TEST-06 below are **case IDs** and also prefixes of the two historical
fixture names. TEST-07 through TEST-10 do not require new promotions.

## Coverage review and avoiding repeat tests

On 2026-11-19, the tester identified TEST-45 as already tested. All 45 case
definitions/results, the matching JSON action/assertion inventory and the
isolated live coupon-performance checks were reviewed before further proposals.
The pending marker had omitted that additional live coverage; it is not a reason
to repeat the scenario.

| Existing coverage | Cases |
|---|---|
| Automatic percentage discount, targeting, quantity, removal and enable/disable | TEST-01 through TEST-05 |
| Native percentage pricing, targeting, lifecycle and catalog/cart stacking | TEST-06 through TEST-10 |
| Fixed cart discount, quantity stability, minimum-spend boundaries and value cap | TEST-11 through TEST-16 |
| Spend-tier selection and losing eligibility | TEST-17 through TEST-19 |
| BOGO bundle boundaries, repeated bundles and percentage composition | TEST-20 through TEST-25 |
| Quantity tiers, exact thresholds, fallback and percentage composition | TEST-26 through TEST-32 |
| Native fixed discount per unit | TEST-33 |
| Shared-code gating, removal/reapplication, eligibility, invalid additional codes and suspension/reactivation | TEST-36 through TEST-44 |
| Integrated fixed-$10 shared coupon, refresh, retries, quantity and suspension | Isolated live performance runs; overlaps TEST-45 |

TEST-45 combines fixed-discount arithmetic already covered in TEST-11/12 with
shared-code authorization covered in TEST-36/38. More importantly, the isolated
live performance runs exercised the integrated plan-only fixed-$10 coupon flow,
including native totals, exact retries, quantity changes, removal and suspension.
Those are assistant-owned API/native-cart checks, not a new confirmation of every
manual UI step. The tester also explicitly states this scenario was already
tested. Mark it **covered; no manual repeat**, not a newly observed manual pass.

Keep TEST-08's refresh-only limitation, TEST-34's deferral, TEST-35's retirement
and TEST-38's partial confirmation unchanged. Do not silently turn any into a
full pass or force another run just to advance testing.

Before proposing another manual case, state its distinct behavior and compare
it with both the numbered cases and additional live checks. A different amount,
promotion name, activation button or benefit/authorization recombination is not
by itself sufficient reason to repeat an already-covered flow. Preserve the
original IDs and evidence; reruns need an explicit regression reason.

Remaining distinct **manual** coverage gaps include:

- **Product-family volume pricing:** Aggregate quantities across different SKUs
  sharing a family, normalized to base units, to qualify for per-base-unit pricing.
  TEST-26 through TEST-32 cover individual-product UOM tiers, not this behavior.
  This gap was omitted from the initial review; TEST-47 below passed its threshold
  and fallback checks.
- Removing the last eligible product while its coupon remains applied:
  TEST-39 removed the coupon first, TEST-44 changed group availability, and the
  live empty-cart checks ran after suspension/release.
- Two valid coupons together: TEST-41 tested a rejected invalid second code,
  not two valid entitlements.
- Unique/single-use code behavior and expiry/schedule boundaries. Completed-use
  assertions require separately scoped order/payment testing.
- Hazardous-packaging and pallet-fee calculation/persistence. TEST-46 below
  has a tester-reported fee effect but missing fee display; do not create a duplicate.

These are coverage candidates, not newly executed cases, new pass records or
authorization to change live configuration. Existing unit/fixture coverage does
not constitute manual storefront confirmation.

## Shared setup

Use an isolated, approved sandbox with USD as both base and quote currency, an
anonymous shopper, and no applied coupons or unrelated promotions affecting these
products. Confirm product prices and targeting before running: these values are
fixture requirements, not universal catalog defaults.

| Fixture | Required value |
| --- | --- |
| Eligible product | `connect-max-plan`, regular unit price **$79.99** |
| Control product | `ExternalBatteryPackforAllSmartPhones`, unit price **$24.99** |
| Cart promotion | `TEST-01 Automatic 10 percent`: automatic 10% off the eligible SKU only, Everyone, no minimum spend |
| Catalog promotion | `TEST-06 Catalog 10 percent`: native `by_percent`, amount 10, category membership targeting the plan but not the battery |
| Catalog ownership | Commerce (always; the app keeps no product data). Historical sessions set Settings > Catalog price basis = **COMMERCE** |
| Engine | Enabled, active enforcement; no other offer or budget rule changes these expected amounts |
| Scope used in the session | Store view `default` / ID 1, website 1, guest customer group 0 |
| Native condition used | Root `all` / `match: true`; leaf `category_ids`, operator `()`, value `"4"` |
| Other native fields used | Priority 10, stop processing 0, no schedule boundaries |

Discover and validate native condition metadata and tenant IDs rather than copying
them blindly. Category 4 contained the plan, while the battery belonged to
categories 3 and 9 in the tested sandbox. Native SKU targeting was not advertised.
The historical native rule ID was 1; automation must use the ID returned on
creation, not hardcode it. Keep schedules valid for the time of each run.

Create native rules disabled, then enable through the separate confirmation.
For cart-rule changes, save/publish and verify the authoritative publication before
asserting shopper results. Keep COMMERCE ownership throughout these cases; do not
switch back to SNAPSHOT to reset a cart.

The historical cases 01-05 ran before the switch to COMMERCE. The replay setup
above standardizes COMMERCE with the native rule disabled for those cases.
That standardized replay has not itself been rerun; historical pass reports must
not be presented as a fresh validation of that configuration.

### Money and display conventions

- All amounts below are **USD merchandise amounts, excluding shipping and tax**.
  Do not compare the payable grand total to these values if shipping/tax applies.
- "Before cart discount" already includes any native catalog price reduction.
- "After cart discount" subtracts the custom webhook cart discount.
- At 10%, a $79.99 plan becomes $71.99 after catalog-price rounding.
  Two catalog-priced units therefore total $143.98.
- The extra 10% cart discount on $143.98 is **$14.40**, not $16.00.
- Catalog savings are informational, already included in the unit price; never
  subtract them from the subtotal a second time.
- Cart-promotion messages were checked in cases 01-05. Named catalog messaging,
  terms, PDP messaging, and future display API architecture are deferred.
- A strikethrough by itself is not evidence that the final amount is correct.

## Cases

### TEST-01 - Automatic cart discount on one eligible item

**Setup:** Catalog rule disabled; cart rule Enabled. Guest cart contains one plan
and nothing else.

1. Save/publish the cart rule and load the storefront cart.
2. Inspect both mini cart and full cart.

**Expected:** Before cart discount **$79.99**; custom discount **$8.00**; after
cart discount **$71.99**. The applied cart-promotion message appears in both
surfaces and agrees with the discount. No second application of the offer.

**Observed:** Tester confirmed the discount and message in mini and full cart.

### TEST-02 - Quantity recalculation and refresh idempotence

**Setup:** Same rule states as TEST-01; start with one plan.

1. Increase plan quantity to 2.
2. Inspect the cart and refresh it.
3. Confirm the same values after refresh, with no duplicate discount/message.

**Expected:** Before cart discount **$159.98**; custom discount **$16.00**;
after cart discount **$143.98**, unchanged by refresh.

**Observed:** Tester confirmed correct recalculation, stable refresh, and message,
with no errors.

### TEST-03 - Cart discount excludes unrelated product

**Setup:** Same rule states; two plans in the cart.

1. Add one battery pack.
2. Inspect each product and the summary.

**Expected:** Plan row before cart discount **$159.98**; battery **$24.99** with
no contribution from this promotion. Before cart discount **$184.97**; custom
discount remains **$16.00**; after cart discount **$168.97**.

**Observed:** Tester confirmed $16.00 applied only to the plans, no battery
discount, and the correct message. The after-discount subtotal is the repeatable
fixture expectation; it was not separately quoted in that response.

### TEST-04 - Removing eligible items removes the discount

**Setup:** Same rule states; two plans and one battery.

1. Remove all plan units, leaving the battery.
2. Inspect the cart, then refresh it.

**Expected:** Before and after cart discount **$24.99**; custom discount **$0.00**.
The TEST-01 applied message disappears and does not return on refresh.

**Observed:** Tester confirmed the discount and applied message disappeared, with
no errors.

### TEST-05 - Cart promotion enable/disable lifecycle

**Setup:** Catalog rule disabled. For a repeatable run, use two plans and one
battery; start the cart rule in Draft.

1. Enable the cart rule and save/publish.
2. Recalculate the cart and verify **$16.00** discount and the applied message.
3. Change only the cart rule to Draft and save/publish.
4. Recalculate again; leave all products in the cart.

**Expected:** Enabled: before cart discount **$184.97**, after **$168.97**.
Draft: discount **$0.00**, before/after **$184.97**, no applied message.

**Observed:** After clarifying an initially ambiguous sequence, the tester repeated
Enabled -> Draft and confirmed $16.00/message appeared and then disappeared.
The exercised eligible quantity was 2, not the one-unit version initially proposed.
The full subtotals above are repeatable fixture expectations, not separately
reported amounts for this case.

### TEST-06 - Native catalog pricing without a second cart discount

**Setup:** Cart rule Draft; native catalog rule initially disabled. Cart contains
two plans only.

1. Enable the native catalog rule through its confirmation.
2. Allow catalog synchronization and recalculate the cart.
3. Inspect the plan row and merchandise subtotal.

**Expected:** Regular row **$159.98**, catalog-priced row **$143.98**, unit final
price **$71.99**. Before/after cart discount **$143.98**; custom cart discount
**$0.00**. No second $16.00 deduction.

**Observed:** Tester reported $159.98 struck through, $143.98 final, and subtotal
$143.98. This passes cart pricing only. Earlier PDP observations and a separate
API read disagreed; PDP verification was explicitly set aside, not certified.
Absent catalog-promotion messaging was also excluded from the pass.

### TEST-07 - Native catalog rule excludes unrelated product

**Setup:** Catalog rule Enabled; cart rule Draft; two plans only.

1. Add one battery pack.
2. Inspect both product rows and the summary.

**Expected:** Plan row **$143.98** with regular comparison **$159.98**; battery
**$24.99**, undiscounted. Before/after cart discount **$168.97**; custom cart
discount **$0.00**.

**Observed:** Tester confirmed all of these values.

### TEST-08 - Native catalog disable lifecycle

**Setup:** Catalog rule Enabled; cart rule Draft; two plans and one battery.

1. Disable only the native catalog rule and confirm. Do not change price ownership.
2. Refresh the existing cart and record whether it reprices without a mutation.
3. If unchanged, wait approximately 60 seconds and refresh once more. Record this
   separately from any later mutation; this is a diagnostic wait, not a platform SLA.
4. Change plan quantity from 2 to 3 and inspect the new amounts.
5. Return plan quantity to 2 and inspect again.

**Expected after repricing:** Quantity 3: plan row **$239.97**, battery **$24.99**,
subtotal **$264.96**. Quantity 2: plan row **$159.98**, battery **$24.99**,
subtotal **$184.97**. Custom cart discount remains **$0.00**.

**Observed / limitation:**

- Product page returned to $79.99, but cart refresh retained subtotal **$168.97**,
  including after the additional wait.
- Quantity 3 triggered correct plan row **$239.97** and subtotal **$264.96**.
- That intermediate rendering showed identical struck-through and final prices.
- Returning to quantity 2 produced subtotal **$184.97**; the duplicate
  strikethrough disappeared.

**Result:** Pricing passed **after a cart mutation**. Refresh-only repricing did
not pass. Do not hide this limitation by automatically changing quantity before
recording the refresh-only assertion. The transient styling symptom is recorded,
not treated as a permanently reproduced defect.

### TEST-09 - Intentional catalog + cart discount stacking

**Setup:** Two plans and one battery; begin with cart rule Draft.

1. Enable the native catalog rule and allow synchronization.
2. Recalculate using plan quantity 2 -> 3 -> 2 if necessary.
3. First verify catalog-only baseline: plans **$143.98**, battery **$24.99**,
   merchandise subtotal **$168.97**, no custom cart discount.
4. Enable the cart rule and save/publish. Leave the catalog rule enabled.
5. Refresh/recalculate; restore plan quantity 2 if a quantity update was required.

**Expected:** Native catalog savings remain **$16.00** across the plans.
The separate cart rule applies **$14.40** to the catalog-priced $143.98 plan row.
Battery remains **$24.99** without discount. Before cart discount **$168.97**;
after cart discount **$154.57**. This is intentional stacking of distinct offers,
not duplicate execution of the native catalog rule.

**Observed:** Tester first confirmed the catalog-only baseline, then confirmed
all expected stacking amounts.

### TEST-10 - Disabling cart discount preserves catalog pricing

**Setup:** Continue from TEST-09: both rules Enabled; two plans and one battery.

1. Change only the cart rule to Draft and save/publish.
2. Keep the native catalog rule Enabled and ownership COMMERCE.
3. Refresh/recalculate without removing the products.

**Expected:** The **$14.40** custom cart discount disappears. Native-priced plan
row remains **$143.98**, battery **$24.99**, before/after cart discount **$168.97**.

**Observed:** On 2026-11-19, tester confirmed both rules Enabled and correct
baseline quantities/amounts before making changes. After instructions to change
only the cart rule to Draft, save/publish, and refresh without changing quantities,
the tester reported "works", confirming the expected amounts above. No independent
cart API read was performed for this result.

### TEST-11 - Automatic fixed-amount cart discount

**Setup:** Cart rule TEST-01 Draft, native catalog rule TEST-06 disabled, COMMERCE
ownership unchanged. Two plans and one battery have regular subtotal **$184.97**.

1. Create `TEST-11 Automatic 10 dollars`: Automatic, Fixed amount off, USD 10,
   All products, Everyone, no minimum spend, Enabled with a current date window.
2. Save/publish and refresh the cart.

**Expected:** Before cart discount **$184.97**, total custom discount **$10.00**
(not per unit), after cart discount **$174.97**, excluding shipping and tax.

**Observed:** On 2026-11-19, tester confirmed the clean baseline, then reported
"works as expected" after creation and refresh. User-reported, not independently
read from the cart.

### TEST-12 - Fixed discount quantity and refresh idempotence

**Setup:** Continue from TEST-11 with only the USD 10 fixed cart rule Enabled;
no minimum spend. Other test rules remain inactive.

1. Increase plan quantity from 2 to 3; keep one battery.
2. Verify amounts, refresh once, and verify the same amounts again.

**Expected:** Plan row **$239.97**, battery **$24.99**, before cart discount
**$264.96**, total custom discount **$10.00**, after cart discount **$254.96**.
The fixed discount must not multiply by quantity or duplicate on refresh.

**Observed:** On 2026-11-19, tester reported "works as expected" for the quantity
change and refresh. User-reported, not independently read from the cart.

### TEST-13 - Fixed discount below minimum spend

**Setup:** Continue from TEST-12: three plans and one battery, only TEST-11
fixed USD 10 cart rule Enabled.

1. Edit TEST-11, select **Require a minimum cart spend**, and enter **$300.00**.
2. Keep the discount at USD 10 and state Enabled. Save/publish and refresh.

**Expected:** Before and after cart discount **$264.96**; custom discount
**$0.00**, since merchandise spend is below USD 300.

**Observed:** On 2026-11-19, tester reported "numbers look correct. no discount".
User-reported, not independently read from the cart.

### TEST-14 - Fixed discount at exact minimum spend

**Setup:** Continue from TEST-13: three plans and one battery, only TEST-11
fixed USD 10 cart rule Enabled, minimum spend USD 300.

1. Change only the minimum spend to **$264.96**, equal to the merchandise
   subtotal before cart discount.
2. Save/publish and refresh without changing quantities.

**Expected:** Before cart discount **$264.96**, custom discount **$10.00**,
after cart discount **$254.96**. Equality qualifies; the minimum is evaluated
before this discount.

**Observed:** On 2026-11-19, tester reported "$10 discount appears and the subtotal
is correct". User-reported, not independently read from the cart.

### TEST-15 - Fixed discount one cent below minimum spend

**Setup:** Continue from TEST-14: three plans and one battery, only TEST-11
fixed USD 10 cart rule Enabled, minimum spend USD 264.96.

1. Change only the minimum spend to **$264.97**.
2. Save/publish and refresh without changing quantities.

**Expected:** Before and after cart discount **$264.96**, custom discount
**$0.00**. Spend one cent below the minimum must not qualify.

**Observed:** On 2026-11-19, tester reported "discount disappears. numbers look
correct". User-reported, not independently read from the cart.

### TEST-16 - Fixed discount capped at merchandise value

**Setup:** Continue from TEST-15: three plans and one battery, only TEST-11
fixed cart rule Enabled.

1. Remove the minimum-spend requirement from TEST-11.
2. Change its fixed amount to **$300.00**, keep Enabled, save/publish and refresh.
3. Inspect merchandise amounts only; do not place an order.

**Expected:** Before cart discount **$264.96**; actual discount capped at
**$264.96**; after cart discount **$0.00**, never negative. Shipping/tax are separate.

**Observed:** On 2026-11-19, tester reported "264.96 discount. $0 subtotal".
User-reported, not independently read from the cart.

### TEST-17 - Spend-tier discount selects first qualifying tier

**Setup:** Three plans and one battery. TEST-01 Draft, TEST-06 disabled.

1. Change TEST-11 to Draft and save/publish.
2. Create `TEST-17 Spend tiers`: Automatic, Spend more/save more, All products,
   Everyone, no additional minimum, Enabled/current dates.
3. Configure tiers: spend **$200**, save **$10**; spend **$300**, save **$25**.
4. Save/publish and refresh the cart.

**Expected:** Before cart discount **$264.96**; only the first tier qualifies,
custom discount **$10.00**; after cart discount **$254.96**.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-18 - Highest qualifying spend tier replaces lower tier

**Setup:** Continue from TEST-17, with only the spend-tier promotion Enabled.

1. Increase plan quantity from 3 to 4, keeping one battery.
2. Verify amounts, refresh, and verify again.

**Expected:** Plans **$319.96**, battery **$24.99**, before cart discount
**$344.95**. Highest qualifying tier saves **$25.00**, not the sum of both tiers
($35.00). After cart discount **$319.95**, stable on refresh.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-19 - Dropping below all spend tiers removes discount

**Setup:** Continue from TEST-18 with only TEST-17 Enabled and unchanged tiers.

1. Decrease plan quantity from 4 to 2, keeping one battery.
2. Verify amounts and refresh once.

**Expected:** Plans **$159.98**, battery **$24.99**, before/after cart discount
**$184.97**, custom discount **$0.00**. The previous USD 25 tier discount must
not remain or reappear on refresh.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-20 - BOGO below required eligible bundle quantity

**Setup:** Two plans and one battery. TEST-01 and TEST-11 Draft; TEST-06 disabled.

1. Change TEST-17 to Draft and save/publish.
2. Create `TEST-20 Buy 2 get 1 plan`: Buy X/get Y free, Automatic, Units to buy 2,
   Free units 1, eligible SKU `connect-max-plan` only, Enabled/current dates.
3. Save/publish and refresh without increasing quantities.

**Expected:** Before/after cart discount **$184.97**, custom discount **$0.00**.
The same-SKU offer requires three plan units in the cart (two paid plus one free);
the unrelated battery does not complete the bundle, and no free unit is auto-added.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-21 - BOGO one complete bundle and refresh idempotence

**Setup:** Continue from TEST-20 with only the buy-2/get-1 plan offer Enabled.

1. Increase plan quantity from 2 to 3, keeping one battery.
2. Verify amounts and refresh once.

**Expected:** Plans before discount **$239.97**, battery **$24.99** undiscounted,
before cart discount **$264.96**. One free plan gives **$79.99** discount and
after cart discount **$184.97**, unchanged after refresh. The free-unit benefit
is a discount, not a second unit-price reduction.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-22 - Incomplete second BOGO bundle stays paid

**Setup:** Continue from TEST-21 with only the buy-2/get-1 plan offer Enabled.

1. Increase plan quantity from 3 to 4, keeping one battery.
2. Verify amounts without changing the offer.

**Expected:** Plans before discount **$319.96**, battery **$24.99**,
before cart discount **$344.95**. Discount remains **$79.99** for one free plan;
after cart discount **$264.96**. The fourth plan does not complete another bundle.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-23 - Repeated complete BOGO bundles

**Setup:** Continue from TEST-22 with only the buy-2/get-1 plan offer Enabled.

1. Increase plan quantity from 4 to 6, keeping one battery.
2. Verify amounts and refresh once.

**Expected:** Plans before discount **$479.94**, battery **$24.99** undiscounted,
before cart discount **$504.93**. Two free plans give **$159.98** discount;
after cart discount **$344.95**, stable on refresh.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-24 - Percentage discount applies only to paid BOGO remainder

**Setup:** Continue from TEST-23: six plans and one battery, BOGO Enabled,
catalog rule disabled, fixed and spend-tier promotions Draft.

1. Enable TEST-01 Automatic 10 percent, still targeting the plan only.
2. Save/publish and refresh the cart.

**Expected:** Before cart discount **$504.93**. BOGO saves **$159.98**,
leaving paid plan value **$319.96**. The additional 10% saves **$32.00**,
not $47.99 on all six plans. Combined discount **$191.98**, after cart discount
**$312.95**. Battery remains undiscounted.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-25 - Disabling BOGO retains independent percentage discount

**Setup:** Continue from TEST-24: six plans and one battery, BOGO and TEST-01
Enabled, other test promotions inactive.

1. Change only TEST-20 BOGO to Draft and save/publish.
2. Leave TEST-01 Enabled; refresh without changing quantities.

**Expected:** Before cart discount **$504.93**; BOGO contribution **$0.00**.
The plan-only 10% now applies to the full plan row **$479.94**, giving **$47.99**.
After cart discount **$456.94**. Battery remains undiscounted.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-26 - Highest qualifying UOM quantity tier

**Setup:** Six plans and one battery. All prior test promotions inactive.
For replay of TEST-26 through TEST-32, explicitly set unit pricing mode to
**LINE_DISCOUNT** and save/publish before starting. The recorded line-discount
assertions do not apply to NATIVE_PRICE mode.

1. Change TEST-01 to Draft and save/publish.
2. Create `TEST-26 Plan quantity tiers`, type UOM quantity tiers, plan SKU only.
3. Configure quantity **2+** at **$70.00** per unit and **5+** at **$60.00**.
4. Enable with current dates, save/publish and refresh.

**Expected:** Six plans qualify for USD 60 effective unit price: effective plan
row **$360.00**, battery **$24.99** undiscounted, after-savings merchandise
**$384.99**. Record unit-price versus line-discount presentation separately.

**Observed:** On 2026-11-19, tester specified plan unit **$79.99**, original plan
row **$479.94**, discount **$119.94**, effective plan row **$360.00**; battery
undiscounted. Cart subtotal **$504.93**, total discount **$119.94**, estimated total
**$384.99**. This passes with line-discount presentation. The configuration value
was not independently read, so this does not certify NATIVE_PRICE mode.

### TEST-27 - Dropping quantity selects lower UOM tier

**Setup:** Continue from TEST-26 with only the UOM tier offer Enabled and observed
line-discount presentation.

1. Decrease plan quantity from 6 to 3, keeping one battery.
2. Verify the USD 70 tier replaces the USD 60 tier.

**Expected:** Original plan row **$239.97**, tier discount **$29.97**, effective
plan row **$210.00**. Battery **$24.99** undiscounted; original merchandise subtotal
**$264.96**, after cart discount **$234.99**.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-28 - Below all quantity tiers restores regular pricing

**Setup:** Continue from TEST-27 with only the UOM tier offer Enabled.

1. Decrease plan quantity from 3 to 1, keeping one battery.
2. Verify amounts and refresh once.

**Expected:** Plan **$79.99**, battery **$24.99**, before/after cart discount
**$104.98**, tier discount **$0.00**. No stale tier benefit on refresh.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-29 - Exact first quantity threshold qualifies

**Setup:** Continue from TEST-28 with only the UOM tier offer Enabled.

1. Increase plan quantity from 1 to exactly 2, keeping one battery.
2. Verify the USD 70 tier applies at its inclusive threshold.

**Expected:** Original plan row **$159.98**, tier discount **$19.98**,
effective plan row **$140.00**. Original merchandise subtotal **$184.97**,
after cart discount **$164.99**, battery undiscounted.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-30 - Exact higher quantity threshold qualifies

**Setup:** Continue from TEST-29 with only the UOM tier offer Enabled.

1. Increase plan quantity from 2 to exactly 5, keeping one battery.
2. Verify the USD 60 tier applies at its inclusive threshold.

**Expected:** Original plan row **$399.95**, tier discount **$99.95**,
effective plan row **$300.00**. Original merchandise subtotal **$424.94**,
after cart discount **$324.99**, battery undiscounted.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-31 - Percentage discount follows quantity-tier savings

**Setup:** Continue from TEST-30: five plans and one battery, UOM tier offer Enabled,
other test promotions inactive.

1. Enable TEST-01 plan-only Automatic 10 percent and save/publish.
2. Refresh without changing quantities.

**Expected:** Original merchandise subtotal **$424.94**. Tier saving **$99.95**
leaves effective plan value **$300.00**, so the extra 10% saves **$30.00**.
Combined discount **$129.95**, after cart discount **$294.99**, battery undiscounted.
Do not calculate the percentage on the original USD 399.95 plan row.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-32 - Disabling quantity tiers retains percentage discount

**Setup:** Continue from TEST-31: five plans and one battery, UOM tier offer and
TEST-01 Enabled, other test promotions inactive.

1. Change only TEST-26 UOM tier offer to Draft and save/publish.
2. Leave TEST-01 Enabled; refresh without changing quantities.

**Expected:** Tier contribution **$0.00**, original plan row **$399.95**,
plan-only percentage discount **$40.00** after rounding. Original merchandise
subtotal **$424.94**, after cart discount **$384.94**, battery undiscounted.

**Observed:** On 2026-11-19, tester reported "looks correct". User-reported,
not independently read from the cart.

### TEST-33 - Native catalog fixed discount per unit

**Setup:** Five plans and one battery. All earlier test promotions inactive;
COMMERCE catalog ownership unchanged.

1. Change TEST-01 to Draft and save/publish.
2. Create `TEST-33 Catalog 10 dollars off`: native `by_fixed`, amount 10,
   guest customer group, associated website, `all`/true root with category_ids `()`
   value `"4"`, priority 10, no date limits.
3. Save disabled, then enable and confirm. Allow native synchronization and
   recalculate the cart if needed.

**Expected:** Plan unit **$69.99**, five-plan row **$349.95**, battery **$24.99**
undiscounted, merchandise subtotal **$374.94**, no additional custom cart discount.
The native fixed reduction applies per unit, unlike the fixed cart discount.

**Observed:** On 2026-11-19, tester reported "looks great" and that the cart
worked right away, while the product-page discount took time to appear.
Cart outcome is tester-reported, not independently read; PDP remains out of scope.

### TEST-34 - Native catalog fixed final unit price (deferred)

**Proposed behavior:** Native `to_fixed` sets the target final unit price, unlike
`by_fixed`, which subtracts a fixed amount per unit.

The original proposal targeted category 4 with a USD 50 final price. The tester
noted that this category also contains products below USD 50. That category is not
a valid uniform-USD-50 fixture and would affect unrelated products. Do not execute
the original proposal or expect all products in that category to become USD 50.

**Disposition:** On 2026-11-19, tester confirmed the rule was **not created** and
chose to defer rather than create a dedicated category containing only the plan.
No result or cleanup is recorded. Revisit with isolated, verified targeting and
explicit lower-priced-product behavior; native SKU targeting must not be assumed.

### TEST-35 - Native catalog final price as percentage of regular price (retired)

**Disposition:** Retired at the tester's request on 2026-11-19 because the proposed
`to_percent: 25` outcome duplicates 75% off and the authoring distinction is
confusing. No runnable steps or pass result are retained. The tester reports no
enabled rule using this action; creation and prior execution were not confirmed.
Removing the app option is planned separately, not implemented by this record.

### TEST-36 - Shared coupon gates a plan-only percentage discount

**Purpose:** Unlike TEST-01, this discount must not apply automatically. A valid
shared coupon authorizes the plan-only benefit; the unrelated battery stays full price.

**Readiness:** In Coupon management, confirm checkout is available, either normally
or explicitly for sandbox testing. If unavailable, or the storefront has no coupon
entry control, report this case blocked and stop before creating codes. Do not
enable deployment flags, change integrations, or substitute an automatic rule.

**Setup:** Guest cart with five plans and one battery, no applied coupons.
Keep COMMERCE ownership but disable earlier native test rules, including TEST-33.
Keep automatic custom test promotions Draft. Verify plan unit **$79.99** and
battery **$24.99** after native synchronization. If prices remain stale on refresh,
record that, then change plan quantity to six and back to five before proceeding.

1. Create `TEST-36 Coupon 10 percent`: **Activation > Requires coupon**,
   **Offer > Percentage off**, **Discount (%) > 10**.
2. Select **Specific products > connect-max-plan**, **Audience > Everyone**,
   no minimum spend. Keep dates valid now and throughout the test.
3. In **Schedule > Coupon codes**, choose **Generate codes now > One shared code**.
   Enter a new run-specific code and **Total uses allowed > 10**.
   Treat the code as a credential: do not record its plaintext in shared results.
   Keep the promotion **Controlled by coupon codes**, not automatically Enabled.
4. Review and choose **Create & activate**. Confirm the saved benefit and enabled
   coupon group in Coupon management; do not repeat creation if an operation is pending.
5. Before applying the code, refresh the cart: merchandise **$424.94**,
   custom cart discount **$0.00**, after-discount merchandise **$424.94**.
6. Apply the code through the storefront coupon control. It must report success.
   Expect plan-only discount **$40.00** and after-discount merchandise **$384.94**.
7. Refresh once. The coupon remains applied and the same discount appears once.
   Do not place an order. Coupon removal and completed-order usage are separate cases.

**Expected:** Regular plan row **$399.95**, battery **$24.99**. The coupon saves
10% of the eligible plan row, rounded once to **$40.00**; battery discount **$0.00**.
Shipping/tax are excluded. Both no-code gating and successful redemption are required;
code creation or activation alone does not pass this case.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-37 - Removing a coupon removes its discount

**Setup:** Continue from TEST-36 in the same guest cart: five plans and one battery,
shared coupon applied, after-discount merchandise **$384.94**. Keep the coupon
group enabled and its dates valid. Earlier native rules stay disabled and automatic
custom test promotions stay Draft.

1. Remove the applied TEST-36 coupon using the storefront coupon control.
   Do not disable the promotion/group or change cart quantities.
2. Verify removal succeeds and the applied coupon is no longer listed.
3. Check custom cart discount **$0.00** and after-discount merchandise **$424.94**.
   Any applied-discount message for this coupon must disappear.
4. Refresh without changing quantities. The coupon stays absent, its discount does
   not return, and merchandise remains **$424.94**.

**Expected:** Plan row **$399.95**, battery **$24.99**, no coupon savings.
Shipping/tax excluded. This checks removal, not code expiration, suspension,
completed redemption or restored usage counts. Do not place an order.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-38 - Reapplying the same coupon after removal

**Setup:** Continue from TEST-37 in the same guest cart: five plans and one battery,
no applied coupon, merchandise **$424.94**. Keep the TEST-36 shared-code group
enabled and within its valid dates. Earlier native rules stay disabled and
automatic custom test promotions stay Draft.

1. Apply the exact same shared code used in TEST-36; do not generate a replacement.
2. Verify application succeeds and the coupon is listed once.
3. Expect plan-only discount **$40.00** and after-discount merchandise **$384.94**.
   The battery remains undiscounted.
4. Refresh without changing quantities. The coupon stays applied and the same
   discount appears once; it must not double to **$80.00**.

**Expected:** Before-discount merchandise **$424.94**, after-discount **$384.94**,
excluding shipping/tax. This checks shopper-visible reapplication after removal,
not exact reservation counters, usage-limit accounting or completed redemption.
Do not place an order.

**Observed:** On 2026-11-19, tester confirmed no duplicate discount, but noted that
submitting an already-applied coupon does not show an "already applied" message.
The tester considers this a non-blocking UX observation; no fix was requested.
Exact amounts and the refresh step were not separately confirmed, so this is
partial evidence rather than a fully confirmed pass of every step.

### TEST-39 - Plan-only coupon rejects a battery-only cart

**Setup:** Continue with the same guest cart and TEST-36 shared code. Keep its group
enabled and within valid dates. Earlier native rules stay disabled and automatic
custom test promotions stay Draft.

1. Remove the applied coupon first.
2. Remove all plans, leaving exactly one battery at **$24.99** and no applied code.
3. Apply the same plan-only coupon.
4. Expect an explicit eligibility rejection, such as a message that the coupon
   does not apply to this cart. A network or configuration error is not a pass.
5. Verify the coupon is not listed as applied, custom discount is **$0.00**, and
   merchandise stays **$24.99**. No applied-discount message should appear.
6. Refresh. The coupon stays absent and merchandise remains **$24.99**.

**Expected:** A valid code cannot authorize savings for an unrelated SKU.
Shipping/tax excluded. Do not edit the promotion's product eligibility, disable
the group or place an order. This isolates product eligibility, not code validity.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.
The tester also reported slow cart interactions; see the performance follow-up below.

### TEST-40 - Coupon becomes eligible after adding a matching product

**Setup:** Continue from TEST-39: one battery, no applied coupon. Keep the TEST-36
shared-code group enabled and within its valid dates, native test rules disabled,
and automatic custom test promotions Draft.

1. Add exactly one plan at regular **$79.99**, retaining the battery at **$24.99**.
2. Before applying the coupon, verify merchandise **$104.98** and discount **$0.00**.
   The earlier rejected code must not silently become applied.
3. Apply the exact same shared code that was rejected in TEST-39.
4. Expect successful application, plan-only discount **$8.00**, and after-discount
   merchandise **$96.98**. The battery remains undiscounted.
5. Refresh. The coupon stays applied and the same discount appears once.

**Expected:** A previous eligibility rejection does not prevent later application
when the cart qualifies. Shipping/tax excluded. Do not generate replacement codes,
change the promotion's eligibility or place an order.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-41 - Invalid code preserves an already-applied valid coupon

**Setup:** Continue from TEST-40: one plan and one battery, valid TEST-36 shared
coupon already applied, discount **$8.00**, after-discount merchandise **$96.98**.
Keep the valid group enabled and within its dates; leave other test rules inactive.
There must be room for another code under the configured coupon-count limit.

1. Leave the valid coupon applied. Enter a different, well-formed code that was
   never issued in this sandbox. Do not generate or activate that second code.
2. Try to apply it. Expect an explicit invalid/unavailable-code error, not success.
   A network, configuration or coupon-count-limit error is not a pass.
3. Verify only the original valid coupon remains applied. Discount stays **$8.00**,
   after-discount merchandise **$96.98**, battery undiscounted.
4. Refresh without changing quantities. The valid coupon and amounts remain;
   the rejected code must not appear or authorize another discount.

**Expected:** A failed additional-code attempt must neither remove the existing
valid benefit nor add savings. Before-discount merchandise **$104.98**.
Shipping/tax excluded. Do not remove the valid coupon, change its group or place
an order. Keep actual coupon credentials out of shared results.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-42 - Suspended coupon group blocks new application

**Setup:** Continue from TEST-41: one plan and one battery, original TEST-36 coupon
applied. Keep promotion dates valid and other test rules inactive.

1. Remove the applied coupon in the storefront. Verify no code remains applied,
   discount **$0.00**, and merchandise **$104.98**.
2. In **Coupon management**, find the TEST-36 group and open **View codes**.
   Select **Suspend coupons**. Verify the operation succeeds and the group is
   shown as **Suspended**.
3. Back in the same cart, try to apply the original shared code.
4. Expect an explicit inactive/unavailable-code rejection, no applied coupon,
   discount **$0.00**, and after-discount merchandise **$104.98**.
   A network or configuration error is not a pass.
5. Refresh. The coupon stays absent and merchandise remains **$104.98**.
   Leave the group suspended for the next case.

**Expected:** Suspension prevents a new application of a previously working
code without deleting the code, changing eligibility or replacing its group.
Shipping/tax excluded. This does not test suspension of an already-applied
reservation: the code was deliberately removed first. Do not place an order.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-43 - Reactivated coupon group accepts its original code

**Setup:** Continue from TEST-42: original TEST-36 group Suspended, no applied code,
one plan and one battery, merchandise **$104.98**. Keep the promotion dates valid,
its benefit/eligibility unchanged and other test rules inactive.

1. In **Coupon management**, open the same TEST-36 group using **View codes**.
   Review its unchanged benefit and select **Activate coupons**.
2. Verify activation succeeds and the group is Enabled. Do not generate another
   code, create a replacement group or change its original usage limit.
3. Refresh the storefront cart before entering the code. Reactivation alone must
   not reapply the previously rejected code: discount **$0.00**, merchandise **$104.98**.
4. Apply the original shared code. Expect successful application, exactly one code
   applied, plan-only discount **$8.00**, and after-discount merchandise **$96.98**.
5. Refresh. The coupon stays applied, the discount appears once, and the battery
   remains undiscounted.

**Expected:** Suspension can be reversed for an unchanged, unexpired group without
replacing its codes. Shipping/tax excluded. This does not test usage-limit reset,
completed redemption or reactivation after a benefit change. Do not place an order.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-44 - Suspending a group revokes its already-applied coupon

**Setup:** Continue from TEST-43 in the same cart: one plan and one battery,
original TEST-36 shared coupon applied. Keep dates valid, benefit/eligibility
unchanged and other test rules inactive.

1. Immediately before suspension, verify the code is applied, discount **$8.00**,
   after-discount merchandise **$96.98**. This baseline is required to distinguish
   suspension from an already-expired or removed coupon.
2. Leave the coupon applied. In **Coupon management**, open the same TEST-36
   group and select **Suspend coupons**. Verify its status becomes Suspended.
3. Refresh the storefront cart and let its requests finish. Expect the coupon to
   be removed automatically, discount **$0.00**, merchandise **$104.98**.
   Any applied-discount message for that coupon must disappear.
4. Refresh once more. The coupon stays absent and merchandise stays **$104.98**.

**Expected:** Suspension withdraws an existing authorization, not only new-code
applications. Do not manually remove/reapply the code or mutate quantities to force
the result. Record stale savings or request failures rather than masking them.
Shipping/tax excluded. Leave the group suspended; do not place an order.
Exact usage-counter restoration is outside this case.

**Observed:** On 2026-11-19, tester reported "works" for the proposed case.
Recorded as tester-reported pass; no independent cart read or per-step evidence.

### TEST-45 - Shared coupon authorizes a fixed-amount discount

**Setup:** Continue from TEST-44: one plan at **$79.99** and one battery at **$24.99**,
no applied coupon. Leave TEST-36's group Suspended. Keep earlier native rules
disabled and automatic custom test promotions Draft; checkout readiness must remain
available for this sandbox.

1. Create `TEST-45 Coupon 10 dollars off`: **Activation > Requires coupon**,
   **Offer > Fixed amount off**, discount amount **USD 10.00**.
2. Select **Specific products > connect-max-plan**, **Audience > Everyone**,
   no minimum spend, with dates valid throughout this test.
3. In **Schedule > Coupon codes**, choose **Generate codes now > One shared code**.
   Enter a new run-specific code, distinct from TEST-36, with **10 total uses allowed**.
   Keep the promotion Controlled by coupon codes; select **Create & activate**.
   Confirm the saved benefit and enabled group. Keep the actual code private.
4. Before applying the new code, refresh the cart. Expect discount **$0.00** and
   merchandise **$104.98**; code creation must not automatically apply the benefit.
5. Apply the new code. Expect exactly one applied coupon, fixed discount **$10.00**,
   after-discount merchandise **$94.98**, battery undiscounted.
6. Refresh. The coupon stays applied and the same discount appears once.

**Expected:** The coupon authorizes a USD 10 reduction, not a 10% reduction.
Plan value after the discount is **$69.99** and the battery stays **$24.99**.
This tests one eligible unit; quantity scaling, monetary caps and multiple-coupon
stacking are separate cases. Shipping/tax excluded. Do not place an order.

**Disposition:** Already covered; do not repeat. On 2026-11-19, the tester stated
that this scenario had already been tested. The isolated live fixed-$10 coupon
runs also verified the integrated benefit and authorization flow, native totals,
refresh/retries, removal and suspension. See the coverage review above.
The earlier pending/resume marker failed to account for that evidence.
Retain the steps as a regression specification, not the next manual assignment;
no new per-step manual UI pass is claimed.

**Shipping clarification:** On 2026-11-19, the tester reported full-cart **$109.98**
versus mini-cart **$104.98**, then identified **$5.00 shipping** added after clicking
Checkout. The difference is explained by shipping, not a confirmed merchandise or
promotion discrepancy. Continue comparing merchandise-only amounts for this case.
If that shipping charge remains, the expected USD 94.98 after-coupon merchandise
plus USD 5.00 shipping is **$99.98 before any tax**. This shipping observation is
separate from the coverage disposition and does not itself verify a coupon.

### TEST-46 - Hazardous-packaging fee on an eligible product

**New coverage:** None of TEST-01 through TEST-45 checks a positive custom fee.
This tests the separate fee collector and storefront breakdown, not another
discount amount or coupon variation. Existing evaluator tests are fixture-based,
not a completed manual storefront check.

**Setup:** One plan at **$79.99** and one battery at **$24.99**, no applied coupon,
no custom fee or discount. Keep earlier native test rules disabled and prior
automatic test promotions Draft; leave earlier coupon groups as they are.
Verify merchandise **$104.98** before adding the fee. Reuse an existing run-owned
TEST-46 offer if already created; do not create duplicates or change integrations.

1. In **Create promotion > Fees**, choose **Hazardous packaging fee**.
2. Name it `TEST-46 Plan packaging fee`. Set **Fee per sales UOM > 3.00**.
3. Select only **connect-max-plan** in Eligible products. No coupon setup is
   needed for this offer.
4. Choose **Offer state > Enabled**, valid current dates, review and **Save offer**.
   Verify successful publication before checking the cart.
5. Refresh the cart without changing quantities. Expect unchanged plan/battery
   prices and merchandise subtotal **$104.98**, discount **$0.00**, and one
   **Hazardous packaging** fee of **$3.00**.
6. Expect merchandise plus custom fee **$107.98**, excluding shipping and tax.
   Refresh once more: the fee remains **$3.00**, not **$6.00**.

**Expected:** Stable fee code `hazardous_packaging`; the fee increases the payable
amount, not the merchandise subtotal or discount. If the existing **$5.00 shipping**
remains, the amount including that shipping is **$112.98 before tax**. Do not
compare a shipping-inclusive grand total directly with $107.98.

**Failure handling:** If no fee row appears, the total does not change, or a request
fails, report the observed breakdown/error. Do not mark the case passed merely
because the merchant offer saved, or infer a fee from an unexplained total.
Backend calculation and storefront fee display are separate assertions.
Quantity scaling, fee deactivation and order persistence are not certified here.
Do not change webhook subscriptions or place an order. Leave the offer enabled
only for continuation of this isolated fee test.

**Observed:** On 2026-11-19, the tester reported TEST-46 works and clarified that
the **$3 fee is included in the total**, but there is **no separate fee row or
cart message**. Record as **partially confirmed**, not a full pass: the reported
fee effect works, while the required labeled fee breakdown is missing. Native
fee code, exact full totals and refresh idempotence were not independently
verified. Retain the expected assertions above; missing fee display remains
an open storefront issue, not a cosmetic message-only observation.

### TEST-47 - Different SKUs jointly qualify for family-volume pricing

**New coverage:** TEST-26 through TEST-32 tested per-product UOM quantity tiers.
Here neither SKU reaches the threshold alone; their combined family quantity
must unlock the offer. This first check uses one base unit per sales UOM;
nontrivial UOM conversion is not certified.

**Isolation:** Set the TEST-46 fee offer to **Draft** and save; verify the fee
is gone. Keep other test offers/discounts inactive and remove applied coupons.
Keep existing pricing mode, native price ownership and safeguards unchanged.

1. In **Settings > Catalog**, search for each of `connect-max-plan` and
   `ExternalBatteryPackforAllSmartPhones`, then **Edit SKU**.
   Record each original **Product family ID** and **Base units per sales UOM**
   for restoration. Set both products' family to `TEST-47-FAMILY` and base units
   per sales UOM to **1**. Leave all other fields unchanged and
   **Apply catalog changes** for each. Stop and report a missing entry or save error.
2. Choose **Create promotion > Unit pricing > Product-family volume pricing**:
   - **Offer name:** `TEST-47 Shared family volume`
   - **Product family ID:** `TEST-47-FAMILY`
   - **Minimum family base units:** **3**
   - **Price per base unit:** **70.00**
   - Leave **Limit to specific products** unchecked.
   - **Offer state:** Enabled, valid current dates; review and **Save offer**.
3. With one plan and one battery, refresh. Combined family quantity is **2**:
   no tier savings; merchandise **$104.98**.
4. Increase only battery quantity to **2**. Combined family quantity is **3**,
   although the individual SKU quantities are only 1 and 2.
   Expected effective plan price **$70.00**, batteries **$24.99 each**:
   effective merchandise **$119.98**, excluding shipping/tax.
5. To verify the remaining below-threshold behavior from the qualifying cart,
   keep TEST-47 Enabled and reduce only battery quantity from **2 to 1**.
   Combined family quantity returns to **2**. Expect the **$9.99** tier saving
   to disappear, plan effective price **$79.99**, battery **$24.99**, and
   merchandise after discounts **$104.98**, excluding shipping/tax.

**Expected presentation:** In the existing line-discount mode, original merchandise
is **$129.97**, family-tier savings **$9.99**, after-discount merchandise
**$119.98**. The $70 tier must not raise the cheaper battery price.
Do not switch pricing modes or disable safeguards to force these amounts; report
unexpected prices or errors. Existing $5 shipping, if present, makes the payable
amount **$124.98 before tax**.
The affected qualifying cart was subsequently verified to have **$10.00**
native shipping, making its correct payable amount **$129.98**; shipping is
not part of the $119.98 merchandise assertion.

**Cleanup:** After recording the outcome, set TEST-47 to Draft and save before
restoring both products' original family IDs and UOM values. Leave TEST-46 Draft;
its missing fee display remains open. Do not place an order.

**Observed:** On 2026-11-19, tester reported the plan's $9.99 saving and $70
effective price with two batteries totaling $49.98. Their supplied cart screenshot
shows original subtotal **$129.97**, total promotion savings **$9.99**, tax
**$0.00**, shipping **TBD**, and estimated total **$129.98**. Tester-supplied
GraphQL and an assistant read-only query confirm after-discount merchandise
**$119.98**, grand total **$129.98**, empty custom fees and no shipping addresses.
The initial interpretation of an unexplained excess was corrected by a subsequent
authenticated, read-only REST request to the verified quote's `carts/{id}/totals`:
shipping is **$10.00**, segment **Shipping & Handling (Flat Rate - Fixed)**,
discount **-$9.99**, subtotal **$129.97**, and tax **$0.00**.
The grand total is correct: **$129.97 - $9.99 + $10.00 = $129.98**.
An empty GraphQL address list does not prove zero native shipping.

The qualifying-cart family price, savings and shipping-inclusive total are
verified; **no pricing-engine or grand-total fix is needed**. The separate
storefront issue is displaying shipping as TBD while the native total includes
$10 shipping. The earlier guest REST totals route returned HTTP 404;
the verified internal quote route succeeded. No diagnostic cart mutation,
promotion change, deployment or order was made.
The tester chose to leave the misleading shipping display noted rather than
change the companion storefront now. They then reported **"works"** for step 5:
reducing batteries from two to one removes the family saving and restores
**$104.98** merchandise after discounts. Record **passed** for the shared-family
threshold and fallback scenario, with that final result tester-reported rather
than independently captured through the API. Nontrivial UOM conversion is not
certified by this case.

**Pause/resume:** The tester ended testing for the night after this confirmation.
No further live changes or cleanup were performed by the assistant. Before a
different promotion test, verify TEST-47's state, set it to Draft, and restore
the recorded original product family IDs/UOM values; cleanup is not yet confirmed.
Do not repeat TEST-47 without a regression reason. Keep the TEST-46 missing fee
row/message and the deferred shipping-TBD display issue open.

### TEST-48 - Pallet fee rounds up at a started-pallet boundary

**New coverage:** TEST-46 checked a fee per sales UOM. This checks a distinct
started-pallet calculation: a partial pallet incurs a full pallet fee.

**Setup:** Set TEST-47 and TEST-46 to Draft and save. Remove the plan and applied
coupons, leaving only batteries at **$24.99 each**. Keep other test promotions
inactive. Verify battery **Base units per sales UOM** is **1** in Settings; do
not change other catalog defaults or safeguards.

1. Create **Fees > Pallet handling surcharge**, named `TEST-48 Battery pallet fee`.
2. Set **Fee per started pallet** to **$4.00**, **Base units per pallet** to **2**,
   and select only `ExternalBatteryPackforAllSmartPhones`.
3. Choose Enabled with valid dates; review and Save offer.
4. With **2 batteries**, expect merchandise **$49.98** plus one pallet fee
   **$4.00**: **$53.98 excluding shipping/tax**.
5. Increase to **3 batteries**. Expect merchandise **$74.97** plus two started
   pallets at $4 each: **$82.97 excluding shipping/tax**.
6. Refresh: fee stays **$8.00**; it does not duplicate.

Native fee code is `pallet_handling`, label **Pallet handling**. A missing fee
row remains a separate display issue, not proof the fee calculation failed.
Do not compare these amounts directly to a shipping-inclusive grand total; the
last inspected cart had $5 shipping, but quantity changes may alter shipping.
Do not place an order. Set TEST-48 to Draft after recording the outcome.

**Observed:** On 2026-11-20, tester reported **"works but no cart messaging"**
and clarified that the fee is included in the total, but **no separate fee row
or message** is shown. Pallet boundary/fee behavior is tester-confirmed, not an
independently captured native/browser assertion. The missing labeled fee
breakdown remains an open storefront issue, also observed in TEST-46. Record
**passed with limitations**, not an unqualified end-to-end pass. Cleanup has
not been confirmed.

## Performance follow-up

On 2026-11-19, the tester reported that cart interactions sometimes take **7-10
seconds total** during the coupon-testing sequence. This is a user estimate of
end-to-end delay, not an instrumented measurement or an attributed backend duration.
Functional passes above do not establish acceptable performance.

### Instrumented investigation and initial optimizations

Manual testing was temporarily paused at TEST-45. Measurements below use a separate guest cart
with one plan and one battery, no coupon and no shipping. They are browser request
timings, not tester confirmations or production percentile results.

| Operation | Before | After inactive-status optimization |
|---|---:|---:|
| Warm coupon status, phase NONE | 2,676 / 2,855 ms | 1,161 / 1,352 ms |
| Native cart refresh | 1,912 / 2,282 ms | 1,907 ms |
| Refresh plus subsequent coupon-status request | One status request added 2,576 ms after native completion | 3,459 ms total; status took 1,531 ms |

The original two-product add took 5,805 ms in Commerce and 9,855 ms through
coupon-controls readiness. The first status call following deployment still took
3,605 ms; the warm improvement does not eliminate cold or initial-request latency.

Backend optimizations are deployed:

- Inactive coupon status verifies current native cart access using identity
  fields, then reads the authoritative reservation. It skips full priced-cart
  loading, privileged quote loading, identity writes and publication loading.
  Active reservations and mutations retain the original validation path.
- Pricing webhooks re-read the live publication pointer at the existing
  five-second interval but reuse an unchanged immutable revision and compilation.
  Changed revisions reload, legacy mutable publications are not reused, and
  missing pointers, storage failures and expiry still reject.
- Full cart reads overlap saved-identity lookup with connection discovery and
  skip unchanged identity writes after retaining all native ownership checks.

Deployment verification found that authenticated public actions are sequence
wrappers. The initial wrapper updates did not install the pricing code; the
following samples were taken **before correcting that target**, and are not
evidence of the publication optimization:

The same isolated cart alternated plan quantity 2/1/2/1:

| Sample | Native mutation | Subsequent coupon status | Last matching request completed |
|---|---:|---:|---:|
| First after wrapper update | 5,655 ms | 2,206 ms | 7,872 ms |
| Warm 1 | 2,329 ms | 1,590 ms | 3,926 ms |
| Warm 2 | 2,180 ms | 1,276 ms | 3,467 ms |
| Warm 3 | 2,094 ms | 970 ms | 3,074 ms |

The final column is the last captured matching resource timing, not a
coupon-controls-ready measurement or a guarantee that every request had finished.
It is not directly interchangeable with the initial add measurement.
Subtotals alternated correctly between $184.97 and $104.98, with no discounts,
and the cart was restored to quantity one for each product.

Final executable targets were hash-verified after update:

| Executable | Version |
|---|---|
| shopper-coupons | 0.0.18 |
| promotion-display | 0.0.14 |
| __secured_product-add-gate | 0.0.13 |
| __secured_calculate-item-prices | 0.0.21 |
| __secured_calculate-custom-fees | 0.0.13 |
| __secured_calculate-totals | 0.0.34 |

Parameter keys, limits and access annotations were checked after executable-only
updates. Sequence components were retained. Frontend assets, existing tester
coupon groups and deployment flags were not changed.

After correcting deployment and deploying the identity-write optimization, the
browser measured native quantity changes of 5,841 / 2,420 / 2,314 / 2,154 ms.
The first request remained slow. Follow-up status calls captured for samples
1/2/4 took 2,392 / 1,203 / 1,148 ms. Sample 3 did not capture a completed
status request and must not be treated as a complete interaction measurement.
These measurements overlapped a separate isolated fixture run that republished
configuration; they are not a clean latency percentile baseline.

With explicit tester permission, a temporary coupon-only fixed-$10 plan
promotion and shared code were created in a second isolated guest cart. Initial
testing exposed a removal 503: the ledger attempted to set and unset
`reconciliation` in the same update. A native nonmatching/no-upsert probe
confirmed MongoDB rejected that update. Undefined values are now omitted from
the set operator, and the fixture rejects conflicting update paths.

The final isolated live run passed native financial and exact-retry assertions:

- Add both products: 1,677 ms; inactive status: 799 ms.
- Apply: 2,835 ms; following native refresh: 1,307 ms.
- Active status samples: 2,686 / 3,819 ms; after quantity changes:
  2,553 / 2,287 ms. Active status is still expensive.
- Exact apply retry: 3,620 ms, with one coupon and no duplicate discount.
- Quantity two/one native mutations: 2,485 / 1,927 ms. The fixed-$10
  item-scoped fixture discounted the selected line by $10, not $10 per unit.
- Remove: 2,560 ms; exact remove retry: 2,561 ms; following native refresh:
  1,178 ms, with the original undiscounted merchandise total restored.
- Reapply: 2,251 ms. Suspending the fixture then refreshing restored $104.98
  merchandise; the subsequent status was RELEASED.
- Cleanup suspended the temporary pool, released its reservation and archived
  its promotion. No orders or payments were made.

All **800 backend tests**, both TypeScript projects and scoped App Builder
packaging passed. Live apply/remove/retry, quantity pricing and suspension checks
also passed. Initial-request latency and expensive active-status reads remain,
so the performance investigation is **not complete** and TEST-45 remains pending.

### Controlled identity-observer comparison

The tester authorized a temporary shared-subscription test with mandatory
restoration. Three isolated runs used both identity observers, then only the
item-save observer, then both original observers restored. All three passed
apply/remove and exact retries, suspension, quantity pricing, empty-cart status,
removal of all items, re-adding fresh items and coupon reapplication/removal.

| Native operation | Both before | Item-save only | Both restored |
|---|---:|---:|---:|
| Initial two-product add | 6,031 ms | 1,429 ms | 1,421 ms |
| Plan quantity two | 2,139 ms | 1,769 ms | 2,149 ms |
| Plan quantity one | 1,968 ms | 1,540 ms | 1,814 ms |
| Re-add products after emptying | 1,871 ms | 1,279 ms | 2,776 ms |

Across the four surrounding both-observer quantity measurements, the mean was
2,017.5 ms, versus 1,654.5 ms for the two item-only measurements: approximately
363 ms less in this small sample. The initial-add result does **not** establish
a 6-to-1.4-second observer improvement: the restored run was also 1.4 seconds.
Active status remained expensive and did not improve consistently.

The original six hook descriptors, including required flags, pricing hooks,
order guard, fields, rules, headers and OAuth client/organization identifiers,
were verified after restoration. The restored configuration then passed the
complete live fixture again. The temporary pool is suspended, its reservation
released and its promotion archived. No observer was permanently removed, and
no orders or payments were made. Signed-in/merge and configurable-product
lifecycles were not covered by this observer experiment.

### Management redeployment and save verification

The tester subsequently requested deployment because promotion editing/saving
was failing. The latest scoped executables and merchant assets were deployed:

| Executable | Version |
|---|---|
| __secured_promotions-admin | 0.0.47 |
| shopper-coupons | 0.0.19 |
| __secured_calculate-totals | 0.0.35 |
| promotion-display | 0.0.15 |

Executable ZIP hashes, parameter key sets, limits, access annotations and
authenticated sequence components were verified. No webhook subscriptions or
deployment flags were changed. The first web-only deployment stopped on an
expired CLI token during an unrelated database provisioning check; a deployment
scoped to `commerce/backend-ui/2` then successfully uploaded the merchant assets
without provisioning the database.

All 97 focused management, Promotion Engine-profile, automatic-publication and ledger tests,
both TypeScript projects and scoped packaging passed. Through the public
authenticated management endpoint, an isolated inactive draft was created,
edited, saved, reloaded and archived. Existing rules/offers were preserved and
no orders were placed. This verifies the API save path, not the tester's
authenticated browser session or the cause of the originally reported error.

The CDN HTML and referenced JS/CSS matched the new build. An ordinary browser
reload still loaded the previous cached script; a cache-busted navigation loaded
`web-src.13d1c967.js` without page errors. Reopen or hard-refresh the merchant UI
before retesting. The pricing-hook redesign remains unimplemented. After this
deployment, the tester reported "much better" and "the app feels much faster"
and requested resuming manual testing at TEST-45. This is qualitative
tester feedback, not a measured latency threshold result; TEST-45 is still pending.

## Automation guidance

### Isolation and assertions

1. Bind an explicitly approved sandbox and store scope; never default to a live
   tenant or reuse a shopper's private cart. Create a run-specific guest cart and
   run-specific rule names, retaining the returned IDs.
2. Snapshot initial states for resources intentionally reused. Do not delete all
   existing promotions or enable unrelated rules. Restore only run-owned changes.
   Keep both native and custom fixture rules disabled/Draft when disposing of a run.
3. Drive changes through supported management APIs or the merchant UI. Read native
   metadata before creating conditions. Save native rules disabled first.
4. Poll publication/catalog readiness with an explicit bounded timeout; report the
   timeout instead of silently passing. The observed one-minute wait is not a
   reliable synchronization threshold.
5. Keep UI refresh and cart mutation as distinct actions. Capture the state before
   mutation, particularly TEST-08; a fixture reset must not mask stale pricing.
6. Assert currency and integer minor units, not floating-point string equality.
   Assert per-line targeting, custom discount, and before/after merchandise totals.
7. Prefer native cart API assertions plus browser checks for mini/full cart display.
   Native cart fields include `prices.discounts { label amount { value currency } }`,
   `subtotal_excluding_tax`, `subtotal_with_discount_excluding_tax`, and line
   `price`, `row_total`, and `total_item_discount`. Catalog fields are separate:
   line `catalog_discount { amount_off percent_off }` and `row_catalog_discount`.
   Do not assume a catalog saving creates a cart-discount entry.
8. Capture redacted before/after responses, publication revision, rule states,
   quantities, timestamps, and screenshots. Treat shopper cart IDs as private;
   never publish tokens, customer details, or raw authenticated request headers.
9. Fail unexpected console/API errors explicitly. Do not substitute fixture data
   for unavailable live data or infer a catalog rule identity from a price delta.

For generic cart field descriptions and contracts, see Adobe's
[discount totals contract](https://developer.adobe.com/commerce/extensibility/starter-kit/checkout/totals-collector-use-cases)
and [item-price contract](https://developer.adobe.com/commerce/extensibility/starter-kit/checkout/totals-collector-item-prices).
The JSON `assert` keys are normalized acceptance values, not literal API field
names. A future runner must implement that mapping and the named action handlers.
Historical `recorded_result` values are evidence, not instructions to skip tests,
mark expected failures as passing, or weaken assertions.

### Existing automated coverage

These are related tests, **not a live implementation of this acceptance suite**:

- [Evaluator tests](../../tests/evaluators.test.ts): discount patches, targeting,
  allocation, compounded discounts, and protection of existing native discounts.
- [Catalog ownership tests](../../tests/catalog-source.test.ts): configured native
  versus custom catalog ownership.
- [Native catalog tests](../../tests/native-catalog.test.ts): scoped API operations,
  disabled creation, activation guards, fingerprints, and source-switch safety.
- [Promotion display tests](../../tests/promotion-display.test.ts): matching labels,
  totals, allocation conservation, and rejection of stale/inconsistent display data.
- [Merchant browser tests](../../tests/promotion-ux.test.mjs): management UI behavior
  against fixture APIs, not real native catalog propagation.

The separate storefront repository's `test/cart-discounts.test.mjs` and
`test/cart-discounts-rendering.test.mjs` cover shopper discount helpers/rendering.
They likewise do not replace live native propagation and lifecycle checks.

### Not covered by these manual results

Coupon usage exhaustion, registered-customer pricing, other customer groups, multiple
websites/currencies, shipping/tax calculations, order submission, payment,
cancellation/refund accounting, free gifts, scheduling boundaries, and all Promotion Engine
requirement variants were not certified by these cases. No order placement or
historical-data cleanup is part of this suite.

PDP price consistency, exact catalog-rule attribution, named catalog messaging,
and storefront-to-app display transport remain deferred. Do not add a blanket
"no storefront Runtime calls" assertion to these historical passes: the existing
storefront still uses app APIs, and its future display architecture was deferred.
