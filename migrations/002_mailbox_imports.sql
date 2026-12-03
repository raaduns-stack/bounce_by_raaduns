CREATE TABLE IF NOT EXISTS bounce_mailbox_imports (
  inbox_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  uid_validity BIGINT UNSIGNED NULL,
  import_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  last_uid BIGINT UNSIGNED NOT NULL DEFAULT 0,
  total_messages INT UNSIGNED NOT NULL DEFAULT 0,
  processed_messages INT UNSIGNED NOT NULL DEFAULT 0,
  failed_messages INT UNSIGNED NOT NULL DEFAULT 0,
  started_at DATETIME NULL,
  completed_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_mailbox_import_inbox FOREIGN KEY (inbox_id) REFERENCES bounce_inboxes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE bounce_logs
  ADD UNIQUE KEY uq_bounce_logs_processing (processing_id);
