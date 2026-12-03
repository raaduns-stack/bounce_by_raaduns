ALTER TABLE bounce_logs
  ADD COLUMN suppression_status VARCHAR(32) NOT NULL DEFAULT 'not_evaluated',
  ADD COLUMN subscriber_id BIGINT UNSIGNED NULL,
  ADD COLUMN subscriber_previous_status VARCHAR(32) NULL,
  ADD COLUMN suppression_checked_at DATETIME NULL,
  ADD COLUMN suppression_error TEXT NULL,
  ADD KEY idx_bounce_logs_suppression_status (suppression_status);
