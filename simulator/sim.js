// Sensor simulator: pretends to be in-cabinet power sensors behind a LoRaWAN gateway.
//
// Every SIM_HEARTBEAT_SECONDS each sensor publishes its state to
//   ecs/sensors/<sensorId>/power   {"state":"on"|"off","ts":"<ISO time>"}
// Real sensors report on change and on a heartbeat, so this mimics both.
//
// Switch a sensor (from the dashboard buttons, or the command line):
//   docker compose exec simulator node sim.js off SNS-0003
//   docker compose exec simulator node sim.js on  SNS-0003
// Both publish to the control topic ecs/sim/control, which the running simulator obeys.
const mqtt = require('mqtt');

const MQTT_URL = process.env.MQTT_URL || 'mqtt://localhost:1883';
const SENSORS = (process.env.SIM_SENSORS || 'SNS-0001').split(',').map((s) => s.trim()).filter(Boolean);
const HEARTBEAT = Math.max(5, Number(process.env.SIM_HEARTBEAT_SECONDS) || 60);
const CONTROL_TOPIC = 'ecs/sim/control';

const [cmd, sensorArg] = process.argv.slice(2);

if (cmd) {
  // One-off command mode.
  if (!['on', 'off'].includes(cmd) || !sensorArg) {
    console.log('Usage: node sim.js <on|off> <SENSOR-ID>');
    process.exit(1);
  }
  const c = mqtt.connect(MQTT_URL, { clientId: `ecs-sim-cli-${process.pid}` });
  c.on('connect', () => {
    c.publish(CONTROL_TOPIC, JSON.stringify({ sensor: sensorArg, state: cmd }), { qos: 1 }, () => {
      console.log(`asked simulator to switch ${sensorArg} ${cmd}`);
      c.end();
    });
  });
  c.on('error', (e) => { console.error(e.message); process.exit(1); });
} else {
  runSimulator();
}

function runSimulator() {
  const state = Object.fromEntries(SENSORS.map((s) => [s, 'on']));
  const client = mqtt.connect(MQTT_URL, { clientId: 'ecs-simulator', reconnectPeriod: 3000 });

  const publish = (sensor) => {
    const topic = `ecs/sensors/${sensor}/power`;
    const payload = JSON.stringify({ state: state[sensor], ts: new Date().toISOString() });
    client.publish(topic, payload, { qos: 1 });
  };

  client.on('connect', () => {
    console.log(`[sim] connected to ${MQTT_URL}; simulating ${SENSORS.join(', ')} (heartbeat ${HEARTBEAT}s)`);
    client.subscribe(CONTROL_TOPIC, { qos: 1 });
    SENSORS.forEach(publish);
  });
  client.on('error', (e) => console.error('[sim] mqtt error', e.message));

  client.on('message', (topic, buf) => {
    if (topic !== CONTROL_TOPIC) return;
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (!msg || !(msg.sensor in state) || !['on', 'off'].includes(msg.state)) {
      return console.warn(`[sim] ignoring control message ${buf}`);
    }
    state[msg.sensor] = msg.state;
    console.log(`[sim] ${msg.sensor} switched ${msg.state}`);
    publish(msg.sensor);
  });

  setInterval(() => { if (client.connected) SENSORS.forEach(publish); }, HEARTBEAT * 1000);
}
