import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
}

const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(
  fs.readFileSync(configPath, 'utf8')
) as FirebaseAppletConfig;

const UPSTREAM_ORIGIN = 'https://firestore.googleapis.com';
const ALLOWED_PATH_PREFIX = `/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
const SAFE_FIRESTORE_PATH_RE =
  /^\/v1\/projects\/[a-z0-9-]+\/databases\/[a-zA-Z0-9_-]+\/documents(?:[:/][a-zA-Z0-9_.~:%-]+)*$/;

const ALLOWED_FORWARD_HEADERS = [
  'authorization',
  'content-type',
  'x-goog-api-client',
  'x-firebase-gmpid',
  'x-firebase-appcheck',
  'google-cloud-resource-prefix',
  'x-goog-request-params',
] as const;

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  // Same-origin reverse proxy strictly scoped to this app's Firestore database
  app.use(
    '/api/firestore',
    express.text({ type: '*/*', limit: '2mb' }),
    async (req, res) => {
      if (req.method !== 'POST') {
        res.status(405).json({ error: { message: 'Method not allowed' } });
        return;
      }

      const rawPath = req.path || '';
      if (
        !rawPath.startsWith(ALLOWED_PATH_PREFIX) ||
        rawPath.includes('..') ||
        rawPath.includes('//') ||
        !SAFE_FIRESTORE_PATH_RE.test(rawPath)
      ) {
        res.status(403).json({ error: { message: 'Invalid Firestore path' } });
        return;
      }

      const upstreamUrl = new URL(rawPath, UPSTREAM_ORIGIN);
      if (upstreamUrl.origin !== UPSTREAM_ORIGIN) {
        res.status(403).json({ error: { message: 'Invalid upstream origin' } });
        return;
      }
      upstreamUrl.searchParams.set('key', firebaseConfig.apiKey);

      const forwardHeaders: Record<string, string> = {};
      for (const headerName of ALLOWED_FORWARD_HEADERS) {
        const value = req.headers[headerName];
        if (typeof value === 'string' && value.length > 0 && value.length <= 4096) {
          forwardHeaders[headerName] = value;
        }
      }
      if (!forwardHeaders['content-type']) {
        forwardHeaders['content-type'] = 'text/plain';
      }

      try {
        const upstreamRes = await fetch(upstreamUrl, {
          method: 'POST',
          headers: forwardHeaders,
          body: typeof req.body === 'string' ? req.body : '',
        });

        const responseBody = await upstreamRes.text();
        const contentType =
          upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8';
        res.status(upstreamRes.status).type(contentType).send(responseBody);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to reach Cloud Firestore';
        res.status(502).json({ error: { code: 502, message, status: 'UNAVAILABLE' } });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`NELUM server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
