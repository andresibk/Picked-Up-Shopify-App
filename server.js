// ============================================================================
// server.js — process entry point
// ============================================================================
'use strict';

const app = require('./app');

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Skydropx tracking sync app listening on port ${PORT}`);
});

