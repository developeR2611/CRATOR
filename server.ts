import http from 'http';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import app from './src/server/app';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

const parsedCliPort = Number.parseInt(getCliArg('--port') || '', 10);
const PORT = Number.isInteger(parsedCliPort) && parsedCliPort > 0 ? parsedCliPort : 3000;
const HOST = getCliArg('--host') || '0.0.0.0';

async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';
  let viteServer: ViteDevServer | null = null;
  let viteReadyPromise: Promise<ViteDevServer> | null = null;

  if (!isProduction) {
    // Start Vite initialization in parallel so port 3000 binds immediately for readiness probes.
    // Disable standalone HMR WebSocket server (port 24678) to avoid EADDRINUSE conflicts on restart.
    viteReadyPromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    }).then((vite) => {
      viteServer = vite;
      return vite;
    });

    app.use((req, res, next) => {
      if (viteServer) {
        return viteServer.middlewares(req, res, next);
      }
      viteReadyPromise!
        .then((vite) => vite.middlewares(req, res, next))
        .catch((err) => {
          console.error('Vite middleware initialization failed:', err);
          if (!res.headersSent) {
            res.status(503).send('Development server is still initializing. Please retry shortly.');
          }
        });
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);

  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`CRATOR streaming server listening on http://${HOST}:${PORT}`);
  });

  if (viteReadyPromise) {
    viteReadyPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
      process.exit(1);
    });
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down CRATOR server cleanly...`);
    try {
      if (viteServer) {
        await viteServer.close();
      }
    } catch {
      // ignore vite close errors during shutdown
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start CRATOR server:', err);
  process.exit(1);
});

