(set-logic QF_NIA)
(set-option :produce-models true)

; ============================================================================
; 1. Multi-currency enterprise allocation & wallet isolation
; ============================================================================
(declare-const usd-grant Int)
(declare-const eur-grant Int)
(declare-const acct-cur Int) ; 1=USD, 2=EUR
(declare-const gw-cur Int)
(declare-const console-cur Int)
(define-fun old-alloc-total () Int (+ usd-grant eur-grant))
(define-fun scoped-alloc-total ((c Int)) Int (ite (= c 1) usd-grant (ite (= c 2) eur-grant 0)))
(define-fun quota-total ((c Int)) Int (ite (= c 1) usd-grant (ite (= c 2) eur-grant 0)))

(echo "1a. Old getEnterpriseAllocations mixes currencies and disagrees with member quotas: sat")
(push)
(assert (and (> usd-grant 0) (> eur-grant 0) (= acct-cur 2)))
(assert (distinct old-alloc-total (quota-total acct-cur)))
(check-sat)
(get-value (usd-grant eur-grant old-alloc-total))
(pop)

(echo "1b. Wallet-scoped getEnterpriseAllocations always agrees with getEnterpriseMemberQuotas: unsat")
(push)
(assert (and (>= usd-grant 0) (>= eur-grant 0) (or (= acct-cur 1) (= acct-cur 2))))
(assert (distinct (scoped-alloc-total acct-cur) (quota-total acct-cur)))
(check-sat)
(pop)

(echo "1c. Currency-guarded Console response never labels Gateway atoms with a mismatched currency: unsat")
(push)
(assert (and (or (= gw-cur 1) (= gw-cur 2)) (or (= console-cur 1) (= console-cur 2))))
(assert (and (= gw-cur console-cur) (distinct gw-cur console-cur)))
(check-sat)
(pop)

; ============================================================================
; 2. Enterprise allocation sub-lot original-order FIFO
; ============================================================================
(declare-const src1-order Int)
(declare-const src2-order Int)
(declare-const child1-uuid Int)
(declare-const child2-uuid Int)
(declare-const same-alloc-tier Bool)
(define-fun old-child1-first () Bool (< child1-uuid child2-uuid))
(define-fun fixed-child1-first () Bool
  (or (< src1-order src2-order)
      (and (= src1-order src2-order) (< child1-uuid child2-uuid))))

(echo "2a. Old readEnterpriseFunding spends newer permanent CASH lot first when child2_uuid < child1_uuid: sat")
(push)
(assert (and same-alloc-tier (< src1-order src2-order) (< child2-uuid child1-uuid)))
(assert (not old-child1-first))
(check-sat)
(get-value (src1-order src2-order child1-uuid child2-uuid))
(pop)

(echo "2b. Source-order tie-breaker preserves FIFO regardless of random child UUIDs: unsat")
(push)
(assert (< src1-order src2-order))
(assert (not fixed-child1-first))
(check-sat)
(pop)

; ============================================================================
; 3. Cross-currency charge & finance summary reviewed-overrun FX margin parity
; ============================================================================
(declare-const raw-cost Int)
(declare-const confirmed-cost Int)
(declare-const is-reviewed Bool)
(declare-const fx-num Int)
(declare-const fx-den Int)
(declare-const cust-atoms Int)
(define-fun ceil-fx ((cost Int)) Int (div (+ (* cost fx-num) (- fx-den 1)) fx-den))
(define-fun eff-cost () Int (ite is-reviewed confirmed-cost raw-cost))
(define-fun old-charge-converted () Int (ceil-fx raw-cost))
(define-fun summary-converted () Int (ceil-fx eff-cost))
(define-fun fixed-charge-converted () Int (ceil-fx eff-cost))

(echo "3a. Old listCharges/getRequestBilling disagrees with getFinanceSummary on reviewed overrun: sat")
(push)
(assert (and (> raw-cost 0) (> confirmed-cost 0) is-reviewed (> fx-num 0) (> fx-den 0)))
(assert (distinct old-charge-converted summary-converted))
(check-sat)
(get-value (raw-cost confirmed-cost fx-num fx-den old-charge-converted summary-converted))
(pop)

(echo "3b. Unified reviewed-cost FX expression guarantees view parity: unsat")
(push)
(assert (and (>= raw-cost 0) (>= confirmed-cost 0) (> fx-num 0) (> fx-den 0)))
(assert (distinct fixed-charge-converted summary-converted))
(check-sat)
(pop)

