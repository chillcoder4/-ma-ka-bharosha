(() => {
  "use strict";
  const $ = s => document.querySelector(s);

  /* ── DOM refs ── */
  const volRange  = $("#vol-range");
  const fill      = $("#slider-fill");
  const pct       = $("#vol-pct");
  const startBtn  = $("#start-btn");
  const logoWrap  = $("#logo-wrap");
  const controls  = $("#controls");
  const screen1   = $("#startup-screen");
  const screen2   = $("#cam-screen");
  const hint      = $("#hint");
  const cam       = $("#cam");
  const fxCanvas  = $("#fx");
  const fxCtx     = fxCanvas.getContext("2d");
  const fireSnd   = $("#fire-snd");
  const infoBtn   = $("#info-btn");
  const infoPanel = $("#info-panel");
  const closeInfo = $("#close-info");

  let vol = 0;            // 0‑1
  let camReady = false;
  let handsObj = null;
  let busy = false;       // mediapipe send lock
  const anchors = [];     // detected hand positions
  const parts = [];       // active particles
  const pool = [];        // recycled particles
  let isMobile = /Mobi|Android|iPhone/i.test(navigator.userAgent);
  let spawnRate = isMobile ? 3 : 5; // fewer particles on phone

  /* ═══════════════════════════════════════
     PHASE 1 — Volume + Start
     ═══════════════════════════════════════ */

  volRange.addEventListener("input", e => {
    const v = +e.target.value;
    vol = v / 100;
    fill.style.width = v + "%";
    pct.textContent = v + "%";
    if (v === 100) startBtn.removeAttribute("disabled");
    else startBtn.setAttribute("disabled", "true");
  }, { passive: true });

  startBtn.addEventListener("click", () => {
    /* 1. unlock + play mechanical sound */
    playStartSound();

    /* 2. unlock fire audio for later (mobile requires gesture) */
    fireSnd.volume = vol;
    fireSnd.muted = false;
    const p = fireSnd.play();        // must be inside click handler
    if (p) p.then(() => { fireSnd.pause(); fireSnd.currentTime = 0; }).catch(() => {});

    /* 3. animate */
    controls.classList.add("hide");
    logoWrap.classList.add("bounce");

    /* 4. request camera NOW (runs in parallel with animation) */
    openCamera();

    /* 5. transition after animation */
    setTimeout(() => {
      screen1.classList.remove("active");
      screen2.classList.add("active");
    }, 2200);
  });

  /* ── mechanical start sound (Web Audio — works everywhere) ── */
  function playStartSound() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const a = new AC();
    a.resume();                      // unlock on mobile
    const t = a.currentTime;

    const make = (type, f0, f1, dur, gain) => {
      const o = a.createOscillator(), g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(f1, 0.01), t + dur);
      g.gain.setValueAtTime(gain * vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g).connect(a.destination);
      o.start(t); o.stop(t + dur);
    };
    make("sine",     120,  0.01, 0.40, 1.0);   // deep thud
    make("sawtooth", 600, 100,   0.45, 0.35);  // metallic whirr
    make("square",  2000,   1,   0.08, 0.30);  // click
  }

  /* ═══════════════════════════════════════
     CAMERA
     ═══════════════════════════════════════ */
  function openCamera() {
    navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false
    }).then(stream => {
      cam.srcObject = stream;
      cam.onloadedmetadata = () => {
        cam.play();
        fxCanvas.width  = cam.videoWidth;
        fxCanvas.height = cam.videoHeight;
        camReady = true;
        initHands();     // start AI after cam is live
      };
    }).catch(e => {
      alert("Camera access denied!");
      console.error(e);
    });
  }

  /* ═══════════════════════════════════════
     MEDIAPIPE HANDS
     ═══════════════════════════════════════ */
  function initHands() {
    if (typeof Hands === "undefined") { setTimeout(initHands, 300); return; }

    handsObj = new Hands({
      locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${f}`
    });
    handsObj.setOptions({
      maxNumHands: 2,
      modelComplexity: 0,            // LITE = fastest
      minDetectionConfidence: 0.4,
      minTrackingConfidence: 0.4
    });
    handsObj.onResults(onResults);
    detectLoop();
  }

  /* throttled detection — never blocks UI */
  async function detectLoop() {
    if (!camReady || !handsObj) return;
    if (!busy) {
      busy = true;
      try { await handsObj.send({ image: cam }); } catch (_) {}
      busy = false;
    }
    setTimeout(detectLoop, isMobile ? 100 : 66);   // ~10fps mobile, ~15fps desktop
  }

  function onResults(r) {
    anchors.length = 0;
    if (r.multiHandLandmarks && r.multiHandLandmarks.length) {
      if (fireSnd.paused) {
        fireSnd.volume = vol;
        fireSnd.play().catch(() => {});
      }
      for (const lm of r.multiHandLandmarks) {
        const cx = lm[9].x * fxCanvas.width;
        const cy = lm[9].y * fxCanvas.height;
        const dx = lm[0].x - lm[12].x, dy = lm[0].y - lm[12].y;
        const d = Math.hypot(dx, dy) * fxCanvas.height;
        anchors.push({ x: cx, y: cy, s: Math.max(36, Math.min(140, d * .45)) });
      }
      hint.style.opacity = "0";
    } else {
      if (!fireSnd.paused) { fireSnd.pause(); fireSnd.currentTime = 0; }
    }
  }

  /* ═══════════════════════════════════════
     FIRE PARTICLES  (canvas overlay only)
     ═══════════════════════════════════════ */
  function mkP(x, y, sz) {
    let p = pool.pop() || {};
    p.x = x + (Math.random() - .5) * sz * .6;
    p.y = y + Math.random() * sz * .2;
    p.sz = Math.random() * sz * .26 + sz * .1;
    p.vx = (Math.random() - .5) * 2.5;
    p.vy = -(Math.random() * 4.5 + 1.5);
    p.life = 1;
    p.dec = Math.random() * .04 + .02;
    p.r = 255;
    p.g = 50 + Math.random() * 150 | 0;
    p.b = Math.random() * 35 | 0;
    return p;
  }

  function renderFire() {
    requestAnimationFrame(renderFire);
    if (!camReady) return;
    const W = fxCanvas.width, H = fxCanvas.height;

    fxCtx.clearRect(0, 0, W, H);   // transparent — video shows through

    if (!anchors.length && !parts.length) return;  // nothing to draw

    // spawn
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      for (let j = 0; j < spawnRate; j++) parts.push(mkP(a.x, a.y, a.s));
    }

    // draw + update
    fxCtx.globalCompositeOperation = "lighter";
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.x += p.vx; p.y += p.vy;
      p.sz -= .3; p.life -= p.dec;
      if (p.sz <= 0 || p.life <= 0) { pool.push(parts.splice(i, 1)[0]); continue; }
      fxCtx.globalAlpha = p.life;
      fxCtx.fillStyle = `rgb(${p.r},${p.g},${p.b})`;
      fxCtx.beginPath();
      fxCtx.arc(p.x, p.y, p.sz, 0, 6.283);
      fxCtx.fill();
    }
    fxCtx.globalAlpha = 1;
    fxCtx.globalCompositeOperation = "source-over";
  }
  renderFire();

  /* ═══════════════════════════════════════
     INFO PANEL
     ═══════════════════════════════════════ */
  infoBtn.addEventListener("click", () => infoPanel.classList.remove("panel-hidden"));
  closeInfo.addEventListener("click", () => infoPanel.classList.add("panel-hidden"));
})();
