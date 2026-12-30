import { $, $$, api, esc, lasting, left, reveal, size, thumb, time, toast, wait } from './util.js';
import { Editor } from './editor.js';
import { connections } from './conexiones.js';

let status = { styles: {}, sizes: {} }, job = null, map = null, editor = null, file = null, picked = new Set(), chosenClip = null, cancelling = null;
const show = (el, on = true) => $(el).classList.toggle('hidden', !on);

/* ---------- Panel de progreso ---------- */
const op = {
  open(stage, name, hint, cancel) { clearTimeout(op.t); show('#operation'); $('#operation').className = 'operation'; show('#opClose', false); $('#opRemaining').textContent = ''; op.set(0, { stage, name, hint }); cancelling = cancel; show('#opCancel', !!cancel); $('#opCancel').disabled = false; },
  set(pct, { stage, name, hint, eta } = {}) { pct = Math.round(pct); $('#opPercent').textContent = pct + '%'; $('#opFill').style.transform = `scaleX(${pct / 100})`; if (stage) $('#opStage').textContent = stage; if (name) $('#opName').textContent = name; if (hint) $('#opHint').textContent = hint; if (eta !== undefined) $('#opRemaining').textContent = left(eta); },
  end(ok, text) { show('#opCancel', false); show('#opClose'); $('#operation').classList.toggle('failed', !ok); $('#opRemaining').textContent = ''; if (ok) op.set(100); $('#opStage').textContent = ok ? 'Listo' : 'Atención'; $('#opName').textContent = ok ? '¡Listo!' : 'No pudimos terminar'; $('#opHint').textContent = text; if (ok) op.t = setTimeout(() => show('#operation', false), 3500); },
};
$('#opClose').onclick = () => show('#operation', false);
$('#opMinimize').onclick = e => { const small = $('#operation').classList.toggle('minimized'); e.target.textContent = small ? '▢' : '−'; e.target.setAttribute('aria-label', small ? 'Mostrar progreso' : 'Minimizar progreso'); };
$('#opCancel').onclick = e => { e.target.disabled = true; cancelling?.(); };

/* ---------- Paso 1: subir ---------- */
const failForm = text => { $('#formError').textContent = text; show('#formError', !!text); };
function choose(f) {
  if (!f || $('#generateBtn').dataset.busy) return;
  failForm('');
  if (!/\.(mp4|mov|webm|m4v)$/i.test(f.name)) return failForm('Solo se admiten archivos de video MP4, MOV o WebM.');
  if (!f.size || f.size > 1073741824) return failForm(f.size ? 'El video supera el límite de 1 GB.' : 'El video está vacío.');
  file = f;
  const v = $('#dropPreview');
  URL.revokeObjectURL(v.src); v.src = URL.createObjectURL(f);
  v.onloadedmetadata = () => { v.currentTime = Math.min(2, v.duration / 4); $('#dropMeta').textContent = `${size(f.size)} · ${lasting(v.duration)}`; show('#dropPreview', v.videoWidth > 0); };
  v.onerror = () => show('#dropPreview', false);
  $('#dropArea').classList.add('ready'); $('#dropTitle').textContent = f.name; $('#dropHint').textContent = 'Listo para subir. Haz clic para cambiarlo.'; $('#dropMeta').textContent = size(f.size);
  $('#generateBtn').disabled = false;
}
const drop = $('#dropArea'), input = $('#fileInput');
drop.onclick = e => { if (e.target !== input) input.click(); };
drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
input.onchange = () => choose(input.files[0]);
for (const n of ['dragover', 'dragleave', 'drop']) document.addEventListener(n, e => { e.preventDefault(); if (!$('#home').classList.contains('hidden')) { drop.classList.toggle('dragging', n === 'dragover'); if (n === 'drop') choose(e.dataTransfer.files[0]); } });

