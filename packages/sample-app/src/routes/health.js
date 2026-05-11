'use strict';

const { Router } = require('express');

const router = Router();

router.get('/', (req, res) => {
  const startedAt = req.app.locals.startedAt || Date.now();
  const uptime = Math.floor((Date.now() - startedAt) / 1000);
  res.json({ status: 'ok', uptime });
});

module.exports = router;
