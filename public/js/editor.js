import { $, $$, api, clamp, drag, esc, lasting, time, toast } from './util.js';
import { cameraAt, cropBox, mergePages, refinePages, rewrite, rows, visible } from './reel.js';
import { Timeline } from './timeline.js';

const RATIO = { '9:16': 9 / 16, '1:1': 1, '16:9': 16 / 9 };
const FORMATS = [['9:16', 'Vertical', 'TikTok, Reels, Shorts'], ['1:1', 'Cuadrado', 'Publicaciones'], ['16:9', 'Horizontal', 'YouTube'], ['original', 'Original', 'Tamaño del archivo']];
const DEFAULTS = { aspect: '9:16', res: {}, follow: true, zoom: 1, fade: true, enhance: false, cap: true, style: 'resaltado', capY: .76, capSize: 1 };

/** Editor de un clip. `work` guarda lo que la persona ajustó en cada uno. */
export class Editor {
  constructor(el, { job, map, status, onCreate }) {
    Object.assign(this, { el, job, map, status, onCreate, index: -1 });
    this.key = 'cortiva-edicion-' + job.id;
    let kept = {};
    try { kept = JSON.parse(localStorage.getItem(this.key)) || {}; } catch { /* dato ajeno */ }
    this.set = { ...DEFAULTS, ...kept.set }; this.work = kept.work || {};
    this.voice = status.dialogue && job.audio;
    this.render();
  }
  save() { clearTimeout(this.saving); this.saving = setTimeout(() => { try { localStorage.setItem(this.key, JSON.stringify({ set: this.set, work: Object.fromEntries(Object.entries(this.work).map(([k, { keys, base, ...w }]) => [k, w])) })); } catch { /* sin espacio */ } }, 300); }
  forget() { clearTimeout(this.saving); this.work = {}; localStorage.removeItem(this.key); }
  destroy() { this.asking?.focus?.abort(); this.asking?.caps?.abort(); this.timeline?.destroy(); cancelAnimationFrame(this.loop); document.removeEventListener('keydown', this.hotkeys); this.player?.pause(); this.player?.removeAttribute('src'); this.player?.load(); this.el.innerHTML = ''; }

