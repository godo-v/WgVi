// App entry point: wires the collar transports, analysis engine, cloud sync
// and recorder to the page.

import { ACTIVITIES, ANALYSIS, VITALS } from './config.js';
import { createStorage } from './util.js';
import { WebBluetoothCollar, bluetoothSupport } from './ble/webBluetooth.js';
import { SimulatedCollar, SCENARIOS } from './ble/simulator.js';
import { SensorHub } from './analysis/hub.js';
import { AnalysisEngine } from './analysis/engine.js';
import { CLASSES, explain } from './analysis/activity.js';
import { DEFAULT_PROFILE, vitalsFor, activityGoal } from './analysis/profile.js';
import { CloudSync, MinuteSummarizer } from './cloud/cloudSync.js';
import { Recorder } from './recorder.js';
import { VitalsSimulator, HR_SCENARIOS, TEMP_SCENARIOS, RESP_SCENARIOS } from './vitalsSim.js';
import { drawLines, drawAxisChart } from './ui/charts.js';
import { axisSpeedsMph, speedAxisMax, stepLengthM } from './analysis/speed.js';

const $ = (id) => document.getElementById(id);
const storage = createStorage();
const desktop = window.wagvitalsDesktop; // set by the Electron preload script

let profile = { ...DEFAULT_PROFILE, ...storage.get('profile', {}) };
let settings = {
  fahrenheit: false,
  showAllDevices: false,
  // Heart rate, temperature and breathing are simulated (the collar measures
  // movement only). One scenario per vital, picked on its card. "auto" =
  // matches the activity the accelerometer detects.
  simVitals: { hr: 'auto', temp: 'auto', resp: 'auto' },
  cloudEnabled: false,
  endpoint: '',
  apiKey: '',
  ...storage.get('settings', {}),
};
// Version 2: vitals follow the detected activity by default. Older saved
// settings (all "normal") move to the new default once.
if ((settings.simVitalsVersion ?? 1) < 2) {
  settings.simVitals = { hr: 'auto', temp: 'auto', resp: 'auto' };
  settings.simVitalsVersion = 2;
  storage.set('settings', settings);
}
if (!settings.deviceId) {
  settings.deviceId = crypto.randomUUID?.() ?? `dev-${Date.now()}`;
  storage.set('settings', settings);
}

const hub = new SensorHub();
const engine = new AnalysisEngine({ hub, getProfile: () => profile, totals: storage.get('totals', null) });
const recorder = new Recorder();
const summarizer = new MinuteSummarizer();
const cloud = new CloudSync({ storage });
const vitalsSim = new VitalsSimulator({ ...settings.simVitals, restingHr: vitalsFor(profile).restingHr });
const logLines = [];
let collar = null;
let pickerActive = false;
let ticks = 0;

// ---------- Collar connection ----------

function attach(transport) {
  collar = transport;
  transport.on('sample', (sample) => {
    if (transport !== collar) return;
    const s = hub.ingest(sample);
    recorder.addSample(s);
    if (s.type === 'weight') {
      profile = { ...profile, weightKg: Math.round(s.kg * 10) / 10, weightSource: 'collar / smart bed' };
      storage.set('profile', profile);
    }
  });
  transport.on('line', (line) => transport === collar && addLog(line));
  transport.on('status', ({ state, message }) => {
    if (transport === collar || collar === null) setStatus(state, message);
    updateButtons();
  });
}

async function stopCollar() {
  const old = collar;
  collar = null;
  if (old) await old.disconnect().catch(() => {});
  hub.reset();
  engine.reset();
  updateButtons();
}

async function connectBluetooth() {
  await stopCollar();
  const ble = new WebBluetoothCollar();
  attach(ble);
  setStatus('connecting', 'Looking for collars…');
  pickerActive = true;
  try {
    await ble.connect({ acceptAllDevices: settings.showAllDevices });
  } catch (err) {
    collar = null;
    setStatus('error', friendlyError(err));
  } finally {
    pickerActive = false;
    if ($('device-picker').open) $('device-picker').close();
    updateButtons();
  }
}

