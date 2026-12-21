-- Site-level QR code (e.g. at reception): pick the machine from a picture list.
ALTER TABLE site ADD COLUMN qr_code text UNIQUE DEFAULT encode(gen_random_bytes(6), 'hex');
ALTER TABLE site ALTER COLUMN qr_code SET NOT NULL;

-- A ticket can be raised before the exact unit is known ("not sure which one");
-- the engineer confirms the unit on site. The machine type is always known.
ALTER TABLE ticket ADD COLUMN machine_type_id uuid REFERENCES machine_type(id);
UPDATE ticket t SET machine_type_id = m.machine_type_id FROM machine m WHERE m.id = t.machine_id;
ALTER TABLE ticket ALTER COLUMN machine_type_id SET NOT NULL;
ALTER TABLE ticket ALTER COLUMN machine_id DROP NOT NULL;
