ALTER TABLE bounce_inboxes
  ADD COLUMN connection_verified_at DATETIME NULL,
  ADD COLUMN connection_verified_hash CHAR(64) NULL,
  ADD COLUMN connection_test_status VARCHAR(24) NOT NULL DEFAULT 'not_tested',
  ADD COLUMN connection_test_message VARCHAR(500) NULL;
