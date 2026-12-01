# =============================================================================
# InkPlot — Multi-stage Dockerfile (Apple Silicon arm64 & x86_64 compatible)
# Keeps runtime memory footprint ultra-low (~20-40 MB RAM) so almost all 16 GB
# of unified memory stays free for native macOS Metal AI inference.
# =============================================================================

# Stage 1: Build Vite + React + TypeScript bundle
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY . .
RUN npm run build

# Stage 2: Minimal static runtime + CORS-free local AI reverse proxy
FROM nginx:1.27-alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health || exit 1

CMD ["nginx", "-g", "daemon off;"]
