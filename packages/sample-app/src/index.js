'use strict';

require('dotenv').config();
const express = require('express');

const healthRouter = require('./routes/health');
const usersRouter = require('./routes/users');
const greetRouter = require('./routes/greet');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const app = express();

app.disable('x-powered-by');
app.use(express.json());

app.use('/health', healthRouter);
app.use('/users', usersRouter);
app.use('/greet', greetRouter);

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const startedAt = Date.now();
app.locals.startedAt = startedAt;

const server = app.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`[sample-app] listening on http://${HOST}:${PORT}`);
});

function shutdown(signal) {
  // eslint-disable-next-line no-console
  console.log(`[sample-app] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { app, server };
