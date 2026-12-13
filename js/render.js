/* Draws one simulated intersection onto a canvas. */
(function () {
  'use strict';
  const { P, DIRS } = window.TS;
  const LANE = 3.6;           // lane width (m)
  const ROAD = LANE * 2;      // half-width of the road

  // Convert (approach, distance along approach) to world x,y (centre = 0,0, y down).
  // Right-hand traffic: the inbound lane sits on the driver's right.
  function pos(dir, s) {
    const d = s - P.half; // -half .. +half, 0 at centre
    const o = LANE / 2 + 0.2;
    switch (dir) {
      case 'N': return [-o, d, Math.PI / 2];    // heading south
      case 'S': return [o, -d, -Math.PI / 2];   // heading north
      case 'E': return [-d, -o, Math.PI];       // heading west
      default: return [d, o, 0];                // W: heading east
    }
  }

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  class Renderer {
    constructor(canvas, sim, opts) {
      this.c = canvas; this.ctx = canvas.getContext('2d');
      this.sim = sim; this.opts = Object.assign({ boxes: false, zone: false, label: '' }, opts);
      this.ro = new ResizeObserver(() => this.fit()); this.ro.observe(canvas);
      this.fit();
    }
    fit() {
      const r = this.c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = Math.max(50, r.width); this.h = Math.max(50, r.height);
      this.c.width = Math.round(this.w * dpr); this.c.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.scale = Math.min(this.w, this.h) / (2 * P.half);
    }
    destroy() { this.ro.disconnect(); }
    draw() {
      const g = this.ctx, k = this.scale, sim = this.sim, o = this.opts;
      g.save();
      g.fillStyle = '#2b3a2f'; g.fillRect(0, 0, this.w, this.h);
      g.translate(this.w / 2, this.h / 2); g.scale(k, k);
      const H = Math.max(this.w, this.h) / k;

      // verges / blocks
      g.fillStyle = '#334536';
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        g.fillRect(sx > 0 ? ROAD + 3 : -H, sy > 0 ? ROAD + 3 : -H, H, H);
      }
      // kerbs + asphalt
      g.fillStyle = '#6b6f73';
      g.fillRect(-H, -ROAD - 0.6, 2 * H, 2 * ROAD + 1.2); g.fillRect(-ROAD - 0.6, -H, 2 * ROAD + 1.2, 2 * H);
      g.fillStyle = '#24272c';
      g.fillRect(-H, -ROAD, 2 * H, 2 * ROAD); g.fillRect(-ROAD, -H, 2 * ROAD, 2 * H);

      // camera detection zones
      if (o.zone) {
        g.fillStyle = 'rgba(61,165,255,0.10)';
        for (const d of DIRS) {
          const [x1, y1] = pos(d, P.stopS - P.detectRange), [x2, y2] = pos(d, P.stopS);
          const vert = d === 'N' || d === 'S';
          const x = Math.min(x1, x2), y = Math.min(y1, y2);
          if (vert) g.fillRect(x - LANE / 2, y, LANE, Math.abs(y2 - y1));
          else g.fillRect(x, y - LANE / 2, Math.abs(x2 - x1), LANE);
        }
      }

      // centre lines (yellow, dashed), stop lines and crosswalk stripes
      g.strokeStyle = '#ffc533'; g.lineWidth = 0.3; g.setLineDash([3, 3]);
      g.beginPath();
      g.moveTo(-H, 0); g.lineTo(-P.stopLine, 0); g.moveTo(P.stopLine, 0); g.lineTo(H, 0);
      g.moveTo(0, -H); g.lineTo(0, -P.stopLine); g.moveTo(0, P.stopLine); g.lineTo(0, H);
      g.stroke(); g.setLineDash([]);
      g.strokeStyle = '#f2f2f2'; g.lineWidth = 0.6;
      g.beginPath();
      g.moveTo(-ROAD, -P.stopLine); g.lineTo(0, -P.stopLine);   // N inbound (west half)
      g.moveTo(0, P.stopLine); g.lineTo(ROAD, P.stopLine);      // S inbound (east half)
      g.moveTo(P.stopLine, -ROAD); g.lineTo(P.stopLine, 0);     // E inbound (north half)
      g.moveTo(-P.stopLine, 0); g.lineTo(-P.stopLine, ROAD);    // W inbound (south half)
      g.stroke();
      g.fillStyle = 'rgba(242,242,242,0.55)';
      for (let i = -ROAD + 0.6; i < ROAD; i += 1.6) {
        g.fillRect(i, -P.stopLine + 1, 0.8, 2.6); g.fillRect(i, P.stopLine - 3.6, 0.8, 2.6);
        g.fillRect(-P.stopLine + 1, i, 2.6, 0.8); g.fillRect(P.stopLine - 3.6, i, 2.6, 0.8);
      }

      // cars
      for (const d of DIRS) for (const c of sim.lanes[d]) this.car(c);

      // signal heads, one per approach, beside its stop line
      const heads = { N: [-ROAD - 2.2, -P.stopLine - 1], S: [ROAD + 2.2, P.stopLine + 1], E: [P.stopLine + 1, -ROAD - 2.2], W: [-P.stopLine - 1, ROAD + 2.2] };
      for (const d of DIRS) {
        const [x, y] = heads[d], st = sim.signal(d);
        g.fillStyle = '#111'; roundRect(g, x - 1.3, y - 3.6, 2.6, 7.2, 0.8); g.fill();
        const cols = [['red', '#ff4d4d'], ['amber', '#ffb020'], ['green', '#2bd673']];
        const blink = st === 'flash' && Math.floor(sim.t * 1.5) % 2 === 0;
        cols.forEach(([n, col], i) => {
          g.beginPath(); g.arc(x, y - 2.3 + i * 2.3, 0.85, 0, 7);
          const lit = st === n || (blink && n === 'amber');
          g.fillStyle = lit ? col : '#33363b';
          if (lit) { g.shadowColor = col; g.shadowBlur = 8; }
          g.fill(); g.shadowBlur = 0;
        });
        g.fillStyle = '#fff'; g.font = 'bold 2.6px Overpass, sans-serif'; g.textAlign = 'center';
        g.fillText(d === 'N' || d === 'S' ? 'A' : 'B', x, y + 6.2); g.textAlign = 'left';
      }

      // YOLO-style boxes
      if (o.boxes) {
        g.lineWidth = 0.35; g.font = '2.2px Overpass, sans-serif';
        for (const b of sim.detector.boxes) {
          let x, y, rot;
          if (b.ghost) [x, y, rot] = pos(b.dir, b.s); else { if (b.car.passed) continue; [x, y, rot] = pos(b.car.dir, b.car.s - b.car.len / 2); }
          const vert = Math.abs(Math.sin(rot)) > 0.5;
          const L = b.ghost ? 5 : b.car.len + 1.2;
          const bw = vert ? 3 : L, bh = vert ? L : 3;
          const amb = !b.ghost && b.car.type === 'ambulance';
          g.strokeStyle = b.ghost ? '#ff4d4d' : amb ? '#ff3df0' : '#3da5ff';
          g.setLineDash(b.ghost ? [0.8, 0.6] : []);
          g.strokeRect(x - bw / 2, y - bh / 2, bw, bh);
          g.setLineDash([]);
          const lbl = (b.ghost ? 'car? ' : b.car.type + ' ') + b.conf.toFixed(2);
          g.fillStyle = b.ghost ? '#ff4d4d' : amb ? '#ff3df0' : '#3da5ff';
          const tw = g.measureText(lbl).width + 0.8;
          g.fillRect(x - bw / 2, y - bh / 2 - 2.6, tw, 2.6);
          g.fillStyle = '#081018'; g.fillText(lbl, x - bw / 2 + 0.4, y - bh / 2 - 0.6);
        }
      }

      // spill-back badges at the edges
      g.font = 'bold 3.2px Overpass, sans-serif'; g.textAlign = 'center';
      for (const d of DIRS) {
        const n = sim.backlog[d].length; if (!n) continue;
        let [x, y] = pos(d, 3);
        x = Math.max(-this.w / 2 / k + 5, Math.min(this.w / 2 / k - 5, x));
        y = Math.max(-this.h / 2 / k + 4, Math.min(this.h / 2 / k - 4, y));
        g.fillStyle = '#ff4d4d'; roundRect(g, x - 4.5, y - 2.6, 9, 4.6, 1.2); g.fill();
        g.fillStyle = '#fff'; g.fillText('+' + n, x, y + 1.1);
      }
      g.restore();

      // HUD
      g.save();
      g.font = '600 13px Overpass, sans-serif';
      const ph = sim.phase === 0 ? 'Side A (N–S)' : 'Side B (E–W)';
      const st = sim.stage === 'green' ? 'green' : sim.stage === 'amber' ? 'yellow' : 'all red';
      const txt = (o.label ? o.label + ': ' : '') + (sim.stage === 'flash' ? 'Night mode, flashing yellow' : ph + ' ' + st + ' ' + sim.stageTime.toFixed(0) + ' s');
      const tw = g.measureText(txt).width;
      g.fillStyle = 'rgba(10,12,15,0.78)'; roundRect(g, 8, 8, tw + 20, 26, 6); g.fill();
      g.fillStyle = o.color || '#fff'; g.fillRect(8, 8, 4, 26);
      g.fillStyle = '#fff'; g.fillText(txt, 20, 26);
      g.restore();
    }
    car(c) {
      const g = this.ctx, L = c.len;
      const [x, y, rot] = pos(c.dir, c.s - L / 2);
      g.save(); g.translate(x, y); g.rotate(rot);
      const slow = !c.passed && c.v < 2;
      if (c.type === 'ambulance') {
        g.fillStyle = '#f7f7f7'; roundRect(g, -L / 2, -1.1, L, 2.2, 0.4); g.fill();
        g.fillStyle = '#e53935'; g.fillRect(-0.9, -0.25, 1.8, 0.5); g.fillRect(-0.25, -0.9, 0.5, 1.8);
        g.fillStyle = Math.floor(this.sim.t * 4) % 2 ? '#2f7bff' : '#ff2d2d'; g.fillRect(L / 2 - 1.6, -1.1, 0.6, 2.2);
      } else if (c.type === 'motorcycle') {
        g.fillStyle = slow ? '#ff7a5c' : 'hsl(' + c.hue + ',55%,72%)';
        roundRect(g, -L / 2, -0.45, L, 0.9, 0.4); g.fill();
        g.fillStyle = 'rgba(20,24,30,0.8)'; g.beginPath(); g.arc(-0.2, 0, 0.42, 0, 7); g.fill();
      } else {
        const w = c.type === 'bus' || c.type === 'truck' ? 1.2 : 1;
        g.fillStyle = slow ? '#ff7a5c' : c.type === 'bus' ? '#3fb37f' : c.type === 'truck' ? '#c9a26b' : 'hsl(' + c.hue + ',55%,72%)';
        roundRect(g, -L / 2, -w, L, 2 * w, 0.5); g.fill();
        g.fillStyle = 'rgba(20,24,30,0.75)';
        if (c.type === 'bus') g.fillRect(-L / 2 + 0.6, -w + 0.25, L - 1.2, 0.35), g.fillRect(-L / 2 + 0.6, w - 0.6, L - 1.2, 0.35);
        else g.fillRect(L / 2 - 2.2, -0.75, 1.1, 1.5);
        g.fillStyle = '#fff7c2'; g.fillRect(L / 2 - 0.3, -0.9, 0.3, 0.5); g.fillRect(L / 2 - 0.3, 0.4, 0.3, 0.5);
      }
      if (slow && c.type !== 'motorcycle') { g.fillStyle = '#ff2d2d'; g.fillRect(-L / 2, -0.9, 0.3, 0.5); g.fillRect(-L / 2, 0.4, 0.3, 0.5); }
      g.restore();
    }
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  window.TS.Renderer = Renderer; window.TS.roundRect = roundRect; window.TS.css = css;
})();
