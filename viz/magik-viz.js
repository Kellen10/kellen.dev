/*
 * magik-viz.js — live visualization of MAGIk (Minimizing Active sensors using a
 * modified Genetic Algorithm with Improved mutation for k-coverage).
 *
 * Plain script, no dependencies. Load with <script src="magik-viz.js"></script>
 * and call window.mountMagikViz(canvasOrContainer, options).
 * In node, require() it to get { MagikCore } for headless runs.
 *
 * Port of MAGIk.py. Differences from the Python, all for browser speed/size:
 *  - Scaled down: default 260 sensors in a 200x100 field (2:1 to fit a 16:8 box),
 *    rs=20, rc=40, k=2, instead of e.g. 300 sensors / 100x100 / rs=15 / rc=30.
 *  - Coverage is sampled on a coarse grid (every `cell` units, default 5) instead
 *    of every integer point. The rate formula is unchanged:
 *    sum(min(count, k)) / (points * k).
 *  - Sensors are static, so each sensor's covered points and comm neighbors are
 *    precomputed once. Python recomputes distances per candidate; results are the same.
 *  - mutRepThreshold defaults to 20 (Python: 5) so a run lasts ~100 generations
 *    and is long enough to watch. Mutation still starts at 5% and drops 1% per step.
 *  - Field generation retries until initial fitness >= 99 (fully k-covered and
 *    connected), as main() does, but gives up after 200 tries and keeps the last field.
 *  - Seedable RNG (mulberry32) in place of Python's random module.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- RNG
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function randInt(rng, lo, hi) { // inclusive, like random.randint
    return lo + Math.floor(rng() * (hi - lo + 1));
  }
  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
  }

  // ---------------------------------------------------------------- Core
  var DEFAULTS = {
    numSensors: 260,
    width: 200,
    height: 100,
    rs: 20,              // sensing range
    rc: 40,              // communication range
    k: 2,
    cell: 5,             // coverage sample spacing (simplification)
    mutationRate: 0.05,  // starting rate, as in Python
    mutRepThreshold: 20, // Python uses 5; raised so the run is watchable
    seed: null
  };

  function MagikCore(opts) {
    var o = {};
    for (var key in DEFAULTS) o[key] = DEFAULTS[key];
    for (key in opts || {}) if (opts[key] !== undefined) o[key] = opts[key];
    this.o = o;
    this.rng = mulberry32(o.seed == null ? (Math.random() * 4294967296) >>> 0 : o.seed);
    this.newField();
  }

  // Environment setup: random static sensors in w x h (integer positions 0..w,
  // no duplicates), regenerated until the all-on field scores >= 99 like main().
  MagikCore.prototype.newField = function () {
    var o = this.o, rng = this.rng, tries = 0;
    // coverage sample points over [0,w) x [0,h)
    var px = [], py = [];
    for (var y = 0; y < o.height; y += o.cell)
      for (var x = 0; x < o.width; x += o.cell) { px.push(x); py.push(y); }
    this.px = px; this.py = py; this.P = px.length;

    do {
      tries++;
      var seen = {}, sx = [], sy = [];
      for (var i = 0; i < o.numSensors; i++) {
        var a, b;
        do { a = randInt(rng, 0, o.width); b = randInt(rng, 0, o.height); } while (seen[a + ',' + b]);
        seen[a + ',' + b] = 1; sx.push(a); sy.push(b);
      }
      this.sx = sx; this.sy = sy;
      this._precompute();
      var all = new Uint8Array(o.numSensors).fill(1);
      var f = this.evaluate(all).fitness;
    } while (f < 99 && tries < 200);

    this.fieldTries = tries;
    this.reset();
  };

  MagikCore.prototype._precompute = function () {
    var o = this.o, n = o.numSensors, rs2 = o.rs * o.rs, rc2 = o.rc * o.rc;
    var cover = [], nbr = [];
    for (var i = 0; i < n; i++) {
      var c = [];
      for (var p = 0; p < this.P; p++) {
        var dx = this.sx[i] - this.px[p], dy = this.sy[i] - this.py[p];
        if (dx * dx + dy * dy <= rs2) c.push(p);
      }
      cover.push(Int32Array.from(c));
      nbr.push([]);
    }
    for (i = 0; i < n; i++)
      for (var j = i + 1; j < n; j++) {
        var ex = this.sx[i] - this.sx[j], ey = this.sy[i] - this.sy[j];
        if (ex * ex + ey * ey <= rc2) { nbr[i].push(j); nbr[j].push(i); }
      }
    this.cover = cover;
    this.nbr = nbr.map(function (a) { return Int32Array.from(a); });
    this._grid = new Uint8Array(this.P);
    this._visited = new Uint8Array(n);
    this._stack = new Int32Array(n + 1 + nbr.reduce(function (s, a) { return s + a.length; }, 0));
  };

  // calculate_fitness + calculate_connectivity_score + add_sensor coverage.
  MagikCore.prototype.evaluate = function (active) {
    var o = this.o, n = o.numSensors, k = o.k, grid = this._grid, i, j, c;
    grid.fill(0);
    var covered = 0, count = 0, first = -1;
    for (i = 0; i < n; i++) {
      if (!active[i]) continue;
      count++; if (first < 0) first = i;
      c = this.cover[i];
      for (j = 0; j < c.length; j++) {
        if (grid[c[j]] !== k) { grid[c[j]]++; covered++; } // capped at k, as in add_sensor
      }
    }
    // connectivity: DFS from the first active sensor over active comm links
    var conn = 0, connected = 0;
    if (count > 0) {
      var vis = this._visited, st = this._stack, top = 0;
      vis.fill(0);
      st[top++] = first;
      while (top > 0) {
        var cur = st[--top];
        if (vis[cur]) continue;
        vis[cur] = 1; connected++;
        var nb = this.nbr[cur];
        for (j = 0; j < nb.length; j++) if (active[nb[j]] && !vis[nb[j]]) st[top++] = nb[j];
      }
      conn = connected / count;
    }
    var full = this.P * k;
    var kcov = covered / full;
    var inactivity = (n - count) / n;
    var connS = connected === count && count > 0 ? conn * 100 : conn; // x100 bonus
    var covS = covered === full ? kcov * 100 : kcov;                   // x100 bonus
    return {
      fitness: connS * 0.47 + covS * 0.52 + inactivity * 1,
      active: count, kcov: kcov, conn: conn,
      kCovered: covered === full, connected: count > 0 && connected === count
    };
  };

  MagikCore.prototype.reset = function () {
    var n = this.o.numSensors;
    this.best = new Uint8Array(n).fill(1);
    this.order = []; for (var i = 0; i < n; i++) this.order.push(i);
    this.bestStats = this.evaluate(this.best);
    this.mutationRate = this.o.mutationRate;
    this.gen = 0;
    this.done = false;
  };

  // mutate_sensors: flip ceil(n*rate) sensors. Picks from the shuffled full list
  // until `threshold` sensors have been turned ON, then only picks from the
  // active list (so the rest of the flips turn sensors OFF).
  MagikCore.prototype.mutate = function (active, rate) {
    var rng = this.rng, order = this.order, n = order.length;
    var num = Math.ceil(n * rate);
    var threshold = num % 2 === 0 ? num / 2 - 1 : Math.floor(num / 2);
    shuffle(order, rng);
    var activeList = [];
    for (var i = 0; i < n; i++) if (active[order[i]]) activeList.push(order[i]);
    var turnedOn = 0, s;
    for (i = 0; i < num; i++) {
      if (turnedOn < threshold) s = order[i];
      else if (activeList.length) s = activeList[randInt(rng, 0, activeList.length - 1)];
      else break;
      active[s] = active[s] ? 0 : 1;
      if (active[s]) { activeList.push(s); turnedOn++; }
      else { var at = activeList.indexOf(s); if (at >= 0) activeList.splice(at, 1); }
    }
  };

  // One generation of eval_genomes. Extreme elitism: each candidate is a mutated
  // copy of the current best, and a better candidate replaces the best immediately,
  // so later candidates in the same generation build on it.
  MagikCore.prototype.step = function () {
    if (this.done) return false;
    this.gen++;
    var n = this.o.numSensors;
    var perGen = 10 * Math.ceil(Math.log(n));
    var cand = new Uint8Array(n);
    for (var s = 0; s < perGen; s++) {
      cand.set(this.best);
      this.mutate(cand, this.mutationRate);
      var st = this.evaluate(cand);
      if (st.fitness > this.bestStats.fitness) {
        this.best = cand.slice();
        this.bestStats = st;
      }
    }
    // dynamic mutation: step down 1% every mutRepThreshold generations
    if (this.gen % this.o.mutRepThreshold === 0)
      this.mutationRate = Math.ceil((this.mutationRate - 0.01) * 100) / 100;
    if (this.mutationRate <= 0) this.done = true;
    return true;
  };

  MagikCore.prototype.runToEnd = function () { while (this.step()) {} };

  // ---------------------------------------------------------------- Rendering
  function readColors(el) {
    var cs = getComputedStyle(el);
    function v(name, fb) { var s = cs.getPropertyValue(name).trim(); return s || fb; }
    return {
      ink: v('--ink', '#141310'), muted: v('--muted', '#58544B'),
      soft: v('--soft', '#D3CEC3'), accent: v('--accent', '#B03A0C'), bg: v('--bg', '#F8F6F1')
    };
  }

  function statsText(core) {
    var b = core.bestStats;
    return 'gen ' + core.gen + ' · active ' + b.active + ' / ' + core.o.numSensors +
      ' · k-coverage ' + Math.floor(b.kcov * 100) + '%' +
      ' · connected ' + (b.connected ? 'yes' : 'no');
  }

  function mountMagikViz(target, options) {
    options = options || {};
    var container, canvas, ownCanvas = false;
    if (target.tagName === 'CANVAS') { canvas = target; container = target.parentElement || target; }
    else {
      container = target;
      canvas = document.createElement('canvas');
      canvas.style.display = 'block';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      container.appendChild(canvas);
      ownCanvas = true;
    }
    var ctx = canvas.getContext('2d');
    var genMs = options.genMs || 120;
    var restartMs = options.restartMs == null ? 3000 : options.restartMs;
    var showLinks = options.links !== false;
    var showOverlay = options.overlay !== false;
    var font = options.font || '11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    var onStats = options.onStats || null;
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    var core = new MagikCore(options);
    var colors = readColors(container);
    var W = 0, H = 0, dpr = 1;
    var running = false, visible = true, raf = 0, lastGen = 0, doneAt = 0, destroyed = false;

    function resize() {
      var r = canvas.getBoundingClientRect();
      dpr = window.devicePixelRatio || 1;
      W = Math.max(1, r.width); H = Math.max(1, r.height);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      draw();
    }

    function draw() {
      if (!W) return;
      var o = core.o;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      var pad = 8;
      var sc = Math.min((W - 2 * pad) / o.width, (H - 2 * pad) / o.height);
      var ox = (W - o.width * sc) / 2, oy = (H - o.height * sc) / 2;
      var best = core.best, n = o.numSensors, i, j;
      function X(i) { return ox + core.sx[i] * sc; }
      function Y(i) { return oy + core.sy[i] * sc; }

      ctx.save();
      ctx.beginPath(); ctx.rect(ox, oy, o.width * sc, o.height * sc); ctx.clip();
      // sensing circles (active only, very low alpha)
      ctx.globalAlpha = 0.06;
      ctx.fillStyle = colors.accent;
      ctx.beginPath();
      for (i = 0; i < n; i++) if (best[i]) {
        ctx.moveTo(X(i) + o.rs * sc, Y(i));
        ctx.arc(X(i), Y(i), o.rs * sc, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = colors.accent; ctx.lineWidth = 0.5;
      ctx.stroke();
      ctx.restore();

      // comm links between active sensors in range
      if (showLinks) {
        ctx.globalAlpha = 0.12;
        ctx.strokeStyle = colors.muted; ctx.lineWidth = 0.5;
        ctx.beginPath();
        for (i = 0; i < n; i++) if (best[i]) {
          var nb = core.nbr[i];
          for (j = 0; j < nb.length; j++) if (nb[j] > i && best[nb[j]]) {
            ctx.moveTo(X(i), Y(i)); ctx.lineTo(X(nb[j]), Y(nb[j]));
          }
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // off sensors, then active on top
      ctx.fillStyle = colors.soft;
      ctx.beginPath();
      for (i = 0; i < n; i++) if (!best[i]) { ctx.moveTo(X(i) + 1.5, Y(i)); ctx.arc(X(i), Y(i), 1.5, 0, Math.PI * 2); }
      ctx.fill();
      ctx.fillStyle = colors.accent;
      ctx.beginPath();
      for (i = 0; i < n; i++) if (best[i]) { ctx.moveTo(X(i) + 2.2, Y(i)); ctx.arc(X(i), Y(i), 2.2, 0, Math.PI * 2); }
      ctx.fill();

      var text = statsText(core);
      if (onStats) onStats(text, { gen: core.gen, total: n, done: core.done, stats: core.bestStats });
      if (showOverlay) {
        ctx.font = font;
        ctx.textBaseline = 'bottom';
        var tw = ctx.measureText(text).width;
        if (tw > W - 32) { // narrow screens: drop the connectivity note
          text = text.replace(/ · connected \w+$/, '');
          tw = ctx.measureText(text).width;
        }
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = colors.bg;
        ctx.fillRect(10, H - 30, tw + 12, 20);
        ctx.globalAlpha = 1;
        ctx.fillStyle = colors.ink;
        ctx.fillText(text, 16, H - 14);
      }
    }

    function tick(t) {
      raf = 0;
      if (!running || destroyed) return;
      if (core.done) {
        if (!doneAt) doneAt = t;
        if (t - doneAt >= restartMs) { core.newField(); doneAt = 0; lastGen = t; draw(); }
      } else if (t - lastGen >= genMs) {
        lastGen = t;
        core.step();
        draw();
      }
      raf = requestAnimationFrame(tick);
    }
    function start() {
      if (running || reduced || destroyed) return;
      running = true; lastGen = performance.now();
      raf = requestAnimationFrame(tick);
    }
    function stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf); raf = 0;
    }

    // theme changes: re-read CSS vars when class/data-theme/style changes
    var mo = new MutationObserver(function () { colors = readColors(container); draw(); });
    var moOpts = { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] };
    mo.observe(document.documentElement, moOpts);
    if (document.body) mo.observe(document.body, moOpts);
    if (container !== document.documentElement) mo.observe(container, moOpts);
    var mql = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    function onScheme() { colors = readColors(container); draw(); }
    if (mql && mql.addEventListener) mql.addEventListener('change', onScheme);

    var ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(canvas); else window.addEventListener('resize', resize);

    var io = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(function (entries) {
        visible = entries[entries.length - 1].isIntersecting;
        if (visible) start(); else stop();
      });
      io.observe(canvas);
    }

    if (reduced) core.runToEnd(); // static final state, no animation
    resize();
    if (!io) start();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);

    return {
      core: core,
      restart: function () { core.newField(); doneAt = 0; draw(); },
      destroy: function () {
        destroyed = true; stop();
        mo.disconnect(); if (io) io.disconnect();
        if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
        if (mql && mql.removeEventListener) mql.removeEventListener('change', onScheme);
        if (ownCanvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
      }
    };
  }

  root.mountMagikViz = mountMagikViz;
  root.MagikCore = MagikCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = { MagikCore: MagikCore, mountMagikViz: mountMagikViz };
})(typeof window !== 'undefined' ? window : this);
