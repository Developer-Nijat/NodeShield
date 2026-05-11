'use strict';

const { Router } = require('express');

const router = Router();

const USERS = Object.freeze([
  Object.freeze({ id: 1, name: 'Alice', role: 'admin' }),
  Object.freeze({ id: 2, name: 'Bob', role: 'engineer' }),
  Object.freeze({ id: 3, name: 'Carol', role: 'analyst' }),
]);

router.get('/', (_req, res) => {
  res.json({ users: USERS });
});

module.exports = router;
