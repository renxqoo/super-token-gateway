(set-logic QF_BV)

(define-fun bit-step ((register (_ BitVec 32))) (_ BitVec 32)
  (bvxor
    (bvlshr register #x00000001)
    (ite (= ((_ extract 0 0) register) #b1) #xedb88320 #x00000000)))

(define-fun byte-steps ((register (_ BitVec 32))) (_ BitVec 32)
  (bit-step (bit-step (bit-step (bit-step (bit-step (bit-step (bit-step (bit-step register)))))))))

(declare-const register (_ BitVec 32))
(declare-const input (_ BitVec 8))
(define-fun mixed () (_ BitVec 32)
  (bvxor register ((_ zero_extend 24) input)))

(assert (distinct
  (byte-steps mixed)
  (bvxor (byte-steps (bvand mixed #x000000ff)) (bvlshr register #x00000008))))
(check-sat)