async function startSimulator() {
  if (collar instanceof SimulatedCollar) {
    collar.setScenario($('sim-scenario').value);
    return;
  }
  await stopCollar();
  const sim = new SimulatedCollar({
    scenario: $('sim-scenario').value,
    restingHr: vitalsFor(profile).restingHr,
  });
  attach(sim);
  await sim.connect();
  updateButtons();
}

function friendlyError(err) {
  if (err?.name === 'NotFoundError') return 'No collar selected.';
  if (err?.name === 'NetworkError') return 'Could not connect. Move closer to the collar and try again.';
  if (err?.name === 'SecurityError') return 'Bluetooth access was blocked.';
  return err?.message || String(err);
}

function setStatus(state, message) {
  $('status').dataset.state = state;
  $('status-text').textContent = message;
}

function updateButtons() {
  const connected = Boolean(collar);
  $('btn-disconnect').hidden = !connected;
  $('btn-sim').textContent = collar instanceof SimulatedCollar ? 'Switch' : 'Simulate';
}

// In the desktop app Electron hands us the list of discovered devices and we
// show our own picker (browsers show a built-in one instead).
desktop?.onBluetoothDevices((devices) => {
  if (!pickerActive) return;
  const dialog = $('device-picker');
  $('device-list').replaceChildren(
    ...devices.map((d) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.textContent = d.name || `Unnamed device (${d.id})`;
      button.onclick = () => chooseDevice(d.id);
      li.append(button);
      return li;
    }),
  );
  if (!dialog.open) dialog.showModal();
});

function chooseDevice(id) {
  pickerActive = false;
  desktop?.selectBluetoothDevice(id);
  if ($('device-picker').open) $('device-picker').close();
}

$('btn-picker-cancel').onclick = () => chooseDevice('');
$('device-picker').addEventListener('cancel', () => chooseDevice(''));

$('btn-connect').onclick = connectBluetooth;
$('btn-sim').onclick = startSimulator;
$('btn-disconnect').onclick = async () => {
  await stopCollar();
  setStatus('disconnected', 'Disconnected');
};
for (const [value, label] of Object.entries(SCENARIOS)) $('sim-scenario').add(new Option(label, value));
$('sim-scenario').onchange = () => collar instanceof SimulatedCollar && collar.setScenario($('sim-scenario').value);

// ---------- Simulated vitals ----------

const VITAL_DROPDOWNS = { hr: HR_SCENARIOS, temp: TEMP_SCENARIOS, resp: RESP_SCENARIOS };
for (const [kind, scenarios] of Object.entries(VITAL_DROPDOWNS)) {
  const select = $(`sim-${kind}`);
  for (const [value, label] of Object.entries(scenarios)) select.add(new Option(label, value));
  select.value = scenarios[settings.simVitals[kind]] ? settings.simVitals[kind] : 'auto';
  select.onchange = () => {
    vitalsSim.set(kind, select.value);
    if (select.value === 'off') hub.clear(kind);
    settings = { ...settings, simVitals: { ...settings.simVitals, [kind]: select.value } };
    storage.set('settings', settings);
    pumpVitals();
  };
}

// "Matches activity" vitals follow what the accelerometer currently detects.
function pumpVitals() {
  const activity = engine.last?.activity?.state ?? null;
  for (const sample of vitalsSim.tick(Date.now(), activity)) recorder.addSample(hub.ingest(sample));
}

const support = bluetoothSupport();
if (!support.ok) {
  $('banner').textContent = `${support.reason} The simulator still works.`;
  $('banner').hidden = false;
}

// ---------- Analysis loop ----------

setInterval(() => {
  pumpVitals();
  const connected = Boolean(collar?.isConnected);
  const update = engine.tick(Date.now(), { connected });
  recorder.addActivity(update);
  if (connected && hub.lastSampleAt) {
    const summary = summarizer.add(update, hub);
    if (summary) {
      cloud.enqueue(summary, profile.name);
      cloud.flush();
    }
  }
  if (++ticks % 10 === 0) storage.set('totals', update.totals);
  render(update);
}, ANALYSIS.hopSec * 1000);

cloud.on('status', renderCloud);
cloud.configure(cloudSettings());
setInterval(() => cloud.flush(), 5 * 60 * 1000); // retry anything queued while offline

