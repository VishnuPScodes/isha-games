import { LEGS, LEG_STORY_START, TUNING } from './config.js';
import { $, formatKm } from './util.js';
import { game } from './state.js';
import { audio } from './audio.js';

// ===== SECTION: SEA CARD =====
// The sea crossings before legs 2, 4 and 5: an ~8 s animated title card drawn on a 2D canvas inside
// #seacard. A ship silhouette crosses a moving sea, the route runs along the bottom with a small ship
// marker, and the story-km counter rolls from the last stop to the next one. Time comes from game.seaT
// (advanced by GAME FLOW, frozen while paused); E skips (main.js). The loop stops when the card closes.

const PALETTES = {
  day:    { top: '#7d97b3', mid: '#b9c6d2', sea: '#3d566e', deep: '#1c2a3a', sun: 'rgba(255,248,230,0.9)', sunY: 0.3, ink: '#1b232c' },
  dawn:   { top: '#4c5d8c', mid: '#e8b597', sea: '#4c5068', deep: '#1f2236', sun: 'rgba(255,214,170,0.95)', sunY: 0.52, ink: '#1a1a26' },
  night:  { top: '#050914', mid: '#1b2748', sea: '#0f1a30', deep: '#050a14', sun: 'rgba(225,232,255,0.9)', sunY: 0.22, ink: '#02040a' },
  sunset: { top: '#3a3f6e', mid: '#f0a06a', sea: '#4a3a4e', deep: '#1c1622', sun: 'rgba(255,190,120,0.98)', sunY: 0.5, ink: '#140d12' },
};
const card = { canvas: null, ctx: null, km: null, skip: null, leg: 0, raf: 0, horn: false, w: 0, h: 0, dpr: 1 };

function ensureDom() {
  if (card.canvas) return;
  const root = $('seacard');
  card.canvas = document.createElement('canvas');
  card.canvas.className = 'sea-canvas';
  root.prepend(card.canvas);
  card.ctx = card.canvas.getContext('2d');
  card.km = document.createElement('div');
  card.km.id = 'seaKm';
  card.skip = document.createElement('div');
  card.skip.id = 'seaSkip';
  card.skip.innerHTML = 'Press <kbd>E</kbd> to skip';
  root.append(card.km, card.skip);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth, h = window.innerHeight;
  if (w === card.w && h === card.h && dpr === card.dpr) return;
  card.w = w; card.h = h; card.dpr = dpr;
  card.canvas.width = Math.round(w * dpr);
  card.canvas.height = Math.round(h * dpr);
}

function startSeaCard(legIndex) {
  ensureDom();
  card.leg = legIndex;
  card.horn = false;
  card.w = 0;
  cancelAnimationFrame(card.raf);
  audio.cue?.('seaWaves', true);
  const loop = () => {
    if (game.state !== 'seacard') { audio.cue?.('seaWaves', false); card.raf = 0; return; }
    draw(game.seaT);
    card.raf = requestAnimationFrame(loop);
  };
  loop();
}

function shipPath(g, x, y, s) {
  // ferry: raised bow on the right, superstructure, funnel, mast
  g.beginPath();
  g.moveTo(x - 60 * s, y - 6 * s);
  g.lineTo(x + 52 * s, y - 6 * s);
  g.lineTo(x + 66 * s, y - 15 * s);
  g.lineTo(x + 58 * s, y + 8 * s);
  g.lineTo(x - 54 * s, y + 8 * s);
  g.closePath();
  g.rect(x - 46 * s, y - 16 * s, 80 * s, 10 * s);
  g.rect(x - 36 * s, y - 25 * s, 56 * s, 9 * s);
  g.rect(x - 12 * s, y - 33 * s, 24 * s, 8 * s);
  g.rect(x - 32 * s, y - 40 * s, 10 * s, 16 * s);
  g.rect(x + 25 * s, y - 52 * s, 2 * s, 27 * s);
  g.fill();
}

