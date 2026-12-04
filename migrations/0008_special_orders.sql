-- Release 6: «طلب خاص» special orders. A customer asks for a piece we don't stock; we send a price, she pays a 65%
-- deposit (LyPay, or to a courier in cash or by card), we order it from the supplier and deliver it in 15–20 days.
-- Additive only: new tables and new settings. The previous build never reads them.

CREATE TABLE special_orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  number           TEXT NOT NULL DEFAULT '',            -- SO-101…
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  lang             TEXT NOT NULL DEFAULT 'ar',
  source           TEXT NOT NULL DEFAULT 'site',        -- site | team (made by the team for a WhatsApp/Instagram customer)
  name             TEXT NOT NULL,
  phone            TEXT NOT NULL,
  city             TEXT NOT NULL DEFAULT '',
  area             TEXT NOT NULL DEFAULT '',
  area_id          INTEGER,
  note             TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'new',         -- new quoted agreed paid ordered shipping arrived out delivered declined
  declined_by      TEXT NOT NULL DEFAULT '',            -- customer | unavailable | instock | expired | team
  view_token       TEXT NOT NULL,
  ip_hash          TEXT NOT NULL DEFAULT '',
  -- the price (all money in dirhams)
  price            INTEGER NOT NULL DEFAULT 0,          -- all pieces together
  delivery_fee     INTEGER,                             -- NULL = agreed in the chat
  deposit          INTEGER NOT NULL DEFAULT 0,          -- 65% of the pieces, rounded up to a whole dinar
  days_min         INTEGER NOT NULL DEFAULT 15,
  days_max         INTEGER NOT NULL DEFAULT 20,
  quote_note       TEXT NOT NULL DEFAULT '',            -- «ملاحظة منّا»
  quoted_at        TEXT,
  valid_until      TEXT,
  reminded_at      TEXT,                                -- the one reminder about an unanswered price
  renew_asked_at   TEXT,                                -- the customer asked for a new price after it expired
  -- agreeing and the deposit
  agreed_at        TEXT,
  terms_ticked_at  TEXT,                                -- when she ticked «قرأت وفهمت…»
  deposit_method   TEXT NOT NULL DEFAULT '',            -- lypay | courier
  deposit_how      TEXT NOT NULL DEFAULT '',            -- for the courier: cash | card
  visit_time       TEXT NOT NULL DEFAULT '',            -- the courier's visit, as the customer reads it
  receipt_key      TEXT NOT NULL DEFAULT '',            -- LyPay receipt photo (private)
  deposit_paid_at  TEXT,
  -- after the deposit
  expected_from    TEXT NOT NULL DEFAULT '',            -- YYYY-MM-DD
  expected_to      TEXT NOT NULL DEFAULT '',
  supplier_ref     TEXT NOT NULL DEFAULT '',            -- team only
  cost             INTEGER NOT NULL DEFAULT 0,          -- team only: what the pieces cost us, delivered to Libya
  refunded_at      TEXT,                                -- deposit returned in full (we couldn't get it, or damaged/wrong)
  issue            TEXT NOT NULL DEFAULT '',            -- damaged/wrong: '' | replace | refund
  admin_note       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX special_orders_status ON special_orders(status, id);
CREATE INDEX special_orders_phone ON special_orders(phone);

CREATE TABLE special_order_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  so_id        INTEGER NOT NULL REFERENCES special_orders(id) ON DELETE CASCADE,
  sort         INTEGER NOT NULL DEFAULT 0,
  brand_id     TEXT NOT NULL DEFAULT '',
  link         TEXT NOT NULL DEFAULT '',                -- a link or a product code
  description  TEXT NOT NULL DEFAULT '',
  color        TEXT NOT NULL DEFAULT '',
  size         TEXT NOT NULL DEFAULT '',                -- '?' = not sure
  qty          INTEGER NOT NULL DEFAULT 1,
  photos       TEXT NOT NULL DEFAULT '[]',              -- ["so/…"], private
  price        INTEGER NOT NULL DEFAULT 0,              -- one piece, in dirhams
  calc         TEXT NOT NULL DEFAULT ''                 -- team only: the price calculator's numbers (JSON)
);
CREATE INDEX special_order_items_so ON special_order_items(so_id);

CREATE TABLE special_order_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  so_id     INTEGER NOT NULL REFERENCES special_orders(id) ON DELETE CASCADE,
  status    TEXT NOT NULL,
  at        TEXT NOT NULL DEFAULT (datetime('now')),
  admin_id  INTEGER,
  note      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX special_order_events_so ON special_order_events(so_id);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('so_on', '0'),                 -- starts OFF
  ('so_brands_off', ''),          -- brand ids switched off for special orders, comma separated
  ('so_courier_on', '1'),         -- «مندوب يجيك» for the deposit
  ('so_lypay', ''),               -- LyPay details shown after agreeing
  ('so_valid_days', '3'),
  ('so_hold_days', '14'),
  ('so_deposit_pct', '65'),
  ('so_days_min', '15'),
  ('so_days_max', '20');