function put(url, blob, seen, stop) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url); x.setRequestHeader('Content-Type', 'application/octet-stream'); x.timeout = 90000;
    x.upload.onprogress = e => seen(e.loaded);
    x.onload = () => { if (x.status < 300) return ok(); let m = 'No se pudo subir esta parte del video.'; try { m = JSON.parse(x.responseText).error; } catch { /* sin detalle */ } no(Error(m)); };
    x.onerror = x.ontimeout = () => no(Error('La conexión se interrumpió durante la subida.')); x.onabort = () => no(Error('Subida cancelada.'));
    stop.add(x); x.onloadend = () => stop.delete(x); x.send(blob);
  });
}
async function send(f) {
  const active = new Set(), s = await api('/api/uploads/start', { name: f.name, size: f.size }), moving = new Map(), began = Date.now();
  let next = 0, done = 0, stopped = false;
  op.open('1/3 · Subiendo video', 'Subiendo tu video', 'Mantén esta pestaña abierta durante la subida.', () => { stopped = true; for (const x of active) x.abort(); });
  const draw = () => { const n = Math.min(f.size, done * s.chunkSize + [...moving.values()].reduce((a, b) => a + b, 0)), sec = (Date.now() - began) / 1000; op.set(99 * n / f.size, { hint: `${size(n)} de ${size(f.size)}`, eta: sec > 1 && n ? (f.size - n) / (n / sec) : null }); };
  const lane = async () => {
    while (next < s.total && !stopped) {
      const i = next++;
      for (let tries = 0; ; tries++) {
        try { await put(`/api/uploads/${s.id}/chunk/${i}`, f.slice(i * s.chunkSize, (i + 1) * s.chunkSize), n => { moving.set(i, n); draw(); }, active); break; }
        catch (e) { moving.delete(i); if (stopped || tries === 2) { stopped = true; throw e; } await wait(600 * (tries + 1)); }
      }
      moving.delete(i); done++; draw();
    }
  };
  try {
    const lanes = await Promise.allSettled(Array.from({ length: 4 }, lane)), bad = lanes.find(l => l.reason);
    if (bad) throw bad.reason;
    op.set(99, { hint: 'Revisando el archivo…' }); show('#opCancel', false);
    return (await api(`/api/uploads/${s.id}/finish`, {})).id;
  } catch (e) { fetch(`/api/uploads/${s.id}`, { method: 'DELETE' }).catch(() => {}); throw e; }
}
$('#generateBtn').onclick = async e => {
  const b = e.target;
  failForm(''); b.disabled = true; b.dataset.busy = 1; b.textContent = 'Subiendo…';
  try { const id = await send(file); show('#operation', false); await load(id); }
  catch (err) { failForm(err.message); op.end(false, err.message); }
  finally { delete b.dataset.busy; b.disabled = !file; b.textContent = 'Subir video'; }
};

/* ---------- Pantallas ---------- */
async function home() {
  editor?.destroy(); editor = null; job = null; localStorage.removeItem('cortiva-actual'); document.title = 'Cortiva — Clips de un video largo';
  show('#home'); show('#results', false); show('#navStart', false); scrollTo(0, 0);
  const list = await api('/api/jobs').catch(() => []);
  show('#recent', !!list.length);
  $('#recentList').innerHTML = list.map(j => `<button type="button" data-job="${j.id}"><span class="recent-thumb" id="t${j.id}"></span><span><b>${esc(j.title)}</b><small>${lasting(j.duration)} · ${j.reels} reels · ${j.clips} ${j.clips === 1 ? 'clip creado' : 'clips creados'}</small></span></button>`).join('');
  $$('[data-job]').forEach(b => b.onclick = () => load(b.dataset.job).catch(e => toast(e.message)));
  for (const j of list.filter(j => j.hasMap).slice(0, 12)) api(`/api/jobs/${j.id}/map`).then(m => { const el = $('#t' + j.id); if (el) el.style.cssText = thumb(m, j.id, j.duration * .1); }).catch(() => {});
}
$('#brand').onclick = e => { e.preventDefault(); home(); };
$('#navStart').onclick = home;

