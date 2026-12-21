-- Entertainment Centre Services: initial schema.
-- Multi-tenant: every business row carries customer_id (the venue operator).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE customer (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  slug        text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  name           text NOT NULL,
  address        text,
  timezone       text NOT NULL DEFAULT 'Europe/London',
  -- {"mon": ["10:00","23:00"], ..., "sun": null}  (null = closed all day)
  opening_hours  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_customer_idx ON site(customer_id);

CREATE TABLE machine_type (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  name         text NOT NULL,
  category     text NOT NULL DEFAULT 'arcade' CHECK (category IN ('arcade','bowling','pool','other')),
  manufacturer text,
  picture_url  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, name)
);

CREATE TABLE machine (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id        uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  site_id            uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  machine_type_id    uuid NOT NULL REFERENCES machine_type(id),
  unit_number        text NOT NULL,
  name               text,
  -- Random code printed in the machine's QR sticker (/r/<qr_code>).
  qr_code            text NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(6), 'hex'),
  -- Optional power sensor (LoRaWAN DevEUI later).
  sensor_id          text UNIQUE,
  power_state        text NOT NULL DEFAULT 'unknown' CHECK (power_state IN ('on','off','unknown')),
  power_state_since  timestamptz,
  sensor_last_seen   timestamptz,
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, unit_number)
);
CREATE INDEX machine_customer_idx ON machine(customer_id);

CREATE TABLE person (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  name         text NOT NULL,
  email        text,
  phone        text,
  role         text NOT NULL CHECK (role IN ('manager','engineer','admin')),
  -- Personal link token: /login/<token> signs the person in. No passwords in the PoC.
  link_token   text NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(18), 'hex'),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX person_customer_idx ON person(customer_id);

CREATE TABLE ticket (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number                 bigserial UNIQUE,
  customer_id            uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  site_id                uuid NOT NULL REFERENCES site(id),
  machine_id             uuid NOT NULL REFERENCES machine(id),
  source                 text NOT NULL CHECK (source IN ('qr','sensor','manual')),
  symptoms               text NOT NULL,
  notes                  text,
  raised_by_person_id    uuid REFERENCES person(id),
  raised_by_name         text,
  raised_by_contact      text,
  status                 text NOT NULL DEFAULT 'submitted'
                           CHECK (status IN ('submitted','approved','assigned','fixed','closed','rejected')),
  assigned_to_person_id  uuid REFERENCES person(id),
  -- Metrics timestamps
  fault_detected_at      timestamptz NOT NULL,   -- when the fault started (sensor off time, or report time)
  created_at             timestamptz NOT NULL DEFAULT now(),  -- ticket raised
  approved_at            timestamptz,
  assigned_at            timestamptz,
  first_arrival_at       timestamptz,
  fixed_at               timestamptz,
  closed_at              timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_customer_status_idx ON ticket(customer_id, status);
CREATE INDEX ticket_machine_idx ON ticket(machine_id);

CREATE TABLE approval (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id             uuid NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
  decision              text NOT NULL CHECK (decision IN ('approved','rejected')),
  approved_by_person_id uuid REFERENCES person(id),
  approved_by_rule      text,   -- e.g. 'auto-approve' when no person was involved
  comment               text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by_person_id IS NOT NULL OR approved_by_rule IS NOT NULL)
);

CREATE TABLE visit (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id           uuid NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
  engineer_person_id  uuid NOT NULL REFERENCES person(id),
  arrived_at          timestamptz NOT NULL DEFAULT now(),
  -- How the engineer proved they were at the right unit: scanned its QR, or typed the number.
  unit_confirmed      boolean NOT NULL DEFAULT false,
  unit_confirmed_by   text CHECK (unit_confirmed_by IN ('qr','typed')),
  unit_number_seen    text,
  findings            text,
  fixed               boolean,
  completed_at        timestamptz
);
CREATE INDEX visit_ticket_idx ON visit(ticket_id);

CREATE TABLE ticket_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   uuid NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
  visit_id    uuid REFERENCES visit(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('report','proof')),
  path        text NOT NULL,
  mime        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Audit trail shown on the ticket page.
CREATE TABLE ticket_event (
  id          bigserial PRIMARY KEY,
  ticket_id   uuid NOT NULL REFERENCES ticket(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  type        text NOT NULL,
  message     text,
  person_id   uuid REFERENCES person(id)
);
CREATE INDEX ticket_event_ticket_idx ON ticket_event(ticket_id, at);

CREATE TABLE sensor_reading (
  id           bigserial PRIMARY KEY,
  customer_id  uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  machine_id   uuid NOT NULL REFERENCES machine(id) ON DELETE CASCADE,
  sensor_id    text NOT NULL,
  state        text NOT NULL CHECK (state IN ('on','off')),
  reading_at   timestamptz NOT NULL,          -- time on the sensor/gateway
  received_at  timestamptz NOT NULL DEFAULT now(),
  raw          jsonb
);
CREATE INDEX sensor_reading_machine_time_idx ON sensor_reading(machine_id, reading_at);
