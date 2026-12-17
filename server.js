// Starts the portal (portal.js) with signed logins and the RCL square switched on.
const express = require('express');
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

// portal.js calls express.static once, before its routes: secure.js is added at that point
const serveFiles = express.static;
express.static = (...args) => {
  const router = express.Router();
  require('./secure')({ app: router, pool });
  router.use(serveFiles(...args));
  return router;
};

require('./portal');
