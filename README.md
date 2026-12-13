# TRAFFICA Smart Traffic Controller Simulator

An interactive, step-by-step simulation website (Option 3: Simulation Website Clone) that mirrors the Final Year Project **"TRAFFICA: Smart Traffic Controller Design"** (Department of Electrical Engineering, ITU Lahore, 2026; Ghazia Akhtar, Aina Ahmad, Waleed Hussain; advisor Dr. Rehan Ahmed). It simulates a junction controlled by TRAFFICA's pipeline (YOLOv11n counts on an Orange Pi, UART to an STM32, adaptive green timing, RTC fallback and night mode), compares it with a fixed-time signal, shows the system architecture, and has a Node-RED style IoT dashboard. A bonus A\* vs Dijkstra route planner is kept from the first version (it is not part of the FYP).

Everything is plain HTML, CSS and JavaScript (Canvas 2D). No backend, no library.

**What comes from the report and what is simulated.** Hardware, architecture, parameters named in the report (5 s frame interval, UART 115200 bps, 4 s yellow, 35 s green default, vehicle classes, MQTT topics, cost table) are taken from the report. The report gives no wait-time measurements, so every wait, queue and throughput figure here is simulated. Values the report does not give (green-time budget, min/max green, RTC schedule hours, UART timeout) are labelled as simulator settings.

## How to run

Open `index.html` in any modern browser (double-click works), or serve the folder with any static server, for example `python -m http.server`, and visit `http://localhost:8000`.

## File structure

| File | Purpose |
|---|---|
| `index.html` | Page shell, header, footer, script includes |
| `css/style.css` | Layout and theme (light and dark) |
| `js/sim.js` | Engine: Poisson arrivals with vehicle classes, car following, signal state machine, fixed and TRAFFICA controllers, simulated YOLO detector and UART link, emergency vehicles |
| `js/render.js` | Draws the intersection, signals, cars and detection boxes on a canvas |
| `js/charts.js` | Live line charts with hover read-out, and the histogram |
| `js/app.js` | Lesson steps, system-design page, IoT dashboard, sliders, routing (`#step-1` … `#step-8`, `#system`, `#dashboard`, `#paths`), the animation loop |
| `js/paths.js` | Bonus module: grid editor, Dijkstra and A\* with a binary heap |

## The site, step by step

