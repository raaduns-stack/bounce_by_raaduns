ALTER TABLE bounce_retention_policies
  ADD COLUMN archived_at DATETIME NULL DEFAULT NULL AFTER updated_at,
  ADD KEY idx_retention_policy_archived (archived_at);
