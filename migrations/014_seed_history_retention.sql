ALTER TABLE sender_seed_test_results
  DROP FOREIGN KEY fk_seed_result_sender,
  DROP FOREIGN KEY fk_seed_result_recipient,
  MODIFY sender_account_id BIGINT UNSIGNED NULL,
  MODIFY seed_sender_account_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT fk_seed_result_sender_keep FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_seed_result_recipient_keep FOREIGN KEY (seed_sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL;
