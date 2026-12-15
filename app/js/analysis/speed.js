// Speed from the collar accelerometer, in miles per hour.
//
// An accelerometer measures CHANGES in speed, not speed itself: at a steady
// trot the acceleration averages out to zero. So there are two estimates:
//
// 1. axisSpeedsMph(): how fast the collar is moving along each of its own
//    axes (x, y, z) right now. Gravity is removed, then the remaining
//    acceleration is integrated. The integrator slowly "leaks" back to zero,
//    which stops sensor noise from piling up into a false speed. It shows
//    head bob, pounces and sprint starts, but not a steady travel speed.
//    The same filters soften short bursts: a 1 g push for 0.5 s (11 mph by
//    physics) shows as about 7 mph.
//
// 2. travelSpeedMph(): how fast the dog is covering ground, estimated the way
//    a pedometer does: step rate (from the rhythm of the head bob) × step
//    length. Step length grows with the dog's size and with how hard it moves.
//    Without a steady rhythm (play, sniffing) it falls back to movement size.
//    The constants are starting points: calibrate them by timing the dog over
//    a measured distance (see SPEED in config.js).

import { SPEED } from '../config.js';

export const MS_TO_MPH = 2.236936;
const G = 9.80665; // m/s² per g

// samples: [{t (ms), x, y, z (g)}] oldest first.
// Returns [{t, x, y, z}] with each axis' collar speed in mph (always >= 0).
export function axisSpeedsMph(samples, { gravityTauSec = SPEED.gravityTauSec, leakTauSec = SPEED.leakTauSec, defaultHz = 25 } = {}) {
  if (!samples.length) return [];
  const out = [];
  const keys = ['x', 'y', 'z'];
  // Start gravity at the first reading so the first seconds don't show a jump.
  const gravity = keys.map((k) => samples[0][k]);
  const velocity = [0, 0, 0]; // m/s
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const rawDt = i ? (s.t - samples[i - 1].t) / 1000 : 0;
    // Several readings can arrive with the same time stamp; gaps longer than
    // a moment are not movement we measured.
    const dt = i === 0 ? 0 : rawDt > 0 ? Math.min(rawDt, 0.2) : 1 / defaultHz;
    const row = { t: s.t };
    keys.forEach((k, a) => {
      // Gravity changes slowly (the collar tilting); the dog's movement is fast.
      gravity[a] += (s[k] - gravity[a]) * Math.min(1, dt / gravityTauSec);
      const dynamic = (s[k] - gravity[a]) * G;
      velocity[a] = velocity[a] * Math.exp(-dt / leakTauSec) + dynamic * dt;
      row[k] = Math.abs(velocity[a]) * MS_TO_MPH;
    });
    out.push(row);
  }
  return out;
}

// Chart scale: never below `min` mph; grows in steps that are easy to read
// (5, 10, 15, 20, 25, 30, 40, 50, ...) as the dog gets faster.
export function speedAxisMax(peakMph, min = SPEED.axisMinMph) {
  if (!(peakMph > min)) return min;
  const step = peakMph <= 30 ? 5 : 10;
  return Math.ceil(peakMph / step) * step;
}

// Typical step length for a dog of this weight, in metres. Leg length (and so
// step length) grows roughly with the cube root of body mass.
export function stepLengthM(weightKg) {
  const w = Math.max(1, weightKg || SPEED.referenceWeightKg);
  return SPEED.stepLengthM * Math.cbrt(w / SPEED.referenceWeightKg);
}

// features: from accelFeatures(); state: detected activity; weightKg: dog.
export function travelSpeedMph(features, state, weightKg) {
  if (!features || !state || state === 'resting' || state === 'sleeping') return 0;
  const vedba = features.vedba;
  let ms;
  if (features.cadenceHz > 0 && (state === 'walking' || state === 'running')) {
    // Harder movement = longer strides (a trot or gallop reaches further).
    const stride = stepLengthM(weightKg) * (1 + SPEED.strideGrowthPerG * Math.max(0, vedba - SPEED.strideGrowthFromG));
    ms = stride * features.cadenceHz;
  } else {
    // No steady rhythm (sniffing, play): rough estimate from movement size.
    ms = SPEED.irregularMsPerG * vedba * Math.cbrt(Math.max(1, weightKg || SPEED.referenceWeightKg) / SPEED.referenceWeightKg);
  }
  return Math.min(SPEED.maxMph, ms * MS_TO_MPH);
}
