// ============================================================================
// routes/skydropxWebhook.js — Skydropx webhook listener
// ============================================================================
// Receives shipment status events from Skydropx, matches the tracking number
// against our local `tracking` table, and — when a shipment transitions to
// "picked_up" — persists that locally and syncs a Shopify order metafield.
//
// IMPORTANT: This router must be mounted with `express.raw()` (not
// express.json()) on its specific path so we can verify the HMAC signature
// against the exact raw request bytes before parsing. See src/app.js.
// ============================================================================
'use strict';

const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { setOrderPickedUpMetafield } = require('../services/shopifyService');

const router = express.Router();

// Statuses from Skydropx that represent "the carrier has the package".
// Adjust/extend this if Skydropx uses a different literal in your account
// (confirm exact string against their webhook payload docs).
const PICKED_UP_STATUS = 'picked_up';

/**
 * Verifies the authenticity of the incoming webhook using an HMAC-SHA256
 * signature, comparing against SKYDROPX_WEBHOOK_SECRET.
 *
 * NOTE: Confirm the exact header name and signing scheme Skydropx uses for
 * your account (this follows the common "HMAC over raw body, sent in a
 * custom header" pattern used by most shipping/webhook providers). Update
 * the header name / algorithm here if Skydropx's docs specify something
 * different.
 */
function verifySkydropxSignature(req) {
  const secret = process.env.SKYDROPX_WEBHOOK_SECRET;
  const signatureHeader = req.get('X-Skydropx-Hmac-Sha256');

  if (!secret || !signatureHeader) {
    return false;
  }

  const digest = crypto
    .createHmac('sha256', secret)
    .update(req.body) // raw Buffer, required for a correct HMAC comparison
    .digest('base64');

  // timingSafeEqual requires equal-length buffers; guard against length
  // mismatches throwing instead of just failing the comparison.
  const a = Buffer.from(digest);
  const b = Buffer.from(signatureHeader);
  if (a.length !== b.length) return false;

  return crypto.timingSafeEqual(a, b);
}

router.post('/webhooks/skydropx', async (req, res) => {
  // 1. Verify signature before trusting anything in the payload.
  if (!verifySkydropxSignature(req)) {
    console.warn('[skydropxWebhook] Signature verification failed.');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // 2. Parse the raw body now that it's verified.
  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch (err) {
    console.warn('[skydropxWebhook] Malformed JSON payload.');
    return res.status(400).json({ error: 'Malformed JSON' });
  }

  // Adjust these field paths to match Skydropx's actual payload shape for
  // your account/plan. Common patterns are shown as fallbacks.
  const trackingNumber =
    payload.tracking_number || payload.tracking_number_id || payload?.data?.tracking_number;
  const status = payload.status || payload.event || payload?.data?.status;

  if (!trackingNumber || !status) {
    console.warn('[skydropxWebhook] Payload missing tracking_number or status:', payload);
    // Respond 200 so Skydropx doesn't endlessly retry an event we'll never
    // be able to process; log it for manual investigation instead.
    return res.status(200).json({ received: true, processed: false, reason: 'missing_fields' });
  }

  // Always acknowledge receipt promptly; do the real work, but make sure
  // any error still returns a sane response rather than hanging the request.
  try {
    // 3. Look up the matching order in our local database.
    const [rows] = await db.query(
      'SELECT id, order_id, picked_up FROM tracking WHERE tracking_number = :trackingNumber LIMIT 1',
      { trackingNumber }
    );

    const trackingRow = rows[0];

    if (!trackingRow) {
      console.info(`[skydropxWebhook] No matching order for tracking_number=${trackingNumber}`);
      return res.status(200).json({ received: true, processed: false, reason: 'no_match' });
    }

    // 4. Conditional execution: only act on genuine "picked_up" events,
    // and avoid redundant work if we've already recorded this pickup
    // (handles duplicate/retried webhook deliveries gracefully).
    if (status !== PICKED_UP_STATUS) {
      return res.status(200).json({ received: true, processed: false, reason: 'status_not_relevant' });
    }

    if (trackingRow.picked_up) {
      console.info(
        `[skydropxWebhook] Order ${trackingRow.order_id} already marked picked_up — skipping duplicate event.`
      );
      return res.status(200).json({ received: true, processed: false, reason: 'already_processed' });
    }

    // 5a. Persist locally first — this is our source of truth even if the
    // Shopify call fails, and lets us retry the Shopify sync later.
    await db.query(
      'UPDATE tracking SET picked_up = 1, picked_up_at = NOW() WHERE id = :id',
      { id: trackingRow.id }
    );

    // 5b. Sync to Shopify via the GraphQL Admin API.
    let metafieldSynced = false;
    try {
      const result = await setOrderPickedUpMetafield(trackingRow.order_id);
      metafieldSynced = result.success;

      if (!result.success) {
        console.error(
          `[skydropxWebhook] Shopify userErrors updating order ${trackingRow.order_id}:`,
          result.userErrors
        );
      }
    } catch (shopifyErr) {
      // Local DB is already updated; log the Shopify failure so it can be
      // retried (e.g. via a periodic reconciliation job querying
      // `metafield_synced = 0 AND picked_up = 1`) without losing the event.
      console.error(
        `[skydropxWebhook] Failed to sync Shopify metafield for order ${trackingRow.order_id}:`,
        shopifyErr
      );
    }

    if (metafieldSynced) {
      await db.query(
        'UPDATE tracking SET metafield_synced = 1 WHERE id = :id',
        { id: trackingRow.id }
      );
    }

    return res.status(200).json({
      received: true,
      processed: true,
      order_id: trackingRow.order_id,
      metafield_synced: metafieldSynced,
    });
  } catch (err) {
    console.error('[skydropxWebhook] Unhandled error processing webhook:', err);
    // 500 signals Skydropx to retry delivery later (transient DB/network issue).
    return res.status(500).json({ error: 'Internal error processing webhook' });
  }
});

module.exports = router;
