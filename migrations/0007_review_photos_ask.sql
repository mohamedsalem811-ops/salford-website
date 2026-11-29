-- Release 5: up to 3 photos per review (the team can hide any one of them), and the "Ready to ask" list for review requests.
-- Additive only: the previous build keeps working on this schema (it reads photo_key, which stays the first photo on show).

-- Every photo of a review, in the order the customer added them: [{"key":"rv/…","hidden":0}].
-- A hidden photo stays private (only the team sees it) and can be shown again.
ALTER TABLE reviews ADD COLUMN photos TEXT NOT NULL DEFAULT '[]';
UPDATE reviews SET photos = json_array(json_object('key', photo_key, 'hidden', 0)) WHERE photo_key != '';

-- Review requests on WhatsApp: when the team asked, the one gentle reminder, or "don't ask for this order".
ALTER TABLE orders ADD COLUMN review_asked_at TEXT;
ALTER TABLE orders ADD COLUMN review_reminded_at TEXT;
ALTER TABLE orders ADD COLUMN review_skipped_at TEXT;

-- The ready list reads delivered orders, and every order page reads its items.
CREATE INDEX orders_status ON orders(status, id);
CREATE INDEX order_items_order ON order_items(order_id);
