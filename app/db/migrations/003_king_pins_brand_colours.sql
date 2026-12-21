-- Exact King Pins brand values from kingpins.co.uk (Elementor globals):
-- primary/accent #FFCF24, secondary #000000. Their logo has yellow KING and black PINS,
-- so the header is white with a yellow rule (on black, PINS would disappear). Their headline fonts (Gotham, Gotham Ultra)
-- are licensed, so we use Montserrat (which their site also loads) as the closest free match.
UPDATE customer SET theme = theme || '{
  "primary": "#FFCF24",
  "accent": "#FFCF24",
  "primary_ink": "#000000",
  "header_bg": "#FFFFFF",
  "header_ink": "#000000",
  "link": "#7A5C00",
  "font_family": "Montserrat",
  "font_css_url": "https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&display=swap"
}'::jsonb
WHERE slug = 'demo' AND theme->>'brand_name' = 'King Pins';
