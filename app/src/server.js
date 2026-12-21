const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const config = require('./config');
const db = require('./db');
const { seedIfEmpty } = require('./seed');
const sensors = require('./sensors');
const theme = require('./theme');

fs.mkdirSync(config.uploadDir, { recursive: true });

const app = express();
app.set('trust proxy', true);
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser(config.sessionSecret));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

// Uploaded photos/videos from fault reports and proof-of-fix.
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6);
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024, files: 4 },
  fileFilter: (req, file, cb) => cb(null, /^(image|video)\//.test(file.mimetype)),
});
app.locals.upload = upload;

// Who is signed in: the personal link token is kept in a signed cookie.
app.use(async (req, res, next) => {
  const token = req.signedCookies.ecs_session;
  req.person = token ? await db.one('SELECT * FROM person WHERE link_token = $1 AND active', [token]) : null;
  req.theme = await theme.forCustomer(req.person && req.person.customer_id);
  next();
});

app.get('/healthz', async (req, res) => {
  await db.query('SELECT 1');
  res.json({ ok: true });
});

app.use(require('./routes/public'));
app.use(require('./routes/staff'));

app.use((req, res) => res.status(404).send('Not found'));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).send('Something went wrong. Check the app logs.');
});

async function main() {
  await db.waitForDb();
  await db.migrate();
  if (await seedIfEmpty()) await require('./cli').printLinks();
  sensors.start();
  app.listen(config.port, () => {
    console.log(`[app] listening on :${config.port}`);
    console.log(`[app] off-too-long threshold ${config.offThresholdSeconds}s, opening hours ${config.respectOpeningHours ? 'respected' : 'ignored'}`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
