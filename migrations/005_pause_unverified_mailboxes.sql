UPDATE bounce_inboxes SET is_enabled = 0 WHERE connection_verified_at IS NULL OR connection_verified_hash IS NULL;
