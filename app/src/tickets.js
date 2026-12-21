// Ticket lifecycle: submitted -> approved -> assigned -> fixed -> closed (or rejected).
// Every step stamps a timestamp on the ticket and writes a ticket_event.
const config = require('./config');
const { one, many, tx } = require('./db');
const { notifyLater } = require('./notify');

const OPEN_STATUSES = ['submitted', 'approved', 'assigned'];

async function addEvent(c, ticketId, type, message, personId = null) {
  await c.query('INSERT INTO ticket_event(ticket_id, type, message, person_id) VALUES ($1,$2,$3,$4)', [ticketId, type, message, personId]);
}

async function openTicketFor(machineId) {
  return one(`SELECT * FROM ticket WHERE machine_id = $1 AND status = ANY($2) ORDER BY created_at DESC LIMIT 1`, [machineId, OPEN_STATUSES]);
}

async function pickEngineer(c, customerId) {
  const r = await c.query(
    `SELECT id, name FROM person WHERE customer_id = $1 AND role = 'engineer' AND active ORDER BY created_at LIMIT 1`,
    [customerId]
  );
  return r.rows[0] || null;
}

async function approveIn(c, ticketId, { personId = null, rule = null, comment = null } = {}) {
  await c.query(
    `INSERT INTO approval(ticket_id, decision, approved_by_person_id, approved_by_rule, comment) VALUES ($1,'approved',$2,$3,$4)`,
    [ticketId, personId, rule, comment]
  );
  await c.query(`UPDATE ticket SET status = 'approved', approved_at = now(), updated_at = now() WHERE id = $1`, [ticketId]);
  await addEvent(c, ticketId, 'approved', rule ? `Approved automatically (${rule})` : 'Approved', personId);
}

async function assignIn(c, ticketId, engineer, byPersonId = null) {
  await c.query(
    `UPDATE ticket SET status = 'assigned', assigned_to_person_id = $2, assigned_at = COALESCE(assigned_at, now()), updated_at = now() WHERE id = $1`,
    [ticketId, engineer.id]
  );
  await addEvent(c, ticketId, 'assigned', `Assigned to ${engineer.name}${byPersonId ? '' : ' (auto)'}`, byPersonId);
}

// Creates a ticket and runs the auto-approve / auto-assign rules, then notifies.
async function createTicket(t) {
  const ticket = await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO ticket(customer_id, site_id, machine_id, machine_type_id, source, symptoms, notes, raised_by_person_id, raised_by_name,
                          raised_by_contact, fault_detected_at)
       VALUES ($1,$2,$3::uuid, COALESCE($11::uuid, (SELECT machine_type_id FROM machine WHERE id = $3::uuid)),
               $4,$5,$6,$7,$8,$9, COALESCE($10, now())) RETURNING *`,
      [t.customerId, t.siteId, t.machineId || null, t.source, t.symptoms, t.notes || null, t.personId || null,
        t.raisedByName || null, t.raisedByContact || null, t.faultDetectedAt || null, t.machineTypeId || null]
    );
    const row = r.rows[0];
    await addEvent(c, row.id, 'created',
      t.source === 'sensor' ? 'Raised automatically by power sensor'
        : `Reported${t.raisedByName ? ` by ${t.raisedByName}` : ''} via ${t.source === 'qr' ? 'QR code' : 'dashboard'}${t.machineId ? '' : ' (unit not known yet; engineer to confirm)'}`,
      t.personId || null);
    for (const f of t.media || []) {
      await c.query(`INSERT INTO ticket_media(ticket_id, kind, path, mime) VALUES ($1,'report',$2,$3)`, [row.id, f.path, f.mime]);
    }
    if (config.autoApprove) {
      await approveIn(c, row.id, { rule: 'auto-approve' });
      if (config.autoAssign) {
        const eng = await pickEngineer(c, t.customerId);
        if (eng) await assignIn(c, row.id, eng);
      }
    }
    return row;
  });
  notifyLater(config.autoApprove ? 'ticket.raised' : 'ticket.needs_approval', ticket.id);
  return ticket;
}

// Extra report on a machine that already has an open ticket: attach to it instead of duplicating.
async function addReport(ticketId, { symptoms, notes, raisedByName, personId, media }) {
  await tx(async (c) => {
    await addEvent(c, ticketId, 'report', `Further report${raisedByName ? ` from ${raisedByName}` : ''}: ${symptoms}${notes ? ` (${notes})` : ''}`, personId || null);
    for (const f of media || []) {
      await c.query(`INSERT INTO ticket_media(ticket_id, kind, path, mime) VALUES ($1,'report',$2,$3)`, [ticketId, f.path, f.mime]);
    }
    await c.query('UPDATE ticket SET updated_at = now() WHERE id = $1', [ticketId]);
  });
}

async function approve(ticketId, person) {
  await tx(async (c) => {
    await approveIn(c, ticketId, { personId: person.id });
    if (config.autoAssign) {
      const eng = await pickEngineer(c, person.customer_id);
      if (eng) await assignIn(c, ticketId, eng);
    }
  });
  notifyLater('ticket.approved', ticketId);
}

async function reject(ticketId, person, comment) {
  await tx(async (c) => {
    await c.query(
      `INSERT INTO approval(ticket_id, decision, approved_by_person_id, comment) VALUES ($1,'rejected',$2,$3)`,
      [ticketId, person.id, comment || null]
    );
    await c.query(`UPDATE ticket SET status = 'rejected', closed_at = now(), updated_at = now() WHERE id = $1`, [ticketId]);
    await addEvent(c, ticketId, 'rejected', comment ? `Rejected: ${comment}` : 'Rejected', person.id);
  });
}

async function assign(ticketId, engineerId, person, { notify = true } = {}) {
  const eng = await one(`SELECT id, name FROM person WHERE id = $1 AND customer_id = $2 AND role = 'engineer'`, [engineerId, person.customer_id]);
  if (!eng) throw new Error('Engineer not found');
  await tx((c) => assignIn(c, ticketId, eng, person.id));
  if (notify) notifyLater('ticket.assigned', ticketId);
}

// Engineer arrives. confirmedBy = 'qr' when they scanned the machine's QR code.
async function arrive(ticketId, engineer, { confirmedBy = null } = {}) {
  return tx(async (c) => {
    const v = (await c.query(
      `INSERT INTO visit(ticket_id, engineer_person_id, unit_confirmed, unit_confirmed_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [ticketId, engineer.id, confirmedBy === 'qr', confirmedBy]
    )).rows[0];
    await c.query(`UPDATE ticket SET first_arrival_at = COALESCE(first_arrival_at, now()), updated_at = now() WHERE id = $1`, [ticketId]);
    await addEvent(c, ticketId, 'arrived', `${engineer.name} arrived on site${confirmedBy === 'qr' ? ' (unit confirmed by QR scan)' : ''}`, engineer.id);
    return v;
  });
}

