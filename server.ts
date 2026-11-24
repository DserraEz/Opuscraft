import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApiRouter } from './src/server/routes/api.ts';
import { cleanupExpiredChunkSessions } from './src/server/services/chunkedUploadService.ts';
import { getStorageRoot } from './src/server/services/fileManager.ts';
import { recoverInterruptedJobs } from './src/server/services/jobManager.ts';

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  // Ensure storage directories exist & recover any jobs interrupted by restart
  getStorageRoot();
  recoverInterruptedJobs();
  cleanupExpiredChunkSessions();

  // Periodic cleanup of abandoned incomplete chunked uploads (every 30 minutes)
  setInterval(() => {
    cleanupExpiredChunkSessions();
  }, 30 * 60 * 1000).unref();

  // CORS headers for safe local & preview access
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Range, X-Upload-Token, X-Chunk-Sha256, X-Chunk-Size'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Disposition, Accept-Ranges'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '16mb' }));
  app.use(express.urlencoded({ extended: true, limit: '16mb' }));

  // Mount API routes before Vite / static fallback
  app.use('/api', createApiRouter());

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`OpusCraft server listening on http://0.0.0.0:${PORT}`);
  });

  // Increase timeouts for large video processing, streaming ZIP downloads, and chunk transfers
  server.requestTimeout = 30 * 60 * 1000;
  server.keepAliveTimeout = 65 * 1000;
  server.headersTimeout = 70 * 1000;
}

startServer().catch((err) => {
  console.error('Failed to start OpusCraft server:', err);
  process.exit(1);
});
