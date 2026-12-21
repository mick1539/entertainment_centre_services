// Pages that work without signing in: landing, personal-link login, QR fault report.
const express = require('express');
const db = require('../db');
const tickets = require('../tickets');
const { html, layout, statusPill } = require('../views');
const theme = require('../theme');

const router = express.Router();

const SYMPTOMS = {
  common: ["Won't power on", 'Screen / display fault', 'Not taking coins or cards', 'Controls not responding', 'Unusual noise or smell', 'Physical damage'],
  arcade: ['Not paying out tickets / prizes'],
  bowling: ['Pins not resetting', 'Ball not returning', 'Scoring display wrong'],
  pool: ['Balls not releasing', 'Cloth or cushion damaged'],
};

router.get('/', (req, res) => {
  if (req.person) return res.redirect('/dashboard');
  res.send(layout({ theme: req.theme,
    title: 'Welcome',
    body: html`
      <section class="card narrow">
        <h1>${req.theme.brand_name}${req.theme.product_name ? ` ${req.theme.product_name}` : ''}</h1>
        <p><strong>Reporting a fault?</strong> Scan the QR code on the machine.</p>
        <p><strong>Staff and engineers:</strong> open your personal sign-in link (it was emailed to you, or ask your admin).</p>
      </section>`,
  }));
});

