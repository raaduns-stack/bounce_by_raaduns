ALTER TABLE sender_accounts
  ADD COLUMN smtp_verification_status VARCHAR(16) NOT NULL DEFAULT 'not_tested' AFTER status,
  ADD COLUMN smtp_verified_at DATETIME NULL AFTER smtp_verification_status,
  ADD COLUMN smtp_verification_diagnostic VARCHAR(500) NULL AFTER smtp_verified_at,
  ADD COLUMN smtp_verification_fingerprint CHAR(64) NULL AFTER smtp_verification_diagnostic,
  ADD KEY idx_sender_smtp_verification (smtp_verification_status, smtp_verified_at);
