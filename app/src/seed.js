// Demo data: one customer, one site, a handful of machines, three people and a
// few closed historical tickets so the metrics have something to show.
// Runs automatically on first start (when there are no customers).
const fs = require('node:fs');
const path = require('node:path');
const { one, tx } = require('./db');

// Prefer a photo from scripts/fetch-demo-photos.sh when one has been downloaded.
const picture = (svgPath) => {
  const photo = `/img/photos/${path.basename(svgPath, '.svg')}.jpg`;
  return fs.existsSync(path.join(__dirname, '..', 'public', photo)) ? photo : svgPath;
};

const HOURS = {
  mon: ['10:00', '23:00'], tue: ['10:00', '23:00'], wed: ['10:00', '23:00'], thu: ['10:00', '23:00'],
  fri: ['10:00', '00:00'], sat: ['09:00', '00:00'], sun: ['09:00', '22:00'],
};

// Demo customer branding (same values as migrations 002/003, which update older databases).
// Colours from kingpins.co.uk; Montserrat stands in for their licensed Gotham font.
const KING_PINS_THEME = {
  brand_name: 'King Pins',
  tagline: 'The Crown Jewels of Bowling',
  product_name: 'Machine Care',
  logo_url: 'https://kingpins.co.uk/wp-content/uploads/2023/05/King-Pins-Logo_yellow_horizontal-1.svg',
  primary: '#FFCF24', primary_ink: '#000000', header_bg: '#FFFFFF', header_ink: '#000000', accent: '#FFCF24', link: '#7A5C00',
  font_family: 'Montserrat',
  font_css_url: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&display=swap',
};

const TYPES = [
  { name: 'Air hockey table', category: 'arcade', picture: '/img/air-hockey.svg' },
  { name: 'Basketball shooter', category: 'arcade', picture: '/img/basketball.svg' },
  { name: 'Racing simulator', category: 'arcade', picture: '/img/racing.svg' },
  { name: 'Claw crane', category: 'arcade', picture: '/img/claw.svg' },
  { name: 'Bowling pinsetter', category: 'bowling', picture: '/img/bowling.svg' },
  { name: 'Pool table', category: 'pool', picture: '/img/pool.svg' },
];

const MACHINES = [
  { type: 'Air hockey table', unit: 'A01', name: 'Air hockey 1', sensor: 'SNS-0001' },
  { type: 'Basketball shooter', unit: 'A02', name: 'Hoop shot', sensor: 'SNS-0002' },
  { type: 'Racing simulator', unit: 'A03', name: 'Racer left', sensor: 'SNS-0003' },
  { type: 'Racing simulator', unit: 'A04', name: 'Racer right', sensor: 'SNS-0004' },
  { type: 'Claw crane', unit: 'A05', name: 'Prize claw', sensor: 'SNS-0005' },
  { type: 'Bowling pinsetter', unit: 'L01', name: 'Lane 1 pinsetter', sensor: 'SNS-0006' },
  { type: 'Pool table', unit: 'P01', name: 'Pool table 1', sensor: null },
];

