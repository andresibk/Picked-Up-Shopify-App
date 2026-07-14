// ============================================================================
// shopifyService.js — Shopify GraphQL Admin API helper
// ============================================================================
// Encapsulates all Shopify Admin API interaction. Uses @shopify/shopify-api's
// GraphQL client with a fixed, offline access token (appropriate for a
// single-store custom app that reacts to server-to-server webhooks, i.e.
// there is no "current shopper session" to attach the call to).
// ============================================================================
'use strict';

const { shopifyApi, ApiVersion, LATEST_API_VERSION } = require('@shopify/shopify-api');
require('@shopify/shopify-api/adapters/node');

// ---------------------------------------------------------------------------
// Shopify API client configuration
// ---------------------------------------------------------------------------
const shopify = shopifyApi({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET,
  scopes: (process.env.SHOPIFY_SCOPES || '').split(',').map((s) => s.trim()).filter(Boolean),
  hostName: (process.env.SHOPIFY_APP_URL || '').replace(/^https?:\/\//, ''),
  apiVersion: process.env.SHOPIFY_API_VERSION || LATEST_API_VERSION,
  isEmbeddedApp: false,
  // No session storage needed: we only ever act as this one shop, using a
  // long-lived offline access token supplied via env var.
});

/**
 * Builds a GraphQL client for the configured shop using the offline
 * admin access token. Session objects from @shopify/shopify-api normally
 * come from OAuth + session storage; here we construct a minimal one since
 * this backend always operates against a single known shop.
 */
function getGraphqlClient() {
  const session = {
    shop: process.env.SHOPIFY_SHOP_DOMAIN,
    accessToken: process.env.SHOPIFY_ADMIN_ACCESS_TOKEN,
  };

  return new shopify.clients.Graphql({ session });
}

// GraphQL mutation: sets (creates or updates) a metafield on an Order.
// metafieldsSet is the current recommended mutation (replaces the
// deprecated per-owner metafield mutations).
const METAFIELDS_SET_MUTATION = `
  mutation SetPickedUpMetafield($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
        namespace
        key
        value
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

/**
 * Marks an order's `custom_tracking.picked_up` metafield as true.
 *
 * @param {number|string} orderId - Numeric Shopify Order ID (e.g. 5510239862835).
 * @returns {Promise<{success: boolean, metafield?: object, userErrors?: object[]}>}
 */
async function setOrderPickedUpMetafield(orderId) {
  const client = getGraphqlClient();

  // Shopify GraphQL IDs are GIDs, not raw numeric IDs — convert here so
  // callers (e.g. the webhook route) can keep working with plain numeric IDs
  // that match what's stored in the local `tracking` table.
  const orderGid = `gid://shopify/Order/${orderId}`;

  const variables = {
    metafields: [
      {
        ownerId: orderGid,
        namespace: 'custom_tracking',
        key: 'picked_up',
        type: 'boolean',
        value: 'true',
      },
    ],
  };

  try {
    const response = await client.request(METAFIELDS_SET_MUTATION, { variables });

    const userErrors = response?.data?.metafieldsSet?.userErrors || [];
    if (userErrors.length > 0) {
      // UserErrors are business-logic errors returned inside a 200 OK
      // response (e.g. invalid owner ID, bad type) — must be checked
      // explicitly, they do NOT throw.
      console.error(
        `[shopifyService] metafieldsSet userErrors for order ${orderId}:`,
        JSON.stringify(userErrors)
      );
      return { success: false, userErrors };
    }

    const metafield = response?.data?.metafieldsSet?.metafields?.[0];
    return { success: true, metafield };
  } catch (err) {
    // Network errors, auth errors (401/403), throttling (429), or malformed
    // GraphQL responses land here. Re-throw with context so the caller
    // (webhook handler) can decide how to respond / whether to retry.
    console.error(`[shopifyService] GraphQL request failed for order ${orderId}:`, err);
    throw new Error(`Shopify metafield update failed for order ${orderId}: ${err.message}`);
  }
}

module.exports = {
  setOrderPickedUpMetafield,
};
