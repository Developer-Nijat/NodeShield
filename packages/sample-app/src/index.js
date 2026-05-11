'use strict';

require('dotenv').config();
const path = require('path');
const express = require('express');

const healthRouter = require('./routes/health');
const usersRouter = require('./routes/users');
const greetRouter = require('./routes/greet');

const { validateLicense, LicenseError } = require('@nodeshield/native-license');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

async function bootstrap() {
  const licensePath = process.env.LICENSE
    ? path.resolve(process.env.LICENSE)
    : path.resolve(process.cwd(), 'license.json');

  try {
    const lic = await validateLicense(licensePath);
    // Customer name is NOT logged at INFO to keep it out of build artifacts.
    // We log only that a license was accepted; the customer's identity
    // travels with the license file, not with the binary.
    process.stderr.write(
      '[sample-app] license accepted (expires ' + lic.expires + ')\n',
    );
  } catch (err) {
    const reason =
      err instanceof LicenseError
        ? err.code + ': ' + err.message
        : (err && err.message) || String(err);
    process.stderr.write('[sample-app] license check failed: ' + reason + '\n');
    process.exit(1);
  }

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
    console.log('[sample-app] listening on http://' + HOST + ':' + PORT);
  });

  function shutdown(signal) {
    // eslint-disable-next-line no-console
    console.log('[sample-app] ' + signal + ' received, shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, server };
}

bootstrap().catch((err) => {
  process.stderr.write('[sample-app] fatal: ' + (err && err.message) + '\n');
  process.exit(1);
});
