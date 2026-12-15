import { test } from 'node:test';
import assert from 'node:assert/strict';
import { axisSpeedsMph, speedAxisMax, stepLengthM, travelSpeedMph, MS_TO_MPH } from '../app/js/analysis/speed.js';
import { runScenario } from './helpers.js';

// 25 Hz samples from a function of time (s) returning [x, y, z] in g.
function signal(seconds, fn, hz = 25) {
  return Array.from({ length: seconds * hz }, (_, i) => {
    const [x, y, z] = fn(i / hz);
    return { t: (i * 1000) / hz, x, y, z };
  });
}

test('the chart scale stays at 5 mph until the dog is faster, then grows in round steps', () => {
  assert.equal(speedAxisMax(0), 5);
  assert.equal(speedAxisMax(4.9), 5);
  assert.equal(speedAxisMax(5), 5);
  assert.equal(speedAxisMax(5.1), 10);
  assert.equal(speedAxisMax(12), 15);
  assert.equal(speedAxisMax(29), 30);
  assert.equal(speedAxisMax(31), 40);
  assert.equal(speedAxisMax(NaN), 5);
});

test('a still collar shows no speed on any axis, whatever its tilt', () => {
  const speeds = axisSpeedsMph(signal(10, () => [0.3, -0.9, 0.3]));
  assert.ok(speeds.every((s) => s.x < 0.01 && s.y < 0.01 && s.z < 0.01));
});

// Physics says 1 g × 0.5 s = 4.9 m/s ≈ 11 mph. The filters that stop drift
// (gravity tracking, leaky integration) absorb part of a burst: ~7 mph shows.
test('a 1 g push along x for half a second shows on x only (~7 of 11 mph), then fades', () => {
  const push = (t) => (t >= 5 && t < 5.5 ? 1 : 0);
  const speeds = axisSpeedsMph(signal(12, (t) => [push(t), -1, 0]));
  const at = (sec) => speeds[Math.round(sec * 25)];
  assert.ok(at(5.5).x > 6 && at(5.5).x < 4.9 * MS_TO_MPH, `x ${at(5.5).x}`);
  assert.ok(at(5.5).y < 0.5 && at(5.5).z < 0.5);
  assert.ok(at(11).x < 1, 'fades back once the push is over');
});

test('several readings with one time stamp still count as movement', () => {
  const samples = signal(4, (t) => [t >= 2 && t < 2.5 ? 0.5 : 0, -1, 0]).map((s) => ({ ...s, t: Math.floor(s.t / 100) * 100 }));
  assert.ok(Math.max(...axisSpeedsMph(samples).map((s) => s.x)) > 3);
});

test('step length grows with the size of the dog', () => {
  assert.equal(stepLengthM(20).toFixed(2), '0.55');
  assert.ok(stepLengthM(5) < stepLengthM(20) && stepLengthM(20) < stepLengthM(40));
});

test('travel speed is 0 at rest and needs an activity', () => {
  const features = { vedba: 0.2, cadenceHz: 1.8 };
  assert.equal(travelSpeedMph(features, 'resting', 20), 0);
  assert.equal(travelSpeedMph(features, 'sleeping', 20), 0);
  assert.equal(travelSpeedMph(null, 'walking', 20), 0);
  assert.equal(travelSpeedMph(features, null, 20), 0);
});

test('end to end: walking ~2-3.5 mph, running faster than 5 mph, resting 0', () => {
  const speed = (scenario) => runScenario(scenario, 60, { accelOnly: true }).last.speedMph;
  const walk = speed('walking');
  const run = speed('running');
  assert.ok(walk > 2 && walk < 3.5, `walking ${walk}`);
  assert.ok(run > 5 && run < 15, `running ${run}`);
  assert.ok(speed('playing') > 1, 'play moves');
  assert.equal(speed('resting'), 0);
});

test('end to end: per-axis collar speed stays under 5 mph while walking', () => {
  const { hub } = runScenario('walking', 30, { accelOnly: true });
  const peak = Math.max(...axisSpeedsMph(hub.accelWindow(14)).flatMap((s) => [s.x, s.y, s.z]));
  assert.ok(peak > 0.2 && peak < 5, `peak ${peak}`);
  assert.equal(speedAxisMax(peak), 5);
});