async function load(id) {
  const j = await api('/api/jobs/' + id);
  editor?.destroy(); editor = null; job = j; map = null; picked = new Set(); chosenClip = null;
  localStorage.setItem('cortiva-actual', id);
  show('#home', false); show('#results'); show('#navStart'); show('#editor', false); scrollTo(0, 0);
  $('#resultTitle').textContent = j.title; $('#resultMeta').textContent = `${lasting(j.duration)} · ${j.width} × ${j.height}`; document.title = `${j.title} · Cortiva`;
  $('#cards').innerHTML = ''; clips();
  if (j.hasMap) map = await api(`/api/jobs/${id}/map`);
  if (j.analysis?.status === 'running') watch(); else if (j.highlights.length) found(); else { cards(); if (!j.analysis) scan(); else scanning(j.analysis); }
}

/* ---------- Paso 2: explorar ---------- */
function scanning(a) {
  const on = a?.status === 'running';
  show('#scan', on || a?.status === 'error'); $('#scan').classList.toggle('failed', a?.status === 'error');
  $('#scanVideo').textContent = on ? 'Detener' : 'Encontrar clips'; $('#highlightCount').disabled = $('#clipLength').disabled = on;
  if (!a) return;
  $('#scanStage').textContent = a.status === 'error' ? a.error : a.stage + '…'; $('#scanEta').textContent = on ? `${a.progress}% · ${left(a.etaSeconds)}` : '';
  $('#scanFill').style.transform = `scaleX(${1 - (a.progress || 0) / 100})`;
  if (map && !$('#scanFilm').dataset.ready) { $('#scanFilm').dataset.ready = 1; $('#scanFilm').insertAdjacentHTML('afterbegin', Array.from({ length: 12 }, (_, i) => `<b style="${thumb(map, job.id, job.duration * (i + .5) / 12)}"></b>`).join('')); }
}
async function watch() {
  const id = job.id;
  $$('#scanFilm b').forEach(b => b.remove()); delete $('#scanFilm').dataset.ready;
  editor?.destroy(); editor = null; show('#editor', false); $('#cards').innerHTML = Array(+$('#highlightCount').value).fill('<div class="card ghost"></div>').join(''); show('#batchBar', false);
  while (job?.id === id) {
    let j;
    try { j = await api('/api/jobs/' + id); } catch (e) { toast(e.message); await wait(3000); continue; }
    if (job?.id !== id) return;
    if (j.hasMap && !map) map = await api(`/api/jobs/${id}/map`);
    scanning(j.analysis);
    if (j.analysis?.status !== 'running') { job = j; if (j.highlights.length) found(j.analysis?.status === 'done'); else cards(); if (j.analysis?.status === 'error') scanning(j.analysis); return; }
    await wait(900);
  }
}
async function scan() {
  try { await api(`/api/jobs/${job.id}/highlights`, { count: +$('#highlightCount').value, duration: +$('#clipLength').value }); map = null; job.analysis = { status: 'running' }; watch(); } catch (e) { toast(e.message); }
}
$('#scanVideo').onclick = () => job.analysis?.status === 'running' ? api(`/api/jobs/${job.id}/analysis/cancel`, {}) : (editor?.forget(), scan());
function found(fresh) {
  scanning(null); picked = new Set(job.highlights.map((_, i) => i)); cards();
  editor?.destroy();
  show('#editor'); editor = new Editor($('#editor'), { job, map, status, onCreate: create });
  editor.onOpen = i => $$('.card').forEach((c, n) => { c.classList.toggle('active', n === i); $('.card-main', c)?.setAttribute('aria-current', n === i); });
  editor.open(0);
  if (fresh) toast(job.analysis?.note || `${job.highlights.length} reels listos para revisar.`);
}
function cards() {
  const list = job.highlights;
  $('#cards').innerHTML = list.map((h, i) => `<article class="card"><label class="card-check" title="Incluir al crear varios"><input type="checkbox" data-pick="${i}" ${picked.has(i) ? 'checked' : ''} aria-label="Incluir ${esc(h.title)}"></label>
    <button type="button" class="card-main" data-open="${i}"><span class="card-thumb" style="${thumb(map, job.id, h.start + 1)}"><span class="card-time">${lasting(h.duration)}</span></span>
    <strong>${esc(h.title)}</strong><span class="card-range">${time(h.start)} <i>→</i> ${time(h.end)}</span><span class="card-score"><i style="--v:${h.score / 100}"></i><b>${h.score}</b> potencial</span><small>${esc(h.reason)}</small></button></article>`).join('');
  $$('[data-open]').forEach(b => {
    const i = +b.dataset.open, h = list[i], pic = $('.card-thumb', b);
    b.onclick = () => { editor.open(i); if (innerWidth < 900 || $('#editor').getBoundingClientRect().top > innerHeight * .6) reveal($('#editor')); };
    // Al pasar el ratón se recorre el clip con las miniaturas ya cargadas.
    b.onpointermove = e => { const r = pic.getBoundingClientRect(); pic.style.cssText = thumb(map, job.id, h.start + (e.clientX - r.left) / r.width * h.duration); };
    b.onpointerleave = () => { pic.style.cssText = thumb(map, job.id, h.start + 1); };
  });
  $$('[data-pick]').forEach(c => c.onchange = () => { picked[c.checked ? 'add' : 'delete'](+c.dataset.pick); bar(); });
  bar();
}
function bar() {
  const n = picked.size, all = job.highlights.length;
  show('#batchBar', all > 0); $('#batchCount').textContent = n ? `${n} ${n === 1 ? 'seleccionado' : 'seleccionados'}` : 'Seleccionar todos'; $('#selectAll').checked = n === all; $('#selectAll').indeterminate = n > 0 && n < all;
  $('#createBatch').disabled = !n; $('#createBatch').textContent = n > 1 ? `Crear ${n} clips` : 'Crear seleccionado'; $('#batchNote').textContent = 'Con el formato y los subtítulos del editor';
}
$('#selectAll').onchange = e => { picked = new Set(e.target.checked ? job.highlights.map((_, i) => i) : []); $$('[data-pick]').forEach(c => { c.checked = e.target.checked; }); bar(); };

