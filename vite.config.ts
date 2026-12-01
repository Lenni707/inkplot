import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';

async function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function createGeminiProxyPlugin(geminiApiKey: string): Plugin {
  const installMiddleware = (middlewares: Connect.Server): void => {
    middlewares.use((req, res, next) => {
      const rawUrl = req.url ?? '';
      const pathname = rawUrl.split('?')[0];

      // 1. Server-side env status check (NEVER leaks the key itself)
      if (pathname === '/api/env-status') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, { hasServerGeminiKey: Boolean(geminiApiKey) });
        return;
      }

      // 2. Secure server-side proxy to Google Gemini REST API
      if (pathname === '/proxy/gemini' || pathname.startsWith('/proxy/gemini/')) {
        if (!geminiApiKey) {
          sendJson(res, 401, { error: 'GEMINI_API_KEY not set in .env.local' });
          return;
        }

        const stripped = rawUrl.slice('/proxy/gemini'.length) || '/';
        const normalizedPath = stripped.startsWith('/') ? stripped : `/${stripped}`;

        let targetUrl: URL;
        try {
          // Guard against protocol-relative SSRF like //evil.com
          const safePath = normalizedPath.replace(/^\/+/, '/');
          targetUrl = new URL(safePath, GEMINI_API_ORIGIN);
          if (targetUrl.origin !== GEMINI_API_ORIGIN) {
            sendJson(res, 400, { error: 'Invalid Gemini proxy target path.' });
            return;
          }
        } catch {
          sendJson(res, 400, { error: 'Malformed Gemini proxy URL.' });
          return;
        }

        void (async () => {
          const controller = new AbortController();
          const onClose = () => controller.abort();
          req.on('close', onClose);

          try {
            const method = (req.method || 'GET').toUpperCase();
            const hasBody = method !== 'GET' && method !== 'HEAD';
            const bodyBuffer = hasBody ? await readRequestBody(req) : undefined;

            const upstreamHeaders: Record<string, string> = {
              'x-goog-api-key': geminiApiKey,
            };
            const contentType = req.headers['content-type'];
            if (typeof contentType === 'string' && contentType.trim()) {
              upstreamHeaders['content-type'] = contentType;
            }
            const accept = req.headers['accept'];
            if (typeof accept === 'string' && accept.trim()) {
              upstreamHeaders['accept'] = accept;
            }

            const upstream = await fetch(targetUrl.toString(), {
              method,
              headers: upstreamHeaders,
              body: hasBody && bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer : undefined,
              signal: controller.signal,
            });

            const upstreamContentType =
              upstream.headers.get('content-type') || 'application/json; charset=utf-8';
            const responseBuffer = Buffer.from(await upstream.arrayBuffer());

            if (!res.writableEnded) {
              res.statusCode = upstream.status;
              res.setHeader('Content-Type', upstreamContentType);
              res.setHeader('Cache-Control', 'no-store');
              res.end(responseBuffer);
            }
          } catch (err) {
            if (!res.writableEnded) {
              const message =
                err instanceof Error ? err.message : 'Failed to reach Google Gemini API';
              sendJson(res, 502, { error: `Gemini proxy error: ${message}` });
            }
          } finally {
            req.off('close', onClose);
          }
        })();

        return;
      }

      next();
    });
  };

  return {
    name: 'inkplot-gemini-proxy',
    configureServer(server) {
      installMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      installMiddleware(server.middlewares);
    },
  };
}

export default defineConfig(({ mode }) => {
  // Server-side only: read GEMINI_API_KEY without VITE_ prefix so it is never bundled into client JS
  const env = loadEnv(mode, process.cwd(), '');
  const geminiApiKey = (env.GEMINI_API_KEY ?? '').trim();

  return {
    plugins: [react(), tailwindcss(), createGeminiProxyPlugin(geminiApiKey)],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      host: 'localhost',
      port: 5173,
      proxy: {
        '/proxy/llama': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/proxy\/llama/, ''),
        },
        '/proxy/ollama': {
          target: 'http://127.0.0.1:11434',
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/proxy\/ollama/, ''),
        },
        '/proxy/lmstudio': {
          target: 'http://127.0.0.1:1234',
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/proxy\/lmstudio/, ''),
        },
      },
    },
  };
});
