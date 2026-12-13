/* Small canvas charts: live line chart with hover read-out, histogram, horizontal bars. */
(function () {
  'use strict';
  // Canvas cannot parse light-dark(); let the browser resolve the variable to rgb().
  const probe = document.createElement('i'); probe.style.display = 'none';
  const css = (n) => { if (!probe.isConnected) document.body.appendChild(probe); probe.style.color = 'var(' + n + ')'; return getComputedStyle(probe).color; };

  function setup(canvas) {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(40, r.width), h = Math.max(40, r.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    return { g, w, h };
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  // series: [{ name, color }]; points pushed as (t, [v0, v1, ...]).
  class LineChart {
    constructor(canvas, series, unit) {
      this.c = canvas; this.series = series; this.unit = unit || '';
      this.t = []; this.v = series.map(() => []); this.max = 600; this.hover = null;
      canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.hover = e.clientX - r.left; this.draw(); });
      canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    }
    clear() { this.t = []; this.v = this.series.map(() => []); this.draw(); }
    push(t, vals) {
      this.t.push(t); vals.forEach((x, i) => this.v[i].push(x));
      if (this.t.length > this.max) { this.t.shift(); this.v.forEach((a) => a.shift()); }
    }
    draw() {
      const { g, w, h } = setup(this.c);
      const ink = css('--ink'), mute = css('--mute'), grid = css('--grid');
      const L = 34, R = 10, T = 8, B = 20, pw = w - L - R, ph = h - T - B;
      let ymax = 0; for (const a of this.v) for (const x of a) ymax = Math.max(ymax, x);
      ymax = niceMax(ymax * 1.1);
      const t0 = this.t[0] || 0, t1 = Math.max(t0 + 30, this.t[this.t.length - 1] || 0);
      const X = (t) => L + ((t - t0) / (t1 - t0)) * pw, Y = (v) => T + ph - (v / ymax) * ph;
      g.font = '11px Overpass, sans-serif'; g.fillStyle = mute; g.strokeStyle = grid; g.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const v = (ymax * i) / 4, y = Math.round(Y(v)) + 0.5;
        g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke();
        g.textAlign = 'right'; g.fillText(fmt(v), L - 5, y + 4);
      }
      g.textAlign = 'left'; g.fillText(fmtT(t0), L, h - 5); g.textAlign = 'right'; g.fillText(fmtT(t1), w - R, h - 5);
      this.series.forEach((s, i) => {
        const a = this.v[i]; if (a.length < 2) return;
        g.strokeStyle = s.color; g.lineWidth = 2; g.lineJoin = 'round'; g.setLineDash(s.dash ? [5, 4] : []); g.beginPath();
        a.forEach((v, j) => { const x = X(this.t[j]), y = Y(v); j ? g.lineTo(x, y) : g.moveTo(x, y); });
        g.stroke(); g.setLineDash([]);
      });
      // hover crosshair + tooltip
      if (this.hover != null && this.t.length > 1) {
        const tt = t0 + ((this.hover - L) / pw) * (t1 - t0);
        let j = 0, best = Infinity;
        this.t.forEach((t, k) => { const d = Math.abs(t - tt); if (d < best) { best = d; j = k; } });
        const x = X(this.t[j]);
        g.strokeStyle = mute; g.lineWidth = 1; g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke();
        const lines = [fmtT(this.t[j])].concat(this.series.map((s, i) => s.name + ': ' + fmt(this.v[i][j]) + ' ' + this.unit));
        this.series.forEach((s, i) => { g.fillStyle = s.color; g.beginPath(); g.arc(x, Y(this.v[i][j]), 4, 0, 7); g.fill(); g.strokeStyle = css('--panel'); g.lineWidth = 2; g.stroke(); });
        g.font = '12px Overpass, sans-serif';
        const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 16, bh = lines.length * 16 + 8;
        const bx = x + bw + 12 > w ? x - bw - 8 : x + 8;
        g.fillStyle = css('--panel'); g.strokeStyle = grid; g.fillRect(bx, T, bw, bh); g.strokeRect(bx + 0.5, T + 0.5, bw, bh);
        g.fillStyle = ink; g.textAlign = 'left';
        lines.forEach((l, k) => g.fillText(l, bx + 8, T + 18 + k * 16));
      }
    }
  }

  // Observed bar counts vs an expected curve (used for the Poisson lesson).
  function histogram(canvas, observed, expected, xlabel) {
    const { g, w, h } = setup(canvas);
    const L = 30, R = 8, T = 10, B = 30, pw = w - L - R, ph = h - T - B, n = observed.length;
    const ymax = niceMax(Math.max(0.05, ...observed, ...expected) * 1.05);
    const bw = pw / n, Y = (v) => T + ph - (v / ymax) * ph;
    g.font = '11px Overpass, sans-serif'; g.fillStyle = css('--mute'); g.strokeStyle = css('--grid');
    for (let i = 0; i <= 3; i++) { const v = (ymax * i) / 3, y = Math.round(Y(v)) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.textAlign = 'right'; g.fillText((v * 100).toFixed(0) + '%', L - 4, y + 4); }
    g.fillStyle = css('--bar');
    observed.forEach((v, i) => { const x = L + i * bw + 1, y = Y(v); g.beginPath(); g.roundRect ? g.roundRect(x, y, Math.max(1, bw - 2), T + ph - y, [3, 3, 0, 0]) : g.rect(x, y, bw - 2, T + ph - y); g.fill(); });
    g.strokeStyle = css('--accent'); g.lineWidth = 2; g.beginPath();
    expected.forEach((v, i) => { const x = L + i * bw + bw / 2, y = Y(v); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    g.fillStyle = css('--accent'); expected.forEach((v, i) => { g.beginPath(); g.arc(L + i * bw + bw / 2, Y(v), 3, 0, 7); g.fill(); });
    g.fillStyle = css('--mute'); g.textAlign = 'center';
    const stepL = Math.ceil(n / 12);
    for (let i = 0; i < n; i += stepL) g.fillText(String(i), L + i * bw + bw / 2, T + ph + 14);
    g.fillText(xlabel, L + pw / 2, h - 2);
  }

  function fmt(v) { return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(1); }
  function fmtT(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + String(s).padStart(2, '0'); }

  window.TS.LineChart = LineChart; window.TS.cssColor = css; window.TS.histogram = histogram; window.TS.fmtT = fmtT; window.TS.fmt = fmt;
})();
