// Signed-in pages: dashboard, tickets, asset register, QR sheet.
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const config = require('../config');
const db = require('../db');
const tickets = require('../tickets');
const metrics = require('../metrics');
const sensors = require('../sensors');
const { html, raw, layout, fmtTime, fmtDuration, since, statusPill } = require('../views');

const router = express.Router();

function requireLogin(...roles) {
  return (req, res, next) => {
    if (!req.person) return res.redirect('/');
    if (roles.length && !roles.includes(req.person.role)) return res.status(403).send('Not allowed for your role');
    next();
  };
}
const isStaff = (p) => p.role === 'manager' || p.role === 'admin';
const baseUrl = (req) => config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;

// Uploaded media, only for signed-in users of the same customer.
router.get('/media/:file', requireLogin(), async (req, res) => {
  const row = await db.one(
    `SELECT tm.path FROM ticket_media tm JOIN ticket t ON t.id = tm.ticket_id WHERE tm.path = $1 AND t.customer_id = $2`,
    [req.params.file, req.person.customer_id]);
  if (!row) return res.status(404).send('Not found');
  res.sendFile(path.join(config.uploadDir, path.basename(row.path)));
});

async function machinesWithStatus(customerId) {
  return db.many(
    `SELECT m.*, mt.name AS type_name, mt.category, mt.picture_url, s.name AS site_name,
            t.id AS ticket_id, t.number AS ticket_number, t.status AS ticket_status,
            (m.sensor_id IS NOT NULL AND (m.sensor_last_seen IS NULL OR m.sensor_last_seen < now() - make_interval(secs => $2))) AS sensor_silent
       FROM machine m
       JOIN machine_type mt ON mt.id = m.machine_type_id
       JOIN site s ON s.id = m.site_id
       LEFT JOIN LATERAL (SELECT id, number, status FROM ticket WHERE machine_id = m.id AND status = ANY($3)
                          ORDER BY created_at DESC LIMIT 1) t ON true
      WHERE m.customer_id = $1 AND m.active
      ORDER BY s.name, m.unit_number`,
    [customerId, config.sensorStaleSeconds, tickets.OPEN_STATUSES]
  );
}

function machineState(m) {
  if (m.ticket_id) return { cls: 'fault', label: 'Fault open' };
  if (!m.sensor_id) return { cls: 'nosensor', label: 'No sensor' };
  if (m.sensor_silent) return { cls: 'silent', label: 'Sensor silent' };
  if (m.power_state === 'off') return { cls: 'off', label: `Off ${since(m.power_state_since)}` };
  if (m.power_state === 'on') return { cls: 'on', label: 'Running' };
  return { cls: 'silent', label: 'No data yet' };
}

async function openTicketRows(customerId, engineerId = null) {
  return db.many(
    `SELECT t.*, m.unit_number, m.name AS machine_name, mt.name AS type_name, s.name AS site_name, e.name AS engineer_name
       FROM ticket t LEFT JOIN machine m ON m.id = t.machine_id JOIN machine_type mt ON mt.id = t.machine_type_id
       JOIN site s ON s.id = t.site_id LEFT JOIN person e ON e.id = t.assigned_to_person_id
      WHERE t.customer_id = $1 AND t.status IN ('submitted','approved','assigned','fixed')
        AND ($2::uuid IS NULL OR t.assigned_to_person_id = $2)
      ORDER BY t.created_at DESC`,
    [customerId, engineerId]
  );
}

const ticketTable = (rows, empty = 'Nothing open.') => rows.length ? html`
  <table class="list">
    <thead><tr><th>#</th><th>Machine</th><th>Symptoms</th><th>Status</th><th>Raised</th><th>Engineer</th></tr></thead>
    <tbody>${rows.map((t) => html`
      <tr onclick="location='/tickets/${t.id}'">
        <td><a href="/tickets/${t.id}">${t.number}</a></td>
        <td>${t.machine_name || t.type_name} <span class="muted">${t.unit_number || 'unit ?'}</span></td>
        <td>${t.source === 'sensor' ? html`<span class="tag">sensor</span> ` : ''}${t.symptoms}</td>
        <td>${statusPill(t.status)}</td>
        <td title="${fmtTime(t.created_at)}">${since(t.created_at)} ago</td>
        <td>${t.engineer_name || '–'}</td>
      </tr>`)}
    </tbody>
  </table>` : html`<p class="muted">${empty}</p>`;