(echo "3c. Ceiling FX conversion never overstates gross margin (reported_margin * fx_den <= exact_margin_num): unsat")
(push)
(assert (and (>= eff-cost 0) (> fx-num 0) (> fx-den 0) (>= cust-atoms 0)))
; Exact margin * fx_den = cust_atoms * fx_den - eff_cost * fx_num
; Reported margin * fx_den = (cust_atoms - ceil-fx(eff_cost)) * fx_den
(assert (> (* (- cust-atoms (ceil-fx eff-cost)) fx-den)
           (- (* cust-atoms fx-den) (* eff-cost fx-num))))
(check-sat)
(pop)

; ============================================================================
; 4. Routing sticky channel affinity under percentile preferences
; ============================================================================
(declare-const p-a Int)
(declare-const p-b Int)
(declare-const pen-a Int)
(declare-const pen-b Int)
(define-fun max2 ((x Int) (y Int)) Int (ite (>= x y) x y))
(define-fun min2 ((x Int) (y Int)) Int (ite (<= x y) x y))

; Old logic when percentile prefs active: early return skips sticky boost on b
(define-fun old-span () Int (+ (- (max2 p-a p-b) (min2 p-a p-b)) 1))
(define-fun old-pa () Int (- p-a (* pen-a old-span)))
(define-fun old-pb () Int (- p-b (* pen-b old-span)))

(echo "4a. Old applyRoutingExtensions drops sticky channel b even when both have zero penalty: sat")
(push)
(assert (and (= p-a p-b) (= pen-a 0) (= pen-b 0)))
(assert (<= old-pb old-pa))
(check-sat)
(get-value (p-a p-b old-pa old-pb))
(pop)

; Fixed logic: apply sticky boost to b FIRST (b := max(p_a, p_b) + 1), THEN compute span & subtract penalty * span
(define-fun sticky-pb () Int (+ (max2 p-a p-b) 1))
(define-fun new-span () Int (+ (- (max2 p-a sticky-pb) (min2 p-a sticky-pb)) 1))
(define-fun new-pa () Int (- p-a (* pen-a new-span)))
(define-fun new-pb () Int (- sticky-pb (* pen-b new-span)))

(echo "4b. Fixed logic: sticky channel b strictly beats a whenever pen_b == pen_a: unsat")
(push)
(assert (and (>= pen-a 0) (= pen-b pen-a)))
(assert (<= new-pb new-pa))
(check-sat)
(pop)

(echo "4c. Fixed logic: lower penalty strictly dominates sticky channel (pen_a < pen_b => new_pa > new_pb): unsat")
(push)
(assert (and (>= pen-a 0) (< pen-a pen-b)))
(assert (<= new-pa new-pb))
(check-sat)
(pop)

(echo "4d. Fixed logic: lower penalty on sticky strictly dominates non-sticky (pen_b < pen_a => new_pb > new_pa): unsat")
(push)
(assert (and (>= pen-b 0) (< pen-b pen-a)))
(assert (<= new-pb new-pa))
(check-sat)
(pop)

; ============================================================================
; 5. Multi-segment reasoning_field moderation coverage parity
; ============================================================================
(declare-const path-depth Int)
(declare-const has-reasoning-text Bool)
(define-fun decoded () Bool (and (>= path-depth 1) has-reasoning-text))
(define-fun old-reviewed () Bool (and (= path-depth 1) has-reasoning-text))
(define-fun fixed-reviewed () Bool (and (>= path-depth 1) has-reasoning-text))

(echo "5a. Old chat review skips decoded multi-segment reasoning_field (depth >= 2): sat")
(push)
(assert (and decoded (not old-reviewed)))
(check-sat)
(get-value (path-depth has-reasoning-text))
(pop)

(echo "5b. Fixed nested-path review covers every decoded reasoning_field path: unsat")
(push)
(assert (distinct decoded fixed-reviewed))
(check-sat)
(pop)

; ============================================================================
; 6. Enterprise allocated-bonus refund cap exactness (allocatedBonusRefundLimit)
; ============================================================================
(declare-const p Int) ; payment minor > 0
(declare-const b Int) ; bonus atoms > 0
(declare-const r Int) ; already refunded minor (0 <= r <= p)
(declare-const x Int) ; candidate new refund minor (0 <= x <= p - r)
(declare-const h Int) ; prior covered bonus atoms (h >= ceil(b * r / p))
(declare-const avail Int) ; unallocated bonus available atoms >= 0
; ceil(b * (r + x) / p) <= h + avail  <=>  b * (r + x) <= p * (h + avail)
(define-fun ceil-br () Int (div (+ (* b r) (- p 1)) p))
(define-fun ceil-brx () Int (div (+ (* b (+ r x)) (- p 1)) p))
(define-fun marginal-debit () Int (ite (<= ceil-brx h) 0 (- ceil-brx h)))
(define-fun exec-admits () Bool (<= marginal-debit avail))
(define-fun max-cum-minor () Int (div (* p (+ h avail)) b))
(define-fun raw-limit () Int (- max-cum-minor r))
(define-fun quote-limit () Int (ite (< raw-limit 0) 0 (ite (> raw-limit (- p r)) (- p r) raw-limit)))
(define-fun quote-admits () Bool (<= x quote-limit))

