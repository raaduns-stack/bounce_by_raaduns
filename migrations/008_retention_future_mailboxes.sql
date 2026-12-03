ALTER TABLE bounce_retention_policies
  ADD COLUMN scope_all_mailboxes TINYINT(1) NOT NULL DEFAULT 0 AFTER capture_status;
