CREATE TABLE IF NOT EXISTS campaign_campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_campaign_campaigns_status_updated (status, updated_at),
  KEY idx_campaign_campaigns_created_by (created_by)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  run_number INT UNSIGNED NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  configuration_snapshot JSON NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_run_number (campaign_id, run_number),
  KEY idx_campaign_runs_status_created (status, created_at),
  CONSTRAINT fk_campaign_runs_campaign FOREIGN KEY (campaign_id) REFERENCES campaign_campaigns(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_sources (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  source_type VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  configuration JSON NULL,
  credential_reference VARCHAR(190) NULL,
  last_verified_at DATETIME NULL,
  last_error_summary VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_campaign_sources_campaign_status (campaign_id, status),
  KEY idx_campaign_sources_type (source_type),
  CONSTRAINT fk_campaign_sources_campaign FOREIGN KEY (campaign_id) REFERENCES campaign_campaigns(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_stages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(160) NOT NULL,
  stage_order INT UNSIGNED NOT NULL,
  action_type VARCHAR(24) NOT NULL DEFAULT 'none',
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  configuration JSON NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_stage_order (campaign_id, stage_order),
  KEY idx_campaign_stages_campaign_status (campaign_id, status),
  CONSTRAINT fk_campaign_stages_campaign FOREIGN KEY (campaign_id) REFERENCES campaign_campaigns(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  source_id BIGINT UNSIGNED NOT NULL,
  source_record_key VARCHAR(191) NOT NULL,
  source_row_number BIGINT UNSIGNED NULL,
  email_address VARCHAR(254) NULL,
  phone_number VARCHAR(40) NULL,
  display_name VARCHAR(190) NULL,
  identity_key VARCHAR(320) NULL,
  eligibility_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  processing_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  suppression_reference VARCHAR(190) NULL,
  provenance JSON NULL,
  selected_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_recipient_source_record (run_id, source_id, source_record_key),
  KEY idx_campaign_recipients_campaign_run_status (campaign_id, run_id, processing_status),
  KEY idx_campaign_recipients_run_eligibility (run_id, eligibility_status),
  KEY idx_campaign_recipients_identity (run_id, identity_key),
  CONSTRAINT fk_campaign_recipients_campaign FOREIGN KEY (campaign_id) REFERENCES campaign_campaigns(id) ON DELETE RESTRICT,
  CONSTRAINT fk_campaign_recipients_run FOREIGN KEY (run_id) REFERENCES campaign_runs(id) ON DELETE RESTRICT,
  CONSTRAINT fk_campaign_recipients_source FOREIGN KEY (source_id) REFERENCES campaign_sources(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_recipient_stages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipient_id BIGINT UNSIGNED NOT NULL,
  stage_id BIGINT UNSIGNED NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(190) NULL,
  external_reference VARCHAR(190) NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  result_summary JSON NULL,
  error_code VARCHAR(80) NULL,
  error_summary VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_recipient_stage (recipient_id, stage_id),
  UNIQUE KEY uq_campaign_stage_idempotency (idempotency_key),
  KEY idx_campaign_recipient_stages_status (status, updated_at),
  CONSTRAINT fk_campaign_recipient_stages_recipient FOREIGN KEY (recipient_id) REFERENCES campaign_recipients(id) ON DELETE RESTRICT,
  CONSTRAINT fk_campaign_recipient_stages_stage FOREIGN KEY (stage_id) REFERENCES campaign_stages(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
