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

// QR code landing page: the fault form (or check-in for the assigned engineer).
router.get('/r/:code', async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  if (m) req.theme = await theme.forCustomer(m.customer_id);
  if (!m) return res.status(404).send(layout({ theme: req.theme, title: 'Unknown machine', body: html`<section class="card narrow"><h1>Machine not found</h1><p>This QR code is not registered.</p></section>` }));
  const open = await tickets.openTicketFor(m.id);
  const p = req.person && req.person.customer_id === m.customer_id ? req.person : null;

  const engineerCheckin = p && p.role === 'engineer' && open ? html`
    <section class="card highlight">
      <h2>Ticket #${open.number} is open on this unit</h2>
      <p>${open.symptoms}</p>
      <form method="post" action="/r/${m.qr_code}/checkin"><button class="primary big">I'm here: check in at unit ${m.unit_number}</button></form>
      <p class="muted">Scanning this code confirms you are at the right machine.</p>
    </section>` : '';

  const symptoms = [...SYMPTOMS.common, ...(SYMPTOMS[m.category] || [])];
  res.send(layout({ theme: req.theme,
    title: `Report a fault: ${m.unit_number}`,
    person: p,
    body: html`
      <section class="card narrow">
        ${machineHeader(m)}
        ${engineerCheckin}
        ${open && !engineerCheckin ? html`<p class="notice">This machine already has an open fault (ticket #${open.number}, ${statusPill(open.status)}). Anything you add below is attached to it.</p>` : ''}
        <form method="post" action="/r/${m.qr_code}" enctype="multipart/form-data" class="stack">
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
        </form>
      </section>`,
  }));
});

router.post('/r/:code', (req, res, next) => req.app.locals.upload.array('media', 4)(req, res, next), async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  if (!m) return res.status(404).send('Unknown machine');
  req.theme = await theme.forCustomer(m.customer_id);
  const p = req.person && req.person.customer_id === m.customer_id ? req.person : null;
  const picked = [].concat(req.body.symptom || []).filter(Boolean);
  const notes = (req.body.notes || '').trim();
  const symptoms = picked.length ? picked.join('; ') : (notes ? 'See notes' : 'Fault reported (no details given)');
  const media = (req.files || []).map((f) => ({ path: f.filename, mime: f.mimetype }));
  const raisedByName = p ? p.name : (req.body.name || '').trim().slice(0, 80) || 'Anonymous';

  const open = await tickets.openTicketFor(m.id);
  let number, ticketId;
  if (open) {
    await tickets.addReport(open.id, { symptoms, notes, raisedByName, personId: p && p.id, media });
    number = open.number; ticketId = open.id;
  } else {
    const t = await tickets.createTicket({
      customerId: m.customer_id, siteId: m.site_id, machineId: m.id, source: 'qr', symptoms, notes,
      personId: p && p.id, raisedByName, raisedByContact: (req.body.contact || '').trim().slice(0, 120), media,
    });
    number = t.number; ticketId = t.id;
  }
  res.send(layout({ theme: req.theme,
    title: 'Thanks', person: p,
    body: html`
      <section class="card narrow">
        <h1>Thanks, we're on it</h1>
        <p>Your report for <strong>${m.name || m.type_name}</strong> (unit ${m.unit_number}) is ticket <strong>#${number}</strong>.</p>
        ${p ? html`<p><a class="button" href="/tickets/${ticketId}">View ticket</a> <a class="button" href="/dashboard">Dashboard</a></p>` : ''}
      </section>`,
  }));
});

// Engineer check-in by scanning the machine's QR code (proves they are at the right unit).
router.post('/r/:code/checkin', async (req, res) => {
  const m = await loadMachineByQr(req.params.code);
  const p = req.person;
  if (!m || !p || p.role !== 'engineer' || p.customer_id !== m.customer_id) return res.status(403).send('Sign in as an engineer first');
  const open = await tickets.openTicketFor(m.id);
  if (!open) return res.redirect(`/r/${m.qr_code}`);
  // Whoever turns up takes the job (unless it is still awaiting approval).
  if (open.status !== 'submitted' && open.assigned_to_person_id !== p.id) await tickets.assign(open.id, p.id, p, { notify: false });
  await tickets.arrive(open.id, p, { confirmedBy: 'qr' });
  res.redirect(`/tickets/${open.id}`);
});

module.exports = router;