/* ---------- Paso 3: crear ---------- */
async function follow(id, name) {
  const jobId = job.id;
  localStorage.setItem('cortiva-render', JSON.stringify({ id, jobId, name }));
  op.open('Creando', name, 'Preparando…', () => api(`/api/exports/${id}/cancel`, {}).catch(() => {}));
  try {
    for (let misses = 0; ;) {
      let t;
      try { t = await api('/api/exports/' + id); misses = 0; } catch (e) { if (e.status === 404 || ++misses > 8) throw e; await wait(1500); continue; }
      op.set(t.progress, { stage: t.total > 1 ? `Clip ${Math.min(t.total, t.completed + 1)} de ${t.total}` : 'Creando clip', hint: t.stage + '…', eta: t.etaSeconds });
      if (t.completed && job?.id === jobId && t.completed !== follow.done) { follow.done = t.completed; refresh(); }
      if (t.status === 'cancelled') { show('#operation', false); toast('Creación cancelada.'); return; }
      if (t.status === 'error') throw Error(t.error);
      if (t.status === 'done') { op.end(true, t.total > 1 ? `${t.total} clips listos en «Mis clips».` : 'El clip está en «Mis clips».'); if (job?.id === jobId) { chosenClip = null; await refresh(); reveal($('#clips')); } return; }
      await wait(600);
    }
  } catch (e) { op.end(false, e.message); } finally { follow.done = 0; localStorage.removeItem('cortiva-render'); lock(false); if (job?.id === jobId) refresh(); }
}
const lock = on => ['#createClip', '#createBatch', '#focusClip'].forEach(s => { const b = $(s); if (b) b.disabled = on; });
async function start(url, body, name) { lock(true); editor?.player.pause(); try { const { id } = await api(`/api/jobs/${job.id}/${url}`, body); await follow(id, name); } catch (e) { toast(e.message); } finally { lock(false); bar(); } }
const create = body => start('export-start', body, body.title);
$('#createBatch').onclick = () => { const indices = [...picked].sort((a, b) => a - b); start('batch-start', { ...editor.common(), indices }, indices.length > 1 ? `Creando ${indices.length} clips` : job.highlights[indices[0]].title); };
async function refresh() { try { const j = await api('/api/jobs/' + job.id); if (j.id === job?.id) { job.downloads = j.downloads; clips(); } } catch { /* se reintenta en el siguiente aviso */ } }

