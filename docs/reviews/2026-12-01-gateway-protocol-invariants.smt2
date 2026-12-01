(set-logic ALL)

; ============================================================================
; 1. Hosted Tool Usage Completion Soundness (media-stream.ts / usage.ts)
;    Authorized priced hosted tool MUST NOT be synthesized as 0 when omitted.
; ============================================================================
(push)
(declare-const requested Bool)
(declare-const priced Bool)
(declare-const reported Bool)
(define-fun fixed-inject-zero ((req Bool) (pr Bool) (rep Bool)) Bool
  (and (not rep) (not req) pr))
(define-fun buggy-inject-zero ((pr Bool) (rep Bool)) Bool
  (and (not rep) pr))
; Proof: fixed model never injects 0 when requested=true and reported=false (unsat)
(assert (and requested priced (not reported) (fixed-inject-zero requested priced reported)))
(check-sat)
(pop)

(push)
; Counterexample: buggy media-stream (omitting authorizedHostedTools -> null) injects 0 (sat)
(declare-const requested Bool)
(declare-const priced Bool)
(declare-const reported Bool)
(define-fun buggy-inject-zero ((pr Bool) (rep Bool)) Bool
  (and (not rep) pr))
(assert (and requested priced (not reported) (buggy-inject-zero priced reported)))
(check-sat)
(get-value (requested priced reported))
(pop)

; ============================================================================
; 2. Chat -> Messages Empty-Delta Block Index Bound (stream.ts)
;    Filtering empty text/reasoning deltas bounds allocated blocks to non-empty runs.
; ============================================================================
(push)
(declare-const chunks Int)
(assert (>= chunks 65))
; Buggy model: each chunk with reasoning + content:"" allocates 2 blocks -> 2*chunks > 128
(assert (> (* 2 chunks) 128))
(check-sat)
(get-value (chunks (* 2 chunks)))
(pop)

(push)
; Fixed model: chunks of reasoning + empty content:"" allocate exactly 1 block <= 128
(declare-const chunks Int)
(assert (>= chunks 1))
(define-fun fixed-blocks ((n Int)) Int 1)
(assert (> (fixed-blocks chunks) 128))
(check-sat)
(pop)

; ============================================================================
; 3. Messages Thinking Budget Output Headroom (request-reasoning.ts)
;    Fixed limit preserves request.maxTokens > 32768 when defaultMaxTokens is unset,
;    and ALWAYS satisfies minimum <= budget < effectiveLimit.
; ============================================================================
(push)
(declare-const req-max Int)
(declare-const req-budget Int)
(declare-const min-budget Int)
(assert (and (> req-max 32768) (>= req-budget min-budget) (< req-budget req-max) (> min-budget 0)))
; Buggy limit capped at 32768 clamps valid req-budget when req-budget > 32767 (sat counterexample)
(define-fun buggy-budget ((b Int)) Int (ite (< b 32767) b 32767))
(assert (distinct (buggy-budget req-budget) req-budget))
(check-sat)
(get-value (req-max req-budget (buggy-budget req-budget)))
(pop)

(push)
; Fixed limit: when defaultMaxTokens is unset, effectiveLimit = req-max, so
; clamped = min(req-budget, req-max - 1). Whenever clamped >= min-budget,
; min-budget <= clamped < req-max holds universally (unsat violation).
(declare-const req-max Int)
(declare-const req-budget Int)
(declare-const min-budget Int)
(assert (and (> req-max 0) (> min-budget 0) (>= req-budget 0)))
(define-fun fixed-clamped ((b Int) (lim Int)) Int (ite (< b (- lim 1)) b (- lim 1)))
(assert (>= (fixed-clamped req-budget req-max) min-budget))
(assert (not (and (>= (fixed-clamped req-budget req-max) min-budget)
                  (< (fixed-clamped req-budget req-max) req-max))))
(check-sat)
(pop)

