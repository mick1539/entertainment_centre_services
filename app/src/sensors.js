// Power sensors: MQTT ingest and the "off too long" rule.
//
// Topic:   ecs/sensors/<sensorId>/power
// Payload: {"state":"on"|"off","ts":"2026-12-21T15:00:00Z"}   (ts optional, defaults to now)
//
// When ChirpStack/LoRaWAN arrives, a small adapter maps its uplink topic onto this one.
const mqtt = require('mqtt');
const config = require('./config');
const { one, many, tx } = require('./db');
const tickets = require('./tickets');

let client = null;

function start() {
  client = mqtt.connect(config.mqttUrl, { clientId: `ecs-app-${process.pid}`, reconnectPeriod: 3000 });
  client.on('connect', () => {
    console.log(`[mqtt] connected to ${config.mqttUrl}`);
    client.subscribe(config.topicReadings, { qos: 1 });
  });
  client.on('error', (e) => console.error('[mqtt] error', e.message));
  client.on('message', (topic, buf) => {
    handleReading(topic, buf).catch((e) => console.error('[mqtt] reading failed', e));
  });
  setInterval(() => watchdog().catch((e) => console.error('[watchdog] failed', e)), config.watchdogIntervalSeconds * 1000);
}

async function handleReading(topic, buf) {
  const sensorId = topic.split('/')[2];
  let msg;
  try { msg = JSON.parse(buf.toString()); } catch { msg = { state: buf.toString().trim() }; }
  const state = String(msg.state || '').toLowerCase();
  if (state !== 'on' && state !== 'off') return console.warn(`[mqtt] ignoring ${topic}: bad state`);
  const readingAt = msg.ts && !isNaN(Date.parse(msg.ts)) ? new Date(msg.ts) : new Date();

  const machine = await one('SELECT id, customer_id, power_state FROM machine WHERE sensor_id = $1', [sensorId]);
  if (!machine) return console.warn(`[mqtt] unknown sensor ${sensorId}`);

  await tx(async (c) => {
    await c.query(
      `INSERT INTO sensor_reading(customer_id, machine_id, sensor_id, state, reading_at, raw) VALUES ($1,$2,$3,$4,$5,$6)`,
      [machine.customer_id, machine.id, sensorId, state, readingAt, msg]
    );
    if (machine.power_state !== state) {
      await c.query(`UPDATE machine SET power_state = $2, power_state_since = $3, sensor_last_seen = now() WHERE id = $1`, [machine.id, state, readingAt]);
      console.log(`[mqtt] ${sensorId} -> ${state}`);
      if (state === 'on') {
        // Power is back: note it on any open sensor ticket (the engineer still confirms the fix).
        const open = await c.query(
          `SELECT id FROM ticket WHERE machine_id = $1 AND source = 'sensor' AND status = ANY($2)`, [machine.id, tickets.OPEN_STATUSES]);
        for (const t of open.rows) await tickets.addEvent(c, t.id, 'power', 'Power sensor reports the machine is back ON');
      }
    } else {
      await c.query('UPDATE machine SET sensor_last_seen = now() WHERE id = $1', [machine.id]);
    }
  });
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// True if `date` falls inside the site's opening hours (in the site's timezone).
// Closing times at or before the opening time (e.g. 10:00-00:00) run past midnight.
function isOpen(site, date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: site.timezone || config.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const day = parts.weekday.toLowerCase().slice(0, 3);
  const mins = Number(parts.hour) * 60 + Number(parts.minute);
  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const hours = site.opening_hours || {};
  const today = hours[day];
  if (today) {
    const [o, cl] = today.map(toMin);
    if (cl > o ? mins >= o && mins < cl : mins >= o) return true;
  }
  // Yesterday's session running past midnight.
  const prev = hours[DAYS[(DAYS.indexOf(day) + 6) % 7]];
  if (prev) {
    const [o, cl] = prev.map(toMin);
    if (cl <= o && mins < cl) return true;
  }
  return false;
}

// Raises a ticket for each machine that has been OFF longer than the threshold,
// has no open ticket, and (optionally) whose site is open.
async function watchdog() {
  const candidates = await many(
    `SELECT m.id, m.customer_id, m.site_id, m.sensor_id, m.unit_number, m.power_state_since,
            s.timezone, s.opening_hours,
            EXTRACT(EPOCH FROM (now() - m.power_state_since))::int AS off_seconds
       FROM machine m JOIN site s ON s.id = m.site_id
      WHERE m.active AND m.sensor_id IS NOT NULL AND m.power_state = 'off'
        AND m.power_state_since < now() - make_interval(secs => $1)
        AND NOT EXISTS (SELECT 1 FROM ticket t WHERE t.machine_id = m.id AND t.status = ANY($2))
        -- one sensor ticket per off period: skip if one was already raised since it went off
        AND NOT EXISTS (SELECT 1 FROM ticket t WHERE t.machine_id = m.id AND t.source = 'sensor' AND t.fault_detected_at >= m.power_state_since)`,
    [config.offThresholdSeconds, tickets.OPEN_STATUSES]
  );
  for (const m of candidates) {
    if (config.respectOpeningHours && !isOpen(m)) continue;
    const mins = Math.round(m.off_seconds / 60);
    const t = await tickets.createTicket({
      customerId: m.customer_id, siteId: m.site_id, machineId: m.id, source: 'sensor',
      symptoms: `Power off for ${mins} min (sensor ${m.sensor_id})`,
      raisedByName: 'Power sensor', faultDetectedAt: m.power_state_since,
    });
    console.log(`[watchdog] raised ticket #${t.number} for unit ${m.unit_number} (off ${mins} min)`);
  }
}

// Used by the dashboard's demo buttons: asks the simulator to switch a sensor.
function simulate(sensorId, state) {
  if (!client || !client.connected) throw new Error('MQTT not connected');
  client.publish(config.topicSimControl, JSON.stringify({ sensor: sensorId, state }), { qos: 1 });
}

module.exports = { start, handleReading, watchdog, isOpen, simulate };