1. **Traffic arrives at random.** Poisson arrivals, live histogram against the Poisson pmf. Vehicles are cars, motorcycles, buses or trucks (the classes TRAFFICA's YOLO model counts).
2. **The problem: fixed-time signals.** Starts from TRAFFICA's own default timing (35 s green, 4 s yellow). Queue and degree of saturation per approach.
3. **When one side is busier.** Lopsided demand under a 50/50 split, plus Webster's offline optimum.
4. **Perception: YOLOv11n counts vehicles.** One frame per side every 5 s, boxes with confidence, miss rate and ghost boxes, and the JSON counts sent to the STM32.
5. **Control: the STM32 adaptive timing algorithm.** The FreeRTOS task pipeline and the green-time split, with a live log of each calculation.
6. **Fail-safe: RTC fallback and night mode.** Cut the UART link; after the timeout the controller uses a time-of-day schedule, and at night it flashes yellow.
7. **Emergency vehicles: a green corridor.** Two identical junctions, with and without preemption. Dispatch an ambulance and compare its delay.
8. **Head to head.** Fixed timer vs TRAFFICA on identical traffic: wait, queue, throughput, presets, speed control.

Also: **System design** (`#system`: five-layer architecture, 230 V switching chain, parts list, cost, MQTT topics, objectives, research gap, SDGs 9, 11 and 13, testing and future work), **Dashboard** (`#dashboard`: light status, vehicle counts, health, broker and database stats, live MQTT message stream), and the bonus **Route planning** (`#paths`).

## The logic, for the report

### 1. Traffic model (Poisson arrivals)
Each approach (N, S, E, W) has an arrival rate λ in vehicles per minute. Gaps between arrivals are exponential, drawn by inverse-transform sampling: `gap = −ln(1 − U) / λ`, U ~ Uniform[0, 1). The count in a window T is Poisson(λT): P(k) = (λT)^k e^(−λT) / k!, mean = variance = λT. Each vehicle is a car (62%), motorcycle (25%), bus (6%) or truck (7%); these shares are simulator assumptions. A seeded generator (mulberry32) makes runs repeatable.

Mapping to TRAFFICA: Side A is the North–South road (Panel A), Side B is East–West (Panel B). The report's prototype handles two sides of one intersection, each fed by one video.

### 2. Vehicle movement (car following)
Each vehicle has a position and speed, updated every 0.05 s. It looks at the nearest obstacle (the rear of the vehicle ahead plus a 2 m gap, or the stop line on red or yellow). Target speed is `min(v_max, √(2·b·d))` with b = 4.5 m/s². It accelerates at up to 2.5 m/s², and a stopped driver waits 0.9 s before pulling away. This gives a saturation flow of about 37 vehicles per minute of green with this traffic mix. On yellow, a vehicle too close and fast to stop carries on. Overflow beyond the map edge waits in a spill-back counter so demand is never lost.

### 3. Signal timing
Two phases: Panel A green, then Panel B green. After each green: **4 s yellow** (the yellow time in TRAFFICA's captured light-status messages), then **1 s all-red** so two greens never overlap (the report requires "no conflicting greens"; the all-red length is a simulator choice).

- **Fixed controller:** the green ends when the timer reaches its set value. Default 35 s per panel, the green-time shown in TRAFFICA's captured light-status messages.
- **Capacity and load:** c = s × g / C with C = G_A + G_B + 2 × 5 s; load x = arrivals / c. If x > 1 the queue grows without bound.
- **Webster's method:** C₀ = (1.5L + 5) / (1 − Y), L = 10 s, y = arrivals / s per side, Y = Σy; green split in proportion to y. This is the offline method TRAFFICA's live approach replaces.

### 4. Perception: simulated YOLOv11n and UART
Every **5 s** (the report's frame interval) one frame per side is processed. Each vehicle inside the 60 m camera zone is detected with probability 1 − m (miss rate m); ghost boxes are added as Poisson(f) per approach. `Detected = Binomial(n, 1 − m) + Poisson(f)`. The two side counts, `Count_A` and `Count_B`, are sent to the STM32 as a UART message (115200 bps in the report; JSON field names here are illustrative). The miss rate and ghost rate are simulated noise, not measurements of the real model. Non-vehicle classes (people) are ignored, as in the report.

### 5. TRAFFICA adaptive timing (STM32)
The report's algorithm steps: compare Count_A and Count_B, allocate green time, apply min/max limits, insert yellow, ensure safety. Simulator implementation, computed at the start of every green:

    D_A, D_B  = mean of Count_A, Count_B over the last W seconds of UART messages
    G_A = clamp( B × D_A / (D_A + D_B), G_min, G_max )      G_B likewise
    if D_A + D_B = 0: both greens = G_min

Defaults: B = 70 s (a balanced junction gets 35 s each, like the fixed plan), G_min = 10 s, G_max = 60 s, W = 80 s. **These four numbers are simulator settings; the report says only that a higher-density side gets a larger share of a green-time budget, with minimum and maximum limits.** The report treats each frame's count as the density (W = 5 s in the app). Using only the latest frame made the split swing and lost to the fixed plan at balanced traffic, so the default averages about one cycle of frames; the slider lets you see both.

### 6. RTC fallback and night mode
If no UART message has arrived for the timeout (default 15 s, a simulator value), the controller uses a time-of-day schedule from the DS3231 RTC: peak (07:30–10:00 and 17:00–20:00) 45 s / 45 s, otherwise 35 s / 35 s, and from 23:00 to 05:00 flashing yellow on both panels (vehicles treat the junction as a yield). The report describes this mechanism ("if no update is received for a threshold time, use pre-defined timing based on RTC"; reduced mode with alternating yellow at night) but gives no schedule values; the hours and plans here are illustrative.

### 7. Emergency-vehicle preemption (green corridor)
The report lists emergency detection and priority routing as **future work**, supported by the architecture, while the objectives and slides name automatic green corridors. The app therefore labels this step a simulated extension. Rule: when the detector sees an ambulance (a vehicle class in the sim) on a side whose panel is red, the green on the other side is ended immediately (yellow, then all-red), the ambulance's side gets green, and the green is held until the ambulance is no longer detected or has crossed. Metrics: the ambulance's delay at each junction (time lost vs an empty road). A corridor is this rule repeated at consecutive junctions; multi-junction coordination is outside the report's scope. Sample runs (8 seeds, 14/14 vs 8/8 veh/min, ambulance dispatched at 2:00): delay without preemption 1 to 59 s depending on when the ambulance arrives in the cycle; with preemption 1 to 23 s (the remainder is time spent queued behind vehicles already at the stop line).

### 8. Metrics
- **Average wait (delay):** time from arrival to crossing the stop line minus the free-flow time. Running average over served vehicles (ambulances are tracked separately).
- **Queue:** vehicles before the stop line moving slower than 2 m/s, plus spill-back.
- **Throughput:** vehicles crossing the stop line in the last 60 s.

### 9. Fair comparison (common random numbers)
Both junctions use the same seed, so arrival times and vehicle types are identical. Detector noise uses a separate stream, so differences in the charts come from the controller.

**Simulated results** (45 minutes, seed 7, W = 80 s, no detector noise; fixed plan 35 s / 35 s). These are simulation outputs, not TRAFFICA measurements:

| Scenario (veh/min per approach) | Fixed avg wait | TRAFFICA avg wait |
|---|---|---|
| Balanced, A 10 / B 10 | 17.5 s | 18.4 s |
| Rush hour, A 16 / B 4 | 83.5 s | 15.7 s |
| Light, 3 / 3 | 14.4 s | 15.5 s |
| Near capacity, 15 / 15 | 56.8 s | 55.1 s |

Adaptive timing wins clearly when demand is lopsided (the case TRAFFICA targets) and is roughly equal to a well-tuned fixed plan when demand is balanced or very high. At balanced traffic it is slightly worse here because its budget cycle (70 s) costs the same lost time as the fixed plan while reacting to count noise.

### What the report itself measured
Phase 1 tested control-side and AC-side circuits on Veroboard; Phase 2 tested the full system on fabricated PCBs with a university traffic light: UART messaging between Orange Pi and STM32, R/Y/G sequencing on both panels, stable isolated triac switching, MQTT publishing, the Node-RED dashboard and MongoDB logging. The report concludes that green time scales with traffic load and that empty lanes no longer hold unnecessary green. It reports no delay or throughput numbers.

### 10. Bonus: route planning (not part of TRAFFICA)
The city is a 32 × 20 grid: road cells cost 1, traffic-jam cells cost 5, buildings are impassable; moves are 4-directional.
- **Dijkstra** expands the open cell with the smallest path cost g(n). It is optimal but explores in all directions.
- **A\*** expands the cell with the smallest f(n) = g(n) + w·h(n), where h is the Manhattan distance to the goal. With w = 1, h is admissible (each step costs at least 1), so A\* returns an optimal route while usually expanding far fewer cells. With w > 1 (weighted A\*) it is greedier: faster, but no longer guaranteed optimal.
- Both use a binary min-heap priority queue. The page reports cells expanded, route cost, steps and run time.

## Limitations and possible extensions
- Straight movements only, one lane per approach, no pedestrians or turning traffic.
- The detector is a statistical model of YOLO errors, not a neural network on video. The real system runs YOLOv11n on prerecorded videos standing in for cameras.
- Emergency preemption is a simulated extension of the report's future work, and the RTC schedule values are illustrative.
- The dashboard imitates the Node-RED views and uses message formats from the report's captured logs; nothing is actually sent over MQTT.
- Extensions named in the report: live cameras, multi-junction coordination, reinforcement learning, robustness in rain, fog and low light, vehicle-to-infrastructure links.
