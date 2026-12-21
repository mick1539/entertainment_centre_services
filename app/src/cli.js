// Prints everyone's personal sign-in link and each machine's QR link.
// Usage: docker compose exec app node src/cli.js links
const config = require('./config');
const db = require('./db');

async function printLinks() {
  const base = config.publicBaseUrl || 'http://localhost';
  const people = await db.many(
    `SELECT p.name, p.role, p.link_token, c.name AS customer FROM person p JOIN customer c ON c.id = p.customer_id WHERE p.active ORDER BY c.name, p.role, p.name`);
  const machines = await db.many(
    `SELECT m.unit_number, m.name, m.qr_code, m.sensor_id FROM machine m WHERE m.active ORDER BY m.unit_number`);
  const lines = ['', '==== Personal sign-in links (keep private) ===='];
  for (const p of people) lines.push(`  ${p.role.padEnd(8)} ${p.name.padEnd(22)} ${base}/login/${p.link_token}`);
  const sites = await db.many('SELECT name, qr_code FROM site ORDER BY name');
  lines.push('', '==== Site fault-report links (pick the machine from pictures) ====');
  for (const s of sites) lines.push(`  ${s.name.padEnd(30)} ${base}/s/${s.qr_code}`);
  lines.push('', '==== Machine fault-report links (what the QR codes open) ====');
  for (const m of machines) lines.push(`  ${m.unit_number.padEnd(5)} ${(m.name || '').padEnd(18)} ${(m.sensor_id || 'no sensor').padEnd(10)} ${base}/r/${m.qr_code}`);
  if (!config.publicBaseUrl) lines.push('', 'NOTE: PUBLIC_BASE_URL is not set, so these use localhost and will not open on a phone.', '      Run ./scripts/use-lan-ip.sh on the Mac to fix.');
  lines.push('');
  console.log(lines.join('\n'));
}

module.exports = { printLinks };

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd !== 'links') { console.log('Usage: node src/cli.js links'); process.exit(1); }
  printLinks().then(() => db.pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