router.get('/login/:token', async (req, res) => {
  const person = await db.one('SELECT * FROM person WHERE link_token = $1 AND active', [req.params.token]);
  if (!person) return res.status(404).send(layout({ theme: req.theme, title: 'Link not valid', body: html`<section class="card narrow"><h1>That link is not valid</h1><p>Ask your admin for a new one.</p></section>` }));
  res.cookie('ecs_session', person.link_token, { signed: true, httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 3600 * 1000 });
  const next = String(req.query.next || '');
  res.redirect(next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
});

router.get('/logout', (req, res) => {
  res.clearCookie('ecs_session');
  res.redirect('/');
});

async function loadMachineByQr(code) {
  return db.one(
    `SELECT m.*, mt.name AS type_name, mt.category, mt.picture_url, s.name AS site_name
       FROM machine m JOIN machine_type mt ON mt.id = m.machine_type_id JOIN site s ON s.id = m.site_id
      WHERE m.qr_code = $1 AND m.active`,
    [code]
  );
}

function machineHeader(m) {
  return html`
    <div class="machine-head">
      ${m.picture_url ? html`<img src="${m.picture_url}" alt="">` : ''}
      <div>
        <div class="muted">${m.site_name}</div>
        <h1>${m.name || m.type_name}</h1>
        <div>Unit <strong>${m.unit_number}</strong> · ${m.type_name}</div>
      </div>
    </div>`;
}

// The fault form, shared by the machine QR and the site QR ("not sure which one").
function reportForm({ action, p, category, extra = '' }) {
  const symptoms = [...SYMPTOMS.common, ...(SYMPTOMS[category] || [])];
  return html`
    <form method="post" action="${action}" enctype="multipart/form-data" class="stack">
      ${extra}
      <fieldset>
        <legend>What's wrong?</legend>
        ${symptoms.map((s) => html`<label class="check"><input type="checkbox" name="symptom" value="${s}"> ${s}</label>`)}
      </fieldset>
      <label>Anything else?<textarea name="notes" rows="3" placeholder="e.g. stopped mid-game, error code E12"></textarea></label>
      <label>Photo or video (optional)<input type="file" name="media" accept="image/*,video/*" capture="environment" multiple></label>
      ${p ? html`<p class="muted">Reporting as ${p.name}</p>` : html`
        <label>Your name<input name="name" autocomplete="name" required></label>
        <label>Phone or email (optional)<input name="contact" autocomplete="tel"></label>`}
      <button class="primary big">Send report</button>
    </form>`;
}

function readReport(req, p) {
  const picked = [].concat(req.body.symptom || []).filter(Boolean);
  const notes = (req.body.notes || '').trim();
  return {
    symptoms: picked.length ? picked.join('; ') : (notes ? 'See notes' : 'Fault reported (no details given)'),
    notes,
    media: (req.files || []).map((f) => ({ path: f.filename, mime: f.mimetype })),
    raisedByName: p ? p.name : (req.body.name || '').trim().slice(0, 80) || 'Anonymous',
    raisedByContact: (req.body.contact || '').trim().slice(0, 120),
  };
}

const thanks = (req, p, what, number, ticketId) => layout({ theme: req.theme,
  title: 'Thanks', person: p,
  body: html`
    <section class="card narrow">
      <h1>Thanks, we're on it</h1>
      <p>Your report for <strong>${what}</strong> is ticket <strong>#${number}</strong>.</p>
      ${p ? html`<p><a class="button" href="/tickets/${ticketId}">View ticket</a> <a class="button" href="/dashboard">Dashboard</a></p>` : ''}
    </section>`,
});

const notFound = (req, res, what) => res.status(404).send(layout({ theme: req.theme, title: `Unknown ${what}`,
  body: html`<section class="card narrow"><h1>${what[0].toUpperCase() + what.slice(1)} not found</h1><p>This QR code is not registered.</p></section>` }));

// QR code landing page: the fault form (or check-in for the engineer).
router.get('/r/:code', async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  if (!m) return notFound(req, res, 'machine');
  req.theme = await theme.forCustomer(m.customer_id);
  const open = await tickets.openTicketFor(m.id);
  const p = req.person && req.person.customer_id === m.customer_id ? req.person : null;
  const isEngineer = p && p.role === 'engineer';
  // Tickets raised from the site QR as "not sure which one" for this type: the engineer can claim them here.
  const unknown = isEngineer && !open ? await tickets.unknownUnitTickets(m.site_id, m.machine_type_id) : [];

  const engineerCheckin = isEngineer && open ? html`
    <section class="card highlight">
      <h2>Ticket #${open.number} is open on this unit</h2>
      <p>${open.symptoms}</p>
      <form method="post" action="/r/${m.qr_code}/checkin"><button class="primary big">I'm here: check in at unit ${m.unit_number}</button></form>
      <p class="muted">Scanning this code confirms you are at the right machine.</p>
    </section>` : unknown.length ? html`
    <section class="card highlight">
      <h2>Is this the faulty ${m.type_name.toLowerCase()}?</h2>
      ${unknown.map((t) => html`
        <p><strong>Ticket #${t.number}</strong> was reported without a unit number: ${t.symptoms}${t.notes ? ` (${t.notes})` : ''}</p>
        <form method="post" action="/r/${m.qr_code}/checkin"><input type="hidden" name="ticket_id" value="${t.id}">
          <button class="primary big">Yes: this is unit ${m.unit_number}, check in</button></form>`)}
    </section>` : '';

  res.send(layout({ theme: req.theme,
    title: `Report a fault: ${m.unit_number}`,
    person: p,
    body: html`
      <section class="card narrow">
        ${machineHeader(m)}
        ${engineerCheckin}
        ${open && !engineerCheckin ? html`<p class="notice">This machine already has an open fault (ticket #${open.number}, ${statusPill(open.status)}). Anything you add below is attached to it.</p>` : ''}
        ${reportForm({ action: `/r/${m.qr_code}`, p, category: m.category })}
      </section>`,
  }));
});

router.post('/r/:code', (req, res, next) => req.app.locals.upload.array('media', 4)(req, res, next), async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  if (!m) return res.status(404).send('Unknown machine');
  req.theme = await theme.forCustomer(m.customer_id);
  const p = req.person && req.person.customer_id === m.customer_id ? req.person : null;
  const r = readReport(req, p);

  const open = await tickets.openTicketFor(m.id);
  let number, ticketId;
  if (open) {
    await tickets.addReport(open.id, { ...r, personId: p && p.id });
    number = open.number; ticketId = open.id;
  } else {
    const t = await tickets.createTicket({
      customerId: m.customer_id, siteId: m.site_id, machineId: m.id, source: 'qr', ...r, personId: p && p.id,
    });
    number = t.number; ticketId = t.id;
  }
  res.send(thanks(req, p, `${m.name || m.type_name} (unit ${m.unit_number})`, number, ticketId));
});

// Engineer check-in by scanning the machine's QR code (proves they are at the right unit).
router.post('/r/:code/checkin', async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  const p = req.person;
  if (!m || !p || p.role !== 'engineer' || p.customer_id !== m.customer_id) return res.status(403).send('Sign in as an engineer first');
  let open = await tickets.openTicketFor(m.id);
  if (!open && req.body.ticket_id) {
    // Claiming a "not sure which one" ticket for this unit.
    const claim = (await tickets.unknownUnitTickets(m.site_id, m.machine_type_id)).find((t) => t.id === req.body.ticket_id);
    if (claim) { await tickets.setUnit(claim.id, m.id, p); open = claim; }
  }
  if (!open) return res.redirect(`/r/${m.qr_code}`);
  // Whoever turns up takes the job (unless it is still awaiting approval).
  if (open.status !== 'submitted' && open.assigned_to_person_id !== p.id) await tickets.assign(open.id, p.id, p, { notify: false });
  await tickets.arrive(open.id, p, { confirmedBy: 'qr' });
  res.redirect(`/tickets/${open.id}`);
});

// ---- Site QR (e.g. at reception): choose the machine from pictures ----

async function loadSiteByQr(code) {
  return db.one('SELECT * FROM site WHERE qr_code = $1', [code]);
}

router.get('/s/:code', async (req, res) => {
  const site = await loadSiteByQr(req.params.code);
  if (!site) return notFound(req, res, 'site');
  req.theme = await theme.forCustomer(site.customer_id);
  const p = req.person && req.person.customer_id === site.customer_id ? req.person : null;
  const types = await db.many(
    `SELECT mt.id, mt.name, mt.picture_url, count(m.id)::int AS units
       FROM machine m JOIN machine_type mt ON mt.id = m.machine_type_id
      WHERE m.site_id = $1 AND m.active GROUP BY mt.id ORDER BY mt.name`, [site.id]);
  res.send(layout({ theme: req.theme, title: `Report a fault: ${site.name}`, person: p,
    body: html`
      <section class="card narrow">
        <div class="muted">${site.name}</div>
        <h1>Which machine has a problem?</h1>
        <p class="muted">Tap the type of machine.</p>
        <div class="picker">${types.map((t) => html`
          <a class="pick" href="/s/${site.qr_code}/t/${t.id}">
            ${t.picture_url ? html`<img src="${t.picture_url}" alt="">` : ''}
            <span class="label">${t.name}</span>
            <span class="muted small">${t.units} ${t.units === 1 ? 'unit' : 'units'}</span>
          </a>`)}
        </div>
      </section>`,
  }));
});

async function siteAndType(req) {
  const site = await loadSiteByQr(req.params.code);
  if (!site || !/^[0-9a-f-]{36}$/i.test(req.params.typeId)) return {};
  const type = await db.one('SELECT * FROM machine_type WHERE id = $1 AND customer_id = $2', [req.params.typeId, site.customer_id]);
  return { site, type };
}

router.get('/s/:code/t/:typeId', async (req, res) => {
  const { site, type } = await siteAndType(req);
  if (!site || !type) return notFound(req, res, 'machine type');
  req.theme = await theme.forCustomer(site.customer_id);
  const p = req.person && req.person.customer_id === site.customer_id ? req.person : null;
  const units = await db.many(
    `SELECT m.*, (SELECT number FROM ticket t WHERE t.machine_id = m.id AND t.status = ANY($3) LIMIT 1) AS open_number
       FROM machine m WHERE m.site_id = $1 AND m.machine_type_id = $2 AND m.active ORDER BY m.unit_number`,
    [site.id, type.id, tickets.OPEN_STATUSES]);
  res.send(layout({ theme: req.theme, title: type.name, person: p,
    body: html`
      <section class="card narrow">
        <p><a href="/s/${site.qr_code}">← All machines</a></p>
        <div class="machine-head">${type.picture_url ? html`<img src="${type.picture_url}" alt="">` : ''}
          <div><div class="muted">${site.name}</div><h1>${type.name}</h1><div>Which one? The unit number is on the label.</div></div></div>
        <div class="units">${units.map((u) => html`
          <a class="unit" href="/r/${u.qr_code}">
            <strong>${u.unit_number}</strong> <span>${u.name || ''}</span>
            ${u.open_number ? html`<span class="tag">already reported #${u.open_number}</span>` : ''}
          </a>`)}
          <a class="unit unsure" href="/s/${site.qr_code}/t/${type.id}/report">Not sure which one</a>
        </div>
      </section>`,
  }));
});

router.get('/s/:code/t/:typeId/report', async (req, res) => {
  const { site, type } = await siteAndType(req);
  if (!site || !type) return notFound(req, res, 'machine type');
  req.theme = await theme.forCustomer(site.customer_id);
  const p = req.person && req.person.customer_id === site.customer_id ? req.person : null;
  res.send(layout({ theme: req.theme, title: `Report a fault: ${type.name}`, person: p,
    body: html`
      <section class="card narrow">
        <div class="machine-head">${type.picture_url ? html`<img src="${type.picture_url}" alt="">` : ''}
          <div><div class="muted">${site.name}</div><h1>${type.name}</h1><div>Unit not known: the engineer will confirm it on site.</div></div></div>
        ${reportForm({ action: `/s/${site.qr_code}/t/${type.id}/report`, p, category: type.category,
          extra: html`<label>Where is it?<input name="location" placeholder="e.g. by the bar, second from the left"></label>` })}
      </section>`,
  }));
});

router.post('/s/:code/t/:typeId/report', (req, res, next) => req.app.locals.upload.array('media', 4)(req, res, next), async (req, res) => {
  const { site, type } = await siteAndType(req);
  if (!site || !type) return res.status(404).send('Unknown machine type');
  req.theme = await theme.forCustomer(site.customer_id);
  const p = req.person && req.person.customer_id === site.customer_id ? req.person : null;
  const r = readReport(req, p);
  const location = (req.body.location || '').trim().slice(0, 200);
  if (location) r.notes = `Location: ${location}${r.notes ? `. ${r.notes}` : ''}`;
  const t = await tickets.createTicket({
    customerId: site.customer_id, siteId: site.id, machineId: null, machineTypeId: type.id, source: 'qr', ...r, personId: p && p.id,
  });
  res.send(thanks(req, p, `${type.name} (unit to be confirmed)`, t.number, t.id));
});

module.exports = router;
