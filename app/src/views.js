// Minimal server-side rendering: tagged template literals with HTML escaping.
// No build step, so the PoC stays easy to run and change.
const config = require('./config');
const { resolve: resolveTheme } = require('./theme');

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Safe(String(s));

function esc(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(esc).join('');
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// html`<p>${userText}</p>` escapes interpolations; nested html`` results pass through.
function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < values.length ? esc(values[i]) : ''); });
  return new Safe(out);
}

const fmtTime = (d) => d ? new Intl.DateTimeFormat('en-GB', {
  timeZone: config.timezone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
}).format(new Date(d)) : '';

function fmtDuration(seconds) {
  if (seconds === null || seconds === undefined || isNaN(seconds)) return '–';
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const since = (d) => d ? fmtDuration((Date.now() - new Date(d).getTime()) / 1000) : '';

const STATUS_LABEL = {
  submitted: 'Awaiting approval', approved: 'Approved', assigned: 'Engineer assigned',
  fixed: 'Fixed', closed: 'Closed', rejected: 'Rejected',
};
const statusPill = (s) => html`<span class="pill st-${s}">${STATUS_LABEL[s] || s}</span>`;

function layout({ title, person, body, refresh, bare, theme }) {
  const t = theme || resolveTheme({});
  const nav = person ? html`
    <nav>
      <a href="/dashboard">Dashboard</a>
      <a href="/tickets">Tickets</a>
      ${person.role !== 'engineer' ? html`<a href="/machines">Machines</a>` : ''}
      ${person.role === 'admin' ? html`<a href="/qr">QR codes</a>` : ''}
      <span class="who">${person.name} · ${person.role} · <a href="/logout">sign out</a></span>
    </nav>` : '';
  // Theme values are validated in theme.js (hex colours, https URLs, plain font names).
  const vars = `--brand:${t.primary};--brand-ink:${t.primary_ink};--header-bg:${t.header_bg};--header-ink:${t.header_ink};--accent:${t.accent};--link:${t.link};`
    + (t.font_family ? `--font:${t.font_family}, system-ui, sans-serif;` : '');
  const brand = html`<a class="brand" href="/">
      ${t.logo_url ? html`<img class="logo" src="${t.logo_url}" alt="${t.brand_name}" onerror="this.remove();document.querySelector('.brand .name').hidden=false">` : ''}
      <span class="name"${t.logo_url ? ' hidden' : ''}>${t.brand_name}</span>
      ${t.product_name ? html`<span class="product">${t.product_name}</span>` : ''}
    </a>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="${esc(t.header_bg)}">
${refresh ? `<meta http-equiv="refresh" content="${Number(refresh)}">` : ''}
<title>${esc(title)} · ${esc(t.brand_name)}</title>
${t.font_css_url ? `<link rel="stylesheet" href="${esc(t.font_css_url)}">` : ''}
<link rel="stylesheet" href="/style.css">
<style>:root{${vars}}</style>
</head>
<body${bare ? ' class="bare"' : ''}>
<header>${esc(brand)}${nav}</header>
<main>${esc(body)}</main>
${t.tagline ? `<footer>${esc(t.tagline)}</footer>` : ''}
</body>
</html>`;
}

module.exports = { html, raw, esc, layout, fmtTime, fmtDuration, since, statusPill, STATUS_LABEL };
