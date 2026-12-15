// Minimal canvas line chart (no external libraries, works offline).

export function drawLines(canvas, series, { min, max } = {}) {
  const dpr = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const values = series.flatMap((s) => s.points.map((p) => p[1]));
  if (!values.length) return;
  let lo = min ?? Math.min(...values);
  let hi = max ?? Math.max(...values);
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const xs = series.flatMap((s) => s.points.map((p) => p[0]));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const pad = 4;
  const sx = (x) => (x1 === x0 ? w : ((x - x0) / (x1 - x0)) * w);
  const sy = (y) => h - pad - ((y - lo) / (hi - lo)) * (h - 2 * pad);

  const style = getComputedStyle(canvas);
  ctx.strokeStyle = style.getPropertyValue('--border').trim() || '#ccc';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, sy((lo + hi) / 2));
  ctx.lineTo(w, sy((lo + hi) / 2));
  ctx.stroke();

  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  for (const s of series) {
    if (!s.points.length) continue;
    ctx.strokeStyle = style.getPropertyValue(s.color).trim() || s.color;
    ctx.beginPath();
    s.points.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
    ctx.stroke();
  }
}

// Line chart with labelled axes: a value scale on the left from 0 to `max`
// (5 gridlines) and a time scale along the bottom covering the last `spanMs`
// up to `end`. Used for the per-axis speed chart.
export function drawAxisChart(canvas, series, { max, end, spanMs, unit = '' }) {
  const dpr = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const style = getComputedStyle(canvas);
  const color = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const decimals = max / 5 < 1 ? 1 : 0;
  const label = (v) => v.toFixed(decimals);
  const left = Math.ceil(ctx.measureText(`${label(max)} ${unit}`).width) + 8;
  const top = 7;
  const bottom = h - 18;
  const right = w - 4;
  const sx = (t) => left + ((t - (end - spanMs)) / spanMs) * (right - left);
  const sy = (v) => bottom - (Math.min(v, max) / max) * (bottom - top);

  // Gridlines and value labels
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 5; i++) {
    const v = (max * i) / 5;
    ctx.strokeStyle = color('--border', '#ddd');
    ctx.beginPath();
    ctx.moveTo(left, Math.round(sy(v)) + 0.5);
    ctx.lineTo(right, Math.round(sy(v)) + 0.5);
    ctx.stroke();
    ctx.fillStyle = color('--muted', '#666');
    ctx.fillText(i === 5 ? `${label(v)} ${unit}` : label(v), left - 5, sy(v));
  }

  // Time labels: -10 s ... now
  ctx.textBaseline = 'top';
  const stepS = spanMs >= 8000 ? 2 : 1;
  for (let s = 0; s <= spanMs / 1000; s += stepS) {
    const x = sx(end - s * 1000);
    ctx.textAlign = s === 0 ? 'right' : x - left < 16 ? 'left' : 'center';
    ctx.fillText(s === 0 ? 'now' : `-${s} s`, x, bottom + 4);
  }

  // Data
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, right - left, h);
  ctx.clip();
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  for (const s of series) {
    if (!s.points.length) continue;
    ctx.strokeStyle = color(s.color, s.color);
    ctx.beginPath();
    s.points.forEach(([t, v], i) => (i ? ctx.lineTo(sx(t), sy(v)) : ctx.moveTo(sx(t), sy(v))));
    ctx.stroke();
  }
  ctx.restore();
}