router.get('/dashboard', requireLogin(), async (req, res) => {
  const p = req.person;
  const [machines, open, mine, sum] = await Promise.all([
    machinesWithStatus(p.customer_id),
    openTicketRows(p.customer_id),
    p.role === 'engineer' ? openTicketRows(p.customer_id, p.id) : Promise.resolve(null),
    metrics.summary(p.customer_id, 30),
  ]);
  const canSim = config.simulatorControls && isStaff(p);
  const tiles = [
    ['Open tickets', sum.open],
    ['Fault → ticket', fmtDuration(sum.fault_to_ticket_s)],
    ['Ticket → engineer on site', fmtDuration(sum.ticket_to_arrival_s)],
    ['Ticket → fixed', fmtDuration(sum.ticket_to_fix_s)],
    ['Fault downtime', fmtDuration(sum.fault_downtime_s)],
    ['Sensor off time', fmtDuration(sum.sensor_off_s)],
  ];
  res.send(layout({ theme: req.theme,
    title: 'Dashboard', person: p, refresh: 15,
    body: html`
      ${mine ? html`<section><h2>My jobs</h2>${ticketTable(mine, 'No jobs assigned to you.')}</section>` : ''}
      <section>
        <h2>Last 30 days</h2>
        <div class="tiles">${tiles.map(([k, v]) => html`<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`)}</div>
      </section>
      <section>
        <h2>Machines</h2>
        <div class="grid">${machines.map((m) => {
          const st = machineState(m);
          return html`
          <div class="machine st-${st.cls}">
            <a href="${m.ticket_id ? `/tickets/${m.ticket_id}` : (p.role === 'engineer' ? `/r/${m.qr_code}` : `/machines/${m.id}`)}">
              ${m.picture_url ? html`<img src="${m.picture_url}" alt="">` : ''}
              <div class="name">${m.name || m.type_name}</div>
              <div class="muted">${m.unit_number} · ${m.type_name}</div>
              <div class="state">${st.label}${m.ticket_id ? html` · #${m.ticket_number}` : ''}</div>
            </a>
            ${canSim && m.sensor_id ? html`
              <form method="post" action="/machines/${m.id}/simulate" class="sim">
                <button name="state" value="${m.power_state === 'off' ? 'on' : 'off'}" title="Demo: ask the simulator to switch this sensor">
                  Simulate power ${m.power_state === 'off' ? 'on' : 'off'}</button>
              </form>` : ''}
          </div>`;
        })}</div>
        <p class="muted small">Sensor tickets are raised after ${fmtDuration(config.offThresholdSeconds)} off${config.respectOpeningHours ? ', during opening hours' : ''}. Page refreshes every 15s.</p>
      </section>
      <section>
        <h2>Open tickets</h2>
        ${ticketTable(open)}
      </section>`,
  }));
});

router.get('/tickets', requireLogin(), async (req, res) => {
  const status = String(req.query.status || '');
  const rows = await db.many(
    `SELECT t.*, m.unit_number, m.name AS machine_name, mt.name AS type_name, e.name AS engineer_name
       FROM ticket t LEFT JOIN machine m ON m.id = t.machine_id JOIN machine_type mt ON mt.id = t.machine_type_id
       LEFT JOIN person e ON e.id = t.assigned_to_person_id
      WHERE t.customer_id = $1 AND ($2 = '' OR t.status = $2)
      ORDER BY t.created_at DESC LIMIT 200`,
    [req.person.customer_id, status]);
  const filters = ['', 'submitted', 'approved', 'assigned', 'fixed', 'closed', 'rejected'];
  res.send(layout({ theme: req.theme,
    title: 'Tickets', person: req.person,
    body: html`
      <h1>Tickets</h1>
      <p class="filters">${filters.map((f) => html`<a class="${f === status ? 'on' : ''}" href="/tickets${f ? `?status=${f}` : ''}">${f || 'all'}</a>`)}</p>
      ${ticketTable(rows, 'No tickets.')}`,
  }));
});

