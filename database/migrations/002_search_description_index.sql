-- Incident 04 (slow search): the storefront search matches title OR description with ILIKE '%term%'.
-- Only title had a trigram index, so the OR forced a sequential scan over all products.
-- Adding the matching trigram index lets the planner BitmapOr both indexes. See docs/incidents/04-slow-search.md.
CREATE INDEX IF NOT EXISTS products_description_trgm ON products USING gin (description gin_trgm_ops);