/* ---------- Mis clips ---------- */
function clips() {
  const list = job.downloads, el = $('#clips');
  if (!list.length) { el.innerHTML = '<div class="panel-head"><div><h3 id="clipsTitle">Mis clips</h3><p>Los videos que crees aparecerán aquí, listos para revisar y guardar.</p></div></div>'; return; }
  const c = list.find(c => c.name === chosenClip) || list[0], ratio = `${c.width}/${c.height}`;
  chosenClip = c.name;
  el.innerHTML = `<div class="panel-head"><div><h3 id="clipsTitle">Mis clips</h3><p>${list.length} ${list.length === 1 ? 'video' : 'videos'} · ${size(list.reduce((n, x) => n + x.size, 0))}</p></div>${list.length > 1 ? `<a class="small-btn" href="/api/jobs/${job.id}/zip" download>Guardar todos (ZIP)</a>` : ''}</div>
    <div class="clips-grid"><div class="clip-list" role="listbox" aria-label="Clips terminados">${list.map(x => `<button type="button" role="option" aria-selected="${x === c}" data-clip="${x.name}"><video src="${x.previewUrl}#t=0.6" preload="metadata" muted playsinline tabindex="-1"></video><span><b>${esc(x.title)}</b><small>${lasting(x.length)} · ${x.aspect === 'original' ? 'Original' : x.aspect} · ${size(x.size)}</small>${x.from ? '<em>Enfoque con IA</em>' : ''}</span></button>`).join('')}</div>
    <div class="clip-view"><div class="clip-videos ${c.beforePreviewUrl ? 'two' : ''}">${c.beforePreviewUrl ? `<figure><figcaption>Antes</figcaption><video id="before" src="${c.beforePreviewUrl}" controls muted playsinline preload="metadata"></video></figure><figure><figcaption>Después · 9:16</figcaption>` : '<figure>'}<video id="after" src="${c.previewUrl}#t=0.1" controls playsinline preload="metadata" style="aspect-ratio:${ratio}"></video></figure></div>
      <div class="clip-info"><h4>${esc(c.title)}</h4><p>${c.width} × ${c.height} · ${lasting(c.length)} · ${size(c.size)}</p>
        <a class="primary-btn big" href="${c.url}" download>Guardar en mi equipo</a>
        ${c.follow && c.aspect === '9:16' || job.width <= job.height ? '' : `<div class="focus-box"><b>Enfoque con IA · 9:16</b><p>Crea una versión vertical que sigue a quien habla. Este clip se conserva para comparar.</p><div><select id="focusRes" aria-label="Resolución">${status.sizes['9:16'].map(r => `<option value="${r.join('x')}" ${r[0] === 720 ? 'selected' : ''}>${r[0]} × ${r[1]}</option>`).join('')}</select><button type="button" class="small-btn" id="focusClip">Enfocar</button></div></div>`}
        <button type="button" class="link-btn danger" id="deleteClip">Eliminar clip</button></div></div></div>`;
  $$('[data-clip]', el).forEach(b => b.onclick = () => { chosenClip = b.dataset.clip; clips(); });
  $('#deleteClip').onclick = async e => { e.target.disabled = true; $$('video', el).forEach(v => { v.removeAttribute('src'); v.load(); }); try { job.downloads = (await api(c.url, undefined, { method: 'DELETE' })).downloads; toast('Clip eliminado. Los demás se conservan.'); } catch (err) { toast(err.message); } clips(); };
  if ($('#focusClip')) $('#focusClip').onclick = () => start('focus-clip-start', { name: c.name, resolution: $('#focusRes').value }, 'Enfocando este reel');
  const a = $('#before'), b = $('#after');
  if (a) for (const [x, y] of [[a, b], [b, a]]) { x.onplay = () => y.paused && y.play().catch(() => {}); x.onpause = () => !y.paused && y.pause(); x.onseeked = () => { if (Math.abs(x.currentTime - y.currentTime) > .35) y.currentTime = x.currentTime; }; }
}
let sure;
$('#finishEdit').onclick = async e => {
  const b = e.target;
  if (!sure) { b.textContent = `¿Seguro? Se borran el video y ${job.downloads.length} ${job.downloads.length === 1 ? 'clip' : 'clips'}`; b.classList.add('sure'); sure = setTimeout(calm, 4500); return; }
  calm(); b.disabled = true; b.textContent = 'Borrando…';
  const id = job.id; editor?.forget(); editor?.destroy(); editor = null; $$('#clips video').forEach(v => { v.removeAttribute('src'); v.load(); });
  try { await api('/api/jobs/' + id, undefined, { method: 'DELETE' }); toast('Trabajo borrado. Ya puedes empezar con otro video.'); await home(); } catch (err) { toast(err.message); load(id).catch(home); }
  b.disabled = false; calm();
};
function calm() { clearTimeout(sure); sure = null; const b = $('#finishEdit'); b.textContent = 'Terminé edición · borrar todo'; b.classList.remove('sure'); }