// ---------- Rendering ----------

function render(u) {
  renderActivity(u);
  renderVitals(u);
  renderSpeed(u);
  renderToday(u.totals);
  renderGait(u.gait);
  renderAlerts(u.alerts.active);
  renderCollar(u);
  if (recorder.recording) $('rec-status').textContent = `Recording… ${recorder.rows.length.toLocaleString()} rows`;
}

function renderActivity(u) {
  $('dog-name').textContent = `${profile.name || 'Dog'}: activity`;
  const a = u.activity;
  if (!a) {
    $('act-icon').textContent = '·';
    if (collar?.dataless) {
      $('act-label').textContent = 'No accelerometer data';
      $('act-confidence').textContent = 'The collar is connected, but its firmware does not send readings over Bluetooth.';
    } else {
      $('act-label').textContent = collar ? 'Waiting for movement data' : 'Not connected';
      $('act-confidence').textContent = collar ? 'Collecting a few seconds of accelerometer data…' : 'Connect the collar or start the simulator.';
    }
    $('act-reason').textContent = '';
    $('act-scores').replaceChildren();
    return;
  }
  const meta = ACTIVITIES[a.state];
  $('act-icon').textContent = meta.icon;
  $('act-label').textContent = meta.label;
  $('act-confidence').textContent = `${Math.round(a.confidence * 100)}% confident`;
  $('act-reason').textContent = explain(a, u.features);
  const total = CLASSES.reduce((sum, c) => sum + a.scores[c], 0) || 1;
  const top = CLASSES.reduce((best, c) => (a.scores[c] > a.scores[best] ? c : best));
  renderBars(
    $('act-scores'),
    CLASSES.map((c) => ({ label: ACTIVITIES[c].label, frac: a.scores[c] / total, text: `${Math.round((a.scores[c] / total) * 100)}%`, top: c === top })),
  );
}

function renderBars(el, rows) {
  el.replaceChildren(
    ...rows.flatMap((r) => {
      const label = document.createElement('span');
      label.textContent = r.label;
      label.className = r.top ? 'top' : '';
      const track = document.createElement('span');
      track.className = 'track';
      const fill = document.createElement('span');
      fill.className = 'fill';
      fill.style.width = `${Math.round(Math.min(1, r.frac) * 100)}%`;
      track.append(fill);
      const val = document.createElement('span');
      val.className = 'val';
      val.textContent = r.text;
      return [label, track, val];
    }),
  );
}

function renderVitals(u) {
  const now = u.now;
  const sim = settings.simVitals;
  const hrSample = hub.latest.hr;
  const hrRecent = hrSample && now - hrSample.at < ANALYSIS.hrMaxAgeSec * 1000;
  $('hr-value').textContent = u.hr ? Math.round(u.hr) : '—';
  if (sim.hr === 'off') $('hr-sub').textContent = 'Simulation off (the collar has no heart-rate sensor)';
  else if (hrRecent && !u.hr) $('hr-sub').textContent = 'Poor sensor contact (dog moving?)';
  else $('hr-sub').textContent = `Typical resting ${Math.round(u.restingHr)} bpm · normal at rest under ${u.vitals.restingHrMax}`;
  const hrPoints = hub.hrHistory.filter((h) => h.quality >= ANALYSIS.hrMinQuality && now - h.at < 300_000).map((h) => [h.at, h.bpm]);
  drawLines($('hr-chart'), [{ points: hrPoints, color: '--line' }]);

  const temp = hub.fresh('temp', now);
  const t = VITALS.tempC;
  $('temp-unit').textContent = settings.fahrenheit ? '°F' : '°C';
  $('temp-value').textContent = temp ? formatTemp(temp.celsius + VITALS.tempOffsetC) : '—';
  $('temp-sub').textContent = sim.temp === 'off'
    ? 'Simulation off (the collar has no temperature sensor)'
    : `Normal ${formatTemp(t.normalLow)}–${formatTemp(t.normalHigh)} ${settings.fahrenheit ? '°F' : '°C'}`;

  const resp = hub.fresh('resp', now);
  $('resp-value').textContent = resp ? Math.round(resp.bpm) : '—';
  const resting = u.activity?.state === 'resting' || u.activity?.state === 'sleeping';
  if (sim.resp === 'off') $('resp-sub').textContent = 'Simulation off (the collar has no breathing sensor)';
  else if (resting) $('resp-sub').textContent = `At rest: normally under ${VITALS.respRestingMax}/min`;
  else $('resp-sub').textContent = `Normally under ${VITALS.respRestingMax}/min at rest; panting is normal during exercise`;
}

