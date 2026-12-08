FROM public.ecr.aws/lambda/nodejs:22

ARG TARGETARCH
ARG YTDLP_VERSION=2026.11.23
RUN case "${TARGETARCH}" in \
      amd64) YTDLP=yt-dlp_linux ;; \
      arm64) YTDLP=yt-dlp_linux_aarch64 ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/${YTDLP}" -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp

COPY index.mjs urls.mjs ${LAMBDA_TASK_ROOT}/
CMD ["index.handler"]
