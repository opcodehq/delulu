# Instagram link transcription

The existing transcription Function URL accepts `POST { "url": "https://www.instagram.com/reel/SHORTCODE/" }`
with `Authorization: Bearer <Clerk session JWT>`. The extension's existing
`{ reelId, reelUrl, videoUrl }` request remains supported. Invalid JSON and
unsupported links return 400. Existing authentication, user quotas and cached
transcripts apply to both request forms.

After a cache miss and quota check, the transcription Lambda invokes this
private container Lambda using IAM. It resolves the post with a pinned yt-dlp
binary and returns a signed Instagram CDN URL. The transcription Lambda
downloads that media and uses the existing speech-to-text provider. Signed URLs
are not persisted or returned to clients. FFmpeg is not needed: the provider
already accepts MP4 and M4A files.

The resolver has no Function URL, no application secrets and no database access.
Its execution role only permits logs. The transcription role gets invocation
permission scoped to this function's ARN. Downloads validate HTTPS CDN hosts on
every redirect, stop after three redirects, cap the streamed body at 24 MB,
and time out after 30 seconds. Resolution is bounded to 40 seconds within a
45-second Lambda. The transcription Lambda has a 180-second timeout and does
not automatically retry resolution or speech-to-text calls.

Link support covers public Reels and single-video posts up to 10 minutes and
24 MB. Private content, Stories, carousel posts and manifest-only media are
unsupported. Unknown media lengths are bounded by the streamed byte limit;
the duration check relies on extractor metadata. Instagram can block AWS
addresses or require login even for public videos; these cases return 422,
without trying to bypass the block. Oversized media returns 413 and resolver
timeouts return 504. No cookies or Instagram passwords are configured.

## Deployment and skill configuration

This function is part of `packages/infrastructure/sst.config.ts`. The normal
infrastructure deployment builds its ARM64 container and pushes it to ECR.
It requires Docker access and AWS deployment credentials, plus the existing
transcription secrets. No new transcription provider key is required.

After deployment, configure the host running `skills/transcribe-instagram`:

- `DELULU_TRANSCRIPTION_ENDPOINT`: the existing SST `TranscriptionApiEndpoint` output.
- `DELULU_TRANSCRIPTION_TOKEN`: a current Clerk session JWT, injected as a
  secret environment variable. The host must refresh it as its session expires.
  Publishing CLI OAuth credentials cannot be used here.

The repository skill and helper are ready to install in the agent host's skill
directory. Host-specific session/token refresh integration is separate from the
Lambda implementation; this change does not expose a new public login endpoint.

Run `pnpm --filter @delulu/infra test` and `pnpm --filter @delulu/infra typecheck`
locally. Tests mock Instagram and the transcription provider. After deploying,
smoke-test a representative public Reel from AWS with a valid session; local
tests cannot prove Instagram permits the deployed function's outbound traffic.