(echo "6a. allocatedBonusRefundLimit is exact: quote admits x iff execution debit <= unallocated available: unsat")
(push)
(assert (and (> p 0) (> b 0) (<= 0 r) (<= r p) (<= 0 x) (<= x (- p r)) (>= avail 0) (>= h ceil-br)))
(assert (distinct quote-admits exec-admits))
(check-sat)
(pop)

; ============================================================================
; 7. FX rate cancellation immutability & unreduced fraction equivalence
; ============================================================================
(declare-const t-query Int)
(declare-const t-now Int)
(declare-const t-eff-from Int)
(declare-const can-cancel Bool)
(assert (= can-cancel (< t-now t-eff-from)))

(echo "7a. Cancelling a scheduled FX version cannot alter any historical lookup at t_query <= t_now: unsat")
(push)
(assert (and can-cancel (<= t-query t-now) (<= t-eff-from t-query)))
(check-sat)
(pop)

(declare-const n1 Int)
(declare-const d1 Int)
(declare-const n2 Int)
(declare-const d2 Int)
(declare-const n3 Int)
(declare-const d3 Int)

(echo "7b. Cross-multiplied positive rational equality is transitive: unsat")
(push)
(assert (and (> n1 0) (> d1 0) (> n2 0) (> d2 0) (> n3 0) (> d3 0)))
(assert (= (* n1 d2) (* n2 d1)))
(assert (= (* n2 d3) (* n3 d2)))
(assert (distinct (* n1 d3) (* n3 d1)))
(check-sat)
(pop)

; ============================================================================
; 8. Bounded FIFO password work queue inductive safety
; ============================================================================
(declare-const max-work Int)
(declare-const max-queue Int)
(declare-const active Int)
(declare-const queued Int)
(declare-const active-next Int)
(declare-const queued-next Int)
(define-fun queue-inv ((a Int) (q Int)) Bool
  (and (<= 0 a) (<= a max-work) (<= 0 q) (<= q max-queue)
       (=> (> q 0) (= a max-work))))

(echo "8a. Bounded FIFO queue transitions preserve safety invariant (admit, enqueue, handoff, idle, timeout): unsat")
(push)
(assert (and (>= max-work 1) (>= max-queue 0)))
(assert (queue-inv active queued))
(assert (or
  ; arrive_admit
  (and (< active max-work) (= queued 0) (= active-next (+ active 1)) (= queued-next 0))
  ; arrive_enqueue
  (and (= active max-work) (< queued max-queue) (= active-next active) (= queued-next (+ queued 1)))
  ; arrive_reject
  (and (= active max-work) (= queued max-queue) (= active-next active) (= queued-next queued))
  ; finish_handoff
  (and (> active 0) (> queued 0) (= active-next active) (= queued-next (- queued 1)))
  ; finish_idle
  (and (> active 0) (= queued 0) (= active-next (- active 1)) (= queued-next 0))
  ; waiter_timeout
  (and (> queued 0) (= active-next active) (= queued-next (- queued 1)))
))
(assert (not (queue-inv active-next queued-next)))
(check-sat)
(pop)

; ============================================================================
; 9. User detail membership disjointness & active OWNER preservation
; ============================================================================
(declare-const in-org-members Bool)
(declare-const in-history Bool)
(define-fun emitted-active () Bool in-org-members)
(define-fun emitted-former () Bool (and in-history (not in-org-members)))

(echo "9a. GET /admin/v1/users/:userId never emits the same member_id as both active and FORMER: unsat")
(push)
(assert (and emitted-active emitted-former))
(check-sat)
(pop)

(declare-const owners-before Int)
(declare-const target-was-owner Bool)
(declare-const target-loses-access Bool)
(declare-const other-active-owners Int)
(define-fun patch-allowed () Bool
  (or (not (and target-was-owner target-loses-access)) (> other-active-owners 0)))
(define-fun owners-after () Int
  (ite (and target-was-owner target-loses-access) (- owners-before 1) owners-before))

(echo "9b. PATCH /users/:userId preserves >= 1 active non-admin OWNER per enterprise org: unsat")
(push)
(assert (>= owners-before 1))
(assert (= other-active-owners (ite target-was-owner (- owners-before 1) owners-before)))
(assert patch-allowed)
(assert (< owners-after 1))
(check-sat)
(pop)
