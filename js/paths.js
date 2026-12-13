/* Bonus module: Dijkstra vs A* route planning on an editable city grid. */
(function () {
  'use strict';
  const COLS = 32, ROWS = 20;
  const ROAD = 0, BLD = 1, JAM = 2;
  const COST = [1, Infinity, 5];

  // Binary min-heap keyed on [f, -g] so ties favour nodes closer to the goal.
  class Heap {
    constructor() { this.a = []; }
    get size() { return this.a.length; }
    less(x, y) { return x.f < y.f || (x.f === y.f && x.g > y.g); }
    push(n) { const a = this.a; a.push(n); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (!this.less(a[i], a[p])) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } }
    pop() {
      const a = this.a, top = a[0], end = a.pop();
      if (a.length) { a[0] = end; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && this.less(a[l], a[m])) m = l; if (r < a.length && this.less(a[r], a[m])) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } }
      return top;
    }
  }

  // Returns the event log for animation plus the final path and stats.
  function search(grid, start, goal, algo, w) {
    const t0 = performance.now();
    const N = COLS * ROWS, g = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    const gx = goal % COLS, gy = (goal / COLS) | 0;
    const h = (i) => algo === 'dijkstra' ? 0 : w * (Math.abs((i % COLS) - gx) + Math.abs(((i / COLS) | 0) - gy));
    const heap = new Heap(), events = [];
    g[start] = 0; heap.push({ i: start, g: 0, f: h(start) });
    let expanded = 0, found = false;
    while (heap.size) {
      const n = heap.pop();
      if (closed[n.i] || n.g > g[n.i]) continue;
      closed[n.i] = 1; expanded++; events.push([0, n.i]);
      if (n.i === goal) { found = true; break; }
      const x = n.i % COLS, y = (n.i / COLS) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const j = ny * COLS + nx, c = COST[grid[j]];
        if (c === Infinity || closed[j]) continue;
        const ng = n.g + c;
        if (ng < g[j]) { g[j] = ng; prev[j] = n.i; heap.push({ i: j, g: ng, f: ng + h(j) }); events.push([1, j]); }
      }
    }
    const path = [];
    if (found) for (let i = goal; i !== -1; i = prev[i]) path.unshift(i);
    return { events, path, expanded, cost: found ? g[goal] : Infinity, ms: performance.now() - t0, algo, w };
  }

  function renderPaths(app) {
    const st = { grid: new Uint8Array(COLS * ROWS), start: 5 + 8 * COLS, goal: 30 + 12 * COLS, brush: BLD, w: 1, speed: 3, results: {}, anim: null, shown: null };
    city(st, 5);
    app.innerHTML = `<div class="lesson"><div class="grid">
      <div class="text"><div class="kicker">Bonus module</div><h1>Route planning with A* and Dijkstra</h1>
      <p>A smart signal manages one junction. A navigation system plans across the whole city. Here the city is a grid: dark cells are roads costing 1, <b>traffic jams</b> cost 5, and <b>buildings</b> cannot be crossed.</p>
      <p><b>Dijkstra</b> always expands the unexplored cell with the smallest cost so far, g(n). It is guaranteed to find the cheapest route, but it searches in every direction.</p>
      <p><b>A*</b> adds a guess of the remaining distance, so it expands the cell with the smallest</p>
      <div class="formula">f(n) = g(n) + w × h(n)<small>h = Manhattan distance to the goal. With w = 1, h never overestimates (each step costs at least 1), so A* is still optimal. With w &gt; 1 it is greedier: faster, but the route may cost more.</small></div>
      <div class="try"><b>Try it.</b> Drag the green start and red goal. Draw buildings or jams by dragging on the grid. Run both algorithms and compare the cells they expanded.</div>
      <div class="controls">
        <div class="ctl"><label>Brush</label><div class="seg" role="group" aria-label="Brush">${[['Building', BLD], ['Traffic jam', JAM], ['Erase', ROAD]].map(([n, v]) => `<button data-br="${v}" class="${v === BLD ? 'on' : ''}">${n}</button>`).join('')}</div></div>
        <div class="ctl"><label for="p-w">A* heuristic weight w<output id="o-w">1</output></label><input type="range" id="p-w" min="1" max="5" step="0.5" value="1"></div>
        <div class="ctl"><label for="p-sp">Animation speed<output id="o-sp">3</output></label><input type="range" id="p-sp" min="1" max="6" step="1" value="3"></div>
        <div class="presets"><button class="btn" id="p-city">New random city</button><button class="btn" id="p-clear">Clear grid</button></div>
      </div>
      <div class="pager"><a class="btn" href="#step-6">Back to head to head</a><a class="btn" href="#home">Home</a></div></div>
      <div class="stage">
        <div class="toolbar"><button class="btn go" id="p-dij">Run Dijkstra</button><button class="btn go" id="p-astar">Run A*</button><button class="btn" id="p-both">Run both</button><span class="clock" id="p-status">Ready</span></div>
        <canvas class="pgrid" id="pg" aria-label="City grid for route planning"></canvas>
        <div class="keyrow"><span><i style="background:#24272c"></i>Road, cost 1</span><span><i style="background:#c0522f"></i>Traffic jam, cost 5</span><span><i style="background:#6f7a86"></i>Building</span><span><i style="background:rgba(42,125,225,.55)"></i>Expanded</span><span><i style="background:#c9ccd1"></i>Frontier</span><span><i style="background:#ffc533"></i>Route</span></div>
        <div class="panel"><h3>Cells expanded<small>fewer means less work for the same answer</small></h3><div class="rows" id="p-rows"></div></div>
        <div class="stats2" id="p-stats"></div>
      </div></div></div>`;

    const cv = document.getElementById('pg'), g = cv.getContext('2d');
    let cell = 20;
    function fit() {
      const w = cv.clientWidth, dpr = window.devicePixelRatio || 1;
      cell = w / COLS; cv.style.height = cell * ROWS + 'px';
      cv.width = Math.round(w * dpr); cv.height = Math.round(cell * ROWS * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0); draw();
    }
    const ro = new ResizeObserver(fit); ro.observe(cv);

    function draw() {
      const s = st.shown, k = s ? s.k : 0;
      const visited = new Uint8Array(COLS * ROWS);
      if (s) for (let e = 0; e < k && e < s.r.events.length; e++) { const [t, i] = s.r.events[e]; visited[i] = t === 0 ? 2 : Math.max(visited[i], 1); }
      for (let i = 0; i < COLS * ROWS; i++) {
        const x = (i % COLS) * cell, y = ((i / COLS) | 0) * cell, c = st.grid[i];
        g.fillStyle = c === BLD ? '#6f7a86' : c === JAM ? '#c0522f' : '#24272c';
        g.fillRect(x, y, cell, cell);
        if (c !== BLD && visited[i]) { g.fillStyle = visited[i] === 2 ? 'rgba(42,125,225,.55)' : 'rgba(255,255,255,.5)'; g.fillRect(x, y, cell, cell); }
        g.strokeStyle = 'rgba(255,255,255,.06)'; g.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
      }
      if (s && k >= s.r.events.length && s.r.path.length) {
        g.strokeStyle = '#ffc533'; g.lineWidth = Math.max(3, cell * 0.28); g.lineJoin = g.lineCap = 'round'; g.beginPath();
        s.r.path.forEach((i, j) => { const x = (i % COLS + 0.5) * cell, y = (((i / COLS) | 0) + 0.5) * cell; j ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
      }
      pin(st.start, '#2bd673', 'S'); pin(st.goal, '#ff4d4d', 'G');
    }
    function pin(i, col, t) {
      const x = (i % COLS + 0.5) * cell, y = (((i / COLS) | 0) + 0.5) * cell;
      g.beginPath(); g.arc(x, y, cell * 0.42, 0, 7); g.fillStyle = col; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#0d0f12'; g.font = `800 ${Math.round(cell * 0.5)}px Overpass, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x, y + 1);
    }

    function stats() {
      const names = { dijkstra: 'Dijkstra', astar: 'A*' };
      const R = Object.values(st.results);
      const max = Math.max(1, ...R.map((r) => r.expanded));
      document.getElementById('p-rows').innerHTML = R.length ? R.map((r) => `<div class="row"><span>${names[r.algo]}</span><div class="track"><div class="fill" style="width:${(r.expanded / max) * 100}%;background:${r.algo === 'astar' ? 'var(--adapt)' : 'var(--fixed)'}"></div></div><span class="num">${r.expanded} cells</span></div>`).join('') : '<p class="note">Run an algorithm to see how much of the city it searches.</p>';
      document.getElementById('p-stats').innerHTML = R.map((r) => `<div class="tile"><span>${names[r.algo]}${r.algo === 'astar' ? ', w = ' + r.w : ''}</span><b>${r.path.length ? 'cost ' + r.cost : 'no route'}</b><em>${r.path.length ? r.path.length - 1 + ' steps, ' : ''}${r.expanded} expanded, ${r.ms.toFixed(2)} ms</em></div>`).join('');
    }

    function runAlgo(algo, animate, then) {
      cancelAnimationFrame(st.anim);
      const r = search(st.grid, st.start, st.goal, algo, st.w);
      st.results[algo] = r; stats();
      const status = document.getElementById('p-status');
      if (!animate) { st.shown = { r, k: Infinity }; draw(); return; }
      st.shown = { r, k: 0 }; st.last = algo;
      const per = [1, 2, 4, 8, 16, 40][st.speed - 1];
      const tick = () => {
        st.shown.k += per; draw();
        status.textContent = (algo === 'astar' ? 'A*' : 'Dijkstra') + ': ' + Math.min(r.events.length, st.shown.k) + ' / ' + r.events.length + ' steps';
        if (st.shown.k < r.events.length) st.anim = requestAnimationFrame(tick);
        else { status.textContent = r.path.length ? 'Route found, cost ' + r.cost : 'No route: the goal is walled off'; if (then) setTimeout(then, 500); }
      };
      tick();
    }

    // pointer editing
    let drag = null;
    const cellAt = (e) => { const b = cv.getBoundingClientRect(); const x = Math.floor((e.clientX - b.left) / cell), y = Math.floor((e.clientY - b.top) / cell); return x < 0 || y < 0 || x >= COLS || y >= ROWS ? -1 : y * COLS + x; };
    cv.addEventListener('pointerdown', (e) => {
      const i = cellAt(e); if (i < 0) return; cv.setPointerCapture(e.pointerId);
      if (i === st.start) drag = 'start'; else if (i === st.goal) drag = 'goal';
      else { drag = st.grid[i] === st.brush && st.brush !== ROAD ? ROAD : st.brush; paint(i); }
    });
    cv.addEventListener('pointermove', (e) => {
      if (drag == null) return; const i = cellAt(e); if (i < 0) return;
      if (drag === 'start' || drag === 'goal') { if (st.grid[i] !== BLD && i !== st.start && i !== st.goal) { st[drag] = i; changed(); } }
      else paint(i);
    });
    cv.addEventListener('pointerup', () => { drag = null; });
    function paint(i) { if (i === st.start || i === st.goal || st.grid[i] === drag) return; st.grid[i] = drag; changed(); }
    function changed() {
      cancelAnimationFrame(st.anim);
      // re-solve instantly so the route follows your edits
      if (st.last) { const keep = st.last; for (const a of Object.keys(st.results)) runAlgo(a, false); runAlgo(keep, false); } else draw();
    }

    app.querySelectorAll('[data-br]').forEach((b) => b.onclick = () => { st.brush = +b.dataset.br; app.querySelectorAll('[data-br]').forEach((x) => x.classList.toggle('on', x === b)); });
    const pw = document.getElementById('p-w'), psp = document.getElementById('p-sp');
    pw.oninput = () => { st.w = +pw.value; document.getElementById('o-w').textContent = st.w; if (st.results.astar) { delete st.results.astar; stats(); } };
    psp.oninput = () => { st.speed = +psp.value; document.getElementById('o-sp').textContent = st.speed; };
    document.getElementById('p-dij').onclick = () => runAlgo('dijkstra', true);
    document.getElementById('p-astar').onclick = () => runAlgo('astar', true);
    document.getElementById('p-both').onclick = () => runAlgo('dijkstra', true, () => runAlgo('astar', true));
    document.getElementById('p-city').onclick = () => { city(st, (Math.random() * 1e9) | 0); st.results = {}; st.shown = null; st.last = null; stats(); draw(); };
    document.getElementById('p-clear').onclick = () => { st.grid.fill(ROAD); st.results = {}; st.shown = null; st.last = null; stats(); draw(); };
    stats(); fit();
    runAlgo('astar', false); st.last = 'astar';

    window.addEventListener('hashchange', function off() { ro.disconnect(); cancelAnimationFrame(st.anim); window.removeEventListener('hashchange', off); });
  }

  // A city of blocks: buildings between a street grid, a few closed streets and jams.
  function city(st, seed) {
    const r = window.TS.rng(seed);
    st.grid.fill(ROAD);
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      const i = y * COLS + x, street = x % 5 === 0 || y % 4 === 0;
      if (!street && r() < 0.88) st.grid[i] = BLD;
      else if (street && r() < 0.14) st.grid[i] = r() < 0.75 ? JAM : BLD;
    }
    // jam clusters along a couple of avenues
    for (let k = 0; k < 3; k++) { const y = 4 * (1 + ((r() * 4) | 0)), x0 = (r() * (COLS - 8)) | 0; for (let x = x0; x < x0 + 7; x++) if (st.grid[y * COLS + x] !== BLD) st.grid[y * COLS + x] = JAM; }
    st.grid[st.start] = ROAD; st.grid[st.goal] = ROAD;
  }

  window.TS.renderPaths = renderPaths;
  window.TS.searchGrid = search;
})();
