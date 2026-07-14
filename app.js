// ============================================================================
// app.js — Express app assembly
// ============================================================================
'use strict';

require('dotenv').config();
const express = require('express');
const skydropxWebhookRouter = require('./routes/skydropxWebhook');

const app = express();

// The Skydropx webhook route needs the RAW request body (as a Buffer) to
// verify the HMAC signature correctly, so it must be mounted with
// express.raw() BEFORE any express.json() middleware would consume the
// stream. Mounting order matters here.
app.use('/webhooks/skydropx', express.raw({ type: 'application/json' }));
app.use(skydropxWebhookRouter);

// JSON parsing for all other (future) routes, e.g. a dashboard API.
app.use(express.json());

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

module.exports = app;
