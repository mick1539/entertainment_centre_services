// All runtime settings come from environment variables (see .env.example).
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

module.exports = {
  port: int(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://ecs:ecs@localhost:5432/ecs',
  mqttUrl: process.env.MQTT_URL || 'mqtt://localhost:1883',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-only-secret',
  uploadDir: process.env.UPLOAD_DIR || '/tmp/ecs-uploads',
  timezone: process.env.TZ || 'Europe/London',

  offThresholdSeconds: int(process.env.OFF_THRESHOLD_SECONDS, 1800),
  respectOpeningHours: bool(process.env.RESPECT_OPENING_HOURS, true),
  sensorStaleSeconds: int(process.env.SENSOR_STALE_SECONDS, 300),
  watchdogIntervalSeconds: int(process.env.WATCHDOG_INTERVAL_SECONDS, 15),
  autoApprove: bool(process.env.AUTO_APPROVE, true),
  autoAssign: bool(process.env.AUTO_ASSIGN, true),
  simulatorControls: bool(process.env.SIMULATOR_CONTROLS, false),

  n8nWebhookUrl: process.env.N8N_WEBHOOK_URL || '',
  notifyFrom: process.env.NOTIFY_FROM || 'alerts@ecs.local',
  smtpHost: process.env.SMTP_HOST || 'localhost',
  smtpPort: int(process.env.SMTP_PORT, 1025),
  smtpSecure: bool(process.env.SMTP_SECURE, false),
  smtpDisableStartTls: bool(process.env.SMTP_DISABLE_STARTTLS, true),
  smtpUser: process.env.SMTP_USER || '',
  smtpPassword: process.env.SMTP_PASSWORD || '',

  // MQTT topics. Sensor readings: ecs/sensors/<sensorId>/power  payload {"state":"on|off","ts":"ISO"}
  topicReadings: 'ecs/sensors/+/power',
  topicSimControl: 'ecs/sim/control',
};