function draw(t) {
  resize();
  const g = card.ctx, dpr = card.dpr, W = card.w, H = card.h;
  const D = TUNING.flow.seaCardSeconds;
  const leg = LEGS[card.leg];
  const P = PALETTES[leg.timeOfDay] || PALETTES.day;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const hy = H * 0.6;
  // sky
  let gr = g.createLinearGradient(0, 0, 0, hy);
  gr.addColorStop(0, P.top); gr.addColorStop(1, P.mid);
  g.fillStyle = gr; g.fillRect(0, 0, W, hy + 1);
  // sun or moon, low over the sea
  const sx = W * 0.72, sy = hy - H * 0.06 - P.sunY * H * 0.25;
  const sr = Math.max(14, H * 0.035);
  gr = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 7);
  gr.addColorStop(0, P.sun); gr.addColorStop(0.15, P.sun.replace(/[\d.]+\)$/, '0.35)')); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(sx - sr * 7, sy - sr * 7, sr * 14, sr * 14);
  g.fillStyle = P.sun; g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.fill();
  if (leg.timeOfDay === 'night') {
    g.fillStyle = 'rgba(255,255,255,0.75)';
    for (let i = 0; i < 90; i++) {
      const x = ((i * 9301 + 49297) % 233280) / 233280 * W, y = ((i * 4973 + 1237) % 9973) / 9973 * hy * 0.85;
      const tw = 0.6 + 0.4 * Math.sin(t * 2 + i);
      g.globalAlpha = tw * 0.8; g.fillRect(x, y, 1.3, 1.3);
    }
    g.globalAlpha = 1;
  }
  // sea
  gr = g.createLinearGradient(0, hy, 0, H);
  gr.addColorStop(0, P.sea); gr.addColorStop(1, P.deep);
  g.fillStyle = gr; g.fillRect(0, hy, W, H - hy);
  // sun glitter path
  g.fillStyle = P.sun.replace(/[\d.]+\)$/, '0.35)');
  for (let i = 0; i < 26; i++) {
    const yy = hy + 4 + i * i * 0.9, ww = (8 + i * 4) * (0.6 + 0.4 * Math.sin(t * 3 + i * 1.7));
    g.fillRect(sx - ww / 2 + Math.sin(t * 1.3 + i) * 6, yy, ww, 1.5);
  }
  // wave lines drifting left
  g.strokeStyle = 'rgba(255,255,255,0.08)';
  g.lineWidth = 1;
  for (let r = 0; r < 14; r++) {
    const y0 = hy + 10 + r * r * 2.6, amp = 1.5 + r * 0.5, speed = 18 + r * 9;
    g.beginPath();
    for (let x = 0; x <= W; x += 12) {
      const y = y0 + Math.sin((x + t * speed) * 0.02 + r) * amp;
      if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }
  // ship crossing left to right, bobbing, with a wake
  const u = Math.min(1, t / D);
  const shipX = W * (0.12 + 0.62 * u), shipY = hy + H * 0.025 + Math.sin(t * 1.7) * 2;
  const s = Math.max(0.6, H / 900);
  g.strokeStyle = 'rgba(255,255,255,0.22)';
  for (let k = 0; k < 4; k++) {
    g.beginPath();
    g.moveTo(shipX - 58 * s, shipY + 7 * s + k * 3);
    g.lineTo(shipX - 58 * s - (90 + k * 50) * s, shipY + 7 * s + k * (5 + k));
    g.stroke();
  }
  g.save();
  g.translate(shipX, shipY);
  g.rotate(Math.sin(t * 1.3) * 0.012);
  g.fillStyle = P.ink;
  shipPath(g, 0, 0, s);
  g.restore();
  if (!card.horn && t > 1.2) { card.horn = true; audio.cue?.('shipHorn'); }

  // route line along the bottom: from -> to, ship marker following progress
  const y = H * 0.86, x0 = W * 0.2, x1 = W * 0.8;
  g.strokeStyle = 'rgba(246,241,231,0.35)'; g.setLineDash([4, 6]); g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
  g.setLineDash([]);
  const e = u * u * (3 - 2 * u);
  g.strokeStyle = 'rgba(240,179,90,0.95)';
  g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + (x1 - x0) * e, y); g.stroke();
  g.fillStyle = '#f6f1e7';
  for (const xx of [x0, x1]) { g.beginPath(); g.arc(xx, y, 4, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#ffd98f';
  shipPath(g, x0 + (x1 - x0) * e, y - 7, 0.16);
  g.font = `${Math.round(13)}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(246,241,231,0.8)';
  g.textAlign = 'left'; g.fillText(leg.from, x0 - 4, y + 24);
  g.textAlign = 'right'; g.fillText(leg.stop, x1 + 4, y + 24);
  // fade in / out through black
  const fade = Math.max(1 - Math.min(1, t / 0.8), Math.min(1, Math.max(0, (t - (D - 0.8)) / 0.8)));
  if (fade > 0) { g.fillStyle = `rgba(0,0,0,${fade.toFixed(3)})`; g.fillRect(0, 0, W, H); }
  // the km counter rolls from the last stop's km to the next stop's
  const km0 = LEG_STORY_START[card.leg], km1 = km0 + leg.storyKm;
  const ku = Math.min(1, Math.max(0, (t - 1.2) / (D - 2.6)));
  const kmNow = km0 + (km1 - km0) * (1 - Math.pow(1 - ku, 3));
  card.km.textContent = `${formatKm(Math.round(kmNow))} km`;
  const op = (1 - fade).toFixed(3);
  card.km.style.opacity = card.skip.style.opacity = op;
  for (const id of ['seaText', 'seaSub']) { const el = $(id); if (el) el.style.opacity = op; }
}

export { startSeaCard };