function renderSpeed(u) {
  const mph = u.speedMph;
  $('speed-value').textContent = mph == null ? '—' : mph.toFixed(1);
  const state = u.activity?.state;
  const f = u.features;
  let sub;
  if (mph == null) sub = collar ? 'Waiting for movement data' : 'Connect the collar or start the simulator';
  else if (!state) sub = 'Collecting a few seconds of movement…';
  else if (state === 'resting' || state === 'sleeping') sub = 'Not moving';
  else if ((state === 'walking' || state === 'running') && f?.cadenceHz > 0) {
    sub = `Estimated from ${f.cadenceHz.toFixed(1)} steps/s and a ${stepLengthM(profile.weightKg).toFixed(2)} m step (${profile.weightKg} kg dog)`;
  } else sub = 'Rough estimate: no steady step rhythm';
  $('speed-sub').textContent = sub;
}

function formatTemp(celsius) {
  return settings.fahrenheit ? ((celsius * 9) / 5 + 32).toFixed(1) : celsius.toFixed(1);
}

function renderToday(totals) {
  const sec = totals.seconds;
  const activeMin = Object.keys(ACTIVITIES)
    .filter((k) => ACTIVITIES[k].active)
    .reduce((sum, k) => sum + (sec[k] ?? 0), 0) / 60;
  const goal = activityGoal(profile);
  $('goal-text').textContent = `${Math.floor(activeMin)} / ${goal.minutes} active min`;
  $('goal-bar').style.width = `${Math.min(100, (activeMin / goal.minutes) * 100)}%`;
  const maxSec = Math.max(60, ...Object.values(sec));
  renderBars(
    $('today-bars'),
    Object.entries(ACTIVITIES).map(([k, meta]) => ({ label: meta.label, frac: (sec[k] ?? 0) / maxSec, text: `${Math.round((sec[k] ?? 0) / 60)} min` })),
  );
  $('today-tip').textContent = goal.tips.join(' ') || 'Active minutes = walking + running + playing.';
}

function renderGait(g) {
  $('gait-sym').textContent = g ? `${Math.round(g.symmetry * 100)}%` : '—';
  $('gait-reg').textContent = g ? `${Math.round(g.regularity * 100)}%` : '—';
  $('gait-cad').textContent = g ? `${g.cadenceHz.toFixed(1)} steps/s` : '—';
}

function renderAlerts(active) {
  const items = active.map((a) => {
    const li = document.createElement('li');
    li.className = a.level;
    li.textContent = a.message;
    return li;
  });
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No alerts';
    items.push(li);
  }
  $('alerts').replaceChildren(...items);
}

function renderCollar(u) {
  const battery = hub.latest.battery;
  $('col-battery').textContent = battery ? `${Math.round(battery.percent)}%` : '—';
  $('col-weight').textContent = `${profile.weightKg} kg (${profile.weightSource || 'entered'})`;
  $('col-rate').textContent = u.features ? `${u.features.fs.toFixed(0)} Hz` : '—';
  $('col-fw').textContent = hub.latest.info?.text || '—';
}

function renderCloud(s) {
  let text = 'Off';
  if (s.enabled) {
    if (s.error) text = `Error: ${s.error} (${s.pending} queued)`;
    else if (s.lastSyncAt) text = `Synced ${new Date(s.lastSyncAt).toLocaleTimeString()} (${s.pending} queued)`;
    else text = `On (${s.pending} queued)`;
  }
  $('col-cloud').textContent = text;
}

