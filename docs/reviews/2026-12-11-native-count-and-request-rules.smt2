(set-logic QF_LIA)

(declare-const selected-generation Int)
(declare-const other-generation Int)
(declare-const count-target Int)

(echo "Comparing only the selected route allowed counting to call another generation endpoint")
(push)
(assert (distinct count-target selected-generation))
(assert (= count-target other-generation))
(check-sat)
(get-value (selected-generation other-generation count-target))
(pop)

(echo "Counting is excluded from the set of known generation endpoints")
(push)
(assert (and (distinct count-target selected-generation) (distinct count-target other-generation)))
(assert (= count-target other-generation))
(check-sat)
(pop)

(declare-const local-input Int)
(declare-const native-input Int)
(define-fun guarded-input () Int
  (ite (>= local-input native-input) local-input native-input))

(echo "An accepted native count cannot lower the conservative input estimate")
(push)
(assert (or (< guarded-input local-input) (< guarded-input native-input)))
(check-sat)
(pop)

(declare-const customer-held Int)
(declare-const supplier-held Int)
(declare-const customer-quote Int)
(declare-const supplier-quote Int)
(declare-const frozen-price Int)
(declare-const final-price Int)

(define-fun dispatch () Bool
  (and (<= customer-quote customer-held) (<= supplier-quote supplier-held)
    (= final-price frozen-price)))

(echo "The final quote must be funded on both sides and use the frozen tariff")
(push)
(assert dispatch)
(assert (or (> customer-quote customer-held) (> supplier-quote supplier-held)
            (distinct final-price frozen-price)))
(check-sat)
(pop)

(echo "A smaller output bound may trigger a different pricing selector")
(declare-const initial-output Int)
(declare-const final-output Int)
(define-fun scenario-price ((output Int)) Int
  (ite (= output 8) 1400 14))
(push)
(assert (= initial-output 8))
(assert (and (> final-output 0) (< final-output initial-output)))
(assert (distinct (scenario-price initial-output) (scenario-price final-output)))
(check-sat)
(get-value (initial-output final-output (scenario-price initial-output) (scenario-price final-output)))
(pop)
