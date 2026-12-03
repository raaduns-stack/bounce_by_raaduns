CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(100) NOT NULL PRIMARY KEY,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'admin',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_admin_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_sessions (
  session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
  expires INT UNSIGNED NOT NULL,
  data MEDIUMTEXT COLLATE utf8mb4_bin,
  PRIMARY KEY (session_id),
  KEY idx_admin_sessions_expires (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admin_user_id BIGINT UNSIGNED NULL,
  action VARCHAR(100) NOT NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(500) NULL,
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_logs_created_at (created_at),
  KEY idx_audit_logs_action (action),
  KEY idx_audit_logs_admin (admin_user_id),
  CONSTRAINT fk_audit_logs_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_inboxes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email_address VARCHAR(254) NOT NULL,
  imap_host VARCHAR(255) NOT NULL,
  imap_port SMALLINT UNSIGNED NOT NULL DEFAULT 993,
  encryption VARCHAR(16) NOT NULL DEFAULT 'tls',
  username VARCHAR(254) NOT NULL,
  password_ciphertext TEXT NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  last_scan_at DATETIME NULL,
  last_scan_status VARCHAR(32) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bounce_inboxes_email (email_address)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_processing (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  inbox_id BIGINT UNSIGNED NOT NULL,
  uid_validity BIGINT UNSIGNED NOT NULL,
  message_uid BIGINT UNSIGNED NOT NULL,
  message_id VARCHAR(998) NULL,
  processing_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  error_message TEXT NULL,
  processed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bounce_message_uid (inbox_id, uid_validity, message_uid),
  KEY idx_bounce_processing_status (processing_status),
  CONSTRAINT fk_bounce_processing_inbox FOREIGN KEY (inbox_id) REFERENCES bounce_inboxes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  inbox_id BIGINT UNSIGNED NULL,
  processing_id BIGINT UNSIGNED NULL,
  recipient_email VARCHAR(254) NULL,
  smtp_code VARCHAR(16) NULL,
  enhanced_code VARCHAR(32) NULL,
  classification VARCHAR(64) NOT NULL DEFAULT 'unknown',
  diagnostic TEXT NULL,
  parser_result JSON NULL,
  classifier_result JSON NULL,
  suppression_eligible TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_bounce_logs_recipient (recipient_email),
  KEY idx_bounce_logs_classification (classification),
  KEY idx_bounce_logs_created_at (created_at),
  CONSTRAINT fk_bounce_logs_inbox FOREIGN KEY (inbox_id) REFERENCES bounce_inboxes(id) ON DELETE SET NULL,
  CONSTRAINT fk_bounce_logs_processing FOREIGN KEY (processing_id) REFERENCES bounce_processing(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_suppressions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email_address VARCHAR(254) NOT NULL,
  reason VARCHAR(100) NOT NULL,
  source_bounce_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  suppressed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reinstated_at DATETIME NULL,
  reinstated_by BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_bounce_suppressions_email (email_address),
  KEY idx_bounce_suppressions_active (is_active),
  CONSTRAINT fk_suppressions_bounce FOREIGN KEY (source_bounce_id) REFERENCES bounce_logs(id) ON DELETE SET NULL,
  CONSTRAINT fk_suppressions_admin FOREIGN KEY (reinstated_by) REFERENCES admin_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bounce_scan_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  inbox_id BIGINT UNSIGNED NULL,
  status VARCHAR(24) NOT NULL,
  started_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  messages_seen INT UNSIGNED NOT NULL DEFAULT 0,
  messages_processed INT UNSIGNED NOT NULL DEFAULT 0,
  messages_failed INT UNSIGNED NOT NULL DEFAULT 0,
  error_message TEXT NULL,
  KEY idx_bounce_scan_started (started_at),
  CONSTRAINT fk_bounce_scan_inbox FOREIGN KEY (inbox_id) REFERENCES bounce_inboxes(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