// Accelerometer chart redraws ~10×/s for a live feel.
const CHART_SPAN_MS = 10_000;
let lastChart = 0;
function chartLoop(ts) {
  if (ts - lastChart > 100) {
    lastChart = ts;
    const buf = hub.accel;
    const end = buf.length ? buf[buf.length - 1].t : 0;
    // 4 extra seconds let the gravity estimate settle before the shown part.
    const speeds = axisSpeedsMph(buf.filter((s) => s.t >= end - CHART_SPAN_MS - 4000)).filter((s) => s.t >= end - CHART_SPAN_MS);
    const peak = Math.max(0, ...speeds.flatMap((s) => [s.x, s.y, s.z]));
    drawAxisChart(
      $('accel-chart'),
      ['x', 'y', 'z'].map((k) => ({ points: speeds.map((s) => [s.t, s[k]]), color: `--${k}` })),
      { max: speedAxisMax(peak), end, spanMs: CHART_SPAN_MS, unit: 'mph' },
    );
    const f = engine.last?.features;
    $('accel-sub').textContent = speeds.length ? `peak ${peak.toFixed(1)} mph${f ? ` · movement ${f.vedba.toFixed(2)} g` : ''}` : '';
  }
  requestAnimationFrame(chartLoop);
}
requestAnimationFrame(chartLoop);

// ---------- Bluetooth log ----------

let logDirty = false;
function addLog(line) {
  logLines.push(line);
  if (logLines.length > 300) logLines.splice(0, logLines.length - 300);
  logDirty = true;
}
setInterval(() => {
  if (!logDirty || !$('log-details').open) return;
  logDirty = false;
  const el = $('log');
  el.textContent = logLines.join('\n');
  el.scrollTop = el.scrollHeight;
}, 500);

// ---------- Recording ----------

$('rec-label').onchange = () => recorder.setLabel($('rec-label').value);
$('btn-record').onclick = () => {
  if (recorder.recording) {
    recorder.stop();
    $('btn-record').textContent = 'Start recording';
    $('rec-status').textContent = `Recorded ${recorder.rows.length.toLocaleString()} rows.`;
  } else {
    recorder.label = $('rec-label').value;
    recorder.start();
    $('btn-record').textContent = 'Stop recording';
  }
  $('btn-export').disabled = recorder.recording || !recorder.rows.length;
};
$('btn-export').onclick = () => {
  const blob = new Blob([recorder.toCSV()], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wagvitals-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---------- Settings ----------

function cloudSettings() {
  return { enabled: settings.cloudEnabled, endpoint: settings.endpoint, apiKey: settings.apiKey, deviceId: settings.deviceId };
}

$('btn-settings').onclick = () => {
  const form = $('settings-form').elements;
  form.name.value = profile.name ?? '';
  form.weightKg.value = profile.weightKg ?? '';
  form.idealWeightKg.value = profile.idealWeightKg ?? '';
  form.ageYears.value = profile.ageYears ?? '';
  form.fahrenheit.checked = settings.fahrenheit;
  form.showAllDevices.checked = settings.showAllDevices;
  form.cloudEnabled.checked = settings.cloudEnabled;
  form.endpoint.value = settings.endpoint;
  form.apiKey.value = settings.apiKey;
  $('settings').showModal();
};

$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  const form = $('settings-form').elements; // .elements: form.name would be the form's own name
  const num = (v) => (v === '' ? null : Number(v));
  const weightKg = num(form.weightKg.value) ?? profile.weightKg;
  profile = {
    ...profile,
    name: form.name.value.trim() || DEFAULT_PROFILE.name,
    weightKg,
    weightSource: weightKg !== profile.weightKg ? 'entered' : profile.weightSource,
    idealWeightKg: num(form.idealWeightKg.value),
    ageYears: num(form.ageYears.value),
  };
  settings = {
    ...settings,
    fahrenheit: form.fahrenheit.checked,
    showAllDevices: form.showAllDevices.checked,
    cloudEnabled: form.cloudEnabled.checked,
    endpoint: form.endpoint.value.trim(),
    apiKey: form.apiKey.value.trim(),
  };
  storage.set('profile', profile);
  storage.set('settings', settings);
  vitalsSim.restingHr = vitalsFor(profile).restingHr;
  engine.resetBaseline();
  cloud.configure(cloudSettings());
  cloud.flush();
});