async function seedIfEmpty() {
  const existing = await one('SELECT count(*)::int AS n FROM customer');
  if (existing.n > 0) return false;

  await tx(async (c) => {
    const q = async (sql, p) => (await c.query(sql, p)).rows[0];
    const customer = await q(`INSERT INTO customer(name, slug, theme) VALUES ('King Pins', 'demo', $1) RETURNING id`, [JSON.stringify(KING_PINS_THEME)]);
    const site = await q(
      `INSERT INTO site(customer_id, name, address, timezone, opening_hours)
       VALUES ($1, 'Leeds – White Rose Centre', 'White Rose Shopping Centre, Leeds', 'Europe/London', $2) RETURNING id`,
      [customer.id, JSON.stringify(HOURS)]
    );

    const typeIds = {};
    for (const t of TYPES) {
      const r = await q(
        `INSERT INTO machine_type(customer_id, name, category, picture_url) VALUES ($1,$2,$3,$4) RETURNING id`,
        [customer.id, t.name, t.category, picture(t.picture)]
      );
      typeIds[t.name] = r.id;
    }

    const machineIds = {};
    for (const m of MACHINES) {
      const r = await q(
        `INSERT INTO machine(customer_id, site_id, machine_type_id, unit_number, name, sensor_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [customer.id, site.id, typeIds[m.type], m.unit, m.name, m.sensor]
      );
      machineIds[m.unit] = r.id;
    }

    const person = (name, email, role) =>
      q(`INSERT INTO person(customer_id, name, email, role) VALUES ($1,$2,$3,$4) RETURNING id`, [customer.id, name, email, role]);
    const admin = await person('Core ops', 'ecs_ops@boxofficeit.com', 'admin');
    const manager = await person('Leeds site manager', 'manager_leeds@boxofficeit.com', 'manager');
    const engineer = await person('Field engineer', 'engineer@boxofficeit.com', 'engineer');
    void admin;

    // Historical, already-closed tickets (times relative to now) so metrics are not empty.
    const history = [
      { unit: 'A03', source: 'sensor', symptoms: 'Power off for 34 min (sensor SNS-0003)', daysAgo: 6, faultToTicketMin: 31, ticketToFixMin: 185 },
      { unit: 'A05', source: 'qr', symptoms: 'Claw not gripping; coin mech jammed', daysAgo: 4, faultToTicketMin: 2, ticketToFixMin: 95 },
      { unit: 'L01', source: 'qr', symptoms: 'Pins not resetting on lane 1', daysAgo: 2, faultToTicketMin: 5, ticketToFixMin: 48 },
    ];
    for (const h of history) {
      const fault = `now() - interval '${h.daysAgo} days'`;
      const created = `${fault} + interval '${h.faultToTicketMin} minutes'`;
      const fixed = `${created} + interval '${h.ticketToFixMin} minutes'`;
      const t = await q(
        `INSERT INTO ticket(customer_id, site_id, machine_id, machine_type_id, source, symptoms, raised_by_person_id, raised_by_name, status,
           assigned_to_person_id, fault_detected_at, created_at, approved_at, assigned_at, first_arrival_at, fixed_at, closed_at, updated_at)
         VALUES ($1,$2,$3,(SELECT machine_type_id FROM machine WHERE id = $3),$4,$5,$6,$7,'closed',$8, ${fault}, ${created}, ${created}, ${created},
           ${fixed} - interval '20 minutes', ${fixed}, ${fixed} + interval '10 minutes', ${fixed} + interval '10 minutes')
         RETURNING id, created_at, fixed_at`,
        [customer.id, site.id, machineIds[h.unit], h.source, h.symptoms,
          h.source === 'qr' ? manager.id : null, h.source === 'qr' ? 'Leeds site manager' : 'Power sensor', engineer.id]
      );
      await c.query(`INSERT INTO approval(ticket_id, decision, approved_by_rule, created_at) VALUES ($1,'approved','auto-approve',$2)`, [t.id, t.created_at]);
      await c.query(
        `INSERT INTO visit(ticket_id, engineer_person_id, arrived_at, unit_confirmed, unit_confirmed_by, unit_number_seen, findings, fixed, completed_at)
         VALUES ($1,$2,$3::timestamptz - interval '20 minutes', true, 'qr', $4, 'Seed data: repaired on site.', true, $3::timestamptz)`,
        [t.id, engineer.id, t.fixed_at, h.unit]
      );
      await c.query(`INSERT INTO ticket_event(ticket_id, at, type, message) VALUES ($1,$2,'created','Seed data (historical ticket)')`, [t.id, t.created_at]);
    }

    // Matching sensor history for the sensor-raised historical fault (downtime metric).
    await c.query(
      `INSERT INTO sensor_reading(customer_id, machine_id, sensor_id, state, reading_at)
       VALUES ($1,$2,'SNS-0003','off', now() - interval '6 days'),
              ($1,$2,'SNS-0003','on',  now() - interval '6 days' + interval '216 minutes')`,
      [customer.id, machineIds.A03]
    );
  });
  console.log('[seed] demo data created');
  return true;
}

module.exports = { seedIfEmpty };
