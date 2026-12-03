ALTER TABLE bounce_scan_logs
  ADD COLUMN scan_type VARCHAR(32) NOT NULL DEFAULT 'legacy' AFTER inbox_id,
  ADD KEY idx_bounce_scan_type_started (scan_type, started_at);

CREATE TABLE IF NOT EXISTS bounce_scan_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  scan_id BIGINT UNSIGNED NOT NULL,
  bounce_log_id BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scan_bounce_record (scan_id, bounce_log_id),
  KEY idx_scan_records_bounce (bounce_log_id),
  CONSTRAINT fk_scan_records_scan FOREIGN KEY (scan_id) REFERENCES bounce_scan_logs(id) ON DELETE CASCADE,
  CONSTRAINT fk_scan_records_bounce FOREIGN KEY (bounce_log_id) REFERENCES bounce_logs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
