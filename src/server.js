require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const zlib = require('zlib');
const { connectDB } = require('./config/db');
const apiRoutes = require('./routes/api');
const { initBot } = require('./bot');

const app = express();
app.set('trust proxy', true);
const PORT = process.env.PORT || 3000;
const WEBAPP_URL = process.env.WEBAPP_URL || `http://localhost:${PORT}`;

// Prevent stray promise rejections / errors from crashing Render into 502
process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]:', reason?.message || reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]:', err?.message || err);
});

// Ultra-lightweight health check for Render & UptimeRobot (bypasses gzip/DB)
app.get('/health', (req, res) => {
  res.status(200).json({ ok: true, uptime: Math.round(process.uptime()) });
});

// Built-in lightweight Gzip compression for fast mobile loading over tunnels
app.use((req, res, next) => {
  const acceptEnc = req.headers['accept-encoding'] || '';
  if (!acceptEnc.includes('gzip')) return next();

  const origSend = res.send.bind(res);
  res.send = (body) => {
    if (res.headersSent || !body) return origSend(body);
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    if (buf.length < 1024) return origSend(body);
    if (!Buffer.isBuffer(body) && typeof body !== 'string' && !res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    zlib.gzip(buf, (err, compressed) => {
      if (err) return origSend(body);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      res.end(compressed);
    });
    return res;
  };
  next();
});

// Middlewares
app.use(cors());
app.use((req, res, next) => {
  res.setHeader('bypass-tunnel-reminder', 'true');
  next();
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve frontend static files with fresh JS/HTML (no stale Telegram WebView cache)
app.use(express.static(path.join(__dirname, '../public'), {
  maxAge: 0,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  },
}));

// API Routes
app.use('/api', apiRoutes);

// Graceful fallback for database offline errors
app.use((err, req, res, next) => {
  if (
    err &&
    (err.code === '42P01' ||
      err.code === 'PGRST205' ||
      (err.message && /supabase|fetch failed/i.test(err.message)))
  ) {
    console.warn('[Supabase] Database unavailable — returning fallback response');
    if (req.method === 'GET') {
      return res.json(req.path.endsWith('s') || req.path.endsWith('s/') ? [] : {});
    }
    return res.status(503).json({ error: 'Service temporarily unavailable (database offline)' });
  }
  next(err);
});

// Fallback for SPA routing (Express 5 compatible)
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Start Server
const startServer = async () => {
  // Start HTTP Server immediately so tunnels (localtunnel/ngrok) don't get 502 Bad Gateway
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`===============================================`);
    console.log(`🚀 Dark Toing Server running on port ${PORT}`);
    console.log(`📱 WebApp URL: ${WEBAPP_URL}`);
    console.log(`🛠️ API Base: http://localhost:${PORT}/api`);
    console.log(`===============================================`);
  });

  // Verify Supabase connection asynchronously
  connectDB().catch(() => {
    console.log('[Supabase] Running with local fallback.');
  });

  // Initialize Telegram Bot
  initBot(WEBAPP_URL);

  // Optional lightweight keep-alive ping for Render free tier (only runs on HTTPS public URL)
  const keepAliveBase = String(process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (keepAliveBase.startsWith('https://')) {
    const healthUrl = `${keepAliveBase}/health`;
    const ping = () => {
      fetch(healthUrl, { method: 'GET' })
        .then(() => {})
        .catch(() => {});
    };
    const timer = setInterval(ping, 10 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    console.log(`[Keep-Alive] Scheduled /health ping every 10 min -> ${healthUrl}`);
  }
};

startServer();

