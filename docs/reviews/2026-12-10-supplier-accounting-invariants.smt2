(set-logic QF_LIA)

(declare-const source_revision_at_fetch Int)
(declare-const source_revision_at_write Int)
(declare-const source_active_at_write Bool)
(declare-const reply_matches_expected_attempt Bool)
(define-fun stale_poll_write () Bool reply_matches_expected_attempt)
(define-fun fenced_poll_write () Bool
  (and reply_matches_expected_attempt source_active_at_write
       (= source_revision_at_write source_revision_at_fetch)))

(echo "An unfenced poll can submit a response from a disabled or replaced source")
(push)
(assert (and stale_poll_write (> source_revision_at_write source_revision_at_fetch) (not source_active_at_write)))
(check-sat)
(pop)

(echo "A changed or disabled source cannot submit an earlier poll response")
(push)
(assert (and fenced_poll_write
  (or (distinct source_revision_at_fetch source_revision_at_write) (not source_active_at_write))))
(check-sat)
(pop)

(declare-const current_revision Int)
(declare-const user_revision_one Int)
(declare-const user_revision_two Int)
(declare-const awaiting_review Bool)
(define-fun accepted_one () Bool (and awaiting_review (= current_revision user_revision_one)))
(define-fun updated_revision () Int (+ current_revision (ite accepted_one 1 0)))
(define-fun accepted_two () Bool (and awaiting_review (= updated_revision user_revision_two)))

(echo "Two decisions carrying the same revision cannot both commit")
(push)
(assert (= user_revision_one user_revision_two))
(assert (and accepted_one accepted_two))
(check-sat)
(pop)

(declare-const ledger_pending_at_conflict Bool)
(declare-const new_conflict Bool)
(declare-const correspondent_attempt Bool)
(declare-const receipt_associated_manually Bool)
(define-fun old_quarantine () Bool (and new_conflict correspondent_attempt (not receipt_associated_manually)))
(define-fun current_quarantine () Bool (and new_conflict correspondent_attempt))

(echo "The automatically scoped quarantine did not stop a manual association")
(push)
(assert (and ledger_pending_at_conflict new_conflict correspondent_attempt receipt_associated_manually (not old_quarantine)))
(check-sat)
(pop)

(echo "A new conflict committed first prevents the associated pending receipt from posting")
(push)
(assert (and ledger_pending_at_conflict new_conflict correspondent_attempt (not current_quarantine)))
(check-sat)
(pop)

(declare-const old_cursor Int)
(declare-const fetched_cursor Int)
(declare-const returned_cursor Int)
(declare-const persisted_rows Int)
(declare-const page_rows Int)
(assert (and (>= page_rows 0) (>= persisted_rows 0) (<= persisted_rows page_rows)))
(define-fun committed_cursor () Int
  (ite (and fenced_poll_write (= old_cursor fetched_cursor) (= persisted_rows page_rows))
    returned_cursor old_cursor))

(echo "A page with unpersisted rows or a stale saved cursor cannot advance")
(push)
(assert (and (or (< persisted_rows page_rows) (distinct fetched_cursor old_cursor))
             (distinct committed_cursor old_cursor)))
(check-sat)
(pop)

(declare-const saved_amount Int)
(declare-const new_amount Int)
(declare-const sample_success Bool)
(declare-const same_connection_revision Bool)
(declare-const fresh_observation Bool)
(define-fun observed_amount () Int
  (ite fresh_observation
    (ite sample_success new_amount (ite same_connection_revision saved_amount (- 1)))
    saved_amount))

(echo "A failed refresh in the same connection revision cannot alter the last successful amount")
(push)
(assert (and same_connection_revision (not sample_success) (distinct observed_amount saved_amount)))
(check-sat)
(pop)
