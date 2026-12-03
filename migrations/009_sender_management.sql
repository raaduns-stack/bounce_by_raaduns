CREATE TABLE IF NOT EXISTS sender_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  sender_email VARCHAR(254) NOT NULL,
  transport_type VARCHAR(32) NOT NULL DEFAULT 'smtp',
  provider VARCHAR(64) NULL,
  host VARCHAR(255) NULL,
  port SMALLINT UNSIGNED NULL,
  security_mode VARCHAR(24) NULL,
  username VARCHAR(255) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'paused',
  notes TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sender_accounts_status (status),
  KEY idx_sender_accounts_email (sender_email),
  KEY idx_sender_accounts_provider (provider)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sender_account_id BIGINT UNSIGNED NOT NULL,
  credential_type VARCHAR(40) NOT NULL,
  key_version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  encrypted_payload JSON NOT NULL,
  rotated_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_credential_type (sender_account_id, credential_type),
  CONSTRAINT fk_sender_credentials_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_domains (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  domain VARCHAR(253) NOT NULL,
  sender_account_id BIGINT UNSIGNED NULL,
  verification_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
  verified_at DATETIME NULL,
  dns_evidence JSON NULL,
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_domain (domain),
  KEY idx_sender_domains_account (sender_account_id),
  KEY idx_sender_domains_status (verification_status),
  CONSTRAINT fk_sender_domains_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_ip_addresses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ip_address VARCHAR(45) NOT NULL,
  sender_account_id BIGINT UNSIGNED NULL,
  domain_id BIGINT UNSIGNED NULL,
  ip_type VARCHAR(16) NOT NULL DEFAULT 'sending',
  verification_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_ip_asset (ip_address, sender_account_id, domain_id),
  KEY idx_sender_ips_account (sender_account_id),
  KEY idx_sender_ips_domain (domain_id),
  CONSTRAINT fk_sender_ips_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL,
  CONSTRAINT fk_sender_ips_domain FOREIGN KEY (domain_id) REFERENCES sender_domains(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_seed_mailboxes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email_address VARCHAR(254) NOT NULL,
  provider VARCHAR(64) NULL,
  inspection_method VARCHAR(32) NOT NULL DEFAULT 'manual',
  encrypted_config JSON NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_seed_email (email_address),
  KEY idx_sender_seed_enabled (is_enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_integrations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  provider VARCHAR(80) NOT NULL,
  display_name VARCHAR(160) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'not_configured',
  encrypted_config JSON NULL,
  last_checked_at DATETIME NULL,
  last_error_summary VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sender_integrations_provider (provider),
  KEY idx_sender_integrations_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_health_checks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sender_account_id BIGINT UNSIGNED NULL,
  domain_id BIGINT UNSIGNED NULL,
  ip_address_id BIGINT UNSIGNED NULL,
  check_type VARCHAR(48) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'unknown',
  score DECIMAL(6,2) NULL,
  summary VARCHAR(1000) NULL,
  evidence JSON NULL,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  KEY idx_sender_health_account_started (sender_account_id, started_at),
  KEY idx_sender_health_domain_started (domain_id, started_at),
  KEY idx_sender_health_type_status (check_type, status, started_at),
  CONSTRAINT fk_sender_health_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL,
  CONSTRAINT fk_sender_health_domain FOREIGN KEY (domain_id) REFERENCES sender_domains(id) ON DELETE SET NULL,
  CONSTRAINT fk_sender_health_ip FOREIGN KEY (ip_address_id) REFERENCES sender_ip_addresses(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_blacklist_checks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  health_check_id BIGINT UNSIGNED NULL,
  asset_type VARCHAR(16) NOT NULL,
  asset_value VARCHAR(253) NOT NULL,
  source_name VARCHAR(120) NOT NULL,
  source_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
  is_listed TINYINT(1) NULL,
  checked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  evidence JSON NULL,
  KEY idx_sender_blacklist_asset (asset_type, asset_value, checked_at),
  KEY idx_sender_blacklist_status (source_status, checked_at),
  CONSTRAINT fk_sender_blacklist_health FOREIGN KEY (health_check_id) REFERENCES sender_health_checks(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sender_health_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  report_type VARCHAR(24) NOT NULL DEFAULT 'daily',
  report_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'complete',
  overall_score DECIMAL(6,2) NULL,
  summary TEXT NULL,
  snapshot JSON NOT NULL,
  generated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  generated_by BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_sender_report_date_type (report_date, report_type),
  KEY idx_sender_reports_generated (generated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
