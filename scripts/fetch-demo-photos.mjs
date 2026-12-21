// Downloads freely licensed photos of each demo machine type from Wikimedia
// Commons into app/public/img/photos/, and writes CREDITS.md next to them.
// Run through ./scripts/fetch-demo-photos.sh (uses Docker, so no Node needed on the Mac).
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || 'app/public/img/photos';
const UA = 'ecs-demo-photo-fetch/0.1 (https://github.com/mick1539/entertainment_centre_services)';
const API = 'https://commons.wikimedia.org/w/api.php';
// Only licences that allow reuse in a commercial demo (with credit for BY / BY-SA).
const OK_LICENCE = /^(CC0|Public domain|PD|CC BY(-SA)? [0-9.]+)/i;

// slug -> preferred Commons file(s), then a search query as fallback.
const TYPES = [
  { slug: 'air-hockey', name: 'Air hockey table', files: ['Air hockey table with puck and paddles.jpg', 'Air Hockey Table.JPG'], search: 'air hockey table' },
  { slug: 'basketball', name: 'Basketball shooter', files: ['Basketball hoop.JPG'], search: 'arcade basketball machine' },
  { slug: 'racing', name: 'Racing simulator', files: ['Tux Racer arcade cabinet.jpg'], search: 'racing arcade cabinet' },
  { slug: 'claw', name: 'Claw crane', files: ['A Claw Crane game machine containing unicorn plushes in Trouville, France, Sept 2011.jpg'], search: 'claw crane machine' },
  { slug: 'bowling', name: 'Bowling pinsetter', files: ['AMF bowling center.jpg', 'International Bowling Museum and Hall of Fame April 2019 12 (Brunswick semi-automatic pinsetters).jpg'], search: 'bowling alley pins lanes' },
  { slug: 'pool', name: 'Pool table', files: ['Pool table!.jpg', 'Billiards table.jpg'], search: 'pool table' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function api(params) {
  const url = `${API}?${new URLSearchParams({ format: 'json', ...params })}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.status === 429) { await sleep(5000 * attempt); continue; }
    if (!res.ok) throw new Error(`Commons API ${res.status}`);
    return res.json();
  }
  throw new Error('Commons API keeps rate-limiting; try again in a few minutes');
}

const infoParams = { prop: 'imageinfo', iiprop: 'url|extmetadata|size', iiurlwidth: '960' };

function pick(pages) {
  for (const p of pages) {
    const ii = p.imageinfo && p.imageinfo[0];
    if (!ii) continue;
    const m = ii.extmetadata || {};
    const licence = strip(m.LicenseShortName && m.LicenseShortName.value);
    if (!OK_LICENCE.test(licence)) continue;
    if (!/\.(jpe?g|png)$/i.test(p.title)) continue;
    return {
      title: p.title, licence, thumb: ii.thumburl || ii.url, page: ii.descriptionurl,
      author: strip(m.Artist && m.Artist.value) || 'unknown',
      licenceUrl: strip(m.LicenseUrl && m.LicenseUrl.value),
    };
  }
  return null;
}

fs.mkdirSync(OUT, { recursive: true });
const credits = ['# Machine photo credits', '', 'Downloaded from Wikimedia Commons by `scripts/fetch-demo-photos.sh`. Used under the licences below.', ''];
const done = [];

for (const t of TYPES) {
  let chosen = null;
  const d = await api({ action: 'query', titles: t.files.map((f) => `File:${f}`).join('|'), ...infoParams });
  const pages = Object.values((d.query && d.query.pages) || {});
  // keep the preferred order
  pages.sort((a, b) => t.files.indexOf(a.title.slice(5)) - t.files.indexOf(b.title.slice(5)));
  chosen = pick(pages);
  if (!chosen) {
    await sleep(1500);
    const s = await api({ action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: `${t.search} filetype:bitmap`, gsrlimit: '15', ...infoParams });
    chosen = pick(Object.values((s.query && s.query.pages) || {}).sort((a, b) => a.index - b.index));
  }
  if (!chosen) { console.log(`- ${t.name}: no suitably licensed photo found, keeping the icon`); continue; }

  await sleep(1500);
  const img = await fetch(chosen.thumb, { headers: { 'User-Agent': UA } });
  if (!img.ok) { console.log(`- ${t.name}: download failed (${img.status}), keeping the icon`); continue; }
  const file = `${t.slug}.jpg`;
  fs.writeFileSync(path.join(OUT, file), Buffer.from(await img.arrayBuffer()));
  credits.push(`- **${t.name}** (\`${file}\`): [${chosen.title.slice(5)}](${chosen.page}) by ${chosen.author}, ${chosen.licence}${chosen.licenceUrl ? ` (${chosen.licenceUrl})` : ''}`);
  done.push(t);
  console.log(`- ${t.name}: ${chosen.title.slice(5)} (${chosen.licence}, ${chosen.author})`);
  await sleep(1500);
}

fs.writeFileSync(path.join(OUT, 'CREDITS.md'), credits.join('\n') + '\n');
console.log(`\n${done.length} of ${TYPES.length} photos saved to ${OUT}; credits in ${OUT}/CREDITS.md`);