  render() {
    const { styles } = this.status, toggle = (id, title, text) => `<label class="switch-row"><span><strong>${title}</strong><small>${text}</small></span><input type="checkbox" class="switch" id="${id}"></label>`;
    this.el.innerHTML = `<section class="panel editor" aria-labelledby="editTitle">
      <div class="panel-head"><div><span class="kicker">Edición del video</span><h3 id="editTitle">Ajusta este clip</h3></div><div class="stepper"><button type="button" id="prevClip" aria-label="Clip anterior">‹</button><span id="clipOf"></span><button type="button" id="nextClip" aria-label="Clip siguiente">›</button></div></div>
      <div class="editor-grid">
        <div class="stage"><div class="frame" id="frame"><video id="player" playsinline preload="auto" src="/api/media/${this.job.id}"></video><div class="cap" id="cap"></div><button type="button" class="big-play" id="bigPlay" aria-label="Reproducir"></button><span class="stage-note hidden" id="stageNote"></span></div></div>
        <div class="tools">
          <label class="field wide">Nombre del clip<input id="clipName" maxlength="90" autocomplete="off"></label>
          <fieldset class="wide"><legend>Formato</legend><div class="formats">${FORMATS.map(([k, n, d]) => `<button type="button" data-aspect="${k}" title="${d}"><i class="shape s${k.replace(':', '')}"></i><span><b>${n}</b><small>${k === 'original' ? `${this.job.width} × ${this.job.height}` : k}</small></span></button>`).join('')}</div></fieldset>
          <div class="tool" id="frameTool"><h4>Encuadre</h4><div class="segment"><button type="button" data-follow="1">Seguir a quien habla</button><button type="button" data-follow="">Fijo</button></div><label class="range">Acercar<input type="range" id="zoom" min="1" max="1.8" step="0.05"><output id="zoomOut"></output></label><p class="tip" id="frameTip"></p></div>
          <div class="tool"><h4>Acabado</h4><label class="field" id="resField">Resolución<select id="resolution"></select></label>${toggle('fade', 'Desvanecer al final', 'Imagen y sonido se apagan en los últimos 2 s.')}${toggle('enhance', 'Mejorar nitidez', 'Reduce el ruido. Tarda un poco más.')}</div>
          <div class="tool wide" id="capTool"><div class="tool-head"><h4>Subtítulos</h4><input type="checkbox" class="switch" id="capOn" aria-label="Poner subtítulos"></div>
            <div id="capBody"><div class="cap-options"><div class="cap-styles">${Object.entries(styles).map(([k, s]) => `<button type="button" data-style="${k}" style="--f:${s.fill};--a:${s.active || s.fill};--l:${s.line};--b:${s.box || 'transparent'}" class="${s.box ? 'boxed' : ''}"><b>${s.upper ? 'HOLA <u>QUÉ</u>' : 'Hola <u>qué</u>'}</b><small>${s.name}</small></button>`).join('')}</div>
              <label class="range">Tamaño<input type="range" id="capSize" min="0.7" max="1.4" step="0.05"></label><label class="range">Altura<input type="range" id="capY" min="0.12" max="0.9" step="0.01"></label></div>
            <div class="cap-list" id="capList" aria-label="Texto de los subtítulos"></div></div><p class="tip hidden" id="capTip"></p></div>
        </div>
      </div>
      <div class="transport"><button type="button" class="play" id="play" aria-label="Reproducir o pausar"></button><span class="clock" id="clock"></span><span class="ends">Inicio <b id="aLabel"></b> · Final <b id="bLabel"></b></span><span class="pill" id="length"></span><div class="tl-zoom"><button type="button" id="zoomOutBtn" aria-label="Alejar la línea de tiempo">−</button><button type="button" id="zoomInBtn" aria-label="Acercar la línea de tiempo">+</button></div></div>
      <div id="timeline"></div>
      <div class="create-row"><p class="tip">Arrastra los extremos para recortar, de 15 segundos a 5 minutos. <kbd>Espacio</kbd> reproduce; <kbd>I</kbd> y <kbd>O</kbd> marcan inicio y final.</p><button type="button" class="primary-btn big" id="createClip">Crear este clip</button></div>
    </section>`;
    this.player = $('#player', this.el); this.frameEl = $('#frame', this.el); this.capEl = $('#cap', this.el);
    this.timeline = new Timeline($('#timeline', this.el), { job: this.job, map: this.map, on: { seek: t => this.seek(t), commit: () => this.commit(),
      change: (a, b, which) => { Object.assign(this.w, { start: a, end: b }); this.labels(); this.seek(which === 'a' ? a : b - .05, true); } } });
    this.bind(); this.settings();
    const tick = () => { this.loop = requestAnimationFrame(tick); this.tick(); };
    tick();
  }
  bind() {
    const q = s => $(s, this.el), p = this.player, put = (k, v) => { this.set[k] = v; this.settings(); this.save(); };
    q('#prevClip').onclick = () => this.open((this.index - 1 + this.job.highlights.length) % this.job.highlights.length);
    q('#nextClip').onclick = () => this.open((this.index + 1) % this.job.highlights.length);
    q('#clipName').oninput = e => { this.w.title = e.target.value; this.save(); };
    $$('[data-aspect]', this.el).forEach(b => b.onclick = () => { put('aspect', b.dataset.aspect); this.ask(); });
    $$('[data-follow]', this.el).forEach(b => b.onclick = () => { if (this.set.follow && !b.dataset.follow) this.hold(); put('follow', !!b.dataset.follow); this.ask(); });
    $$('[data-style]', this.el).forEach(b => b.onclick = () => put('style', b.dataset.style));
    q('#resolution').onchange = e => put('res', { ...this.set.res, [this.set.aspect]: e.target.value });
    q('#zoom').oninput = e => put('zoom', +e.target.value); q('#zoom').onchange = () => this.ask();
    q('#capSize').oninput = e => put('capSize', +e.target.value); q('#capY').oninput = e => put('capY', +e.target.value);
    q('#fade').onchange = e => put('fade', e.target.checked); q('#enhance').onchange = e => put('enhance', e.target.checked);
    q('#capOn').onchange = e => { put('cap', e.target.checked); this.ask(); };
    q('#zoomInBtn').onclick = () => this.timeline.zoom(.6); q('#zoomOutBtn').onclick = () => this.timeline.zoom(1 / .6);
    q('#play').onclick = q('#bigPlay').onclick = () => this.toggle();
    q('#createClip').onclick = () => this.onCreate(this.payload());
    p.onplay = p.onpause = () => this.el.firstElementChild?.classList.toggle('playing', !p.paused);
    p.onseeked = () => { if (this.next != null) { const t = this.next; this.next = null; p.currentTime = t; } };
    p.onloadedmetadata = () => { this.settings(); if (this.w) this.seek(this.w.start); };
    p.onerror = () => { if (p.getAttribute('src')) this.note('Tu navegador no puede reproducir este formato, pero el clip se creará bien.'); };
    // Mover la imagen con el dedo pasa el encuadre a fijo.
    let from;
    drag(this.frameEl, { start: e => { if (e.target.closest('button') || this.set.aspect === 'original') return false; const [cx, cy] = this.point(); from = { x: e.clientX, y: e.clientY, cx, cy, moved: false }; },
      move: e => { const dx = e.clientX - from.x, dy = e.clientY - from.y; if (!from.moved && Math.hypot(dx, dy) < 5) return; from.moved = true; const k = this.scale || 1;
        this.w.x = clamp(from.cx - dx / k / this.job.width, 0, 1); this.w.y = clamp(from.cy - dy / k / this.job.height, 0, 1); this.shown = null; if (this.set.follow) { this.set.follow = false; this.settings(); } },
      end: () => from.moved ? this.save() : this.toggle() });
    this.hotkeys = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input:not([type=range]):not([type=checkbox]),textarea,select') || !this.w || this.el.classList.contains('hidden')) return;
      const k = e.key.toLowerCase();
      if (k === ' ' && !e.target.closest?.('button,[type=checkbox],a,[role=button]')) this.toggle();
      else if (k === 'i') { this.timeline.trim('a', p.currentTime); this.commit(); } else if (k === 'o') { this.timeline.trim('b', p.currentTime); this.commit(); }
      else if ((k === 'arrowleft' || k === 'arrowright') && !e.target.closest?.('input')) this.seek(p.currentTime + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 5 : 1));
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', this.hotkeys);
    q('#capList').addEventListener('input', e => { const i = +e.target.dataset.page; const old = this.w.pages[i], line = this.lines.find(l => l[0] === old); this.w.pages[i] = rewrite(old, e.target.value); if (line) line[0] = this.w.pages[i]; this.shown = null; this.save(); });
    q('#capList').addEventListener('focusin', e => { if (e.target.dataset.page) { this.player.pause(); this.seek(this.w.pages[+e.target.dataset.page].s + .05); } });
  }
  /** Abre uno de los momentos encontrados. */
  open(i) {
    const h = this.job.highlights[i];
    if (!h) return;
    this.player.pause(); this.index = i;
    const id = `${h.start}-${h.end}`;
    this.w = this.work[id] ||= { start: h.start, end: Math.min(h.end, h.start + 300), title: h.title };
    $('#clipName', this.el).value = this.w.title; $('#clipOf', this.el).textContent = `${i + 1} de ${this.job.highlights.length}`;
    this.timeline.highlights(this.job.highlights, i); this.timeline.set(this.w.start, this.w.end);
    this.labels(); this.list(); this.seek(this.w.start); this.settings(); this.ask();
    this.onOpen?.(i);
  }
  labels() { const { start, end } = this.w; $('#aLabel', this.el).textContent = time(start, true); $('#bLabel', this.el).textContent = time(end, true); $('#length', this.el).textContent = lasting(end - start); }
  commit() { this.save(); this.list(); this.ask(600); }
  settings() {
    const q = s => $(s, this.el), s = this.set, { sizes } = this.status;
    $$('[data-aspect]', this.el).forEach(b => { b.classList.toggle('active', b.dataset.aspect === s.aspect); b.setAttribute('aria-pressed', b.dataset.aspect === s.aspect); });
    $$('[data-follow]', this.el).forEach(b => { b.classList.toggle('active', !!b.dataset.follow === s.follow); b.setAttribute('aria-pressed', !!b.dataset.follow === s.follow); });
    $$('[data-style]', this.el).forEach(b => { b.classList.toggle('active', b.dataset.style === s.style); b.setAttribute('aria-pressed', b.dataset.style === s.style); });
    const list = sizes[s.aspect] || [], chosen = s.res[s.aspect] || list.at(-2)?.join('x');
    q('#resolution').innerHTML = list.map(r => `<option value="${r.join('x')}" ${r.join('x') === chosen ? 'selected' : ''}>${r[0]} × ${r[1]}</option>`).join('') || `<option>${this.job.width} × ${this.job.height}</option>`;
    q('#resolution').disabled = !list.length; q('#frameTool').classList.toggle('off', !list.length);
    q('#zoom').value = s.zoom; q('#zoomOut').textContent = s.zoom.toFixed(2) + '×'; q('#fade').checked = s.fade; q('#enhance').checked = s.enhance; q('#capSize').value = s.capSize; q('#capY').value = s.capY;
    q('#capOn').checked = s.cap && !!this.voice; q('#capOn').disabled = !this.voice; q('#capBody').classList.toggle('hidden', !s.cap || !this.voice);
    q('#capTip').classList.toggle('hidden', !!this.voice);
    if (!this.voice) q('#capTip').innerHTML = this.job.audio ? '<span>Se escriben solos en tu equipo, gratis y sin claves. Solo hay que instalarlos una vez.</span><button type="button" class="primary-btn" data-voice>Activar subtítulos gratis</button>' : 'Este video no tiene audio.';
    this.tip();
    const ratio = RATIO[s.aspect] || this.job.width / this.job.height, box = q('.stage'), w = Math.min(box.clientWidth, 500 * ratio);
    Object.assign(this.frameEl.style, { width: w + 'px', height: w / ratio + 'px' });
    this.size = [w, w / ratio]; this.shown = null;
  }
  tip() {
    const s = this.set, el = $('#frameTip', this.el);
    el.textContent = !this.crops() ? 'Este formato conserva la imagen completa.' : !s.follow ? 'Arrastra la imagen para elegir qué se ve.' : this.w?.keys ? this.w.faces > .1 ? 'La cámara sigue a quien habla y cambia en cada corte de plano.' : 'No vimos rostros claros: la imagen va centrada. Puedes arrastrarla.' : 'Buscando a quien habla en este clip…';
  }
  note(text) { const n = $('#stageNote', this.el); n.textContent = text || ''; n.classList.toggle('hidden', !text); }
  /** Punto de la imagen que se mantiene en cuadro ahora mismo. */
  point(t = this.player.currentTime) { const w = this.w; return this.set.follow && w?.keys ? cameraAt(w.keys, t - w.base) : w?.x != null ? [w.x, w.y] : this.spot(t); }
  /** Mientras llega el seguimiento, el rostro que se vio al explorar el video. */
  spot(t) { const { times = [], spots = [] } = this.map || {}; let i = 0; while (i + 1 < times.length && times[i + 1] <= t) i++; return spots[i] || spots[i + 1] || [.5, .42]; }
  hold() { [this.w.x, this.w.y] = this.point(); }

  /** ¿Se pierde algo de imagen con este formato? Si no, no hay a quién seguir. */
  crops() { const r = RATIO[this.set.aspect]; return !!r && (this.set.zoom > 1 || Math.abs(r - this.job.width / this.job.height) > .02); }
  /** Pide al motor lo que falte para este clip: seguimiento y subtítulos. */
  ask(delay = 0) {
    this.asking ||= {};
    const w = this.w, range = { start: +w.start.toFixed(2), length: +(w.end - w.start).toFixed(2) }, id = `${range.start}-${range.length}`;
    const run = (kind, need, url, use, failed) => {
      clearTimeout(this.asking[kind + 'Timer']); this.asking[kind]?.abort();
      if (!need) return;
      const stop = this.asking[kind] = new AbortController();
      this.asking[kind + 'Timer'] = setTimeout(async () => {
        // Primero la imagen, que es rápida; la voz espera su turno para no frenarla.
        if (kind === 'caps') while (this.asking.focusing === w && !stop.signal.aborted) await new Promise(r => setTimeout(r, 200));
        if (kind === 'focus') this.asking.focusing = w;
        try { const r = await api(`/api/jobs/${this.job.id}/${url}`, kind === 'caps' && cover ? { ...range, fine: true } : range, { signal: stop.signal }); await use(r, stop); }
        catch (e) { if (e.name !== 'AbortError' && this.w === w) failed(e); }
        finally { if (kind === 'focus' && this.asking.focus === stop) this.asking.focusing = null; }
      }, delay);
    };
    run('focus', this.set.follow && this.crops() && (w.focusFor !== id || !w.keys), 'focus',
      r => { Object.assign(w, { keys: r.keys, base: range.start, faces: r.faces, focusFor: id }); if (this.w === w) { this.tip(); this.shown = null; } },
      e => { $('#frameTip', this.el).textContent = 'No se pudo seguir a la persona: ' + e.message; });
    const cover = w.covered && w.covered[0] <= w.start + .3 && w.covered[1] >= w.end - .3;
    run('caps', this.voice && this.set.cap && (!cover || w.fine !== id), 'captions',
      async (r, stop) => { if (!cover) { w.pages = mergePages(w.pages, w.covered, r.pages); w.covered = [Math.min(w.covered?.[0] ?? w.start, range.start), Math.max(w.covered?.[1] ?? 0, range.start + range.length)]; this.save(); if (this.w === w) this.list(false, true); }
        const best = cover && r.fine ? r : await api(`/api/jobs/${this.job.id}/captions`, { ...range, fine: true }, { signal: stop.signal }), box = $('#capList', this.el);
        // No se cambia el texto mientras alguien escribe en él.
        while (box?.contains(document.activeElement) && !stop.signal.aborted) await new Promise(r => setTimeout(r, 300));
        if (stop.signal.aborted) return;
        w.pages = refinePages(w.pages, best.pages, range.start, range.start + range.length); w.fine = id; this.save(); if (this.w === w) { this.list(); this.shown = null; } },
      e => { $('#capList', this.el).innerHTML = `<p class="tip">${esc(e.message)}</p>`; });
    if (this.voice && this.set.cap && !cover) this.list(true);
  }
  list(working, draft) {
    const w = this.w, el = $('#capList', this.el), pages = visible(w.pages, w.start, w.end);
    const open = working || !w.covered;
    el.innerHTML = (open ? `<p class="working"><i></i>${pages.length ? 'Completando los subtítulos…' : 'Escuchando el clip para escribir los subtítulos…'}</p>` : draft ? '<p class="working"><i></i>Ya puedes editar. Afinando el texto…</p>' : pages.length ? '' : '<p class="tip">No se oyen diálogos en este clip.</p>') +
      pages.map(p => { const i = w.pages.indexOf(p); return `<label><time>${time(p.s - w.start < 0 ? 0 : p.s - w.start)}</time><input data-page="${i}" value="${esc(p.words.map(x => x.t).join(' '))}" aria-label="Subtítulo en ${time(Math.max(0, p.s - w.start))}"></label>`; }).join('');
    this.lines = $$('label', el).map(l => [w.pages[+$('input', l).dataset.page], l]);
  }
  seek(t) {
    t = clamp(t, 0, this.job.duration - .05);
    const p = this.player;
    if (p.seeking) this.next = t; else p.currentTime = t; // sin acumular saltos mientras se arrastra
    this.timeline.playhead(t); this.shown = null;
  }
  toggle() {
    const p = this.player;
    if (!p.paused) return p.pause();
    if (p.currentTime >= this.w.end - .1 || p.currentTime < this.w.start - .05) this.seek(this.w.start);
    p.play().catch(() => this.note('Tu navegador no puede reproducir este formato, pero el clip se creará bien.'));
  }
  tick() {
    const p = this.player, w = this.w;
    if (!w || !this.size) return;
    const t = p.currentTime;
    if (!p.paused && t >= w.end) { p.pause(); this.seek(w.end - .02); }
    if (t === this.shown) return;
    this.shown = t;
    if (!p.seeking) this.timeline.playhead(t);
    $('#clock', this.el).textContent = `${time(clamp(t - w.start, 0, w.end - w.start))} / ${time(w.end - w.start)}`;
    const [W, H] = this.size, { width: sw, height: sh } = this.job;
    if (this.set.aspect === 'original') { this.scale = W / sw; Object.assign(p.style, { width: W + 'px', height: H + 'px', transform: 'none' }); }
    else { const [x, y, cw] = cropBox(sw, sh, W / H, this.set.zoom, ...this.point(t)), k = this.scale = W / cw; Object.assign(p.style, { width: sw * k + 'px', height: sh * k + 'px', transform: `translate(${-x * k}px,${-y * k}px)` }); }
    p.style.opacity = this.set.fade ? clamp((w.end - t) / 2, 0, 1) : 1;
    this.subtitle(t, W, H);
  }
  subtitle(t, W, H) {
    const page = this.set.cap && this.voice && t < this.w.end && visible(this.w.pages, this.w.start, this.w.end).find(p => t >= p.s && t < p.e), el = this.capEl, q = this.status.styles[this.set.style];
    for (const [p, l] of this.lines || []) if (l.classList.toggle('now', p === page || !!page && p.s === page.s) && !l.parentElement?.contains(document.activeElement)) {
      const box = l.parentElement; // La lista acompaña a la voz, salvo si se está escribiendo en ella.
      if (box) box.scrollTop += l.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.clientHeight - l.offsetHeight) / 2;
    }
    if (!page) { el.innerHTML = ''; el.last = ''; return; }
    let n = page.words.findIndex((x, i) => t < (page.words[i + 1]?.s ?? Infinity));
    const words = page.words.map(x => q.upper ? x.t.toUpperCase() : x.t), id = [words.join(' '), q.active ? n : 0, this.set.style].join('|');
    const u = Math.min(W, H) / 1080, body = q.size * this.set.capSize * u;
    Object.assign(el.style, { top: this.set.capY * H + 'px', fontSize: body + 'px', lineHeight: q.lh, color: q.fill, '--stroke': q.outline * 2 * u + 'px', '--line': q.line });
    if (el.last === id) return;
    el.last = id; el.className = q.box ? 'cap boxed' : 'cap';
    el.innerHTML = rows(page.words.map(x => x.t)).map(r => `<div><span>${r.map(i => q.active && i === n ? `<b style="color:${q.active}">${esc(words[i])}</b>` : esc(words[i])).join(' ')}</span></div>`).join('');
  }
  /** Ajustes comunes, también para crear varios a la vez. */
  common() { const s = this.set; return { aspect: s.aspect, resolution: s.res[s.aspect], follow: s.follow, zoom: s.zoom, fadeOut: s.fade, enhance: s.enhance, captions: s.cap && this.voice ? { style: s.style, y: s.capY, size: s.capSize } : null }; }
  payload() {
    const w = this.w, c = this.common(), ready = w.covered && w.covered[0] <= w.start + .3 && w.covered[1] >= w.end - .3;
    const [x, y] = w.x != null ? [w.x, w.y] : this.spot(w.start);
    if (c.captions && ready) c.captions.pages = visible(w.pages, w.start, w.end);
    return { ...c, title: w.title.trim() || 'Clip', start: w.start, length: +(w.end - w.start).toFixed(2), focusX: x, focusY: y };
  }
}
