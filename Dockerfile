# =============================================================================
# InkPlot — Multi-stage Dockerfile (Apple Silicon arm64 & x86_64 compatible)
# Keeps runtime memory footprint ultra-low (~20-40 MB RAM) so almost all 16 GB
# of unified memory stays free for native macOS Metal AI inference.
#
# Security: .env.local is excluded via .dockerignore so GEMINI_API_KEY is NEVER
# baked into any image layer. It is injected strictly at container startup via
# /docker-entrypoint.d/25-inkplot-envsubst.sh + nginx.conf.template.
# =============================================================================

# Stage 1: Build Vite + React + TypeScript bundle
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY . .
RUN npm run build

# Stage 2: Minimal static runtime + CORS-free local AI & Gemini reverse proxy
FROM nginx:1.27-alpine AS runtime

COPY nginx.conf.template /etc/nginx/inkplot.conf.template
COPY --from=builder /app/dist /usr/share/nginx/html

# Render nginx config at container startup using runtime GEMINI_API_KEY only
RUN printf '%s\n' \
  '#!/bin/sh' \
  'set -eu' \
  'RAW_KEY="${HOST_GEMINI_API_KEY:-${GEMINI_API_KEY:-}}"' \
  'CLEAN_KEY=$(printf "%s" "$RAW_KEY" | tr -d "\r\n")' \
  'CLEAN_KEY="${CLEAN_KEY#"${CLEAN_KEY%%[![:space:]]*}"}"' \
  'CLEAN_KEY="${CLEAN_KEY%"${CLEAN_KEY##*[![:space:]]}"}"' \
  'case "$CLEAN_KEY" in' \
  '  \"*\") CLEAN_KEY="${CLEAN_KEY#\"}" ; CLEAN_KEY="${CLEAN_KEY%\"}" ;;' \
  '  \'\''*\'\'') CLEAN_KEY="${CLEAN_KEY#\'\''}" ; CLEAN_KEY="${CLEAN_KEY%\'\''}" ;;' \
  'esac' \
  'export GEMINI_API_KEY="$CLEAN_KEY"' \
  'if [ -n "$GEMINI_API_KEY" ]; then' \
  '  export HAS_GEMINI_KEY="true"' \
  'else' \
  '  export HAS_GEMINI_KEY="false"' \
  'fi' \
  'envsubst '\''${GEMINI_API_KEY} ${HAS_GEMINI_KEY}'\'' < /etc/nginx/inkplot.conf.template > /etc/nginx/conf.d/default.conf' \
  > /docker-entrypoint.d/25-inkplot-envsubst.sh \
  && chmod +x /docker-entrypoint.d/25-inkplot-envsubst.sh

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health || exit 1

CMD ["nginx", "-g", "daemon off;"]
