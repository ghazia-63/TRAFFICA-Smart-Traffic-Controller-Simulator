/* TRAFFICA simulator: simulation engine.
   Units: metres, seconds. Four approaches (N, S, E, W), one straight lane each.
   TRAFFICA controls two traffic panels: Panel A serves Side A (the North–South road),
   Panel B serves Side B (the East–West road). Phase 0 = Side A green, phase 1 = Side B green.
   Each green ends with a 4 s yellow (the yellow-time in TRAFFICA's own light-status
   messages), then a short all-red so two greens never overlap. */
(function () {
  'use strict';

  // Seeded PRNG (mulberry32) so two simulations can share the exact same traffic.
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Exponential inter-arrival gap for a Poisson process with rate lam (per second).
  function expGap(r, lam) { return -Math.log(1 - r()) / lam; }

  const P = {
    half: 80,          // distance from centre to the edge of the world
    stopLine: 10,      // stop line distance from centre
    carLen: 4.5,
    minGap: 2.0,
    vmax: 12,          // ~43 km/h
    accel: 2.5,
    decel: 4.5,
    react: 0.9,        // driver reaction time before pulling away
    amber: 4,          // TRAFFICA yellow-time (from the report's light-status messages)
    allRed: 1,         // simulator clearance so greens never conflict
    detectRange: 60,   // camera zone in front of the stop line
    detectEvery: 5,    // TRAFFICA samples one frame per side every 5 s for YOLOv11n
  };
  P.stopS = P.half - P.stopLine;     // stop line position along an approach
  P.exitS = 2 * P.half + 8;          // vehicle leaves the world here
  P.freeTime = P.stopS / P.vmax;     // time to reach the stop line with no delay

  const DIRS = ['N', 'S', 'E', 'W'];
  const PHASE_OF = { N: 0, S: 0, E: 1, W: 1 };
  const SIDE = ['A', 'B'];
  // Vehicle classes TRAFFICA's YOLO model counts (other classes, such as people, are ignored).
  const TYPES = {
    car: { len: 4.5, p: 0.62 },
    motorcycle: { len: 2.4, p: 0.25 },
    bus: { len: 9.5, p: 0.06 },
    truck: { len: 8, p: 0.07 },
    ambulance: { len: 5.5, p: 0 },
  };
  function pickType(u) {
    let acc = 0;
    for (const k of ['car', 'motorcycle', 'bus', 'truck']) { acc += TYPES[k].p; if (u < acc) return k; }
    return 'car';
  }

  /* ---------- Controllers ---------- */

  // Fixed-time plan: what most signals in Lahore run today. Each panel gets the same green every cycle.
  class FixedController {
    constructor(o) { this.kind = 'fixed'; this.greens = [o.greenA || 35, o.greenB || 35]; this.reason = ''; this.mode = 'fixed'; }
    set(o) { if (o.greenA) this.greens[0] = o.greenA; if (o.greenB) this.greens[1] = o.greenB; }
    planned() { return this.greens.slice(); }
    endGreen(sim) {
      const g = this.greens[sim.phase];
      this.reason = 'Timer: ' + Math.max(0, g - sim.stageTime).toFixed(0) + ' s left of ' + g + ' s';
      return sim.stageTime >= g;
    }
  }

  // TRAFFICA adaptive timing algorithm (runs on the STM32 in the real system):
  // compare Count_A and Count_B, share the green budget in proportion to the counts,
  // clamp each green to [min, max], then yellow. With no UART update for longer than
  // the timeout it falls back to an RTC time-of-day schedule (flashing yellow at night).
  // Optional: emergency-vehicle preemption (green corridor).
  class TrafficaController {
    constructor(o) {
      this.kind = 'traffica';
      this.budget = 70; this.minGreen = 10; this.maxGreen = 60; this.timeout = 15;
      this.nightMode = true; this.preempt = false; this.window = 80;
      this.set(o || {});
      this.greens = [35, 35]; this.greenId = -1; this.reason = ''; this.mode = 'adaptive'; this.calc = '';
      this.preempting = false;
    }
    set(o) { for (const k of ['budget', 'minGreen', 'maxGreen', 'timeout', 'nightMode', 'preempt', 'window']) if (o[k] != null) this[k] = o[k]; }
    planned() { return this.greens.slice(); }
    linkOk(sim) { return sim.uart && sim.t - sim.uart.t <= this.timeout; }
    // RTC fallback schedule (illustrative values; the report names the mechanism but not the numbers).
    schedule(sim) {
      const h = sim.hour();
      if (h >= 23 || h < 5) return { name: 'night', greens: null };
      if ((h >= 7.5 && h < 10) || (h >= 17 && h < 20)) return { name: 'peak', greens: [45, 45] };
      return { name: 'day', greens: [35, 35] };
    }
    wantsFlash(sim) {
      if (this.linkOk(sim)) return false;
      return this.nightMode && this.schedule(sim).name === 'night';
    }
    plan(sim) {
      this.greenId = sim.greenId;
      if (!this.linkOk(sim)) {
        const sc = this.schedule(sim);
        this.mode = 'fallback';
        this.greens = sc.greens ? sc.greens.slice() : [35, 35];
        this.calc = 'No UART update for ' + (sim.uart ? (sim.t - sim.uart.t).toFixed(0) + ' s' : 'ever') + ': RTC ' + fmtHour(sim.hour()) + ' → ' + sc.name + ' plan ' + this.greens[0] + ' s / ' + this.greens[1] + ' s';
        return;
      }
      this.mode = 'adaptive';
      // Density per side = mean count over the UART messages of the last `window` seconds
      // (window 5 s = only the latest frame).
      const hist = sim.uartHist.filter((m) => m.t > sim.t - this.window - 0.01);
      const avg = (k) => hist.reduce((a, m) => a + m[k], 0) / Math.max(1, hist.length);
      const cA = +avg('count_a').toFixed(1), cB = +avg('count_b').toFixed(1), tot = cA + cB;
      const clamp = (x) => Math.round(Math.max(this.minGreen, Math.min(this.maxGreen, x)));
      if (tot === 0) { this.greens = [this.minGreen, this.minGreen]; this.calc = 'No vehicles counted on either side → minimum green ' + this.minGreen + ' s each'; return; }
      const raw = [this.budget * cA / tot, this.budget * cB / tot];
      this.greens = raw.map(clamp);
      const me = sim.phase, s = SIDE[me], c = me ? cB : cA;
      this.calc = 'Density A ' + cA + ', B ' + cB + ' (' + hist.length + ' frame' + (hist.length === 1 ? '' : 's') + ') → green ' + s + ' = ' + this.budget + ' × ' + c + '/' + tot + ' = ' + raw[me].toFixed(1) + ' → ' + this.greens[me] + ' s (limits ' + this.minGreen + '–' + this.maxGreen + ')';
    }
    endGreen(sim) {
      if (this.greenId !== sim.greenId) this.plan(sim);
      const em = this.preempt && this.linkOk(sim) ? sim.detector.emergency : null;
      const t = sim.stageTime, s = SIDE[sim.phase];
      if (em) {
        if (PHASE_OF[em] !== sim.phase) {
          this.preempting = true;
          this.reason = 'Emergency vehicle on Side ' + SIDE[PHASE_OF[em]] + ': ending Side ' + s + ' green now (yellow, then green corridor)';
          return true;
        }
        this.preempting = true;
        this.reason = 'Green corridor: holding Side ' + s + ' green until the emergency vehicle clears';
        return false;
      }
      this.preempting = false;
      const g = this.greens[sim.phase];
      this.reason = (this.mode === 'fallback' ? '[Fallback] ' : '') + 'Side ' + s + ' green ' + Math.max(0, g - t).toFixed(0) + ' s left of ' + g + ' s. ' + this.calc;
      return t >= g;
    }
  }
  function fmtHour(h) { h = ((h % 24) + 24) % 24; const m = Math.floor((h % 1) * 60); return String(Math.floor(h)).padStart(2, '0') + ':' + String(m).padStart(2, '0'); }

  /* ---------- Camera + YOLOv11n detector (simulated) ---------- */
  // Every 5 s one frame per side is "inferred". Each vehicle inside the camera zone is
  // detected with probability 1 - missRate; ghost boxes (false positives) appear at a
  // Poisson rate. The counts per side go to the STM32 as a JSON message over UART.
  class Detector {
    constructor(seed) {
      this.r = rng(seed ^ 0x9e3779b9);
      this.missRate = 0;
      this.fpRate = 0;      // mean ghost boxes per frame per approach
      this.counts = { N: 0, S: 0, E: 0, W: 0 };
      this.truth = { N: 0, S: 0, E: 0, W: 0 };
      this.classes = { car: 0, motorcycle: 0, bus: 0, truck: 0, ambulance: 0 };
      this.boxes = [];      // { car } or { ghost:true, dir, s }
      this.emergency = null; // approach of a detected emergency vehicle, if any
      this.timer = 0;
      this.frames = 0;
    }
    frame(sim) {
      this.boxes = []; this.emergency = null; this.frames++;
      for (const k in this.classes) this.classes[k] = 0;
      for (const dir of DIRS) {
        let seen = 0, real = 0;
        for (const c of sim.lanes[dir]) {
          if (c.passed) continue;
          if (P.stopS - c.s > P.detectRange) continue;
          real++;
          if (this.r() >= this.missRate) {
            seen++; this.classes[c.type]++;
            this.boxes.push({ car: c, conf: 0.55 + 0.44 * this.r() });
            if (c.type === 'ambulance') this.emergency = dir;
          }
        }
        real += sim.backlog[dir].length; // spill-back beyond the camera, still real demand
        let k = 0, L = Math.exp(-this.fpRate), p = this.r();
        while (p > L) { k++; p *= this.r(); }
        for (let i = 0; i < k; i++) {
          seen++;
          this.boxes.push({ ghost: true, dir: dir, s: P.stopS - this.r() * P.detectRange, conf: 0.3 + 0.3 * this.r() });
        }
        this.counts[dir] = seen;
        this.truth[dir] = real;
      }
      // Orange Pi → STM32 over UART (115200 bps) as JSON, only if the link is up.
      if (sim.link) {
        sim.uart = { t: sim.t, count_a: this.counts.N + this.counts.S, count_b: this.counts.E + this.counts.W };
        sim.uartHist.push(sim.uart); if (sim.uartHist.length > 40) sim.uartHist.shift();
        sim.emit('uart', sim.uart);
      }
    }
  }

  /* ---------- Simulation ---------- */
  class Sim {
    constructor(o) {
      o = o || {};
      this.seed = o.seed || 7;
      this.rates = Object.assign({ N: 10, S: 10, E: 10, W: 10 }, o.rates); // vehicles per minute
      this.controller = o.controller || new FixedController({});
      this.detector = new Detector(this.seed);
      this.clockStart = o.hour != null ? o.hour : 12; // RTC time of day at t = 0
      this.listeners = [];
      this.reset();
    }
    on(fn) { this.listeners.push(fn); }
    emit(type, data) { for (const f of this.listeners) f(type, data, this); }
    hour() { return (this.clockStart + this.t / 3600) % 24; }
    reset() {
      this.t = 0;
      this.phase = 0; this.stage = 'green'; this.stageTime = 0; this.greenId = 0;
      this.lanes = { N: [], S: [], E: [], W: [] };
      this.backlog = { N: [], S: [], E: [], W: [] };
      this.arr = {};
      this.nextArr = {};
      DIRS.forEach((d, i) => {
        this.arr[d] = rng(this.seed * 31 + i * 1013);
        this.nextArr[d] = this.rates[d] > 0 ? expGap(this.arr[d], this.rates[d] / 60) : Infinity;
      });
      this.id = 0;
      this.served = 0; this.totalDelay = 0; this.maxDelay = 0;
      this.crossTimes = [];
      this.arrivalLog = [];
      this.recentDelays = [];
      this.cycles = 0;
      this.ambLog = [];           // emergency vehicles: { id, dir, born, crossed, delay }
      this.link = this.link == null ? true : this.link;
      this.uart = null; this.uartHist = [];
      this.controller.greenId = -1;
      this.detector.timer = 0;
      this.detector.frame(this);
    }
    setRates(r) {
      for (const d of DIRS) {
        if (r[d] == null || r[d] === this.rates[d]) continue;
        this.rates[d] = r[d];
        this.nextArr[d] = r[d] > 0 ? this.t + expGap(this.arr[d], r[d] / 60) : Infinity;
      }
    }
    // Send an emergency vehicle in on approach dir.
    dispatch(dir) {
      const rec = { id: null, dir: dir, born: this.t, crossed: null, delay: null };
      this.ambLog.push(rec);
      this.backlog[dir].push({ t: this.t, type: 'ambulance', rec: rec });
      return rec;
    }
    activeAmbulance() { return this.ambLog.find((a) => a.crossed == null) || null; }
    signal(dir) {
      if (this.stage === 'flash') return 'flash';
      if (PHASE_OF[dir] !== this.phase) return 'red';
      return this.stage === 'allred' ? 'red' : this.stage;
    }
    setStage(st) { this.stage = st; this.stageTime = 0; this.emit('light', st); }
    step(dt) {
      this.t += dt;
      const t = this.t;

      // 1. arrivals (Poisson); vehicle class drawn from the same stream so twin sims match
      for (const d of DIRS) {
        while (this.nextArr[d] <= t) {
          const type = pickType(this.arr[d]());
          this.backlog[d].push({ t: this.nextArr[d], type: type });
          this.arrivalLog.push(this.nextArr[d]);
          this.nextArr[d] += expGap(this.arr[d], this.rates[d] / 60);
        }
        const lane = this.lanes[d];
        const last = lane[lane.length - 1];
        if (this.backlog[d].length && (!last || last.s - last.len - P.minGap > 1)) {
          const b = this.backlog[d].shift();
          const v = last ? Math.min(P.vmax, Math.sqrt(2 * P.decel * Math.max(0, last.s - last.len - P.minGap))) : P.vmax;
          const car = { id: ++this.id, dir: d, s: 0, v: v, born: b.t, passed: false, go: false, ready: 0, hue: (this.id * 47) % 360, type: b.type, len: TYPES[b.type].len };
          if (b.rec) { b.rec.id = car.id; car.rec = b.rec; }
          lane.push(car);
        }
      }
      if (this.arrivalLog.length > 4000) this.arrivalLog.splice(0, 1000);

      // 2. camera frames → YOLO counts → UART
      this.detector.timer += dt;
      if (this.detector.timer >= P.detectEvery) { this.detector.timer = 0; this.detector.frame(this); }

      // 3. signal state machine (no two greens at once; yellow then all-red between them)
      this.stageTime += dt;
      const ctl = this.controller;
      const flash = ctl.wantsFlash ? ctl.wantsFlash(this) : false;
      if (this.stage === 'flash') {
        if (!flash) { this.phase = 1; this.setStage('allred'); }
      } else if (this.stage === 'green') {
        if (flash || ctl.endGreen(this)) this.setStage('amber');
      } else if (this.stage === 'amber' && this.stageTime >= P.amber) {
        this.setStage('allred');
      } else if (this.stage === 'allred' && this.stageTime >= P.allRed) {
        if (flash) this.setStage('flash');
        else {
          this.phase = 1 - this.phase; this.greenId++;
          if (this.phase === 0) this.cycles++;
          this.setStage('green');
          if (ctl.endGreen) ctl.endGreen(this); // plan the new green immediately
        }
      }

      // 4. car following (front bumper at s)
      // Flashing yellow (night mode): treat as a yield. Stop, then go when the box is clear of the other road.
      let busy = [false, false];
      if (this.stage === 'flash') {
        for (const d of DIRS) for (const c of this.lanes[d]) if (c.passed && c.s < P.stopS + 2 * P.stopLine + c.len) busy[PHASE_OF[d]] = true;
      }
      for (const d of DIRS) {
        const lane = this.lanes[d];
        const sig = this.signal(d);
        for (let i = 0; i < lane.length; i++) {
          const c = lane[i];
          let gap = Infinity;
          if (i > 0) gap = lane[i - 1].s - lane[i - 1].len - P.minGap - c.s;
          if (!c.passed && !c.go) {
            const toLine = P.stopS - c.s;
            if (sig === 'green') c.go = toLine < 3;
            else if (sig === 'amber' && toLine < (c.v * c.v) / (2 * P.decel) && c.v > 3) c.go = true;
            else if (sig === 'flash' && toLine < 3 && c.v < 1 && c.ready >= P.react && !busy[1 - PHASE_OF[d]]) { c.go = true; busy[PHASE_OF[d]] = true; }
            if (!c.go) gap = Math.min(gap, toLine - 0.5);
          }
          let want = Math.min(P.vmax, Math.sqrt(2 * P.decel * Math.max(0, gap)));
          if (c.v < 0.1) {
            if (want > 1 || sig === 'flash') { c.ready += dt; if (c.ready < P.react) want = 0; } else c.ready = 0;
          }
          c.v = want < c.v ? want : Math.min(want, c.v + P.accel * dt);
          c.s += Math.min(c.v * dt, Math.max(0, gap));
          if (!c.passed && c.s >= P.stopS) {
            c.passed = true;
            const delay = Math.max(0, t - c.born - P.freeTime);
            if (c.rec) { c.rec.crossed = t; c.rec.delay = delay; this.emit('ambulance', c.rec); }
            else {
              this.served++; this.totalDelay += delay; this.maxDelay = Math.max(this.maxDelay, delay);
              this.recentDelays.push([t, delay]);
            }
            this.crossTimes.push(t);
          }
        }
        while (lane.length && lane[0].s > P.exitS) lane.shift();
      }
      while (this.crossTimes.length && this.crossTimes[0] < t - 60) this.crossTimes.shift();
      while (this.recentDelays.length && this.recentDelays[0][0] < t - 120) this.recentDelays.shift();
    }
    queue(dir) {
      let q = this.backlog[dir].length;
      for (const c of this.lanes[dir]) if (!c.passed && c.v < 2) q++;
      return q;
    }
    queueSide(k) { return k === 0 ? this.queue('N') + this.queue('S') : this.queue('E') + this.queue('W'); }
    queueTotal() { return DIRS.reduce((a, d) => a + this.queue(d), 0); }
    avgDelay() { return this.served ? this.totalDelay / this.served : 0; }
    recentAvgDelay() {
      const r = this.recentDelays; if (!r.length) return 0;
      let s = 0; for (const x of r) s += x[1]; return s / r.length;
    }
    throughput() { return this.crossTimes.length * 60 / Math.min(60, Math.max(1, this.t)); }
  }

  window.TS = { Sim, FixedController, TrafficaController, Detector, P, DIRS, PHASE_OF, SIDE, TYPES, rng, fmtHour };
})();
