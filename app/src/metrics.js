// Service metrics tracked from day one: time fault->ticket, ticket->fix, and downtime.
const { one, many } = require('./db');

async function summary(customerId, days = 30) {
  const m = await one(
    `SELECT
       count(*)::int                                                    AS tickets,
       count(*) FILTER (WHERE status IN ('submitted','approved','assigned'))::int AS open,
       avg(EXTRACT(EPOCH FROM created_at - fault_detected_at))          AS fault_to_ticket_s,
       avg(EXTRACT(EPOCH FROM fixed_at - created_at))                   AS ticket_to_fix_s,
       avg(EXTRACT(EPOCH FROM first_arrival_at - created_at))           AS ticket_to_arrival_s,
       sum(EXTRACT(EPOCH FROM COALESCE(fixed_at, now()) - fault_detected_at)) FILTER (WHERE status <> 'rejected') AS fault_downtime_s
     FROM ticket
     WHERE customer_id = $1 AND created_at > now() - make_interval(days => $2)`,
    [customerId, days]
  );
  const sensor = await one(
    `WITH r AS (
       SELECT state, reading_at,
              LEAD(reading_at) OVER (PARTITION BY machine_id ORDER BY reading_at) AS next_at
         FROM sensor_reading
        WHERE customer_id = $1 AND reading_at > now() - make_interval(days => $2))
     SELECT COALESCE(sum(EXTRACT(EPOCH FROM COALESCE(next_at, now()) - reading_at)) FILTER (WHERE state = 'off'), 0) AS off_s
       FROM r`,
    [customerId, days]
  );
  return { ...m, sensor_off_s: Number(sensor.off_s) };
}

// Per-machine sensor off time over the window.
async function offTimeByMachine(customerId, days = 7) {
  const rows = await many(
    `WITH r AS (
       SELECT machine_id, state, reading_at,
              LEAD(reading_at) OVER (PARTITION BY machine_id ORDER BY reading_at) AS next_at
         FROM sensor_reading
        WHERE customer_id = $1 AND reading_at > now() - make_interval(days => $2))
     SELECT machine_id, sum(EXTRACT(EPOCH FROM COALESCE(next_at, now()) - reading_at)) FILTER (WHERE state = 'off') AS off_s
       FROM r GROUP BY machine_id`,
    [customerId, days]
  );
  return Object.fromEntries(rows.map((r) => [r.machine_id, Number(r.off_s || 0)]));
}

module.exports = { summary, offTimeByMachine };
