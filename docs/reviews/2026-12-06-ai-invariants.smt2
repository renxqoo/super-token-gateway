(set-logic ALL)

(declare-datatype Event ((wire-end) (plugin-done) (read-eof) (bad-frame) (abort-stream) (ledger-ack) (emit-terminal)))
(declare-datatype Stream ((state (wire Bool) (plugin Bool) (eof Bool) (failed Bool) (stopped Bool) (acked Bool) (emitted Bool))))

(define-fun initial () Stream (state false false false false false false false))
(define-fun complete ((s Stream) (wasm Bool)) Bool
  (and (wire s) (or (not wasm) (plugin s)) (eof s) (not (failed s))))
(define-fun can-emit ((s Stream) (wasm Bool)) Bool
  (and (complete s wasm) (acked s) (not (stopped s))))
(define-fun next ((s Stream) (event Event) (wasm Bool)) Stream
  (ite (emitted s) s
    (state
      (or (wire s) (= event wire-end))
      (or (plugin s) (= event plugin-done))
      (or (eof s) (= event read-eof))
      (or (failed s) (= event bad-frame))
      (or (stopped s) (= event abort-stream))
      (or (acked s) (and (= event ledger-ack) (complete s wasm)))
      (and (= event emit-terminal) (can-emit s wasm)))))
(define-fun invariant ((s Stream) (wasm Bool)) Bool
  (=> (emitted s) (can-emit s wasm)))

(declare-const s Stream)
(declare-const event Event)
(declare-const wasm Bool)

(echo "initial release invariant: unsat")
(push)
(assert (not (invariant initial wasm)))
(check-sat)
(pop)

(echo "release invariant preserved for an arbitrary event and reachable prefix: unsat")
(push)
(assert (invariant s wasm))
(assert (not (invariant (next s event wasm) wasm)))
(check-sat)
(pop)

(echo "old WASM completion tested protocol EOF without plugin done: sat")
(push)
(assert (and (wire s) (eof s) (not (failed s)) (not (plugin s))))
(check-sat)
(get-value ((wire s) (plugin s) (eof s)))
(pop)

(echo "new WASM completion requires plugin done: unsat")
(push)
(assert (and (complete s true) (not (plugin s))))
(check-sat)
(pop)

(echo "old buffered check observed the connection before delayed settlement: sat")
(push)
(assert (and (complete s wasm) (not (acked s)) (not (stopped s)) (not (emitted s))))
(define-fun after-ack () Stream (next (next s abort-stream wasm) ledger-ack wasm))
(assert (stopped after-ack))
(assert (acked after-ack))
(check-sat)
(pop)

(echo "acknowledgment arriving after interruption cannot release the terminal: unsat")
(push)
(assert (and (stopped s) (not (emitted s))))
(assert (emitted (next (next s ledger-ack wasm) emit-terminal wasm)))
(check-sat)
(pop)

(echo "a named error followed by ordinary EOF and acknowledgment cannot release the terminal: unsat")
(push)
(assert (not (emitted s)))
(assert (emitted (next (next (next (next s bad-frame wasm) read-eof wasm) ledger-ack wasm) emit-terminal wasm)))
(check-sat)
(pop)

(declare-const cjk Int)
(declare-const other Int)
(declare-const bytes Int)
(define-fun count-string () Int (div (+ (* 6 cjk) other 3) 4))

(echo "public text count is at most its serialized UTF-8 byte contribution: unsat")
(push)
(assert (and (>= cjk 0) (>= other 0) (>= bytes (+ (* 3 cjk) other))))
(assert (> count-string bytes))
(check-sat)
(pop)

(declare-const items Int)
(define-fun old-reservation () Int (ite (= items 0) 475 (+ 474 (* 17 items))))

(echo "counting plain tool metadata as 256-token media can exceed the reservation: sat")
(push)
(assert (>= items 0))
(assert (> (+ 18 (* 256 items)) old-reservation))
(check-sat)
(get-value (items (+ 18 (* 256 items)) old-reservation))
(pop)
