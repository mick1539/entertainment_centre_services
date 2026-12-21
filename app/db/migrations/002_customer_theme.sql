-- Per-customer branding (white-label). Keys used by the app (all optional):
--   brand_name, tagline, logo_url, product_name,
--   primary, primary_ink, header_bg, header_ink, accent, link, font_family, font_css_url
ALTER TABLE customer ADD COLUMN theme jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Brand the demo customer as King Pins (Leeds, White Rose Centre).
UPDATE customer SET name = 'King Pins', theme = '{
  "brand_name": "King Pins",
  "tagline": "The Crown Jewels of Bowling",
  "product_name": "Machine Care",
  "logo_url": "https://kingpins.co.uk/wp-content/uploads/2023/05/King-Pins-Logo_yellow_horizontal-1.svg",
  "primary": "#FFD200",
  "primary_ink": "#111111",
  "header_bg": "#111111",
  "header_ink": "#FFFFFF",
  "accent": "#FFD200",
  "link": "#7A5C00"
}'::jsonb
WHERE slug = 'demo';

UPDATE site SET name = 'Leeds – White Rose Centre', address = 'White Rose Shopping Centre, Leeds'
WHERE customer_id IN (SELECT id FROM customer WHERE slug = 'demo') AND name = 'Leeds';