async function completeVisit(ticketId, visitId, engineer, { unitNumberSeen, findings, fixed, media }) {
  let ticket = await one(
    'SELECT t.*, m.unit_number FROM ticket t LEFT JOIN machine m ON m.id = t.machine_id WHERE t.id = $1', [ticketId]);
  const visit = await one('SELECT * FROM visit WHERE id = $1 AND ticket_id = $2', [visitId, ticketId]);
  if (!ticket || !visit) throw new Error('Visit not found');
  const norm = (s) => String(s || '').trim().toUpperCase();
  // Unit was unknown: the number the engineer types identifies it.
  if (!ticket.machine_id && unitNumberSeen) {
    const m = await one(
      `SELECT id FROM machine WHERE site_id = $1 AND machine_type_id = $2 AND upper(unit_number) = $3`,
      [ticket.site_id, ticket.machine_type_id, norm(unitNumberSeen)]);
    if (m) { await setUnit(ticketId, m.id, engineer); ticket = { ...ticket, machine_id: m.id, unit_number: unitNumberSeen }; }
  }
  const typedMatch = unitNumberSeen && ticket.unit_number && norm(unitNumberSeen) === norm(ticket.unit_number);
  await tx(async (c) => {
    await c.query(
      `UPDATE visit SET unit_number_seen = $2, findings = $3, fixed = $4, completed_at = now(),
              unit_confirmed = unit_confirmed OR $5, unit_confirmed_by = COALESCE(unit_confirmed_by, CASE WHEN $5 THEN 'typed' END)
        WHERE id = $1`,
      [visitId, unitNumberSeen || null, findings || null, !!fixed, !!typedMatch]
    );
    for (const f of media || []) {
      await c.query(`INSERT INTO ticket_media(ticket_id, visit_id, kind, path, mime) VALUES ($1,$2,'proof',$3,$4)`, [ticketId, visitId, f.path, f.mime]);
    }
    if (unitNumberSeen && !typedMatch) {
      await addEvent(c, ticketId, 'warning', ticket.unit_number
        ? `Unit number entered (${unitNumberSeen}) does not match ${ticket.unit_number}`
        : `Unit number entered (${unitNumberSeen}) is not a known unit of this type`, engineer.id);
    }
    if (fixed) {
      await c.query(`UPDATE ticket SET status = 'fixed', fixed_at = now(), updated_at = now() WHERE id = $1`, [ticketId]);
      await addEvent(c, ticketId, 'fixed', `Fixed: ${findings || 'no notes'}`, engineer.id);
    } else {
      await addEvent(c, ticketId, 'visit', `Visit ended, not fixed yet: ${findings || 'no notes'}`, engineer.id);
    }
  });
  if (fixed) notifyLater('ticket.fixed', ticketId);
}

// Sets the unit on a ticket raised as "not sure which one".
async function setUnit(ticketId, machineId, person) {
  await tx(async (c) => {
    const m = (await c.query(
      `SELECT m.id, m.unit_number FROM machine m JOIN ticket t ON t.site_id = m.site_id AND t.machine_type_id = m.machine_type_id
        WHERE t.id = $1 AND m.id = $2`, [ticketId, machineId])).rows[0];
    if (!m) throw new Error('That unit is not a machine of this type at this site');
    await c.query('UPDATE ticket SET machine_id = $2, updated_at = now() WHERE id = $1', [ticketId, m.id]);
    await addEvent(c, ticketId, 'unit', `Unit confirmed as ${m.unit_number}`, person ? person.id : null);
  });
}

// Open tickets at a site for a machine type whose unit is not known yet.
async function unknownUnitTickets(siteId, machineTypeId) {
  return many(`SELECT * FROM ticket WHERE site_id = $1 AND machine_type_id = $2 AND machine_id IS NULL AND status = ANY($3) ORDER BY created_at`,
    [siteId, machineTypeId, OPEN_STATUSES]);
}

async function close(ticketId, person) {
  await tx(async (c) => {
    await c.query(`UPDATE ticket SET status = 'closed', closed_at = now(), updated_at = now() WHERE id = $1`, [ticketId]);
    await addEvent(c, ticketId, 'closed', 'Closed', person.id);
  });
}

module.exports = { OPEN_STATUSES, openTicketFor, createTicket, addReport, approve, reject, assign, arrive, completeVisit, close, addEvent, setUnit, unknownUnitTickets };
