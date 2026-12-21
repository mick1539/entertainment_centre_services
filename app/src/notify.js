// Notifications. The app decides WHO to tell and WHAT to say; n8n decides HOW
// (email today via Mailpit, WhatsApp later) so channels can change without code.
// If n8n cannot be reached, the app sends the email itself (same SMTP settings).
const nodemailer = require('nodemailer');
const config = require('./config');
const { one, many } = require('./db');
const theme = require('./theme');
const { esc } = require('./views');

const mailer = nodemailer.createTransport({
  host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure, ignoreTLS: config.smtpDisableStartTls,
  auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined,
});

function baseUrl() {
  return config.publicBaseUrl || 'http://localhost';
}
const loginLink = (person, next) => `${baseUrl()}/login/${person.link_token}?next=${encodeURIComponent(next)}`;

async function loadTicket(ticketId) {
  return one(
    `SELECT t.*, m.unit_number, m.name AS machine_name, mt.name AS type_name, s.name AS site_name,
            e.name AS engineer_name
       FROM ticket t
       LEFT JOIN machine m ON m.id = t.machine_id
       JOIN machine_type mt ON mt.id = t.machine_type_id
       JOIN site s ON s.id = t.site_id
       LEFT JOIN person e ON e.id = t.assigned_to_person_id
      WHERE t.id = $1`,
    [ticketId]
  );
}

// event: 'ticket.raised' | 'ticket.approved' | 'ticket.assigned' | 'ticket.fixed' | 'ticket.needs_approval'
async function notifyTicket(event, ticketId) {
  const t = await loadTicket(ticketId);
  if (!t) return;
  const th = await theme.forCustomer(t.customer_id);
  const brand = [th.brand_name, th.product_name].filter(Boolean).join(' ');
  const machine = t.machine_id ? `${t.machine_name || t.type_name} (unit ${t.unit_number})` : `${t.type_name} (unit not known yet)`;
  const path = `/tickets/${t.id}`;
  const recipients = [];
  const managers = await many(
    `SELECT * FROM person WHERE customer_id = $1 AND active AND role IN ('manager','admin') AND email IS NOT NULL`,
    [t.customer_id]
  );
  const engineer = t.assigned_to_person_id ? await one('SELECT * FROM person WHERE id = $1', [t.assigned_to_person_id]) : null;

  let subject;
  const summary = [
    `Ticket #${t.number} at ${t.site_name}`,
    `Machine: ${machine}`,
    `Reported via: ${t.source === 'sensor' ? 'power sensor' : t.source === 'qr' ? 'QR code' : 'manual entry'}`,
    `Symptoms: ${t.symptoms}`,
    t.notes ? `Notes: ${t.notes}` : null,
    `Status: ${t.status}${t.engineer_name ? ` (engineer: ${t.engineer_name})` : ''}`,
  ].filter(Boolean).join('\n');

  const message = (p, lead, linkLabel, extra = '') => {
    const link = loginLink(p, path);
    return {
      name: p.name, email: p.email, role: p.role,
      text: `${lead}\n\n${summary}\n\n${linkLabel}: ${link}\n${extra ? `${extra}\n` : ''}\n${brand}${th.tagline ? ` · ${th.tagline}` : ''}\n`,
      html: emailHtml(th, brand, lead, summary, linkLabel, link, extra),
    };
  };
  const toManagers = (lead) => managers.forEach((p) => recipients.push(message(p, lead, 'Open ticket')));
  const toEngineer = (lead) => engineer && engineer.email &&
    recipients.push(message({ ...engineer, role: 'engineer' }, lead, 'Open the job', "When on site, scan the machine's QR code to check in."));

  switch (event) {
    case 'ticket.needs_approval':
      subject = `[#${t.number}] Fault needs approval: ${machine}`;
      toManagers('A new fault has been reported and needs approval.');
      break;
    case 'ticket.raised':
    case 'ticket.approved':
      subject = `[#${t.number}] Fault ${t.source === 'sensor' ? 'auto-raised' : 'reported'}: ${machine}`;
      toManagers(t.source === 'sensor' ? 'A machine has been powered off too long and a ticket was raised automatically.' : 'A fault has been reported and approved.');
      toEngineer('A new job has been assigned to you.');
      break;
    case 'ticket.assigned':
      subject = `[#${t.number}] Job assigned: ${machine}`;
      toEngineer('A job has been assigned to you.');
      break;
    case 'ticket.fixed':
      subject = `[#${t.number}] Fixed: ${machine}`;
      toManagers('The engineer has marked this fault as fixed. Please check and close the ticket.');
      break;
    default:
      return;
  }
  if (!recipients.length) return;

  subject = `[${th.brand_name}] ${subject}`;
  const payload = {
    event, from: `"${brand.replace(/"/g, '')}" <${config.notifyFrom}>`, subject, recipients,
    ticket: { id: t.id, number: Number(t.number), status: t.status, machine, site: t.site_name, source: t.source, symptoms: t.symptoms },
  };
  await deliver(payload);
}

// Simple branded HTML version of the email (inline styles for mail clients).
function emailHtml(th, brand, lead, summary, linkLabel, link, extra) {
  // Text wordmark rather than the logo: many mail clients (e.g. Gmail) do not show SVG images.
  const head = `<strong style="font-size:22px;letter-spacing:1px;color:${th.header_ink}">${esc(th.brand_name)}</strong>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e5e7eb">
  <div style="background:${th.header_bg};padding:14px 18px;border-bottom:4px solid ${th.accent}">${head}
    ${th.product_name ? `<div style="color:${th.accent};font-size:11px;letter-spacing:2px;text-transform:uppercase;margin-top:6px">${esc(th.product_name)}</div>` : ''}</div>
  <div style="padding:18px;color:#111;font-size:15px;line-height:1.5">
    <p style="margin-top:0"><strong>${esc(lead)}</strong></p>
    <pre style="font-family:inherit;white-space:pre-wrap;background:#f6f6f6;padding:12px;border-radius:6px">${esc(summary)}</pre>
    <p><a href="${esc(link)}" style="display:inline-block;background:${th.primary};color:${th.primary_ink};padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold">${esc(linkLabel)}</a></p>
    ${extra ? `<p style="color:#555">${esc(extra)}</p>` : ''}
  </div>
  <div style="padding:10px 18px;color:#888;font-size:12px;border-top:1px solid #eee">${esc(brand)}${th.tagline ? ` · ${esc(th.tagline)}` : ''}</div>
</div>`;
}

async function deliver(payload) {
  if (config.n8nWebhookUrl) {
    try {
      const res = await fetch(config.n8nWebhookUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
      });
      if (res.ok) { console.log(`[notify] ${payload.event} -> n8n (${payload.recipients.length} recipient(s))`); return; }
      console.warn(`[notify] n8n answered ${res.status}; sending directly`);
    } catch (e) {
      console.warn(`[notify] n8n unreachable (${e.message}); sending directly`);
    }
  }
  for (const r of payload.recipients) {
    try {
      await mailer.sendMail({ from: payload.from, to: r.email, subject: payload.subject, text: r.text, html: r.html });
    } catch (e) {
      console.error(`[notify] direct email to ${r.email} failed: ${e.message}`);
    }
  }
  console.log(`[notify] ${payload.event} -> direct SMTP (${payload.recipients.length} recipient(s))`);
}

// Fire-and-forget wrapper so a notification problem never breaks a request.
function notifyLater(event, ticketId) {
  notifyTicket(event, ticketId).catch((e) => console.error('[notify] failed', e));
}

module.exports = { notifyTicket, notifyLater };
