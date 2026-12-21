// Per-customer branding. A customer's `theme` JSON overrides these defaults.
const { one } = require('./db');

const DEFAULTS = {
  brand_name: 'Venue Service',
  tagline: '',
  product_name: '',
  logo_url: '',
  primary: '#1f4fd1',
  primary_ink: '#ffffff',
  header_bg: '#111827',
  header_ink: '#ffffff',
  accent: '#1f4fd1',
  link: '#1f4fd1',
  font_family: '',
  font_css_url: '',
};

const HEX = /^#[0-9a-f]{3,8}$/i;
const SAFE_URL = /^https:\/\/[^\s"'<>()]+$/i;
const SAFE_FONT = /^[\w\s,'-]+$/;

// Keeps only well-formed values, so theme JSON can never inject CSS/HTML.
function resolve(theme) {
  const t = { ...DEFAULTS };
  for (const [k, v] of Object.entries(theme || {})) {
    if (!(k in DEFAULTS) || typeof v !== 'string') continue;
    if (['primary', 'primary_ink', 'header_bg', 'header_ink', 'accent', 'link'].includes(k) && !HEX.test(v)) continue;
    if (['logo_url', 'font_css_url'].includes(k) && v && !SAFE_URL.test(v)) continue;
    if (k === 'font_family' && v && !SAFE_FONT.test(v)) continue;
    t[k] = v;
  }
  return t;
}

async function forCustomer(customerId) {
  if (!customerId) return resolve({});
  const row = await one('SELECT theme FROM customer WHERE id = $1', [customerId]);
  return resolve(row && row.theme);
}

module.exports = { DEFAULTS, resolve, forCustomer };
