CREATE TABLE IF NOT EXISTS campaign_source_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  source_id BIGINT UNSIGNED NOT NULL,
  credential_type VARCHAR(40) NOT NULL,
  key_version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  encrypted_payload JSON NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_source_credential_type (source_id, credential_type),
  CONSTRAINT fk_campaign_source_credentials_source FOREIGN KEY (source_id) REFERENCES campaign_sources(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
