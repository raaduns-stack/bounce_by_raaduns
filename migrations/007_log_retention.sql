ALTER TABLE bounce_processing
  ADD COLUMN received_at DATETIME NULL,
  ADD COLUMN source_deleted_at DATETIME NULL,
  ADD KEY idx_bounce_processing_retention (inbox_id, received_at, processing_status);

CREATE TABLE IF NOT EXISTS bounce_retention_policies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  age_value INT UNSIGNED NOT NULL,
  age_unit VARCHAR(12) NOT NULL,
  capture_status VARCHAR(20) NOT NULL DEFAULT 'either',
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  audit_retention_days INT UNSIGNED NULL DEFAULT NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_retention_policy_enabled (is_enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_retention_policy_mailboxes (
  policy_id BIGINT UNSIGNED NOT NULL,
  inbox_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (policy_id, inbox_id),
  CONSTRAINT fk_retention_mailbox_policy FOREIGN KEY (policy_id) REFERENCES bounce_retention_policies(id) ON DELETE CASCADE,
  CONSTRAINT fk_retention_mailbox_inbox FOREIGN KEY (inbox_id) REFERENCES bounce_inboxes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_retention_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  policy_id BIGINT UNSIGNED NOT NULL,
  trigger_type VARCHAR(20) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'running',
  candidates INT UNSIGNED NOT NULL DEFAULT 0,
  source_deleted INT UNSIGNED NOT NULL DEFAULT 0,
  database_deleted INT UNSIGNED NOT NULL DEFAULT 0,
  failed INT UNSIGNED NOT NULL DEFAULT 0,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  error_message TEXT NULL,
  KEY idx_retention_runs_policy_started (policy_id, started_at),
  CONSTRAINT fk_retention_run_policy FOREIGN KEY (policy_id) REFERENCES bounce_retention_policies(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_retention_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT UNSIGNED NOT NULL,
  policy_id BIGINT UNSIGNED NOT NULL,
  inbox_id BIGINT UNSIGNED NOT NULL,
  processing_id BIGINT UNSIGNED NOT NULL,
  message_uid BIGINT UNSIGNED NOT NULL,
  uid_validity BIGINT UNSIGNED NOT NULL,
  received_at DATETIME NULL,
  capture_status VARCHAR(20) NOT NULL,
  source_delete_status VARCHAR(24) NOT NULL,
  database_delete_status VARCHAR(24) NOT NULL,
  source_bounce_snapshot JSON NULL,
  detail TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_retention_audit_created (created_at),
  KEY idx_retention_audit_policy (policy_id, created_at),
  KEY idx_retention_audit_run (run_id),
  CONSTRAINT fk_retention_audit_run FOREIGN KEY (run_id) REFERENCES bounce_retention_runs(id) ON DELETE RESTRICT,
  CONSTRAINT fk_retention_audit_policy FOREIGN KEY (policy_id) REFERENCES bounce_retention_policies(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
