/*
 * smamcs-viz.js
 *
 * ILLUSTRATION ONLY. This is NOT the trained SMAMCS / MAPPO policy (that
 * model no longer exists). It is a small hand-written, decentralized
 * cooperative heuristic that shows the *goal* of SMAMCS: mobile sensors
 * scattered at random spread out until every sample point in a sparse field
 * is covered by at least k sensors.
 *
 * Setup loosely follows the SIkS environment (ScenarioSimulator.py):
 *   - integer-cell field (64 x 32 here), one field of interest = whole field
 *   - disk sensing model, sensing range 10 cells, required coverage k = 2
 *   - agents move a short distance per step (SIkS MoveRange = 2; here the
 *     motion is continuous and damped so it reads smoothly on screen)
 *
 * Per-step rule for each agent (uses only local-ish information):
 *   1. attraction toward nearby sample points with coverage < k, weighted by
 *      the deficit (k - coverage) and falling off with distance
 *   2. "hold" pull toward critical points it covers (coverage <= k) that sit
 *      near the edge of its disk, so it does not abandon them
 *   3. agents whose disk is entirely over-covered are "free" and feel a
 *      long-range pull toward the nearest holes
 *   4. repulsion from neighbors that are too close (redundant overlap)
 *   4b. if coverage stalls, the least-needed agent briefly becomes a scout
 *      (ignores its hold pull and heads for the remaining holes)
 *   5. velocity damping + speed cap, so motion settles smoothly
 *
 * API: mountSmamcsViz(containerElement, options) -> { destroy() }
 * No dependencies. Also exports the simulation core for Node (module.exports).
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    width: 64,          // field size in cells (2:1 to match a 16:8 box)
    height: 32,
    sensingRange: 10,   // SIkS SenseData.SensingRange
    k: 2,               // required coverage degree
    agents: 24,
    repel: 0.85,        // neighbor repulsion radius, as a fraction of sensingRange
    spacing: 4,         // sample-point grid spacing (cells)
    maxSpeed: 0.09,     // cells per sim step
    damping: 0.86,
    stepsPerFrame: 1,
    holdMs: 3000,
    maxSteps: 2400,     // safety: restart if a run ever stalls
    trail: 10,
    seed: null
  };

  /* ---------------- RNG ---------------- */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------------- Simulation core ---------------- */
  function createSim(opts) {
    var o = {};
    for (var key in DEFAULTS) o[key] = (opts && opts[key] != null) ? opts[key] : DEFAULTS[key];
    var W = o.width, H = o.height, R = o.sensingRange, R2 = R * R, K = o.k;
    var rand = mulberry32(o.seed != null ? o.seed : (Math.random() * 1e9) | 0);

    // sample points on a coarse grid, edges included
    var pts = [];
    for (var y = 0; y <= H + 1e-9; y += o.spacing)
      for (var x = 0; x <= W + 1e-9; x += o.spacing) pts.push({ x: x, y: y, cov: 0, vis: 1 });

    var agents = [];
    var sim = {
      opts: o, points: pts, agents: agents, step: 0,
      covered: 0, done: false, rand: rand, reset: reset, tick: tick, meanSpeed: 0
    };

    function gauss() {
      var u = 1 - rand(), v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    function reset() {
      agents.length = 0;
      // random deployment: sensors scattered uniformly across the field,
      // leaving holes the agents then have to cooperate to close
      for (var i = 0; i < o.agents; i++) {
        var ax = rand() * W;
        var ay = rand() * H;
        agents.push({ x: ax, y: ay, vx: 0, vy: 0, trail: [], crit: 0, free: false });
      }
      sim.step = 0; sim.done = false;
      sim.best = -1; sim.stall = 0; sim.scout = -1; sim.lastScout = -1; sim.scoutUntil = 0;
      computeCoverage();
      for (var p = 0; p < pts.length; p++) pts[p].vis = pts[p].cov >= K ? 0 : 1;
    }

    function computeCoverage() {
      var full = 0;
      for (var p = 0; p < pts.length; p++) {
        var pt = pts[p], c = 0;
        for (var i = 0; i < agents.length; i++) {
          var dx = agents[i].x - pt.x, dy = agents[i].y - pt.y;
          if (dx * dx + dy * dy <= R2) c++;
        }
        pt.cov = c;
        if (c >= K) full++;
      }
      sim.covered = full / pts.length;
    }

    function losesCritical(ag, nx, ny) {
      for (var p = 0; p < pts.length; p++) {
        var pt = pts[p];
        if (pt.cov > K) continue;
        var dx = ag.x - pt.x, dy = ag.y - pt.y, ex = nx - pt.x, ey = ny - pt.y;
        if (dx * dx + dy * dy <= R2 && ex * ex + ey * ey > R2) return true;
      }
      return false;
    }

    function tick() {
      var n = agents.length, i, j, p;
      var fx = new Float64Array(n), fy = new Float64Array(n);
      var settle = sim.done ? 0 : 1;

      // stall breaking: if coverage has not improved for a while, the agent
      // holding the fewest critical points is released as a temporary scout
      if (!sim.done) {
        if (sim.covered > sim.best + 1e-9) { sim.best = sim.covered; sim.stall = 0; }
        else sim.stall++;
        if (sim.scout >= 0 && sim.step >= sim.scoutUntil) sim.scout = -1;
        if (sim.scout < 0 && sim.stall > 90) {
          var bestI = -1, bestC = 1e9;
          for (i = 0; i < n; i++) {
            if (i === sim.lastScout) continue;
            var c = agents[i].crit + rand() * 0.5;
            if (c < bestC) { bestC = c; bestI = i; }
          }
          sim.scout = sim.lastScout = bestI; sim.scoutUntil = sim.step + 160; sim.stall = 0;
        }
      }

      for (i = 0; i < n; i++) {
        var a = agents[i], free = true, ax = 0, ay = 0, hx = 0, hy = 0, crit = 0;
        // local terms: holes nearby + hold critical points at disk edge
        for (p = 0; p < pts.length; p++) {
          var pt = pts[p], dx = pt.x - a.x, dy = pt.y - a.y, d2 = dx * dx + dy * dy;
          if (d2 <= R2) {
            if (pt.cov <= K) {
              free = false; crit++;
              var d = Math.sqrt(d2), e = d / R;
              if (e > 0.72 && d > 1e-6) {
                var wk = (e - 0.72) / 0.28 * (pt.cov < K ? 1.6 : 0.9);
                hx += wk * dx / d; hy += wk * dy / d;
              }
            }
          } else if (pt.cov < K && d2 < 9 * R2) {
            var dd = Math.sqrt(d2), def = K - pt.cov;
            var w = def / (1 + (dd / R - 1) * (dd / R - 1) * 4);
            ax += w * dx / dd; ay += w * dy / dd;
          }
        }
        a.crit = crit;
        if (i === sim.scout) free = true; else { ax += hx; ay += hy; }
        a.free = free;
        if (free) {
          // long-range pull toward holes anywhere (stronger for closer ones)
          var gx = 0, gy = 0;
          for (p = 0; p < pts.length; p++) {
            var q = pts[p];
            if (q.cov >= K) continue;
            var qx = q.x - a.x, qy = q.y - a.y, qd = Math.sqrt(qx * qx + qy * qy) + 1e-6;
            var qw = (K - q.cov) / (qd * qd);
            gx += qw * qx / qd; gy += qw * qy / qd;
          }
          var gm = Math.sqrt(gx * gx + gy * gy);
          if (gm > 1e-9) { ax += 2.5 * gx / gm; ay += 2.5 * gy / gm; }
        }
        fx[i] += ax * 0.04; fy[i] += ay * 0.04;
      }

      // pairwise repulsion: neighbors closer than ~0.95R overlap too much
      var Rr = o.repel * R;
      for (i = 0; i < n; i++) {
        for (j = i + 1; j < n; j++) {
          var bx = agents[i].x - agents[j].x, by = agents[i].y - agents[j].y;
          var bd = Math.sqrt(bx * bx + by * by);
          if (bd < Rr) {
            if (bd < 1e-6) { bx = rand() - 0.5; by = rand() - 0.5; bd = Math.sqrt(bx * bx + by * by); }
            var rw = Math.pow(1 - bd / Rr, 2) * 0.55;
            fx[i] += rw * bx / bd; fy[i] += rw * by / bd;
            fx[j] -= rw * bx / bd; fy[j] -= rw * by / bd;
          }
        }
      }

      // integrate with damping, speed cap, boundary clamp
      var damp = sim.done ? 0.8 : o.damping, spd = 0;
      for (i = 0; i < n; i++) {
        var ag = agents[i];
        ag.vx = (ag.vx + fx[i] * settle) * damp;
        ag.vy = (ag.vy + fy[i] * settle) * damp;
        var s = Math.sqrt(ag.vx * ag.vx + ag.vy * ag.vy);
        if (s > o.maxSpeed) { ag.vx *= o.maxSpeed / s; ag.vy *= o.maxSpeed / s; s = o.maxSpeed; }
        var nx = Math.min(W, Math.max(0, ag.x + ag.vx));
        var ny = Math.min(H, Math.max(0, ag.y + ag.vy));
        // after the goal is reached, agents coast to a stop but never drift
        // off a point that would fall below k
        if (sim.done && losesCritical(ag, nx, ny)) { ag.vx = ag.vy = 0; s = 0; nx = ag.x; ny = ag.y; }
        ag.x = nx; ag.y = ny;
        spd += s;
        ag.trail.push(ag.x, ag.y);
        if (ag.trail.length > o.trail * 2) ag.trail.splice(0, 2);
      }
      sim.meanSpeed = spd / n;
      if (!sim.done) sim.step++;
      computeCoverage();
      if (sim.covered >= 1 && !sim.done) {
        sim.done = true;
      }
    }

    reset();
    return sim;
  }

  /* ---------------- Rendering ---------------- */
  function readColors(el) {
    var cs = getComputedStyle(el);
    function v(name, fb) { var s = cs.getPropertyValue(name).trim(); return s || fb; }
    return {
      ink: v('--ink', '#141310'), muted: v('--muted', '#58544B'), soft: v('--soft', '#D3CEC3'),
      accent: v('--accent', '#B03A0C'), bg: v('--bg', '#F8F6F1')
    };
  }

  function mountSmamcsViz(container, options) {
    options = options || {};
    var canvas = document.createElement('canvas');
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label',
      'Illustration: randomly scattered mobile sensors moving until every sample point is covered by at least k sensors');
    container.appendChild(canvas);
    var ctx = canvas.getContext('2d');

    var sim = createSim(options);
    var o = sim.opts;
    var colors = readColors(container);
    var cssW = 0, cssH = 0, dpr = 1;
    var visible = true, raf = 0, holdUntil = 0, destroyed = false;
    var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var reduced = !!(mq && mq.matches);
    var font = options.font || '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

    function resize() {
      var r = container.getBoundingClientRect();
      cssW = Math.max(1, r.width); cssH = Math.max(1, r.height);
      dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      draw();
    }

    function settleStatic() {
      // run headless to a settled, fully covered frame
      var guard = 0;
      while (!sim.done && guard++ < o.maxSteps) sim.tick();
      for (var i = 0; i < 120; i++) sim.tick();
      for (var p = 0; p < sim.points.length; p++) sim.points[p].vis = sim.points[p].cov >= o.k ? 0 : 1;
      for (var a = 0; a < sim.agents.length; a++) sim.agents[a].trail.length = 0;
    }

    function draw() {
      if (!cssW) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      var pad = Math.max(10, Math.min(cssW, cssH) * 0.06);
      var top = pad + 14; // room for the overlay line
      var sc = Math.min((cssW - 2 * pad) / o.width, (cssH - top - pad) / o.height);
      var ox = (cssW - o.width * sc) / 2;
      var oy = top + (cssH - top - pad - o.height * sc) / 2;
      function X(x) { return ox + x * sc; }
      function Y(y) { return oy + y * sc; }

      // sample points
      var pts = sim.points, dot = Math.max(1, sc * 0.22);
      for (var p = 0; p < pts.length; p++) {
        var pt = pts[p];
        ctx.globalAlpha = 1;
        ctx.fillStyle = colors.soft;
        ctx.beginPath(); ctx.arc(X(pt.x), Y(pt.y), dot, 0, 6.2832); ctx.fill();
        if (pt.vis > 0.01) {
          ctx.globalAlpha = 0.18 + 0.5 * pt.vis * (pt.cov === 0 ? 1 : 0.7);
          ctx.fillStyle = colors.accent;
          ctx.beginPath(); ctx.arc(X(pt.x), Y(pt.y), dot * (1 + 0.9 * pt.vis), 0, 6.2832); ctx.fill();
        }
      }

      // sensing circles
      var ag = sim.agents, i;
      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.accent;
      ctx.fillStyle = colors.accent;
      for (i = 0; i < ag.length; i++) {
        ctx.globalAlpha = 0.035;
        ctx.beginPath(); ctx.arc(X(ag[i].x), Y(ag[i].y), o.sensingRange * sc, 0, 6.2832); ctx.fill();
        ctx.globalAlpha = 0.14;
        ctx.stroke();
      }
      // trails
      ctx.lineCap = 'round';
      for (i = 0; i < ag.length; i++) {
        var t = ag[i].trail;
        if (t.length < 4) continue;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = Math.max(1, sc * 0.18);
        ctx.beginPath(); ctx.moveTo(X(t[0]), Y(t[1]));
        for (var q = 2; q < t.length; q += 2) ctx.lineTo(X(t[q]), Y(t[q + 1]));
        ctx.stroke();
      }
      // agents
      ctx.globalAlpha = 1;
      var ar = Math.max(2.5, sc * 0.55);
      for (i = 0; i < ag.length; i++) {
        ctx.beginPath(); ctx.arc(X(ag[i].x), Y(ag[i].y), ar, 0, 6.2832); ctx.fill();
      }

      // overlay
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.muted;
      ctx.font = '11px ' + font;
      ctx.textBaseline = 'alphabetic';
      var pct = Math.floor(sim.covered * 100);
      ctx.fillText('step ' + sim.step + ' · k=' + o.k + ' · covered ' + pct + '% · illustration',
        pad, pad + 6);
    }

    function frame(now) {
      raf = 0;
      if (destroyed || !visible || reduced) return;
      if (sim.done) {
        if (!holdUntil) holdUntil = now + o.holdMs;
        else if (now >= holdUntil) { holdUntil = 0; sim.reset(); }
      } else if (sim.step >= o.maxSteps) {
        sim.reset();
      }
      for (var s = 0; s < o.stepsPerFrame; s++) sim.tick();
      // ease point highlight toward its target so holes fade as they fill
      var pts = sim.points;
      for (var p = 0; p < pts.length; p++) {
        var target = pts[p].cov >= o.k ? 0 : 1;
        pts[p].vis += (target - pts[p].vis) * 0.08;
      }
      draw();
      raf = requestAnimationFrame(frame);
    }

    function start() { if (!raf && !destroyed && visible && !reduced) raf = requestAnimationFrame(frame); }
    function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

    var ro = window.ResizeObserver ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(container); else window.addEventListener('resize', resize);

    var io = window.IntersectionObserver ? new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].isIntersecting;
      if (visible) start(); else stop();
    }) : null;
    if (io) io.observe(container);

    var mo = new MutationObserver(function () { colors = readColors(container); draw(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    if (container !== document.documentElement) mo.observe(container, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

    function onMotionChange() {
      reduced = !!(mq && mq.matches);
      if (reduced) { stop(); settleStatic(); draw(); } else start();
    }
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', onMotionChange);
      else if (mq.addListener) mq.addListener(onMotionChange);
    }

    if (reduced) settleStatic();
    resize();
    start();

    return {
      destroy: function () {
        destroyed = true; stop();
        if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
        if (io) io.disconnect();
        mo.disconnect();
        if (mq) {
          if (mq.removeEventListener) mq.removeEventListener('change', onMotionChange);
          else if (mq.removeListener) mq.removeListener(onMotionChange);
        }
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createSim: createSim, mountSmamcsViz: mountSmamcsViz, DEFAULTS: DEFAULTS };
  }
  if (typeof window !== 'undefined') root.mountSmamcsViz = mountSmamcsViz;
})(typeof window !== 'undefined' ? window : this);
