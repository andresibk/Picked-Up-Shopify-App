-- ============================================================================
-- Skydropx Tracking Sync — Database Schema
-- ============================================================================
-- Maps Shopify Orders <-> Skydropx tracking numbers, and records pickup state.
--
-- Notes on design choices:
--   - `order_id` stores the numeric Shopify Order ID (e.g. 5510239862835).
--     If you prefer to store the GraphQL GID (gid://shopify/Order/123), store
--     it as a VARCHAR instead and adjust the helper functions accordingly.
--   - `tracking_number` is indexed + UNIQUE because it's our lookup key when
--     the Skydropx webhook fires. It must be unique per shipment.
--   - `picked_up` is a boolean flag (TINYINT(1) in MySQL) mirroring the
--     Shopify metafield `custom_tracking.picked_up`.
--   - `picked_up_at` gives you an audit trail without needing to parse logs.
--   - `updated_at` auto-updates on every row change, useful for debugging
--     out-of-order or duplicate webhook deliveries.
-- ============================================================================

CREATE TABLE IF NOT EXISTS tracking (
    id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    order_id          BIGINT UNSIGNED NOT NULL COMMENT 'Shopify numeric Order ID',
    tracking_number   VARCHAR(191) NOT NULL COMMENT 'Skydropx tracking number',
    picked_up         TINYINT(1) NOT NULL DEFAULT 0,
    picked_up_at      DATETIME NULL DEFAULT NULL,
    metafield_synced  TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Whether the Shopify metafield write succeeded',
    created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                        ON UPDATE CURRENT_TIMESTAMP,

    UNIQUE KEY uq_tracking_number (tracking_number),
    KEY idx_order_id (order_id),
    KEY idx_picked_up (picked_up)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Example insert (this row would typically be created right after you
-- purchase/generate the label via Skydropx, mapping it to the Shopify order):
--
-- INSERT INTO tracking (order_id, tracking_number)
-- VALUES (5510239862835, 'SKDX123456789MX');
