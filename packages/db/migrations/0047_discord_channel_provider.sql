-- deployment-safe-contract: Expand the provider check atomically. Existing Telegram rows remain valid. Enable Discord only after all delivery workers support it.
ALTER TABLE channel_connections DROP CONSTRAINT channel_connections_provider_check,
  ADD CONSTRAINT channel_connections_provider_check CHECK (provider IN ('telegram', 'discord'));
