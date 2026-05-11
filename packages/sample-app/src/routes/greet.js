'use strict';

const { Router } = require('express');
const { greet } = require('../services/greeter');

const router = Router();

router.get('/:name', (req, res) => {
  const name = String(req.params.name || '').slice(0, 64);
  res.json({ message: greet(name) });
});

module.exports = router;
