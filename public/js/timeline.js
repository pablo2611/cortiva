import { $, clamp, drag, time } from './util.js';
const MIN = 15, MAX = 300;

/** Línea de tiempo: arriba todo el video; abajo, el tramo ampliado con imagen y sonido. */
export class Timeline {
  constructor(el, { job, map, on }) {
    Object.assign(this, { el, job, map, on, total: job.duration, a: 0, b: 0, left: 0, span: job.duration, pos: 0 });
    el.innerHTML = `<div class="tl-over" aria-label="Todo el video"><canvas></canvas><div class="tl-marks"></div><div class="tl-sel"></div><div class="tl-view"></div><i class="tl-pos"></i></div>
      <div class="tl-ruler"></div>
      <div class="tl-track"><canvas></canvas><div class="tl-shade l"></div><div class="tl-shade r"></div><div class="tl-range" title="Arrastra para mover el clip completo"></div>
        <button type="button" class="tl-handle a" role="slider" aria-label="Inicio del clip"><span></span></button><button type="button" class="tl-handle b" role="slider" aria-label="Final del clip"><span></span></button>
        <div class="tl-head" role="slider" tabindex="0" aria-label="Posición de reproducción" aria-valuemin="0" aria-valuemax="${Math.floor(this.total)}"></div></div>`;
    const q = s => $(s, el);
    Object.assign(this, { over: q('.tl-over'), overCanvas: q('.tl-over canvas'), track: q('.tl-track'), canvas: q('.tl-track canvas'), ruler: q('.tl-ruler'), ha: q('.tl-handle.a'), hb: q('.tl-handle.b'), head: q('.tl-head'),
      range: q('.tl-range'), sl: q('.tl-shade.l'), sr: q('.tl-shade.r'), osel: q('.tl-sel'), oview: q('.tl-view'), opos: q('.tl-pos'), marks: q('.tl-marks') });
    this.image = new Image();
    this.image.onload = () => this.paint();
    if (map?.times?.length) this.image.src = `/api/jobs/${job.id}/strip.jpg?v=${map.times.length}`;
    this.watch = new ResizeObserver(() => { this.paint(); this.place(); });
    this.watch.observe(el);
    this.bind();
  }
  destroy() { this.watch.disconnect(); cancelAnimationFrame(this.frame); }
  bind() {
    const at = e => { const r = this.track.getBoundingClientRect(); return this.left + clamp((e.clientX - r.left) / r.width, 0, 1) * this.span; };
    const all = e => { const r = this.over.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * this.total; };
    const done = () => { this.fit(); this.on.commit(); };
    drag(this.ha, { move: e => this.trim('a', at(e)), end: done });
    drag(this.hb, { move: e => this.trim('b', at(e)), end: done });
    let from, base, moved;
    drag(this.range, { start: e => { from = at(e); base = this.a; moved = false; }, move: e => { const d = at(e) - from; if (moved || Math.abs(d) / this.span > .006) { moved = true; this.shift(base + d); } }, end: e => moved ? done() : this.on.seek(at(e)) });
    drag(this.head, { move: e => this.on.seek(at(e)) });
    drag(this.track, { start: e => { this.on.seek(at(e)); }, move: e => this.on.seek(at(e)) });
    drag(this.over, { start: e => { this.shift(all(e) - (this.b - this.a) / 2); this.fit(); }, move: e => { this.shift(all(e) - (this.b - this.a) / 2); this.fit(); }, end: () => this.on.commit() });
    const keys = (el, fn) => el.addEventListener('keydown', e => { const d = { ArrowRight: .5, ArrowLeft: -.5, PageUp: 10, PageDown: -10 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); fn(d); } });
    keys(this.ha, d => { this.trim('a', this.a + d); this.on.commit(); });
    keys(this.hb, d => { this.trim('b', this.b + d); this.on.commit(); });
    keys(this.head, d => this.on.seek(this.pos + d));
  }
  set(a, b) { this.a = a; this.b = b; this.fit(); }
  trim(which, t) {
    const least = Math.min(MIN, this.total), r = v => Math.round(v * 10) / 10;
    if (which === 'a') this.a = r(clamp(t, Math.max(0, this.b - MAX), this.b - least)); else this.b = Math.min(this.total, r(clamp(t, this.a + least, Math.min(this.total, this.a + MAX))));
    this.place(); this.on.change(this.a, this.b, which);
  }
  shift(a) { const n = this.b - this.a; this.a = Math.round(clamp(a, 0, this.total - n) * 10) / 10; this.b = Math.min(this.total, this.a + n); this.place(); this.on.change(this.a, this.b, 'a'); }
  fit() {
    const n = this.b - this.a;
    this.span = Math.min(this.total, Math.max(n * 1.5, 40)); this.left = clamp(this.a - (this.span - n) / 2, 0, this.total - this.span);
    this.paint(); this.place();
  }
  zoom(k) { const c = clamp(this.pos, this.left, this.left + this.span); this.span = clamp(this.span * k, Math.min(20, this.total), this.total); this.left = clamp(c - this.span / 2, 0, this.total - this.span); this.paint(); this.place(); }
  place() {
    const w = this.track.clientWidth, x = t => (t - this.left) / this.span * w, a = clamp(x(this.a), 0, w), b = clamp(x(this.b), 0, w), pc = t => 100 * t / this.total + '%';
    this.ha.style.transform = `translateX(${a}px)`; this.hb.style.transform = `translateX(${b}px)`;
    this.ha.hidden = this.a < this.left - .01; this.hb.hidden = this.b > this.left + this.span + .01;
    this.sl.style.width = a + 'px'; this.sr.style.width = w - b + 'px'; Object.assign(this.range.style, { left: a + 'px', width: Math.max(0, b - a) + 'px' });
    Object.assign(this.osel.style, { left: pc(this.a), width: pc(this.b - this.a) }); Object.assign(this.oview.style, { left: pc(this.left), width: pc(this.span) });
    for (const [h, v] of [[this.ha, this.a], [this.hb, this.b]]) { h.setAttribute('aria-valuenow', v.toFixed(1)); h.setAttribute('aria-valuetext', time(v)); h.setAttribute('aria-valuemax', Math.floor(this.total)); }
    this.playhead(this.pos);
  }
  playhead(t) {
    this.pos = t;
    const w = this.track.clientWidth, x = (t - this.left) / this.span * w;
    this.head.hidden = x < -1 || x > w + 1; this.head.style.transform = `translateX(${x}px)`; this.opos.style.transform = `translateX(${t / this.total * this.over.clientWidth}px)`;
    this.head.setAttribute('aria-valuenow', Math.round(t)); this.head.setAttribute('aria-valuetext', time(t));
  }
  highlights(list, current) { this.marks.innerHTML = list.map((h, i) => `<i class="${i === current ? 'on' : ''}" style="left:${100 * h.start / this.total}%;width:${100 * (h.end - h.start) / this.total}%"></i>`).join(''); }
  paint() { cancelAnimationFrame(this.frame); this.frame = requestAnimationFrame(() => { this.draw(this.canvas, this.left, this.span, true); this.draw(this.overCanvas, 0, this.total, false); this.ticks(); }); }
  draw(canvas, left, span, film) {
    const box = canvas.parentElement, w = box.clientWidth, h = box.clientHeight, k = Math.min(2, devicePixelRatio || 1), map = this.map;
    if (!w) return;
    canvas.width = w * k; canvas.height = h * k;
    const g = canvas.getContext('2d');
    g.scale(k, k); g.fillStyle = film ? '#17333b' : '#dcebe4'; g.fillRect(0, 0, w, h);
    const strip = film ? h * .66 : 0;
    if (film && this.image.naturalWidth) {
      const cw = strip * map.w / map.h;
      let i = 0;
      // Cada casilla está anclada al video, no a la ventana: al desplazarse no parpadea.
      const step = cw / w * span;
      for (let n = Math.floor(left / step); n * step < left + span; n++) {
        const t = (n + .5) * step;
        while (i + 1 < map.times.length && map.times[i + 1] <= t) i++;
        g.drawImage(this.image, i % map.cols * map.w, Math.floor(i / map.cols) * map.h, map.w, map.h, (n * step - left) / span * w, 0, cw + .6, strip);
      }
    }
    const wave = map?.wave;
    if (!wave?.length) return;
    const top = film ? strip : 0, room = h - top, mid = top + room / 2, gap = film ? 3 : 2;
    g.fillStyle = film ? '#7be1cd' : '#8fbfae';
    for (let x = 0; x < w; x += gap) {
      const i0 = Math.floor((left + x / w * span) / this.total * wave.length), i1 = Math.max(i0 + 1, Math.floor((left + (x + gap) / w * span) / this.total * wave.length));
      let v = 0;
      for (let i = i0; i < i1 && i < wave.length; i++) v = Math.max(v, wave[i]);
      const y = Math.max(1, v * (room - 6));
      g.fillRect(x, mid - y / 2, gap - 1, y);
    }
  }
  ticks() {
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800].find(s => this.span / s <= 9) || 3600;
    let html = '';
    for (let t = Math.ceil(this.left / step) * step; t <= this.left + this.span; t += step) { const p = 100 * (t - this.left) / this.span; if (p < 97.5) html += `<span style="left:${p}%">${time(t)}</span>`; }
    this.ruler.innerHTML = html;
  }
}