async function loadTicket(id, customerId) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return db.one(
    `SELECT t.*, m.unit_number, m.name AS machine_name, m.qr_code, m.sensor_id, m.power_state, m.power_state_since,
            mt.name AS type_name, mt.picture_url, s.name AS site_name, e.name AS engineer_name, rb.name AS raised_by_person_name
       FROM ticket t LEFT JOIN machine m ON m.id = t.machine_id JOIN machine_type mt ON mt.id = t.machine_type_id
       JOIN site s ON s.id = t.site_id LEFT JOIN person e ON e.id = t.assigned_to_person_id
       LEFT JOIN person rb ON rb.id = t.raised_by_person_id
      WHERE t.id = $1 AND t.customer_id = $2`,
    [id, customerId]);
}

router.get('/tickets/:id', requireLogin(), async (req, res) => {
  const p = req.person;
  const t = await loadTicket(req.params.id, p.customer_id);
  if (!t) return res.status(404).send('Ticket not found');
  const [media, events, visits, approvals, engineers] = await Promise.all([
    db.many('SELECT * FROM ticket_media WHERE ticket_id = $1 ORDER BY created_at', [t.id]),
    db.many('SELECT e.*, p.name AS person_name FROM ticket_event e LEFT JOIN person p ON p.id = e.person_id WHERE ticket_id = $1 ORDER BY at, id', [t.id]),
    db.many('SELECT v.*, p.name AS engineer_name FROM visit v JOIN person p ON p.id = v.engineer_person_id WHERE ticket_id = $1 ORDER BY arrived_at', [t.id]),
    db.many('SELECT a.*, p.name AS person_name FROM approval a LEFT JOIN person p ON p.id = a.approved_by_person_id WHERE ticket_id = $1 ORDER BY created_at', [t.id]),
    db.many(`SELECT id, name FROM person WHERE customer_id = $1 AND role = 'engineer' AND active ORDER BY name`, [p.customer_id]),
  ]);
  const openVisit = visits.find((v) => !v.completed_at && v.engineer_person_id === p.id);
  const isOpen = tickets.OPEN_STATUSES.includes(t.status);

  const step = (label, at, from) => html`<li class="${at ? 'done' : ''}"><span>${label}</span><span>${at ? fmtTime(at) : '–'}${at && from ? html` <em>+${fmtDuration((new Date(at) - new Date(from)) / 1000)}</em>` : ''}</span></li>`;
  const mediaList = (kind) => media.filter((x) => x.kind === kind).map((x) => /^video\//.test(x.mime || '')
    ? html`<video src="/media/${x.path}" controls preload="metadata"></video>`
    : html`<a href="/media/${x.path}" target="_blank"><img src="/media/${x.path}" alt="${kind}"></a>`);

  const actions = [];
  if (!t.machine_id && (isStaff(p) || p.role === 'engineer') && isOpen) {
    const units = await db.many('SELECT id, unit_number, name FROM machine WHERE site_id = $1 AND machine_type_id = $2 AND active ORDER BY unit_number', [t.site_id, t.machine_type_id]);
    actions.push(html`
    <form method="post" action="/tickets/${t.id}/unit" class="inline">
      <select name="machine_id">${units.map((u) => html`<option value="${u.id}">${u.unit_number} ${u.name || ''}</option>`)}</select>
      <button>Set unit</button>
    </form>
    ${p.role === 'engineer' ? html`<p class="muted small">Or scan the machine's QR code on site: it confirms the unit and checks you in.</p>` : ''}`);
  }
  if (isStaff(p) && t.status === 'submitted') actions.push(html`
    <form method="post" action="/tickets/${t.id}/approve" class="inline"><button class="primary">Approve</button></form>
    <form method="post" action="/tickets/${t.id}/reject" class="inline"><input name="comment" placeholder="Reason (optional)"><button>Reject</button></form>`);
  if (isStaff(p) && (t.status === 'approved' || t.status === 'assigned')) actions.push(html`
    <form method="post" action="/tickets/${t.id}/assign" class="inline">
      <select name="engineer_id">${engineers.map((e) => html`<option value="${e.id}" ${e.id === t.assigned_to_person_id ? 'selected' : ''}>${e.name}</option>`)}</select>
      <button>${t.assigned_to_person_id ? 'Reassign' : 'Assign'}</button>
    </form>`);
  if (p.role === 'engineer' && isOpen && t.status !== 'submitted' && !openVisit) actions.push(html`
    <p class="muted">On site? Scan the machine's QR code to check in (confirms the unit), or:</p>
    <form method="post" action="/tickets/${t.id}/arrive" class="inline"><button class="primary">I've arrived</button></form>`);
  if (openVisit) actions.push(html`
    <form method="post" action="/tickets/${t.id}/visits/${openVisit.id}/complete" enctype="multipart/form-data" class="stack">
      <h3>Finish visit</h3>
      ${openVisit.unit_confirmed ? html`<p class="ok">Unit ${t.unit_number} confirmed by QR scan.</p>`
        : html`<label>Unit number on the machine<input name="unit_number_seen" placeholder="${t.unit_number}" required></label>`}
      <label>Findings / work done<textarea name="findings" rows="3" required></textarea></label>
      <label>Proof of fix: photo or video<input type="file" name="media" accept="image/*,video/*" capture="environment" multiple></label>
      <label class="check"><input type="checkbox" name="fixed" value="1" checked> Machine is fixed and working</label>
      <button class="primary big">Submit</button>
    </form>`);
  if (isStaff(p) && t.status === 'fixed') actions.push(html`
    <form method="post" action="/tickets/${t.id}/close" class="inline"><button class="primary">Close ticket</button></form>`);

  res.send(layout({ theme: req.theme,
    title: `Ticket #${t.number}`, person: p,
    body: html`
      <section class="card">
        <div class="machine-head">
          ${t.picture_url ? html`<img src="${t.picture_url}" alt="">` : ''}
          <div>
            <div class="muted">${t.site_name} · ticket #${t.number}</div>
            <h1>${t.machine_name || t.type_name} <span class="muted">${t.unit_number ? `unit ${t.unit_number}` : 'unit not known yet'}</span></h1>
            <div>${statusPill(t.status)} ${t.engineer_name ? html`· engineer ${t.engineer_name}` : ''}
              ${t.sensor_id ? html`· power <strong>${t.power_state}</strong>` : ''}</div>
          </div>
        </div>
        <p><strong>Symptoms:</strong> ${t.symptoms}</p>
        ${t.notes ? html`<p><strong>Notes:</strong> ${t.notes}</p>` : ''}
        <p class="muted">Raised by ${t.raised_by_person_name || t.raised_by_name || 'unknown'}${t.raised_by_contact ? ` (${t.raised_by_contact})` : ''} via ${({ qr: 'QR code', sensor: 'power sensor', manual: 'dashboard' })[t.source]}</p>
        <div class="media">${mediaList('report')}</div>
        ${actions.length ? html`<div class="actions">${actions}</div>` : ''}
      </section>
      <div class="two">
        <section class="card">
          <h2>Timeline</h2>
          <ul class="steps">
            ${step('Fault started', t.fault_detected_at)}
            ${step('Ticket raised', t.created_at, t.fault_detected_at)}
            ${step('Approved', t.approved_at, t.created_at)}
            ${step('Engineer assigned', t.assigned_at, t.created_at)}
            ${step('Engineer on site', t.first_arrival_at, t.created_at)}
            ${step('Fixed', t.fixed_at, t.created_at)}
            ${step('Closed', t.closed_at, t.created_at)}
          </ul>
          <p class="muted small">${t.fixed_at ? 'Downtime' : 'Downtime so far'}: ${fmtDuration(((t.fixed_at ? new Date(t.fixed_at) : new Date()) - new Date(t.fault_detected_at)) / 1000)}</p>
        </section>
        <section class="card">
          <h2>Activity</h2>
          <ul class="events">${events.map((e) => html`<li><span class="muted">${fmtTime(e.at)}</span> ${e.message}${e.person_name ? html` <span class="muted">· ${e.person_name}</span>` : ''}</li>`)}</ul>
          ${approvals.length ? html`<h3>Approvals</h3><ul>${approvals.map((a) => html`<li>${a.decision} by ${a.person_name || a.approved_by_rule} · ${fmtTime(a.created_at)}</li>`)}</ul>` : ''}
          ${visits.length ? html`<h3>Visits</h3><ul>${visits.map((v) => html`
            <li>${v.engineer_name}: arrived ${fmtTime(v.arrived_at)}${v.completed_at ? `, finished ${fmtTime(v.completed_at)}` : ', in progress'}
              · unit ${v.unit_confirmed ? `confirmed (${v.unit_confirmed_by})` : 'not confirmed'}
              ${v.findings ? html`<br><em>${v.findings}</em>` : ''}</li>`)}</ul>` : ''}
          <div class="media">${mediaList('proof')}</div>
        </section>
      </div>`,
  }));
});

// Ticket actions. Each checks the ticket belongs to the signed-in person's customer.
const withTicket = (handler) => async (req, res) => {
  const t = await loadTicket(req.params.id, req.person.customer_id);
  if (!t) return res.status(404).send('Ticket not found');
  await handler(req, t);
  res.redirect(`/tickets/${t.id}`);
};

router.post('/tickets/:id/approve', requireLogin('manager', 'admin'), withTicket((req, t) => t.status === 'submitted' && tickets.approve(t.id, req.person)));
router.post('/tickets/:id/reject', requireLogin('manager', 'admin'), withTicket((req, t) => t.status === 'submitted' && tickets.reject(t.id, req.person, req.body.comment)));
router.post('/tickets/:id/assign', requireLogin('manager', 'admin'), withTicket((req, t) => tickets.assign(t.id, req.body.engineer_id, req.person)));
router.post('/tickets/:id/unit', requireLogin(), withTicket((req, t) => !t.machine_id && tickets.setUnit(t.id, req.body.machine_id, req.person)));
router.post('/tickets/:id/close', requireLogin('manager', 'admin'), withTicket((req, t) => t.status === 'fixed' && tickets.close(t.id, req.person)));
router.post('/tickets/:id/arrive', requireLogin('engineer'), withTicket(async (req, t) => {
  if (!tickets.OPEN_STATUSES.includes(t.status) || t.status === 'submitted') return;
  if (t.assigned_to_person_id !== req.person.id) await tickets.assign(t.id, req.person.id, req.person, { notify: false });
  await tickets.arrive(t.id, req.person);
}));
router.post('/tickets/:id/visits/:visitId/complete', requireLogin('engineer'),
  (req, res, next) => req.app.locals.upload.array('media', 4)(req, res, next),
  withTicket((req, t) => tickets.completeVisit(t.id, req.params.visitId, req.person, {
    unitNumberSeen: req.body.unit_number_seen, findings: req.body.findings, fixed: req.body.fixed === '1',
    media: (req.files || []).map((f) => ({ path: f.filename, mime: f.mimetype })),
  })));

// Asset register
router.get('/machines', requireLogin('manager', 'admin'), async (req, res) => {
  const p = req.person;
  const [machines, offTime, types, sites] = await Promise.all([
    machinesWithStatus(p.customer_id),
    metrics.offTimeByMachine(p.customer_id, 7),
    db.many('SELECT id, name FROM machine_type WHERE customer_id = $1 ORDER BY name', [p.customer_id]),
    db.many('SELECT id, name FROM site WHERE customer_id = $1 ORDER BY name', [p.customer_id]),
  ]);
  const counts = Object.fromEntries((await db.many(
    `SELECT machine_id, count(*)::int AS n FROM ticket WHERE customer_id = $1 GROUP BY machine_id`, [p.customer_id])).map((r) => [r.machine_id, r.n]));
  res.send(layout({ theme: req.theme,
    title: 'Machines', person: p,
    body: html`
      <h1>Asset register</h1>
      <table class="list">
        <thead><tr><th>Unit</th><th>Name</th><th>Type</th><th>Site</th><th>Sensor</th><th>Status</th><th>Off time (7d)</th><th>Tickets</th><th>QR</th></tr></thead>
        <tbody>${machines.map((m) => html`
          <tr onclick="location='/machines/${m.id}'">
            <td><a href="/machines/${m.id}">${m.unit_number}</a></td><td>${m.name}</td><td>${m.type_name}</td><td>${m.site_name}</td>
            <td>${m.sensor_id || '–'}</td><td>${machineState(m).label}</td><td>${fmtDuration(offTime[m.id] || 0)}</td>
            <td>${counts[m.id] || 0}</td><td><a href="/r/${m.qr_code}">form</a></td>
          </tr>`)}
        </tbody>
      </table>
      ${p.role === 'admin' ? html`
      <section class="card narrow">
        <h2>Add a machine</h2>
        <form method="post" action="/machines" class="stack">
          <label>Site<select name="site_id">${sites.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
          <label>Type<select name="machine_type_id">${types.map((t) => html`<option value="${t.id}">${t.name}</option>`)}</select></label>
          <label>Unit number<input name="unit_number" required></label>
          <label>Name<input name="name"></label>
          <label>Power sensor id (optional)<input name="sensor_id" placeholder="e.g. SNS-0007"></label>
          <button class="primary">Add machine</button>
        </form>
      </section>` : ''}`,
  }));
});

router.post('/machines', requireLogin('admin'), async (req, res) => {
  const p = req.person;
  const b = req.body;
  const site = await db.one('SELECT id FROM site WHERE id = $1 AND customer_id = $2', [b.site_id, p.customer_id]);
  const type = await db.one('SELECT id FROM machine_type WHERE id = $1 AND customer_id = $2', [b.machine_type_id, p.customer_id]);
  if (!site || !type || !String(b.unit_number || '').trim()) return res.status(400).send('Site, type and unit number are required');
  await db.query(
    `INSERT INTO machine(customer_id, site_id, machine_type_id, unit_number, name, sensor_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [p.customer_id, site.id, type.id, b.unit_number.trim(), (b.name || '').trim() || null, (b.sensor_id || '').trim() || null]);
  res.redirect('/machines');
});

router.get('/machines/:id', requireLogin('manager', 'admin'), async (req, res) => {
  const p = req.person;
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).send('Not found');
  const m = (await machinesWithStatus(p.customer_id)).find((x) => x.id === req.params.id);
  if (!m) return res.status(404).send('Not found');
  const [readings, history] = await Promise.all([
    db.many('SELECT * FROM sensor_reading WHERE machine_id = $1 ORDER BY reading_at DESC LIMIT 30', [m.id]),
    db.many(`SELECT t.*, e.name AS engineer_name, $2::text AS unit_number, $3::text AS machine_name FROM ticket t
             LEFT JOIN person e ON e.id = t.assigned_to_person_id WHERE machine_id = $1 ORDER BY created_at DESC`, [m.id, m.unit_number, m.name]),
  ]);
  res.send(layout({ theme: req.theme,
    title: m.name || m.unit_number, person: p,
    body: html`
      <section class="card">
        <div class="machine-head">
          ${m.picture_url ? html`<img src="${m.picture_url}" alt="">` : ''}
          <div><div class="muted">${m.site_name}</div><h1>${m.name || m.type_name} <span class="muted">unit ${m.unit_number}</span></h1>
          <div>${m.type_name} · sensor ${m.sensor_id || 'none'} · ${machineState(m).label}</div>
          <div class="muted small">Sensor last heard ${m.sensor_last_seen ? `${since(m.sensor_last_seen)} ago` : 'never'} · QR <a href="/r/${m.qr_code}">/r/${m.qr_code}</a></div></div>
        </div>
      </section>
      <section><h2>Tickets</h2>${ticketTable(history, 'No tickets for this machine.')}</section>
      <section><h2>Recent sensor readings</h2>
        ${readings.length ? html`<table class="list"><thead><tr><th>Time</th><th>State</th></tr></thead><tbody>
          ${readings.map((r) => html`<tr><td>${fmtTime(r.reading_at)}</td><td>${r.state}</td></tr>`)}</tbody></table>` : html`<p class="muted">No readings.</p>`}
      </section>`,
  }));
});

router.post('/machines/:id/simulate', requireLogin('manager', 'admin'), async (req, res) => {
  if (!config.simulatorControls) return res.status(403).send('Simulator controls are off');
  const m = await db.one('SELECT sensor_id FROM machine WHERE id = $1 AND customer_id = $2', [req.params.id, req.person.customer_id]);
  const state = req.body.state === 'on' ? 'on' : 'off';
  if (m && m.sensor_id) sensors.simulate(m.sensor_id, state);
  setTimeout(() => res.redirect('/dashboard'), 700); // give the reading a moment to arrive
});

// Printable QR stickers
router.get('/qr', requireLogin('admin', 'manager'), async (req, res) => {
  const machines = await machinesWithStatus(req.person.customer_id);
  // ?base=http://192.168.x.x lets you print codes for another address without changing .env.
  const override = String(req.query.base || '').trim().replace(/\/$/, '');
  const base = /^https?:\/\/[\w.-]+(:\d+)?$/.test(override) ? override : baseUrl(req);
  const isLocal = /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(base);
  const sites = await db.many('SELECT * FROM site WHERE customer_id = $1 ORDER BY name', [req.person.customer_id]);
  const siteCards = await Promise.all(sites.map(async (s) => {
    const url = `${base}/s/${s.qr_code}`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return html`<div class="qr site"><div class="code">${raw(svg)}</div>
      <div class="name">Report a machine fault</div><div><strong>${s.name}</strong></div>
      <div class="small">Scan, pick the machine from the pictures, tell us what's wrong.</div><div class="tiny"><a href="${url}" target="_blank" rel="noopener">${url}</a></div></div>`;
  }));
  const cards = await Promise.all(machines.map(async (m) => {
    const url = `${base}/r/${m.qr_code}`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return html`<div class="qr"><div class="code">${raw(svg)}</div>
      <div class="name">${m.name || m.type_name}</div><div>Unit <strong>${m.unit_number}</strong></div>
      <div class="small">Machine not working? Scan to report it.</div><div class="tiny"><a href="${url}" target="_blank" rel="noopener">${url}</a></div></div>`;
  }));
  res.send(layout({ theme: req.theme,
    title: 'QR codes', person: req.person,
    body: html`
      <h1 class="noprint">QR stickers</h1>
      ${isLocal ? html`<div class="notice noprint"><strong>These codes point at ${base}, which a phone cannot reach.</strong>
        On the Mac run <code>./scripts/use-lan-ip.sh</code> (sets PUBLIC_BASE_URL to the Mac's wifi address), or type the address here:
        <form method="get" action="/qr" class="inline"><input name="base" placeholder="http://192.168.1.20" required><button>Use this address</button></form></div>`
        : html`<p class="noprint muted">Codes point at <strong>${base}</strong>. Use your browser's Print.</p>`}
      <h2 class="noprint">Site codes (reception, staff room)</h2>
      <div class="qrs">${siteCards}</div>
      <h2 class="noprint">Machine codes (one sticker per machine)</h2>
      <div class="qrs">${cards}</div>`,
  }));
});

module.exports = router;
