-- deployment-safe-contract: Expand the provider check atomically. Telegram and Discord remain valid. Enable Slack after upgrading all delivery workers.
ALTER TABLE channel_connections DROP CONSTRAINT channel_connections_provider_check,
  ADD CONSTRAINT channel_connections_provider_check CHECK (provider IN ('telegram', 'discord', 'slack'));
