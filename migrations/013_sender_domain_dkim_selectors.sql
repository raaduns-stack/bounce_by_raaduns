CREATE TABLE IF NOT EXISTS sender_domain_dkim_selectors (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  domain_id BIGINT UNSIGNED NOT NULL,
  sender_account_id BIGINT UNSIGNED NULL,
  provider_name VARCHAR(120) NOT NULL,
  selector VARCHAR(63) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'unknown',
  last_checked_at DATETIME NULL,
  last_evidence JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_domain_dkim_selector (domain_id, selector),
  KEY idx_sender_dkim_account (sender_account_id),
  CONSTRAINT fk_sender_dkim_domain FOREIGN KEY (domain_id) REFERENCES sender_domains(id) ON DELETE CASCADE,
  CONSTRAINT fk_sender_dkim_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE sender_health_checks
  ADD COLUMN selector_id BIGINT UNSIGNED NULL AFTER domain_id,
  ADD KEY idx_sender_health_selector_started (selector_id, started_at),
  ADD CONSTRAINT fk_sender_health_selector FOREIGN KEY (selector_id) REFERENCES sender_domain_dkim_selectors(id) ON DELETE SET NULL;
