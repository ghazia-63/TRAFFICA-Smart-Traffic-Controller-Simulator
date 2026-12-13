/* Page logic: routing, lesson steps, system page, IoT dashboard, controls, live loop. */
(function () {
  'use strict';
  const { Sim, FixedController, TrafficaController, Renderer, LineChart, histogram, fmtT, fmtHour, P, DIRS, TYPES } = window.TS;
  const $ = (s, el) => (el || document).querySelector(s);
  const app = $('#app');
  const SAT = 37; // saturation flow measured from this model's mixed traffic, vehicles per minute of green per lane
  const LOST = 10; // lost time per cycle (s): start-up + clearance, two phases
  const CLEAR = P.amber + P.allRed; // yellow + all-red after each green

  /* ---------- shared settings, kept while moving between steps ---------- */
  const S = {
    rateA: 10, rateB: 10, greenA: 35, greenB: 35,
    miss: 10, fp: 0.2,
    budget: 70, minGreen: 10, maxGreen: 60, window: 80, timeout: 15,
    hour: 12, link: true, nightMode: true,
    speed: 2, paused: false,
  };

  const CTL = {
    rate: { label: 'Arrival rate, every approach', min: 0, max: 20, step: 1, unit: ' veh/min', get: () => S.rateA, set: (v) => { S.rateA = S.rateB = v; } },
    rateA: { label: 'Side A arrivals (N and S, each)', min: 0, max: 20, step: 1, unit: ' veh/min' },
    rateB: { label: 'Side B arrivals (E and W, each)', min: 0, max: 20, step: 1, unit: ' veh/min' },
    greenA: { label: 'Fixed green, Panel A', min: 5, max: 60, step: 1, unit: ' s' },
    greenB: { label: 'Fixed green, Panel B', min: 5, max: 60, step: 1, unit: ' s' },
    miss: { label: 'YOLO miss rate', min: 0, max: 80, step: 5, unit: '%' },
    fp: { label: 'Ghost detections per frame', min: 0, max: 2, step: 0.1, unit: '' },
    budget: { label: 'Green-time budget per cycle', min: 30, max: 120, step: 5, unit: ' s' },
    minGreen: { label: 'Minimum green', min: 5, max: 30, step: 1, unit: ' s' },
    maxGreen: { label: 'Maximum green', min: 20, max: 90, step: 5, unit: ' s' },
    window: { label: 'Density window (5 s = latest frame only)', min: 5, max: 120, step: 5, unit: ' s' },
    timeout: { label: 'UART timeout before fallback', min: 5, max: 60, step: 5, unit: ' s' },
    hour: { label: 'RTC time of day at start', min: 0, max: 23.5, step: 0.5, unit: '', fmt: (v) => fmtHour(v) },
    link: { label: 'Orange Pi → STM32 UART link', toggle: true, on: 'Connected', off: 'Cut' },
    nightMode: { label: 'Night mode (flashing yellow)', toggle: true, on: 'Enabled', off: 'Disabled' },
  };

  const PRESETS = {
    Balanced: { rateA: 10, rateB: 10 },
    'Rush hour, Side A': { rateA: 16, rateB: 4 },
    'Light traffic': { rateA: 3, rateB: 3 },
    'Near capacity': { rateA: 15, rateB: 15 },
  };

  /* ---------- lesson steps ---------- */
  const STEPS = [
    {
      short: 'Random arrivals', title: 'Traffic arrives at random',
      mode: 'single', ctrl: 'fixed', controls: ['rate'], panels: ['hist'], preset: { rateA: 10, rateB: 10, greenA: 35, greenB: 35 },
      html: `<p>TRAFFICA controls one junction with two traffic panels: <b>Panel A</b> for Side A (the North–South road here) and <b>Panel B</b> for Side B (East–West). To test any controller we first need realistic traffic.</p>
      <p>Drivers do not coordinate, so vehicles reach the junction independently. The standard model is a <b>Poisson process</b> with rate λ vehicles per minute.</p>
      <div class="formula">P(k vehicles in a window T) = (λT)<sup>k</sup> e<sup>−λT</sup> / k!<small>Mean = variance = λT. The gap between vehicles is exponential with mean 1/λ.</small></div>
      <p>The simulator draws each gap with inverse-transform sampling, <code>gap = −ln(1 − U) / λ</code>, and gives each vehicle one of the classes TRAFFICA's YOLO model counts: car, motorcycle, bus or truck.</p>
      <div class="try"><b>Try it.</b> Move the arrival rate and watch the histogram settle onto the Poisson curve.</div>`,
    },
    {
      short: 'Fixed timer', title: 'The problem: fixed-time signals',
      mode: 'single', ctrl: 'fixed', controls: ['rate', 'greenA', 'greenB'], panels: ['approach', 'queueChart'], preset: { rateA: 10, rateB: 10, greenA: 35, greenB: 35 },
      html: `<p>In Lahore, Karachi and Islamabad most signals still run <b>fixed, pre-programmed cycles</b>. The Safe City Project added cameras, but for surveillance and law enforcement, not for traffic flow. Timings change only when a traffic warden intervenes.</p>
      <p>This step starts from TRAFFICA's own default timing: <b>35 s green, 4 s yellow</b> per panel, as seen in the controller's light-status messages.</p>
      <div class="formula">Cycle C = G<sub>A</sub> + G<sub>B</sub> + 2 × ${CLEAR} s<small>Capacity of an approach c = s × g / C, where s ≈ ${SAT} veh/min is the saturation flow of a moving queue in this model.</small></div>
      <p>The <b>degree of saturation</b> x = arrivals ÷ capacity. Below 1 the queue clears each cycle. Above 1 it never does.</p>
      <div class="try"><b>Try it.</b> Cut both greens to 8 s, then try 60 s. Neither fixes a road that is busier than the other.</div>`,
    },
    {
      short: 'Unbalanced demand', title: 'When one side is busier',
      mode: 'single', ctrl: 'fixed', controls: ['rateA', 'rateB', 'greenA', 'greenB'], panels: ['approach', 'queueChart'], preset: { rateA: 16, rateB: 4, greenA: 35, greenB: 35 }, webster: true,
      html: `<p>Side A now carries four times the traffic of Side B, but the timer still splits the cycle 50 / 50. Side A goes over capacity and its queue grows, while Panel B shows green to an empty road.</p>
      <p>The best a fixed plan can do is to be tuned offline, for example with <b>Webster's method</b>:</p>
      <div class="formula">C₀ = (1.5 L + 5) / (1 − Y)<small>L = lost time per cycle (${LOST} s), y = arrivals ÷ s for each side, Y = sum of y. Green is split in proportion to y.</small></div>
      <div class="try"><b>Try it.</b> Press <b>Apply Webster timing</b>, then change the traffic again. A plan tuned for 8 a.m. is wrong at 3 p.m. This is TRAFFICA's motivation: measure traffic live and retime on the spot.</div>`,
    },
    {
      short: 'YOLO counting', title: 'Perception: YOLOv11n counts vehicles',
      mode: 'single', ctrl: 'traffica', boxes: true, controls: ['miss', 'fp', 'rateA', 'rateB'], panels: ['uart', 'detect'], preset: { rateA: 12, rateB: 8 },
      html: `<p>TRAFFICA's <b>perception and intelligence layers</b> run on an <b>Orange Pi 3 LTS</b> edge computer. Two video streams, one per side, stand in for live cameras. Every <b>5 seconds</b> one frame per side goes through a pre-trained <b>YOLOv11 nano</b> model, which detects cars, buses, trucks and motorcycles and ignores other classes such as people.</p>
      <p>The per-side counts are packed into a JSON message and sent to the STM32 over <b>UART at 115200 bps</b>. The blue boxes on the map are the simulated detections from the latest frame.</p>
      <p>Real detectors miss vehicles (occlusion, rain, low light) and add ghost boxes. The simulator models each frame as:</p>
      <div class="formula">Detected = Binomial(n, 1 − m) + Poisson(f)<small>n = true vehicles in the 60 m camera zone, m = miss rate, f = ghost boxes per frame. Simulated noise, not measured from TRAFFICA's model.</small></div>
      <div class="try"><b>Try it.</b> Push the miss rate to 60% and watch the detected count fall below the truth. The controller only ever sees the detected numbers.</div>`,
    },
    {
      short: 'STM32 timing', title: 'Control: the STM32 adaptive timing algorithm',
      mode: 'single', ctrl: 'traffica', boxes: true, controls: ['budget', 'minGreen', 'maxGreen', 'window', 'rateA', 'rateB'], panels: ['rtos', 'log', 'approach'], preset: { rateA: 14, rateB: 6 },
      html: `<p>The <b>STM32F411 Black Pill</b> runs FreeRTOS tasks: <b>UART Receive</b> parses the JSON and extracts Count_A and Count_B, the <b>Traffic Manager</b> runs the timing algorithm, the <b>Output Manager</b> drives the R/Y/G pins, and a <b>Status Tx</b> task reports back. The algorithm, as described in the report:</p>
      <ul><li>Compare Count_A and Count_B.</li>
      <li>Allocate the green-time budget: the side with more vehicles gets the larger share.</li>
      <li>Apply minimum and maximum green limits, for fairness and safety.</li>
      <li>Insert the 4 s yellow phase, and never allow conflicting greens.</li></ul>
      <div class="formula">G<sub>A</sub> = clamp( B × D<sub>A</sub> / (D<sub>A</sub> + D<sub>B</sub>), G<sub>min</sub>, G<sub>max</sub> )<small>D = vehicle density per side. Defaults here (B = 70 s, so 35 / 35 when balanced, G<sub>min</sub> 10 s, G<sub>max</sub> 60 s) are simulator settings, not values from the report.</small></div>
      <p>The report treats the count from each frame as the density. In this simulator, using only the latest frame makes the split swing from side to side, so by default D is the mean count over the last 80 s of frames (about one cycle). Set the window to 5 s to use the latest frame only.</p>
      <div class="try"><b>Try it.</b> Read the calculation in the log at each switch. Set the window to 5 s and compare the queues.</div>`,
    },
    {
      short: 'Fallback & night', title: 'Fail-safe: RTC fallback and night mode',
      mode: 'single', ctrl: 'traffica', boxes: true, controls: ['link', 'hour', 'timeout', 'nightMode', 'rateA', 'rateB'], panels: ['fallback', 'log'], preset: { rateA: 4, rateB: 3, hour: 22.5, link: true },
      html: `<p>A signal must keep working when the camera side fails. TRAFFICA's STM32 has a <b>DS3231 real-time clock</b> with battery backup. If <b>no UART update arrives for a threshold time</b>, the controller stops waiting for counts and runs a <b>pre-defined timing schedule for the time of day</b>.</p>
      <p>At night, when traffic is light, it can switch to a <b>reduced mode with flashing yellow</b>, which saves energy and avoids drivers waiting at red on empty roads. Vehicles then treat the junction as a yield.</p>
      <div class="formula">No message for &gt; timeout → RTC schedule<small>Simulator schedule (illustrative, the report gives no values): peak 07:30–10:00 and 17:00–20:00 → 45 s / 45 s, day → 35 s / 35 s, night 23:00–05:00 → flashing yellow.</small></div>
      <div class="try"><b>Try it.</b> Cut the UART link and watch the controller fall back after the timeout. The clock starts at 22:30, and the simulated clock runs with the simulation, so set the start time to 23:00 to see night mode, or reconnect the link to return to adaptive timing.</div>`,
    },
    {
      short: 'Green corridor', title: 'Emergency vehicles: a green corridor',
      mode: 'corridor', controls: ['rateA', 'rateB'], panels: ['amb'], preset: { rateA: 14, rateB: 10, link: true },
      html: `<p>Congestion delays ambulances and other emergency responders. One of TRAFFICA's objectives is to <b>make green corridors possible automatically</b>, with emergency-vehicle prioritization in its stated scope. The final report lists emergency detection and priority routing as <b>future work</b>, which the architecture already supports, so this step is a simulated preview of that extension.</p>
      <p>Both junctions run TRAFFICA with the same traffic. On the right, preemption is on: when YOLO detects an ambulance in a camera zone, the STM32 ends the conflicting green (yellow, then all-red, never two greens at once), gives green to the ambulance's side and holds it until the ambulance is no longer seen.</p>
      <p>A corridor is this repeated at each junction along the route. Multi-junction coordination is outside the project's scope.</p>
      <div class="try"><b>Try it.</b> Dispatch an ambulance on either side while the other side has green. Compare its delay at the two junctions.</div>`,
    },
    {
      short: 'Head to head', title: 'Fixed timer vs TRAFFICA, head to head',
      mode: 'compare', preset: { rateA: 10, rateB: 10, greenA: 35, greenB: 35, link: true }, controls: ['rateA', 'rateB', 'greenA', 'greenB', 'budget', 'miss'], panels: ['tiles', 'charts3', 'results'], presets: true,
      html: `<p>Both junctions receive <b>exactly the same vehicles at the same moments</b>: they share one random seed (the <b>common random numbers</b> technique), so any gap in the charts comes from the controller, not from luck.</p>
      <p>Average wait is the delay per vehicle compared with driving through an empty junction. Throughput counts vehicles crossing the stop line over the last minute.</p>
      <div class="try"><b>Try it.</b> Pick <b>Rush hour, Side A</b>: the fixed timer's queue on Side A keeps growing, while TRAFFICA moves green to where the vehicles are. On <b>Balanced</b> traffic a 35 / 35 timer is already right, so expect little difference.</div>`,
    },
  ];
  const NSTEP = STEPS.length;

  /* ---------- runtime ---------- */
  let run = null;
  let raf = 0, last = 0, acc = 0;

  function makeCtl(kind, extra) {
    return kind === 'traffica'
      ? new TrafficaController(Object.assign({ budget: S.budget, minGreen: S.minGreen, maxGreen: S.maxGreen, window: S.window, timeout: S.timeout, nightMode: S.nightMode }, extra))
      : new FixedController({ greenA: S.greenA, greenB: S.greenB });
  }
  function makeSim(kind, seed, extra) {
    const sim = new Sim({ seed: seed || 7, controller: makeCtl(kind, extra), hour: S.hour, rates: { N: S.rateA, S: S.rateA, E: S.rateB, W: S.rateB } });
    sim.link = S.link;
    sim.detector.missRate = S.miss / 100; sim.detector.fpRate = S.fp;
    sim.log = [];
    return sim;
  }
  function apply(sim) {
    sim.setRates({ N: S.rateA, S: S.rateA, E: S.rateB, W: S.rateB });
    sim.detector.missRate = S.miss / 100; sim.detector.fpRate = S.fp;
    sim.link = S.link;
    if (sim.controller.kind === 'fixed') sim.controller.set({ greenA: S.greenA, greenB: S.greenB });
    else sim.controller.set({ budget: S.budget, minGreen: S.minGreen, maxGreen: S.maxGreen, window: S.window, timeout: S.timeout, nightMode: S.nightMode });
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!run) return;
    const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now;
    if (!S.paused) {
      const simDt = dt * (run.speed || S.speed);
      const h = 0.05;
      acc += simDt;
      let n = 0;
      while (acc >= h && n < 400) {
        for (const sim of run.sims) stepLogged(sim, h);
        acc -= h; n++;
        const t = run.sims[0].t;
        run.tick && run.tick(t);
        if (t - (run.lastSample || 0) >= (run.sampleEvery || 2)) { run.lastSample = t; run.sample && run.sample(t); }
      }
      if (n >= 400) acc = 0;
    }
    run.renderers.forEach((r) => r.draw());
    run.update && run.update();
  }
  function stepLogged(sim, h) {
    const before = sim.stage;
    sim.step(h);
    if (sim.log && before !== sim.stage && (sim.stage === 'amber' || sim.stage === 'flash')) {
      const why = sim.stage === 'flash' ? 'Night mode: both panels flashing yellow' : sim.controller.reason;
      sim.log.unshift(fmtT(sim.t) + '  ' + why);
      if (sim.log.length > 6) sim.log.pop();
    }
  }

  function stop() {
    if (run) { run.renderers.forEach((r) => r.destroy()); run.destroy && run.destroy(); }
    run = null; acc = 0;
  }

  /* ---------- controls ---------- */
  function ctlVal(key) { const c = CTL[key]; return c.get ? c.get() : S[key]; }
  function ctlText(key, v) { const c = CTL[key]; return c.toggle ? (v ? c.on : c.off) : c.fmt ? c.fmt(v) : v + c.unit; }
  function slider(key) {
    const c = CTL[key], v = ctlVal(key);
    if (c.toggle) return `<div class="ctl tog"><span class="lbl">${c.label}</span><button class="switch${v ? ' on' : ''}" role="switch" aria-checked="${v}" data-k="${key}" id="c-${key}">${ctlText(key, v)}</button></div>`;
    return `<div class="ctl"><label for="c-${key}">${c.label}<output id="o-${key}">${ctlText(key, v)}</output></label>
      <input type="range" id="c-${key}" data-k="${key}" min="${c.min}" max="${c.max}" step="${c.step}" value="${v}"></div>`;
  }
  function bindSliders(root, onChange) {
    root.querySelectorAll('input[type=range][data-k]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.k, c = CTL[k], v = +inp.value;
        if (c.set) c.set(v); else S[k] = v;
        $('#o-' + k).textContent = ctlText(k, v);
        onChange(k);
      });
    });
    root.querySelectorAll('button.switch[data-k]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.k; S[k] = !S[k];
        b.classList.toggle('on', S[k]); b.setAttribute('aria-checked', S[k]); b.textContent = ctlText(k, S[k]);
        onChange(k);
      });
    });
  }
  function syncSliders() {
    document.querySelectorAll('input[type=range][data-k]').forEach((inp) => {
      const k = inp.dataset.k, v = ctlVal(k);
      inp.value = v; $('#o-' + k).textContent = ctlText(k, v);
    });
  }
  function toolbar() {
    return `<div class="toolbar">
      <button class="btn" id="b-play">${S.paused ? 'Play' : 'Pause'}</button>
      <button class="btn" id="b-reset">Reset</button>
      <div class="seg" role="group" aria-label="Simulation speed">${[1, 2, 5, 10].map((x) => `<button data-sp="${x}" class="${S.speed === x ? 'on' : ''}">${x}×</button>`).join('')}</div>
      <span class="clock" id="clock">0:00</span></div>`;
  }
  function bindToolbar(reset) {
    $('#b-play').onclick = () => { S.paused = !S.paused; $('#b-play').textContent = S.paused ? 'Play' : 'Pause'; };
    $('#b-reset').onclick = reset;
    document.querySelectorAll('[data-sp]').forEach((b) => b.onclick = () => {
      S.speed = +b.dataset.sp; document.querySelectorAll('[data-sp]').forEach((x) => x.classList.toggle('on', x === b));
    });
  }
  function legend(items) { return `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}</div>`; }
  const col = (n) => window.TS.cssColor(n);

  /* ---------- home ---------- */
  function renderHome() {
    const facts = [['2', 'traffic panels, Side A and B'], ['5 s', 'YOLOv11n frame interval'], ['115200', 'bps UART, Orange Pi → STM32'], ['< PKR 92k', 'prototype cost']];
    app.innerHTML = `<section class="hero"><div class="in">
      <div><div class="eyebrow">Final Year Project · ITU Lahore · Electrical Engineering</div>
      <h1>TRAFFICA: Smart Traffic Controller</h1>
      <p>An interactive simulator of TRAFFICA, a low-cost, locally built signal controller: a YOLO camera model on an Orange Pi counts vehicles, an STM32 retimes the lights, and an IoT stack shows it all on a live dashboard.</p>
      <div class="cta"><a class="btn go" href="#step-1">Start the lessons</a><a class="btn" href="#system">System design</a><a class="btn" href="#dashboard">Live dashboard</a></div>
      <div class="facts">${facts.map(([b, s]) => `<div><b>${b}</b><span>${s}</span></div>`).join('')}</div></div>
      <canvas id="hero" aria-label="Live junction simulation with YOLO detection boxes"></canvas></div></section>
      <section class="outline"><h2>The problem</h2>
      <p class="lead">Pakistan's signals mostly run fixed, pre-programmed timers that ignore real traffic. The Safe City Project added cameras for security, not traffic flow. Congestion delays ambulances, and imported smart-traffic systems are expensive. TRAFFICA reverse-engineers that idea with locally available parts.</p>
      <h2>Eight steps from random traffic to a smart junction</h2>
      <div class="cards">${STEPS.map((s, i) => `<a class="card" href="#step-${i + 1}"><small>Step ${i + 1}</small><h3>${s.title}</h3><p>${cardLine(i)}</p></a>`).join('')}
      <a class="card" href="#system"><small>Architecture</small><h3>System design, hardware and cost</h3><p>The five layers, the parts list, the 230 V switching chain, objectives and SDGs.</p></a>
      <a class="card" href="#dashboard"><small>IoT layer</small><h3>Live monitoring dashboard</h3><p>A Node-RED style view of the MQTT topics, controller health and MongoDB logging.</p></a>
      <a class="card" href="#paths"><small>Bonus, not part of TRAFFICA</small><h3>Route planning with A* and Dijkstra</h3><p>Draw buildings and jams on a city grid and race two search algorithms.</p></a></div>
      <p class="credit">TRAFFICA by Ghazia Akhtar, Aina Ahmad and Waleed Hussain. Advisor Dr. Rehan Ahmed, co-advisor Engr. Nouman Ali. Department of Electrical Engineering, Information Technology University of the Punjab, Lahore, 2026.</p></section>`;
    const sim = makeSim('traffica', 11);
    sim.setRates({ N: 13, S: 11, E: 7, W: 6 });
    run = { sims: [sim], renderers: [new Renderer($('#hero'), sim, { boxes: true, zone: true, label: 'TRAFFICA', color: '#2a7de1' })], speed: 1.5 };
    for (let i = 0; i < 1200; i++) sim.step(0.05);
  }
  function cardLine(i) {
    return ['Model arrivals as a Poisson process and check the fit live.',
      'Run today\'s fixed 35 s timer and find where it breaks.',
      'See queues grow when one side is busier, then tune offline with Webster.',
      'YOLOv11n on the Orange Pi counts vehicles every 5 s and sends JSON over UART.',
      'Watch the STM32 split the green budget by vehicle density.',
      'Cut the camera link and see the RTC schedule and night mode take over.',
      'Dispatch an ambulance and compare a junction with and without preemption.',
      'Same traffic, fixed timer vs TRAFFICA, live wait, queue and throughput.'][i];
  }

  /* ---------- lesson step ---------- */
  function renderStep(n) {
    const st = STEPS[n - 1];
    if (st.preset) Object.assign(S, st.preset);
    if (st.mode !== 'single' || st.ctrl !== 'traffica' || !st.controls.includes('link')) S.link = true;
    const nav = `<nav class="stepnav scroll" aria-label="Lesson steps">${STEPS.map((s, i) => `<a href="#step-${i + 1}" class="${i + 1 === n ? 'on' : i + 1 < n ? 'done' : ''}"><b>${i + 1}</b>${s.short}</a>`).join('')}<a href="#system"><b>⌂</b>System design</a><a href="#dashboard"><b>◉</b>Dashboard</a></nav>`;
    const controls = st.controls.map(slider).join('') +
      (st.webster ? `<button class="btn go" id="b-web">Apply Webster timing</button><p class="note" id="web-note"></p>` : '') +
      (st.mode === 'corridor' ? `<div class="presets"><button class="btn go" data-amb="N">Dispatch ambulance on Side A</button><button class="btn go" data-amb="E">Dispatch ambulance on Side B</button></div><p class="note" id="amb-note"></p>` : '') +
      (st.presets ? `<div class="presets">${Object.keys(PRESETS).map((k) => `<button class="btn" data-pre="${k}">${k}</button>`).join('')}</div>` : '');
    const views = st.mode === 'single'
      ? `<div class="views"><div class="view"><canvas id="v0" aria-label="Junction simulation"></canvas></div></div>`
      : `<div class="views two"><div class="view"><canvas id="v0" aria-label="Left junction"></canvas></div><div class="view"><canvas id="v1" aria-label="Right junction"></canvas></div></div>`;
    app.innerHTML = `<div class="lesson">${nav}<div class="grid">
      <div class="text"><div class="kicker">Step ${n} of ${NSTEP}</div><h1>${st.title}</h1>${st.html}
        <div class="controls">${controls}</div>
        <div class="pager">${n > 1 ? `<a class="btn" href="#step-${n - 1}">Back</a>` : '<span></span>'}${n < NSTEP ? `<a class="btn go" href="#step-${n + 1}">Next: ${STEPS[n].short}</a>` : `<a class="btn go" href="#dashboard">Next: live dashboard</a>`}</div></div>
      <div class="stage">${toolbar()}${views}${st.panels.map(panelHTML).join('')}</div></div></div>`;
    startStep(st);
  }

  function panelHTML(p) {
    switch (p) {
      case 'hist': return `<div class="panel"><h3>Vehicles per 10-second window, all approaches<small id="h-stats"></small></h3>${legend([['Observed share', col('--bar')], ['Poisson prediction', col('--accent')]])}<canvas class="chart" id="hist" style="height:220px"></canvas></div>`;
      case 'approach': return `<div class="panel"><h3>Queue and load by approach<small>load = arrivals ÷ capacity, red when above 1</small></h3><div class="rows" id="rows"></div></div>`;
      case 'queueChart': return `<div class="tiles" id="tiles"></div><div class="panel"><h3>Vehicles queued, all approaches</h3><canvas class="chart" id="ch-q"></canvas></div>`;
      case 'detect': return `<div class="tiles" id="tiles"></div><div class="panel"><h3>Vehicles in camera zones: truth vs YOLO count</h3>${legend([['True count', col('--truth')], ['Detected count', col('--adapt')]])}<canvas class="chart" id="ch-d"></canvas></div>`;
      case 'uart': return `<div class="panel"><h3>Latest UART message, Orange Pi → STM32<small>115200 bps, every 5 s (field names illustrative)</small></h3><pre class="code" id="uart"></pre><div class="chips" id="classes"></div></div>`;
      case 'rtos': return `<div class="panel"><h3>STM32 FreeRTOS pipeline<small>live values from the simulated controller</small></h3><div class="rtos" id="rtos"></div></div>`;
      case 'log': return `<div class="panel"><h3>Controller decisions<small>now, then recent switches</small></h3><ul class="log" id="log"></ul></div>`;
      case 'fallback': return `<div class="tiles" id="tiles"></div>`;
      case 'amb': return `<div class="tiles" id="tiles"></div><div class="panel"><h3>Ambulance log<small>delay = time lost at this junction versus an empty road</small></h3><div id="ambtab"><p class="note">No ambulance dispatched yet.</p></div></div>`;
      case 'tiles': return `<div class="tiles" id="tiles"></div>`;
      case 'charts3': return `${legend([['Fixed timer', col('--fixed')], ['TRAFFICA', col('--adapt')]])}<div class="charts">
        <div class="panel"><h3>Average wait per vehicle<small>seconds, running average</small></h3><canvas class="chart" id="ch-w"></canvas></div>
        <div class="panel"><h3>Vehicles queued<small>all approaches</small></h3><canvas class="chart" id="ch-q"></canvas></div>
        <div class="panel"><h3>Throughput<small>vehicles per minute</small></h3><canvas class="chart" id="ch-t"></canvas></div></div>`;
      case 'results': return `<div class="panel"><h3>What the report measured, and what is simulated</h3>
        <p class="note big">The TRAFFICA report validates the prototype functionally: Phase 1 tested the control-side and 230 V actuation circuits on Veroboard, and Phase 2 tested the full system on the fabricated PCBs with a university traffic light, UART messaging, the R/Y/G sequence, and MQTT, Node-RED and MongoDB logging. It reports that green time scales with traffic load and that empty lanes no longer hold unnecessary green. It does not report wait-time measurements, so every number on this page is <b>simulated</b>.</p>
        <table class="tbl"><thead><tr><th>Scenario (veh/min per approach)</th><th>Fixed 35 / 35 s</th><th>TRAFFICA (simulated)</th></tr></thead><tbody>
        ${RESULTS.map((r) => `<tr><td>${r[0]}</td><td>${r[1]} s</td><td>${r[2]} s</td></tr>`).join('')}</tbody></table>
        <p class="note">Average wait from 45-minute headless runs of this simulator (seed 7, default settings, no detector noise). Your browser numbers will differ with run length and settings.</p></div>`;
    }
    return '';
  }
  // Filled from a headless run of this engine (see README).
  const RESULTS = [['Balanced, A 10 / B 10', '17.5', '18.4'], ['Rush hour, A 16 / B 4', '83.5', '15.7'], ['Light, 3 / 3', '14.4', '15.5'], ['Near capacity, 15 / 15', '56.8', '55.1']];

  function tile(label, value, sub, win) { return `<div class="tile${win ? ' win' : ''}"><span>${label}</span><b>${value}</b>${sub ? `<em>${sub}</em>` : ''}</div>`; }

  function startStep(st) {
    const compare = st.mode === 'compare', corridor = st.mode === 'corridor';
    let sims, renderers;
    if (compare) {
      sims = [makeSim('fixed', 21), makeSim('traffica', 21)];
      renderers = [new Renderer($('#v0'), sims[0], { label: 'Fixed timer', color: col('--fixed') }), new Renderer($('#v1'), sims[1], { label: 'TRAFFICA', color: col('--adapt'), boxes: S.miss > 0 || S.fp > 0, zone: true })];
    } else if (corridor) {
      sims = [makeSim('traffica', 31, { preempt: false }), makeSim('traffica', 31, { preempt: true })];
      renderers = [new Renderer($('#v0'), sims[0], { label: 'No preemption', color: col('--fixed'), boxes: true, zone: true }), new Renderer($('#v1'), sims[1], { label: 'Green corridor', color: col('--adapt'), boxes: true, zone: true })];
    } else {
      sims = [makeSim(st.ctrl, 7)];
      const tr = st.ctrl === 'traffica';
      renderers = [new Renderer($('#v0'), sims[0], { boxes: !!st.boxes, zone: tr, label: tr ? 'TRAFFICA' : 'Fixed timer', color: tr ? col('--adapt') : col('--fixed') })];
    }
    const charts = {};
    const two = [{ name: 'Fixed', color: col('--fixed') }, { name: 'TRAFFICA', color: col('--adapt') }];
    if ($('#ch-q')) charts.q = new LineChart($('#ch-q'), compare ? two : [{ name: 'Queued', color: col('--fixed') }], 'veh');
    if ($('#ch-w')) charts.w = new LineChart($('#ch-w'), two, 's');
    if ($('#ch-t')) charts.t = new LineChart($('#ch-t'), two, '/min');
    if ($('#ch-d')) charts.d = new LineChart($('#ch-d'), [{ name: 'True', color: col('--truth') }, { name: 'Detected', color: col('--adapt') }], 'veh');
    const allCharts = Object.values(charts);
    const ro = new ResizeObserver(() => { allCharts.forEach((c) => c.draw()); drawHist(true); });
    document.querySelectorAll('.chart').forEach((c) => ro.observe(c));

    run = {
      sims, renderers, sampleEvery: compare ? 2 : 1,
      destroy() { ro.disconnect(); },
      sample(t) {
        if (compare) {
          charts.w.push(t, sims.map((s) => s.avgDelay()));
          charts.q.push(t, sims.map((s) => s.queueTotal()));
          charts.t.push(t, sims.map((s) => s.throughput()));
        } else {
          const s = sims[0];
          if (charts.q) charts.q.push(t, [s.queueTotal()]);
          if (charts.d) charts.d.push(t, [DIRS.reduce((a, d) => a + s.detector.truth[d], 0), DIRS.reduce((a, d) => a + s.detector.counts[d], 0)]);
        }
        allCharts.forEach((c) => c.draw());
      },
    };
    let lastHist = 0, histStart = 0;
    function drawHist(force) {
      const cv = $('#hist'); if (!cv) return;
      const s = sims[0]; if (!force && s.t - lastHist < 2) return; lastHist = s.t;
      const W = 10, lam = (2 * S.rateA + 2 * S.rateB) * W / 60;
      const nW = Math.floor(s.t / W), from = Math.max(Math.ceil(histStart / W), nW - 200);
      const kmax = Math.max(8, Math.ceil(lam + 4 * Math.sqrt(lam) + 1));
      const counts = new Array(Math.max(0, nW - from)).fill(0);
      for (const a of s.arrivalLog) { const w = Math.floor(a / W) - from; if (w >= 0 && w < counts.length) counts[w]++; }
      const obs = new Array(kmax + 1).fill(0);
      counts.forEach((c) => obs[Math.min(kmax, c)]++);
      const tot = counts.length || 1;
      let pk = Math.exp(-lam); const exp = [];
      for (let k = 0; k <= kmax; k++) { exp.push(pk); pk *= lam / (k + 1); }
      histogram(cv, obs.map((x) => x / tot), exp, 'vehicles in the window');
      const mean = counts.reduce((a, b) => a + b, 0) / tot;
      const vr = counts.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, tot - 1);
      $('#h-stats').textContent = `${counts.length} windows, predicted mean ${lam.toFixed(1)}, observed mean ${mean.toFixed(1)}, variance ${vr.toFixed(1)}`;
    }

    const reset = () => {
      sims.forEach((s) => { s.clockStart = S.hour; s.reset(); s.log = []; });
      allCharts.forEach((c) => c.clear()); run.lastSample = 0; lastHist = -99; histStart = 0; drawHist(true);
    };
    bindToolbar(reset);
    bindSliders(app, (k) => {
      sims.forEach(apply);
      if (k === 'hour') reset();
      if (compare) renderers[1].opts.boxes = S.miss > 0 || S.fp > 0;
      if ($('#hist')) { histStart = Math.ceil(sims[0].t / 10) * 10; lastHist = -99; }
    });
    const web = $('#b-web');
    if (web) web.onclick = () => {
      const yA = S.rateA / SAT, yB = S.rateB / SAT, Y = yA + yB;
      if (Y >= 0.95) { $('#web-note').textContent = `Y = ${Y.toFixed(2)}: demand is at or above what any timing can serve.`; return; }
      const C = Math.min(150, Math.max(30, (1.5 * LOST + 5) / (1 - Y)));
      const G = C - 2 * CLEAR;
      S.greenA = Math.max(5, Math.round(G * yA / Y)); S.greenB = Math.max(5, Math.round(G * yB / Y));
      syncSliders(); sims.forEach(apply);
      $('#web-note').textContent = `Y = ${Y.toFixed(2)}, so C₀ = ${C.toFixed(0)} s: ${S.greenA} s Panel A, ${S.greenB} s Panel B.`;
    };
    document.querySelectorAll('[data-pre]').forEach((b) => b.onclick = () => {
      Object.assign(S, PRESETS[b.dataset.pre]); syncSliders(); sims.forEach(apply);
    });
    document.querySelectorAll('[data-amb]').forEach((b) => b.onclick = () => {
      if (sims.some((s) => s.activeAmbulance())) { $('#amb-note').textContent = 'Wait for the current ambulance to clear the junction.'; return; }
      sims.forEach((s) => s.dispatch(b.dataset.amb));
      $('#amb-note').textContent = 'Ambulance dispatched on Side ' + (b.dataset.amb === 'N' ? 'A (from the north)' : 'B (from the east)') + ' at ' + fmtT(sims[0].t) + '.';
    });
    run.update = throttle(() => { updatePanels(st, sims); drawHist(false); }, 250);
    const warm = $('#hist') ? 3600 : corridor ? 1600 : 600;
    for (let i = 0; i < warm; i++) sims.forEach((s) => stepLogged(s, 0.05));
    run.lastSample = 0;
    updatePanels(st, sims); drawHist(true);
  }

  function updatePanels(st, sims) {
    const s = sims[0];
    const clock = $('#clock'); if (clock) clock.textContent = 'Simulated ' + fmtT(s.t) + (s.controller.kind === 'traffica' ? ' · RTC ' + fmtHour(s.hour()) : '');
    const tiles = $('#tiles');
    if (st.mode === 'compare' && tiles) {
      const [f, a] = sims, wf = f.avgDelay(), wa = a.avgDelay();
      const better = wf > 0 ? Math.round((1 - wa / wf) * 100) : 0;
      tiles.innerHTML =
        tile('Avg wait, fixed', wf.toFixed(1) + ' s', f.served + ' vehicles served') +
        tile('Avg wait, TRAFFICA', wa.toFixed(1) + ' s', a.served + ' vehicles served', wa < wf) +
        tile('TRAFFICA vs fixed', (better >= 0 ? better + '% less' : -better + '% more') + ' wait', 'simulated, same arrivals', better > 0) +
        tile('Queued now', f.queueTotal() + ' vs ' + a.queueTotal(), 'fixed vs TRAFFICA');
    } else if (st.mode === 'corridor' && tiles) {
      const cur = sims.map((x) => x.activeAmbulance());
      const lastDone = sims.map((x) => [...x.ambLog].reverse().find((r) => r.delay != null));
      const fmtA = (r, c) => c ? 'en route' : r ? r.delay.toFixed(1) + ' s' : '–';
      tiles.innerHTML = tile('Ambulance delay, no preemption', fmtA(lastDone[0], cur[0]), 'latest ambulance') +
        tile('Ambulance delay, green corridor', fmtA(lastDone[1], cur[1]), 'latest ambulance', lastDone[1] && lastDone[0] && lastDone[1].delay < lastDone[0].delay) +
        tile('Avg wait, other traffic', s.avgDelay().toFixed(1) + ' vs ' + sims[1].avgDelay().toFixed(1) + ' s', 'no preemption vs corridor') +
        tile('Preemption state', sims[1].controller.preempting ? 'Active' : 'Idle', sims[1].detector.emergency ? 'ambulance detected' : 'no ambulance seen');
      const tab = $('#ambtab'), L = sims[0].ambLog;
      if (L.length) {
        tab.innerHTML = `<table class="tbl"><thead><tr><th>#</th><th>Side</th><th>Dispatched</th><th>No preemption</th><th>Green corridor</th></tr></thead><tbody>${L.map((r, i) => {
          const r2 = sims[1].ambLog[i]; const f = (x) => x && x.delay != null ? x.delay.toFixed(1) + ' s' : 'en route';
          return `<tr><td>${i + 1}</td><td>${r.dir === 'N' ? 'A' : 'B'}</td><td>${fmtT(r.born)}</td><td>${f(r)}</td><td>${f(r2)}</td></tr>`;
        }).join('')}</tbody></table>`;
      }
    } else if (tiles) {
      if (st.panels.includes('detect')) {
        const tr = DIRS.reduce((x, d) => x + s.detector.truth[d], 0), dc = DIRS.reduce((x, d) => x + s.detector.counts[d], 0);
        const ghosts = s.detector.boxes.filter((b) => b.ghost).length;
        tiles.innerHTML = tile('True vehicles in zones', tr) + tile('Detected', dc, ghosts + ' ghost' + (ghosts === 1 ? '' : 's') + ' in the last frame') + tile('Frames inferred', s.detector.frames, 'one every 5 s') + tile('Avg wait', s.avgDelay().toFixed(1) + ' s');
      } else if (st.panels.includes('fallback')) {
        const c = s.controller, age = s.uart ? s.t - s.uart.t : Infinity;
        const mode = s.stage === 'flash' ? 'Night mode' : c.mode === 'fallback' ? 'RTC fallback' : 'Adaptive';
        tiles.innerHTML = tile('Control mode', mode, s.stage === 'flash' ? 'flashing yellow' : c.mode === 'fallback' ? 'time-of-day plan' : 'from YOLO counts', mode === 'Adaptive') +
          tile('RTC time', fmtHour(s.hour()), 'DS3231, battery backed') +
          tile('Last UART message', isFinite(age) ? age.toFixed(0) + ' s ago' : 'never', S.link ? 'link connected' : 'link cut, timeout ' + S.timeout + ' s') +
          tile('Avg wait', s.avgDelay().toFixed(1) + ' s', s.served + ' vehicles served');
      } else {
        const C = S.greenA + S.greenB + 2 * CLEAR;
        tiles.innerHTML = tile('Avg wait', s.avgDelay().toFixed(1) + ' s', s.served + ' vehicles served') + tile('Queued now', s.queueTotal()) + tile('Throughput', s.throughput().toFixed(0) + '/min') + tile('Cycle length', C + ' s', s.cycles + ' cycles so far');
      }
    }
    const rows = $('#rows');
    if (rows) {
      const fixed = s.controller.kind === 'fixed';
      const names = { N: 'A · North', S: 'A · South', E: 'B · East', W: 'B · West' };
      const C = S.greenA + S.greenB + 2 * CLEAR;
      rows.innerHTML = DIRS.map((d) => {
        const q = s.queue(d), rate = d === 'N' || d === 'S' ? S.rateA : S.rateB;
        let load;
        if (fixed) { const g = d === 'N' || d === 'S' ? S.greenA : S.greenB; load = rate / (SAT * g / C); }
        else load = (S.rateA + S.rateB) / SAT;
        const hot = load > 1;
        const txt = veh(q) + (fixed ? ', load ' + load.toFixed(2) : '');
        return `<div class="row"><span>${names[d]}</span><div class="track"><div class="fill${hot ? ' hot' : ''}" style="width:${Math.min(100, q * 4)}%"></div></div><span class="num${hot ? ' hot' : ''}">${txt}</span></div>`;
      }).join('') + `<p class="note">${fixed ? 'Load uses this timing plan: capacity = ' + SAT + ' × g / C, with C = ' + C + ' s.' : 'TRAFFICA moves green to the busier side, so total demand is what matters: ' + (S.rateA + S.rateB) + ' of about ' + SAT + ' veh/min the junction can serve (load ' + ((S.rateA + S.rateB) / SAT).toFixed(2) + ').'}</p>`;
    }
    const uart = $('#uart');
    if (uart) {
      const u = s.uart;
      uart.textContent = u ? JSON.stringify({ count_a: u.count_a, count_b: u.count_b }) + '\n// received ' + (s.t - u.t).toFixed(1) + ' s ago, frame #' + s.detector.frames : 'waiting for the first frame…';
      const cl = s.detector.classes;
      $('#classes').innerHTML = ['car', 'motorcycle', 'bus', 'truck'].map((k) => `<span class="chip">${k}: <b>${cl[k]}</b></span>`).join('') + '<span class="chip off">person: ignored</span>';
    }
    const rtos = $('#rtos');
    if (rtos) {
      const c = s.controller, u = s.uart, g = c.planned();
      const lamp = (k) => { const st = s.signal(k === 0 ? 'N' : 'E'); return ['red', 'amber', 'green'].map((x) => `<i class="l ${x}${st === x || (st === 'flash' && x === 'amber') ? ' on' : ''}"></i>`).join(''); };
      rtos.innerHTML = `<div class="task"><b>UART Receive</b><span>${u ? 'Count_A ' + u.count_a + ', Count_B ' + u.count_b : 'no data'}</span></div><i class="arr">→</i>
        <div class="task"><b>Traffic Manager</b><span>green A ${g[0]} s, B ${g[1]} s<br>yellow ${P.amber} s</span></div><i class="arr">→</i>
        <div class="task"><b>Output Manager</b><span class="lamps"><em>A</em>${lamp(0)}<em>B</em>${lamp(1)}</span></div><i class="arr">→</i>
        <div class="task"><b>Status Tx</b><span>light status, health → Orange Pi → MQTT</span></div>`;
    }
    const log = $('#log');
    if (log) {
      const now = s.stage === 'flash' ? 'Night mode: flashing yellow on both panels (no UART counts)' : s.controller.reason;
      const items = ['Now: ' + now].concat(s.log.map((l) => 'Switched at ' + l));
      log.innerHTML = items.map((x) => `<li>${esc(x)}</li>`).join('');
    }
  }
  function veh(n) { return n + (n === 1 ? ' vehicle' : ' vehicles'); }
  function esc(x) { return String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function throttle(fn, ms) { let t = 0; return () => { const n = performance.now(); if (n - t > ms) { t = n; fn(); } }; }

  /* ---------- system design page ---------- */
  function renderSystem() {
    const layers = [
      ['Perception layer', 'Image frames, periodic frames', 'Two video streams (one per side) stand in for live cameras. One frame per side every 5 s.', 'p'],
      ['Intelligence layer', 'CV/ML pre-trained model, traffic count on Orange Pi', 'YOLOv11 nano on the Orange Pi 3 LTS detects cars, buses, trucks and motorcycles and counts them per side.', 'i'],
      ['Control layer', 'Dynamic signal timing, MCU signal control logic', 'STM32F411 Black Pill with FreeRTOS receives counts over UART (115200 bps), runs the adaptive timing algorithm, with DS3231 RTC fallback and night mode.', 'c'],
      ['Actuation layer', 'Traffic lights: RED | YELLOW | GREEN', '3.3 V MCU pins → 74HC573 latches (5 V) → MOC3031 optocouplers → BTA26 triacs switching the 230 V lamps.', 'a'],
      ['IoT & data layer', 'MongoDB + Node-RED, dashboard and database', 'The Orange Pi publishes light status, junction status and health over MQTT to an EMQX broker. Node-RED shows the dashboard, MongoDB stores the history.', 'd'],
    ];
    const bom = [
      ['Edge computer', 'Orange Pi 3 LTS: YOLOv11n inference, MQTT client'],
      ['Microcontroller', 'STM32F411CEU6 Black Pill, FreeRTOS firmware'],
      ['Real-time clock', 'DS3231 RTC module (time-of-day fallback)'],
      ['Logic buffering', '74HC573 octal D-type latches (3.3 V → 5 V, hold state)'],
      ['Isolation', 'MOC3031 zero-cross optocouplers'],
      ['AC switching', 'BTA26 triacs, one per lamp'],
      ['Protection', '2 A fuse, MOV 275L40 varistor, 4.7 nF snubber capacitor'],
      ['Resistors', '100 Ω, 220 Ω, 330 Ω, 360 Ω'],
      ['Power', '12 V 5 A supply, buck converter'],
      ['Other', 'OLED display, 7-pin JST connectors, three PCBs (power, control, AC switching)'],
    ];
    const cost = [['AC circuit', '3 × 4,000', '12,000'], ['Control circuit', '1', '5,000'], ['Power supply circuit', '1', '2,000'], ['PCB fabrication', '–', '10,000'], ['3D printing', '–', '8,000'], ['Orange Pi', '1', '16,000'], ['Camera', '1', '14,000'], ['Ethernet switch, 4 port', '1', '10,000'], ['Prototyping', '–', '15,000']];
    const topics = [['traffica-01/light', 'Light status', 'out'], ['traffica-01/light/config', 'Light config command and acknowledge', 'both'], ['traffica-01/junction', 'Junction status', 'out'], ['traffica-01/junction/config', 'Junction config command and acknowledge', 'both'], ['traffica-01/info', 'Controller info command and acknowledge', 'both'], ['traffica-01/health/controller', 'Microcontroller health', 'out'], ['traffica-01/health/computer', 'Computer (Orange Pi) health', 'out'], ['traffica-01/log', 'Error log', 'out']];
    app.innerHTML = `<div class="page">
      <div class="kicker">System design</div><h1>How TRAFFICA is built</h1>
      <p class="lead">TRAFFICA turns camera frames into light switching in five layers, and sends everything it does to an IoT dashboard and database. It covers all three IoT tiers: hardware, datastore and frontend.</p>

      <h2>Architecture</h2>
      <div class="arch" id="arch">
        <div class="lay p" data-l="0"><b>${layers[0][0]}</b><span>${layers[0][1]}</span></div>
        <div class="flow v"><i></i></div>
        <div class="lay i" data-l="1"><b>${layers[1][0]}</b><span>${layers[1][1]}</span></div>
        <div class="split"><div class="flow v"><i></i><em>MQTT</em></div><div class="flow v"><i></i><em>UART · Count_A, Count_B</em></div></div>
        <div class="row2"><div class="lay d" data-l="4"><b>${layers[4][0]}</b><span>${layers[4][1]}</span></div>
          <div class="col"><div class="lay c" data-l="2"><b>${layers[2][0]}</b><span>${layers[2][1]}</span></div>
          <div class="flow v"><i></i><em>dynamic pulse</em></div>
          <div class="lay a" data-l="3"><b>${layers[3][0]}</b><span>${layers[3][1]}</span></div></div></div>
        <p class="note">The STM32 also sends MCU health and light status back over UART, and the Orange Pi forwards them to MQTT. Select a layer for details.</p>
        <div class="laydet" id="laydet"></div>
      </div>

      <h2>The 230 V switching chain</h2>
      <div class="chain">${[['STM32 GPIO', '3.3 V logic'], ['74HC573 latch', '5 V, holds state'], ['MOC3031', 'optical isolation'], ['BTA26 triac', 'switches AC'], ['Traffic lamp', '230 V AC']].map(([a, b], i) => `${i ? '<i class="arr">→</i>' : ''}<div><b>${a}</b><span>${b}</span></div>`).join('')}</div>
      <p class="note">Triacs were chosen over mechanical relays for quieter, more reliable, longer-lasting switching. Each panel's RED, YELLOW and GREEN lamp has its own channel. The design was built on Veroboard first, then on separate control-side and actuation-side PCBs.</p>

      <div class="two-col">
        <div><h2>Hardware</h2><table class="tbl"><tbody>${bom.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('')}</tbody></table></div>
        <div><h2>Prototype cost</h2><table class="tbl"><thead><tr><th>Item</th><th>Qty × PKR</th><th>Total PKR</th></tr></thead><tbody>${cost.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td class="r">${c}</td></tr>`).join('')}<tr class="sum"><td>Total</td><td></td><td class="r">92,000</td></tr></tbody></table>
        <p class="note">Estimated breakdown from the report (Table 6.2).</p></div>
      </div>

      <h2>MQTT topics</h2>
      <table class="tbl"><thead><tr><th>Topic</th><th>Purpose</th><th>Direction</th></tr></thead><tbody>${topics.map(([t, p, d]) => `<tr><td><code>${t}</code></td><td>${p}</td><td>${d === 'out' ? 'Orange Pi → Node-RED' : 'Node-RED ⇄ Orange Pi'}</td></tr>`).join('')}</tbody></table>
      <p class="note">EMQX broker, Node-RED dashboard and MongoDB logging. See them live on the <a href="#dashboard">dashboard</a>.</p>

      <div class="two-col">
        <div><h2>Objectives</h2><ul class="ticks">
          <li>Reduce cost with locally available components.</li>
          <li>AI decision making from computer vision (YOLOv11 nano).</li>
          <li>Adaptive signal control from real traffic conditions.</li>
          <li>A real-time STM32 controller running FreeRTOS.</li>
          <li>Integrate IoT and computer vision, covering all three IoT layers (hardware, datastore, frontend).</li>
          <li>Visualize and monitor traffic in real time.</li>
          <li>Make automatic green corridors possible for emergency vehicles.</li>
          <li>A scalable architecture for smart-city expansion.</li></ul></div>
        <div><h2>Research gap</h2><ul class="ticks x">
          <li>Loop, IR and ultrasonic sensor networks are costly to install and maintain and give little context.</li>
          <li>Camera-based YOLO systems cover many lanes but struggle with weather and edge-processing limits.</li>
          <li>RL and fuzzy-logic signal control is mostly simulation, with little real hardware.</li>
          <li>No integrated embedded + AI + IoT design; most systems depend on the cloud and expensive central infrastructure; no scalable low-cost local solution.</li></ul></div>
      </div>

      <h2>Sustainable Development Goals</h2>
      <div class="sdg">
        <div class="s9"><b>SDG 9</b><span>Industry, innovation and infrastructure</span><p><b>9.1</b> quality, reliable, resilient infrastructure. <b>9.4</b> upgrade and retrofit infrastructure to cut emissions. The modular three-PCB design retrofits existing fixed-timer controllers.</p></div>
        <div class="s11"><b>SDG 11</b><span>Sustainable cities and communities</span><p><b>11.2</b> safe, affordable, sustainable transport for all by 2030. <b>11.6</b> lower the environmental impact of cities: less idling means less fuel and CO₂.</p></div>
        <div class="s13"><b>SDG 13</b><span>Climate action</span><p><b>13.2</b> the time-stamped MongoDB history lets planners base decisions on evidence.</p></div>
      </div>

      <h2>Testing and results</h2>
      <p>Phase 1 tested the control-side and 230 V actuation circuits separately on Veroboard. Phase 2 integrated everything on the fabricated PCBs and tested it with a standard traffic light from the university: UART messages between Orange Pi and STM32, the R/Y/G sequence on both panels, stable isolated switching, MQTT publishing, the Node-RED dashboard and MongoDB logging. The report concludes that green time scales with traffic load and that empty lanes no longer hold unnecessary green. It gives no wait-time measurements; the wait-time comparisons on this site are from the simulator.</p>
      <p><b>Future work</b> named in the report: live cameras, emergency-vehicle detection and priority routing, multi-junction coordination, robustness in rain, fog and low light, reinforcement learning, vehicle-to-infrastructure links and lower power.</p>
      <p class="credit">Team: Ghazia Akhtar (computer vision pipeline, traffic density estimation, Orange Pi backend), Aina Ahmad (AC power electronics and PCB, adaptive-timing ML, dashboard), Waleed Hussain (MCU firmware and control logic, UART protocol, control-side PCB, MQTT). Advisor Dr. Rehan Ahmed, co-advisor Engr. Nouman Ali, ITU Lahore.</p>
      <div class="pager"><a class="btn" href="#step-1">Lessons</a><a class="btn go" href="#dashboard">Live dashboard</a></div>
    </div>`;
    const det = $('#laydet');
    const show = (i) => { document.querySelectorAll('.lay').forEach((x) => x.classList.toggle('sel', +x.dataset.l === i)); det.innerHTML = `<b>${layers[i][0]}.</b> ${layers[i][2]}`; };
    document.querySelectorAll('.lay').forEach((x) => { x.tabIndex = 0; x.onclick = () => show(+x.dataset.l); x.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(+x.dataset.l); } }; });
    show(2);
  }

  /* ---------- IoT dashboard (Node-RED style) ---------- */
  function renderDashboard() {
    Object.assign(S, { rateA: 12, rateB: 7, link: true });
    app.innerHTML = `<div class="lesson"><div class="dashhead"><div><div class="kicker">IoT and data layer</div><h1>TRAFFICA live dashboard</h1>
      <p>A Node-RED style view of one simulated junction. Every panel is fed by MQTT messages in TRAFFICA's own formats, published by the Orange Pi to the EMQX broker and logged in MongoDB.</p></div>
      <div class="controls slim">${['rateA', 'rateB', 'link'].map(slider).join('')}<div class="presets"><button class="btn go" data-amb="N">Ambulance, Side A</button><button class="btn go" data-amb="E">Ambulance, Side B</button></div></div></div>
      ${toolbar()}
      <div class="dash">
        <div class="panel w-map"><h3>Junction 1 camera view</h3><canvas id="v0" class="dmap" aria-label="Junction view"></canvas></div>
        <div class="panel"><h3>Light status<small>traffica-01/light</small></h3><div id="lights" class="lights"></div></div>
        <div class="panel"><h3>Vehicle counts<small>latest YOLO frame</small></h3><div id="counts"></div></div>
        <div class="panel w2"><h3>Counts and green time<small>per side</small></h3>${legend([['Count A (vehicles)', col('--adapt')], ['Count B (vehicles)', col('--fixed')], ['Dashed: green time in seconds', col('--mute')]])}<canvas class="chart" id="ch-c"></canvas></div>
        <div class="panel"><h3>Microcontroller health<small>traffica-01/health/controller</small></h3><div id="hc" class="kv"></div></div>
        <div class="panel"><h3>Computer health<small>traffica-01/health/computer</small></h3><div id="hp" class="kv"></div></div>
        <div class="panel"><h3>EMQX broker and MongoDB</h3><div id="db" class="kv"></div></div>
        <div class="panel w2"><h3>MQTT message stream<small>newest first</small></h3><ul class="mq" id="mq"></ul></div>
      </div>
      <p class="note">Simulated. Message formats for light status and health follow the report's captured logs (Figures 5.12 and 5.13). The junction-status payload with counts is illustrative. Device names come from the report; network details are left out.</p></div>`;
    const sim = makeSim('traffica', 5, { preempt: true });
    sim.clockStart = 8.5; sim.reset();
    const renderer = new Renderer($('#v0'), sim, { boxes: true, zone: true, label: 'Junction 1', color: col('--adapt') });
    const chart = new LineChart($('#ch-c'), [{ name: 'Count A', color: col('--adapt') }, { name: 'Count B', color: col('--fixed') }, { name: 'Green A', color: col('--adapt'), dash: true }, { name: 'Green B', color: col('--fixed'), dash: true }], '');
    const ro = new ResizeObserver(() => chart.draw()); ro.observe($('#ch-c'));
    const stats = { in: 0, out: 0, docs: 0, lastHealth: -99 };
    const msgs = [];
    const now = () => { const h = sim.hour(); return { day: 12, month: 12, year: 2026, hour: Math.floor(h), minute: Math.floor((h % 1) * 60), second: Math.floor((h * 3600) % 60) }; };
    const pub = (topic, obj) => { stats.out++; stats.in++; stats.docs++; msgs.unshift([fmtHour(sim.hour()) + ':' + String(Math.floor((sim.hour() * 3600) % 60)).padStart(2, '0'), topic, JSON.stringify(obj)]); if (msgs.length > 14) msgs.pop(); };
    const onoff = (b) => (b ? 'ON' : 'OFF');
    const lightMsg = () => {
      const g = sim.controller.planned();
      [0, 1].forEach((k) => {
        const st = sim.signal(k === 0 ? 'N' : 'E');
        pub('traffica-01/light', { type: 'light-status-update', data: { 'junction-num': 1, 'light-num': k + 1, status: { red: onoff(st === 'red'), yellow: onoff(st === 'amber' || st === 'flash'), green: onoff(st === 'green') }, timings: { 'red-time': String(g[1 - k]), 'yellow-time': String(P.amber), 'green-time': String(g[k]) }, 'current-time': now() } });
      });
    };
    sim.on((type, data) => {
      if (type === 'light') lightMsg();
      else if (type === 'uart') pub('traffica-01/junction', { type: 'junction-status-update', data: { 'junction-num': 1, 'count-a': data.count_a, 'count-b': data.count_b, mode: sim.controller.mode } });
      else if (type === 'ambulance') pub('traffica-01/log', { type: 'event', data: { event: 'emergency-vehicle-cleared', side: data.dir === 'N' ? 'A' : 'B', 'delay-s': +data.delay.toFixed(1) } });
    });
    const health = () => {
      const age = sim.uart ? sim.t - sim.uart.t : 99;
      pub('traffica-01/health/controller', { type: 'microcontroller_health_update', data: { 'device-serial': 'STM32-F411', status: 'ok', 'rtc-time': now(), 'rtc-status': 'ok', 'oled-status': 'not-used', 'serial-status': S.link ? 'connected' : 'no-data', 'number-of-lights-connected': 2 } });
      pub('traffica-01/health/computer', { 'device-name': 'orangepi3-lts', broker: { status: 'connected', port: 8883, ssl: 'true', 'client-id': 'traffica-01' }, 'serial-coms': { status: S.link ? 'connected' : 'disconnected', port: '/dev/ttyS0', baudrate: 115200, 'stop-bits': 1, parity: 'N', 'start-bits': 1 }, 'number-of-junctions-connected': 1 });
      stats.lastHealth = sim.t; stats.uartAge = age;
    };
    run = {
      sims: [sim], renderers: [renderer], sampleEvery: 2,
      destroy() { ro.disconnect(); },
      tick(t) { if (t - stats.lastHealth >= 10) health(); },
      sample(t) { const u = sim.uart || { count_a: 0, count_b: 0 }; const g = sim.controller.planned(); chart.push(t, [u.count_a, u.count_b, g[0], g[1]]); chart.draw(); },
      update: throttle(() => {
        $('#clock').textContent = 'Simulated ' + fmtT(sim.t) + ' · RTC ' + fmtHour(sim.hour());
        const g = sim.controller.planned();
        $('#lights').innerHTML = [0, 1].map((k) => { const st = sim.signal(k === 0 ? 'N' : 'E'); return `<div class="lp"><div class="head">${['red', 'amber', 'green'].map((x) => `<i class="l ${x}${st === x || (st === 'flash' && x === 'amber') ? ' on' : ''}"></i>`).join('')}</div><div><b>Panel ${'AB'[k]}</b><span>green ${g[k]} s · yellow ${P.amber} s · red ${g[1 - k]} s</span></div></div>`; }).join('') +
          `<p class="note">Mode: <b>${sim.stage === 'flash' ? 'night, flashing yellow' : sim.controller.preempting ? 'green corridor (preemption)' : sim.controller.mode}</b></p>`;
        const u = sim.uart || { count_a: 0, count_b: 0 }, mx = Math.max(10, u.count_a, u.count_b);
        $('#counts').innerHTML = [['Side A', u.count_a, '--adapt'], ['Side B', u.count_b, '--fixed']].map(([n, v, c]) => `<div class="row"><span>${n}</span><div class="track"><div class="fill" style="width:${(v / mx) * 100}%;background:var(${c})"></div></div><span class="num">${v}</span></div>`).join('') +
          `<div class="chips">${['car', 'motorcycle', 'bus', 'truck', 'ambulance'].map((k) => `<span class="chip">${k}: <b>${sim.detector.classes[k]}</b></span>`).join('')}</div>`;
        const kv = (o) => Object.entries(o).map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('');
        const age = sim.uart ? sim.t - sim.uart.t : Infinity;
        $('#hc').innerHTML = kv({ 'Device serial': 'STM32-F411', Status: 'ok', 'RTC time': fmtHour(sim.hour()), 'RTC status': 'ok', 'Serial status': S.link ? 'connected' : (isFinite(age) ? 'no data ' + age.toFixed(0) + ' s' : 'no data'), 'Lights connected': 2 });
        $('#hp').innerHTML = kv({ Device: 'orangepi3-lts', Model: 'YOLOv11n', 'Frame interval': '5 s', 'Serial port': '/dev/ttyS0, 115200 8N1', 'Serial link': S.link ? 'connected' : 'disconnected', Broker: 'connected, TLS 8883' });
        $('#db').innerHTML = kv({ 'Messages in': stats.in, 'Messages out': stats.out, Topics: 8, 'MongoDB documents': stats.docs, 'Last write': msgs[0] ? msgs[0][0] : '–' });
        $('#mq').innerHTML = msgs.map(([t, tp, m]) => `<li><span class="t">${t}</span><b>${tp}</b><code>${esc(m)}</code></li>`).join('');
      }, 300),
    };
    bindToolbar(() => { sim.reset(); chart.clear(); msgs.length = 0; stats.in = stats.out = stats.docs = 0; stats.lastHealth = -99; run.lastSample = 0; });
    bindSliders(app, () => apply(sim));
    document.querySelectorAll('[data-amb]').forEach((b) => b.onclick = () => { if (!sim.activeAmbulance()) sim.dispatch(b.dataset.amb); });
    for (let i = 0; i < 1200; i++) { sim.step(0.05); run.tick(sim.t); }
    run.lastSample = 0;
  }

  /* ---------- router ---------- */
  function route() {
    stop();
    const h = (location.hash || '#home').slice(1);
    document.querySelectorAll('.links a').forEach((a) => {
      const k = a.dataset.nav;
      a.classList.toggle('on', (k === 'steps' && /^step-[1-7]$/.test(h)) || k === h);
    });
    const m = /^step-(\d)$/.exec(h);
    if (m && +m[1] >= 1 && +m[1] <= NSTEP) renderStep(+m[1]);
    else if (h === 'paths') window.TS.renderPaths(app);
    else if (h === 'system') renderSystem();
    else if (h === 'dashboard') renderDashboard();
    else renderHome();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  route();
  raf = requestAnimationFrame(loop);
})();