/* ---------- Inicio ---------- */
async function check() {
  status = await api('/api/status'); $('#apiStatus').className = 'status-box ' + (status.ready ? 'ok' : 'bad');
  $('#apiStatus span').textContent = status.error || (status.dialogue ? 'Listo · subtítulos automáticos activos' : 'Listo · faltan los subtítulos');
  $('#apiStatus button').textContent = status.ready ? 'Activar subtítulos gratis' : 'Preparar'; show('#apiStatus button', !status.dialogue || !status.ready);
}
/* La voz de este equipo se instala desde aquí: gratis y sin claves. */
let installing = false;
async function voice(begin = true) {
  if (installing) return;
  installing = true; if ($('#connections').open) $('#connections').close();
  const lock = on => $$('[data-voice]').forEach(b => { b.disabled = on; });
  try {
    if (begin) await api('/api/voice/install', {});
    op.open('Activando subtítulos', 'Subtítulos gratis en tu equipo', 'Preparando…'); $('#opPercent').textContent = ''; $('#operation').classList.add('endless');
    for (;;) {
      const v = await api('/api/voice'); lock(true);
      if (v.status === 'error') throw Error(v.error);
      if (v.status !== 'running') break;
      $('#opHint').textContent = v.stage + '…'; $('#opRemaining').textContent = 'Solo se hace una vez y tarda unos minutos'; await wait(1000);
    }
    $('#operation').classList.remove('endless'); op.end(true, 'Los subtítulos ya se escriben solos.'); await check();
    if (job && job.analysis?.status !== 'running') { await load(job.id); if (job.highlights.some(h => h.method === 'visual')) toast('Subtítulos activados. Pulsa «Encontrar clips» para elegirlos también por lo que se dice.'); }
  } catch (e) { $('#operation').classList.remove('endless'); op.end(false, e.message); } finally { installing = false; lock(false); }
}
document.addEventListener('click', e => { if (e.target.closest('[data-voice]')) voice(); });
connections(async () => { try { await check(); if (job && job.analysis?.status !== 'running') await load(job.id); } catch (e) { toast(e.message); } });
let resize;
addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(() => editor?.settings(), 120); });
(async () => {
  try { await check(); if ((await api('/api/voice')).status === 'running') voice(false); }
  catch (e) { $('#apiStatus').className = 'status-box bad'; $('#apiStatus span').textContent = e.message; return; }
  const id = localStorage.getItem('cortiva-actual');
  if (!id) return home();
  try { await load(id); } catch { return home(); }
  try { const r = JSON.parse(localStorage.getItem('cortiva-render')); if (r?.jobId === id) { lock(true); follow(r.id, r.name); } } catch { localStorage.removeItem('cortiva-render'); }
})();
