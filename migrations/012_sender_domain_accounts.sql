CREATE TABLE IF NOT EXISTS sender_domain_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  domain_id BIGINT UNSIGNED NOT NULL,
  sender_account_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sender_domain_account (domain_id, sender_account_id),
  KEY idx_sender_domain_accounts_account (sender_account_id),
  CONSTRAINT fk_sender_domain_accounts_domain FOREIGN KEY (domain_id) REFERENCES sender_domains(id) ON DELETE CASCADE,
  CONSTRAINT fk_sender_domain_accounts_account FOREIGN KEY (sender_account_id) REFERENCES sender_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO sender_domain_accounts (domain_id, sender_account_id)
SELECT id, sender_account_id FROM sender_domains WHERE sender_account_id IS NOT NULL;

INSERT IGNORE INTO sender_domains (domain, verification_status)
SELECT DISTINCT LOWER(SUBSTRING_INDEX(TRIM(sender_email), '@', -1)), 'unknown'
FROM sender_accounts
WHERE sender_email LIKE '%@%' AND SUBSTRING_INDEX(TRIM(sender_email), '@', -1) LIKE '%.%';

INSERT IGNORE INTO sender_domain_accounts (domain_id, sender_account_id)
SELECT d.id, a.id FROM sender_domains d
JOIN sender_accounts a ON LOWER(SUBSTRING_INDEX(TRIM(a.sender_email), '@', -1)) = d.domain
WHERE a.sender_email LIKE '%@%';

UPDATE sender_domains SET sender_account_id = NULL WHERE sender_account_id IS NOT NULL;