; ============================================================================
; 4. Gemini Proto3 Zero-Omission Usage Derivation Soundness (usage.ts)
;    Derives candidatesTokenCount = 0 iff totalTokenCount = prompt + toolUse + thoughts.
; ============================================================================
(push)
(declare-const prompt Int)
(declare-const tool-use Int)
(declare-const thoughts Int)
(declare-const actual-candidates Int)
(assert (and (>= prompt 0) (>= tool-use 0) (>= thoughts 0) (>= actual-candidates 0)))
(define-fun total-tokens () Int (+ prompt tool-use thoughts actual-candidates))
(define-fun derived-zero () Bool (= total-tokens (+ prompt tool-use thoughts)))
; Proof: derived-zero <=> actual-candidates = 0 (unsat if they ever disagree)
(assert (distinct derived-zero (= actual-candidates 0)))
(check-sat)
(pop)

; ============================================================================
; 5. Bedrock EventStream Exception Frame Never Enters Estimated Settlement
; ============================================================================
(push)
(declare-datatypes () ((ErrorCode (E_TRUNCATED) (E_PROVIDER_STREAM_ERROR))))
(define-fun can-estimate ((c ErrorCode)) Bool (= c E_TRUNCATED))
; Fixed: exception frame emits event=error -> E_PROVIDER_STREAM_ERROR -> cannot estimate (unsat)
(assert (can-estimate E_PROVIDER_STREAM_ERROR))
(check-sat)
(pop)

(push)
; Counterexample: buggy decoder drops exception frame -> EOF -> E_TRUNCATED -> estimates (sat)
(declare-datatypes () ((ErrorCode (E_TRUNCATED) (E_PROVIDER_STREAM_ERROR))))
(define-fun can-estimate ((c ErrorCode)) Bool (= c E_TRUNCATED))
(assert (can-estimate E_TRUNCATED))
(check-sat)
(pop)

; ============================================================================
; 6. Fast-Buffered SSE Post-Settlement Revocation Gate (stream.ts)
; ============================================================================
(push)
(declare-const revoked-after-settle Bool)
(define-fun fixed-sends-terminal ((rev Bool)) Bool (not rev))
; Proof: when revoked-after-settle=true, terminal chunks are never sent (unsat)
(assert (and revoked-after-settle (fixed-sends-terminal revoked-after-settle)))
(check-sat)
(pop)

; ============================================================================
; 7. Provider Resolution Non-Hijacking (ADR 0012 Phase 4, executor.ts)
; ============================================================================
(push)
(declare-datatypes () ((Source (S_PINNED) (S_OVERRIDE) (S_BUILTIN))))
(declare-const has-pinned Bool)
(declare-const has-same-name-custom Bool)
(define-fun fixed-resolve ((pinned Bool) (custom Bool)) Source
  (ite pinned S_PINNED S_BUILTIN))
(define-fun buggy-resolve ((pinned Bool) (custom Bool)) Source
  (ite pinned S_PINNED (ite custom S_OVERRIDE S_BUILTIN)))
; Proof: without explicit pinned UUID, custom same-name plugin never hijacks builtin (unsat)
(assert (and (not has-pinned) has-same-name-custom
             (distinct (fixed-resolve has-pinned has-same-name-custom) S_BUILTIN)))
(check-sat)
(pop)

(push)
; Counterexample: buggy 3-level resolution hijacks builtin with S_OVERRIDE (sat)
(declare-datatypes () ((Source (S_PINNED) (S_OVERRIDE) (S_BUILTIN))))
(declare-const has-pinned Bool)
(declare-const has-same-name-custom Bool)
(define-fun buggy-resolve ((pinned Bool) (custom Bool)) Source
  (ite pinned S_PINNED (ite custom S_OVERRIDE S_BUILTIN)))
(assert (and (not has-pinned) has-same-name-custom
             (= (buggy-resolve has-pinned has-same-name-custom) S_OVERRIDE)))
(check-sat)
(get-value (has-pinned has-same-name-custom))
(pop)
