'use strict';
const express = require('express'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn, spawnSync, execFile } = require('child_process');

const ROOT = __dirname, DATA = process.env.CORTIVA_DATA || path.join(ROOT, 'data');
const CHUNK = 4 * 1024 * 1024, MAX_FILE = 1024 ** 3, MAX_DURATION = 7200, MIN_CLIP = 15, MAX_CLIP = 300;
const SIZES = { '9:16': [[360, 640], [540, 960], [720, 1280], [1080, 1920]], '1:1': [[720, 720], [1080, 1080]], '16:9': [[1280, 720], [1920, 1080]] };
const ID = /^[a-f0-9]{16}$/, CLIP = /^clip-[a-f0-9]{16}\.mp4$/;
const STYLES = JSON.parse(fs.readFileSync(path.join(ROOT, 'motor/assets/estilos.json'), 'utf8'));
const jobs = new Map(), uploads = new Map(), tasks = new Map(), analyses = new Map();
const engine = { python: null, dialogue: false, encoder: null, error: null };
fs.mkdirSync(DATA, { recursive: true });
const links = require('./conexiones')(DATA), hears = () => engine.dialogue || !!links.voice;

const newId = () => crypto.randomBytes(8).toString('hex');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fail = (message, status = 400) => Object.assign(Error(message), { status });
const save = j => { const { folder, source, ...data } = j; fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify(data)); };

/* ---------- Motor en Python ---------- */
const VENV = path.join(ROOT, '.venv'), VENV_PY = path.join(VENV, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function findPython() {
  const venv = VENV_PY;
  const options = [process.env.CORTIVA_PYTHON, fs.existsSync(venv) && venv, 'python', 'python3', 'py'].filter(Boolean);
  for (const bin of options) {
    const r = spawnSync(bin, ['-c', 'import cv2,numpy,imageio_ffmpeg,importlib.util as u;print("listo",bool(u.find_spec("faster_whisper")))'], { encoding: 'utf8', windowsHide: true });
    if (r.stdout?.startsWith('listo')) return Object.assign(engine, { python: bin, dialogue: r.stdout.includes('True'), error: null });
  }
  engine.error = 'Falta preparar Cortiva. Pulsa «Preparar» o ejecuta iniciar.bat.';
}
/** Instala la voz de este equipo: gratis, sin claves y en una carpeta propia para no tocar el Python del sistema. */
const setup = { status: 'idle', stage: null, error: null };
const command = (bin, args) => new Promise((ok, no) => {
  const p = spawn(bin, args, { cwd: ROOT, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  let log = '';
  p.stdout.resume(); p.stderr.setEncoding('utf8').on('data', t => { log = (log + t).slice(-2000); });
  p.on('error', no); p.on('close', code => code === 0 ? ok() : no(Error(log.trim().split('\n').filter(l => /error/i.test(l)).pop()?.slice(0, 300) || 'La instalación no terminó.')));
});
async function install() {
  if (setup.status === 'running') return;
  Object.assign(setup, { status: 'running', stage: 'Preparando la instalación', error: null });
  try {
    if (!engine.dialogue) {
      let bin = process.env.CORTIVA_PYTHON;
      if (!bin) {
        const base = ['python', 'python3', 'py'].find(b => spawnSync(b, ['-c', 'import sys;print(sys.version_info>=(3,10))'], { encoding: 'utf8', windowsHide: true }).stdout?.includes('True'));
        if (!base) throw Error('Falta Python 3.10 o superior. Instálalo desde python.org y vuelve a intentarlo.');
        if (!fs.existsSync(VENV_PY)) await command(base, ['-m', 'venv', VENV]);
        bin = VENV_PY;
      }
      setup.stage = 'Instalando la voz de este equipo';
      await command(bin, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '-r', 'requirements.txt']);
      if (bin === VENV_PY) fs.writeFileSync(path.join(VENV, 'listo'), 'ok');
      findPython();
      if (!engine.dialogue) throw Error('La voz se instaló, pero no se pudo abrir. Reinicia Cortiva.');
    }
    setup.stage = 'Descargando los modelos de voz, unos 600 MB';
    await python('speech.py', {}, { action: 'prepare' });
    Object.assign(setup, { status: 'done', stage: null });
  } catch (e) { Object.assign(setup, { status: 'error', error: e.message }); }
}
/** Mata también al FFmpeg que lanzó Python: en Windows no muere con su padre. */
function killTree(p, now = false) {
  if (p.exitCode !== null) return;
  if (process.platform === 'win32' && now) spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], { windowsHide: true });
  else if (process.platform === 'win32') execFile('taskkill', ['/F', '/T', '/PID', String(p.pid)], { windowsHide: true }, () => {});
  else try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
}
/** Ejecuta un script. `owner.stop()` lo cancela. */
function python(script, data, { action, on, owner, out } = {}) {
  if (!engine.python) return Promise.reject(fail(engine.error || 'Cortiva se está preparando. Inténtalo en unos segundos.', 503));
  if (owner?.cancelled) return Promise.reject(fail('Cancelado'));
  return new Promise((resolve, reject) => {
    const p = spawn(engine.python, [path.join(ROOT, 'motor', script), ...(action ? [action] : [])],
      { windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    let pending = '', errors = '', last = null;
    if (owner) owner.stop = now => { owner.cancelled = true; killTree(p, now === true); };
    if (out) p.stdout.pipe(out);
    else p.stdout.setEncoding('utf8').on('data', text => {
      const lines = (pending + text).split('\n');
      pending = lines.pop();
      for (const line of lines) try { last = JSON.parse(line); on?.(last); } catch { /* línea ajena */ }
    });
    p.stderr.setEncoding('utf8').on('data', t => { errors = (errors + t).slice(-1500); });
    p.on('error', reject);
    p.on('close', code => {
      if (owner?.cancelled) return reject(fail('Cancelado'));
      code === 0 ? resolve(last) : reject(Error(errors.trim().split('\n').filter(l => !/WARN/.test(l)).pop()?.slice(-400) || 'No se pudo procesar el video.'));
    });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(data));
  });
}

/* ---------- Trabajos ---------- */
const busy = j => analyses.get(j.id)?.status === 'running' || [...tasks.values()].some(t => t.jobId === j.id && t.status === 'rendering');
const clipFile = (j, name) => path.join(j.folder, name);
function downloads(j) {
  return j.clips.filter(c => fs.existsSync(clipFile(j, c.name))).map(c => ({
    ...c, url: `/api/files/${j.id}/${c.name}`, previewUrl: `/api/watch/${j.id}/${c.name}`, size: fs.statSync(clipFile(j, c.name)).size,
    beforePreviewUrl: c.from && fs.existsSync(clipFile(j, c.from)) ? `/api/watch/${j.id}/${c.from}` : null,
  })).sort((a, b) => b.createdAt - a.createdAt);
}
function view(j) {
  const a = analyses.get(j.id);
  return { id: j.id, title: j.title, duration: j.duration, width: j.width, height: j.height, audio: j.audio, language: j.lang || null, highlights: j.highlights, createdAt: j.createdAt,
    hasMap: !!j.map, analysis: a ? { status: a.status, stage: a.stage, progress: a.progress, etaSeconds: a.eta, method: a.method, error: a.error, note: a.note } : null, downloads: downloads(j) };
}
function job(req) {
  const j = jobs.get(req.params.id);
  if (!j) throw fail('El video guardado ya no está disponible.', 404);
  return j;
}
function range(j, body) {
  const start = Number(body.start), length = Number(body.length);
  if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length < Math.min(MIN_CLIP, j.duration) - 0.1 || length > MAX_CLIP + 0.1 || start + length > j.duration + 0.25)
    throw fail(`El tramo debe estar dentro del video y durar entre ${MIN_CLIP} segundos y 5 minutos.`);
  return { start: Math.round(start * 100) / 100, length: Math.round(Math.min(length, j.duration - start) * 100) / 100 };
}

/* ---------- Búsqueda de reels ---------- */
function analyse(j, count, targetDuration) {
  if (analyses.get(j.id)?.status === 'running') return;
  const a = { jobId: j.id, status: 'running', stage: 'Explorando todo el video', progress: 0, eta: null, error: null, began: Date.now() };
  analyses.set(j.id, a);
  (async () => {
    try {
      const r = await python('highlights.py', { source: j.source, folder: j.folder, count, targetDuration, dialogue: hears(), local: engine.dialogue, voice: links.voice }, { owner: a, on: e => {
        if (e.map) { j.map = e.map; save(j); }
        if (e.stage) a.stage = e.stage;
        a.progress = Math.max(a.progress, Math.min(links.text ? 95 : 99, Math.round(e.progress || 0)));
        const spent = (Date.now() - a.began) / 1000;
        a.eta = a.progress > 9 ? Math.ceil(spent * (100 - a.progress) / a.progress) : null;
      } });
      if (!r?.clips?.length) throw Error('No encontramos fragmentos válidos en este video.');
      let clips = r.clips;
      if (r.note) a.note = `Tu servicio de voz falló (${r.note}). Se usó ${engine.dialogue ? 'el módulo de este equipo' : 'solo imagen y sonido'}.`;
      if (links.text && clips.some(c => c.text)) {
        a.stage = 'Escribiendo los títulos';
        try { clips = await links.improve(clips); } catch (e) { a.note = `Los títulos son los automáticos: ${e.message}`; }
        if (a.cancelled || !jobs.has(j.id)) throw fail('Cancelado');
      }
      clips = clips.map(({ text, ...c }) => c);
      j.highlights = clips; j.lang = r.lang || null;
      a.method = clips.some(c => c.method === 'dialogue') ? 'dialogue' : 'visual';
      save(j);
      Object.assign(a, { status: 'done', progress: 100, eta: 0, stage: 'Reels encontrados' });
    } catch (e) { Object.assign(a, { status: 'error', error: e.message }); }
  })();
}

/* ---------- Enfoque y subtítulos ---------- */
async function cached(j, name, make) {
  const file = path.join(j.folder, name);
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { /* aún no existe */ }
  const data = await make();
  if (jobs.has(j.id)) await fs.promises.writeFile(file, JSON.stringify(data));
  return data;
}
const focus = (j, r, o) => cached(j, `focus-${r.start}-${r.length}.json`, async () => {
  const { keys, faces, cuts } = await python('focus_dynamic.py', { source: j.source, ...r }, o);
  return { keys, faces, cuts };
});
const captions = (j, r, o, fine = true) => {
  const voice = links.voice;
  if (!hears()) throw fail('Faltan los subtítulos: pulsa «Activar subtítulos gratis» en Cortiva.');
  if (voice) fine = true; // un servicio externo da el texto bueno a la primera
  const from = voice ? 'voz' + crypto.createHash('sha1').update(voice.url + voice.model).digest('hex').slice(0, 8) : fine ? 'fine' : 'draft';
  const audio = path.join(j.folder, 'audio.pcm');
  if (!j.audio || !fs.existsSync(audio)) throw fail('Este video no tiene audio para subtitular.');
  return cached(j, `captions-${from}-${r.start}-${r.length}.json`, async () => ({ fine, pages: (await python('speech.py', { audio, ...r, lang: j.lang, voice, model: fine ? 'small' : 'base' }, o)).pages }));
};

/* ---------- Creación de clips ---------- */
function options(body, j) {
  const aspect = SIZES[body.aspect] ? body.aspect : 'original';
  const size = aspect === 'original' ? [j.width, j.height] : SIZES[aspect].find(s => s.join('x') === body.resolution) || SIZES[aspect].at(-2);
  const num = (v, a, b, d) => Number.isFinite(+v) && v !== null && v !== '' ? clamp(+v, a, b) : d;
  const c = body.captions, on = c && c.on !== false && STYLES[c.style];
  const pages = on && Array.isArray(c.pages) ? c.pages.slice(0, 2000).map(p => ({ s: +p.s, e: +p.e, words: (p.words || []).slice(0, 30).map(w => ({ s: +w.s, e: +w.e, t: String(w.t).slice(0, 80) })) }))
    .filter(p => [p.s, p.e, ...p.words.flatMap(w => [w.s, w.e])].every(Number.isFinite) && p.e > p.s) : null;
  const zoom = num(body.zoom, 1, 2, 1), crops = aspect !== 'original' && (zoom > 1 || Math.abs(size[0] / size[1] - j.width / j.height) > 0.02);
  return { aspect, width: size[0], height: size[1], follow: crops && body.follow !== false, focusX: num(body.focusX, 0, 1, 0.5), focusY: num(body.focusY, 0, 1, 0.42),
    zoom, enhance: body.enhance === true, fadeOut: body.fadeOut === true,
    captions: on ? { style: c.style, y: num(c.y, 0.1, 0.92, 0.76), size: num(c.size, 0.6, 1.5, 1), pages } : null };
}
/** Un clip completo: enfoque, subtítulos si faltan, y render. Informa de 0 a 1. */
async function build(j, r, o, title, task, on, extra = {}) {
  const heavy = o.follow ? 0.25 : 0, voice = o.captions && !o.captions.pages ? 0.3 : 0;
  let keys = null;
  if (o.follow) {
    task.stage = 'Siguiendo a quien habla';
    keys = (await focus(j, r, { owner: task, on: e => on((e.progress || 0) / 100 * heavy) })).keys;
  }
  if (voice) {
    task.stage = 'Escribiendo los subtítulos';
    o = { ...o, captions: { ...o.captions, pages: (await captions(j, r, { owner: task, on: e => on(heavy + (e.progress || 0) / 100 * voice) })).pages } };
  }
  task.stage = 'Creando el video';
  const name = `clip-${newId()}.mp4`, output = clipFile(j, name);
  task.output = output;
  try {
    await python('media.py', { ...o, source: j.source, output, ...r, keys, encoder: engine.encoder }, { action: 'export', owner: task, on: e => on(heavy + voice + (e.progress || 0) / 100 * (1 - heavy - voice)) });
  } catch (e) { setTimeout(() => fs.rm(output, { force: true }, () => {}), 400); throw e; }
  const clip = { name, title: String(title || 'Clip').slice(0, 90), ...r, aspect: o.aspect, width: o.width, height: o.height, follow: o.follow, captions: !!o.captions?.pages?.length, options: o, createdAt: Date.now(), ...extra };
  j.clips.push(clip); save(j);
  return clip;
}
function launch(j, total, work) {
  if ([...tasks.values()].some(t => t.jobId === j.id && t.status === 'rendering')) throw fail('Ya se está creando un video. Espera a que termine o cancélalo.', 409);
  const t = { id: newId(), jobId: j.id, status: 'rendering', stage: 'Preparando', progress: 0, completed: 0, total, etaSeconds: null, createdAt: Date.now(), error: null, url: null };
  tasks.set(t.id, t);
  const on = p => { // p: clips terminados más la fracción del actual
    t.progress = Math.max(t.progress, Math.min(99, Math.round(100 * p / total)));
    if (t.progress > 3) t.etaSeconds = Math.ceil((Date.now() - t.createdAt) / 1000 * (100 - t.progress) / t.progress);
  };
  work(t, on).then(clip => Object.assign(t, { status: 'done', progress: 100, etaSeconds: 0, url: clip ? `/api/files/${j.id}/${clip.name}` : null }))
    .catch(e => Object.assign(t, { status: t.cancelled ? 'cancelled' : 'error', error: t.cancelled ? 'Cancelado.' : e.message }));
  return { id: t.id };
}

/* ---------- Rutas ---------- */
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => { // solo este equipo: ni otras webs ni otros dominios apuntando aquí
  const host = String(req.headers.host || '').replace(/:\d+$/, ''), origin = req.headers.origin;
  const local = h => ['localhost', '127.0.0.1', '[::1]'].includes(h) || (process.env.CORTIVA_HOSTS || '').split(',').filter(Boolean).includes(h);
  let ok = local(host);
  if (ok && origin && req.method !== 'GET') try { ok = local(new URL(origin).hostname); } catch { ok = false; }
  ok ? next() : res.status(403).json({ error: 'Acceso no permitido.' });
});
app.use(express.json({ limit: '3mb' }));
app.use(express.static(path.join(ROOT, 'public'), { setHeaders: (res, f) => res.setHeader('Cache-Control', /\.(ttf|woff2)$/.test(f) ? 'max-age=604800' : 'no-cache') }));
const on = (method, url, handler, ...before) => app[method](url, ...before, async (req, res, next) => { try { const r = await handler(req, res); if (r !== undefined) res.json(r); } catch (e) { next(e); } });

on('get', '/api/status', () => ({ ready: !!engine.python, dialogue: hears(), localVoice: engine.dialogue, encoder: engine.encoder, error: engine.error, styles: STYLES, sizes: SIZES }));
on('get', '/api/voice', () => setup);
on('post', '/api/voice/install', () => { install(); return setup; });

/* Conexiones: cada persona usa su propia clave */
const linked = v => ({ ...v, localVoice: engine.dialogue, mcp: { command: 'node', script: path.join(ROOT, 'mcp.js').replaceAll('\\', '/'), port: Number(process.env.PORT) || 3000 } });
on('get', '/api/connections', () => linked(links.view()));
on('post', '/api/connections/notes', req => linked(links.notes(req.body?.notes)));
on('post', '/api/connections/:kind/models', req => links.models(req.params.kind, req.body || {}));
on('post', '/api/connections/:kind', async req => linked(await links.connect(req.params.kind, req.body || {}, voice => python('speech.py', { voice }, { action: 'test' }))));
on('delete', '/api/connections/:kind', req => linked(links.forget(req.params.kind)));

on('post', '/api/uploads/start', req => {
  const { name, size } = req.body || {}, ext = path.extname(String(name || '')).toLowerCase();
  if (!engine.python) throw fail(engine.error || 'Cortiva se está preparando. Inténtalo en unos segundos.', 503);
  if (!['.mp4', '.mov', '.webm', '.m4v'].includes(ext)) throw fail('Solo se admiten videos MP4, MOV, M4V o WebM.');
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_FILE) throw fail('El video debe pesar como máximo 1 GB.');
  const id = newId(), folder = path.join(DATA, id), source = path.join(folder, 'source' + ext);
  fs.mkdirSync(folder); fs.closeSync(fs.openSync(source, 'wx'));
  uploads.set(id, { id, name: String(name).slice(0, 200), size, source, folder, total: Math.ceil(size / CHUNK), received: new Set(), seen: Date.now() });
  return { id, chunkSize: CHUNK, total: Math.ceil(size / CHUNK) };
});
const upload = req => { const u = uploads.get(req.params.id); if (!u) throw fail('La subida caducó. Vuelve a intentarlo.', 404); return u; };
on('put', '/api/uploads/:id/chunk/:index', async req => {
  const u = upload(req), i = Number(req.params.index);
  if (!Number.isInteger(i) || i < 0 || i >= u.total) throw fail('Parte inválida.');
  if (!Buffer.isBuffer(req.body) || req.body.length !== Math.min(CHUNK, u.size - i * CHUNK)) throw fail('La parte llegó incompleta.');
  const f = await fs.promises.open(u.source, 'r+');
  try { for (let n = 0; n < req.body.length;) n += (await f.write(req.body, n, req.body.length - n, i * CHUNK + n)).bytesWritten; } finally { await f.close(); }
  u.received.add(i); u.seen = Date.now();
  return { received: u.received.size, total: u.total };
}, express.raw({ type: 'application/octet-stream', limit: '5mb' }));
on('post', '/api/uploads/:id/finish', async req => {
  const u = upload(req);
  if (u.received.size !== u.total) throw fail(`Faltan ${u.total - u.received.size} partes por subir.`);
  uploads.delete(u.id);
  try {
    const info = await python('media.py', { source: u.source }, { action: 'inspect' }).catch(() => { throw fail('No se pudo abrir el video. Comprueba el archivo y vuelve a subirlo.'); });
    if (info.duration < 1 || info.duration > MAX_DURATION + 0.5) throw fail('El video debe durar como máximo 2 horas.');
    const j = { id: u.id, title: u.name.replace(/\.[^.]+$/, ''), folder: u.folder, source: u.source, createdAt: Date.now(), duration: info.duration, width: info.width, height: info.height, audio: info.audio, highlights: [], clips: [] };
    jobs.set(j.id, j); save(j); analyse(j, 5, 0);
    return { id: j.id };
  } catch (e) { fs.rmSync(u.folder, { recursive: true, force: true }); throw e; }
});
on('delete', '/api/uploads/:id', req => { const u = uploads.get(req.params.id); if (u) { uploads.delete(u.id); fs.rmSync(u.folder, { recursive: true, force: true, maxRetries: 3 }); } return { ok: true }; });

on('get', '/api/jobs', () => [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(j => ({ id: j.id, title: j.title, duration: j.duration, reels: j.highlights.length, clips: downloads(j).length, hasMap: !!j.map })));
on('get', '/api/jobs/:id', req => view(job(req)));
on('delete', '/api/jobs/:id', async req => {
  const j = job(req);
  for (const t of [analyses.get(j.id), ...[...tasks.values()].filter(t => t.jobId === j.id && t.status === 'rendering')]) if (t?.status === 'running' || t?.status === 'rendering') t.stop?.();
  for (let i = 0; i < 40 && busy(j); i++) await new Promise(r => setTimeout(r, 100));
  try { await fs.promises.rm(j.folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch { throw fail('Windows aún está usando algún archivo. Inténtalo de nuevo en unos segundos.', 409); }
  jobs.delete(j.id); analyses.delete(j.id);
  for (const [k, t] of tasks) if (t.jobId === j.id) tasks.delete(k);
  return { ok: true };
});
on('get', '/api/jobs/:id/map', req => job(req).map || {});
on('get', '/api/jobs/:id/strip.jpg', (req, res) => { res.sendFile(path.join(job(req).folder, 'strip.jpg'), { dotfiles: 'allow' }); });
on('get', '/api/media/:id', (req, res) => { res.sendFile(job(req).source, { dotfiles: 'allow' }); });
on('post', '/api/jobs/:id/highlights', req => {
  const j = job(req), target = Number(req.body.duration) || 0;
  analyse(j, clamp(Math.round(Number(req.body.count)) || 5, 2, 8), target && clamp(target, MIN_CLIP, MAX_CLIP));
  return { ok: true };
});
on('post', '/api/jobs/:id/analysis/cancel', req => { analyses.get(job(req).id)?.stop?.(); return { ok: true }; });
/** Consultas de la vista previa: si la persona cambia de clip, se detiene el cálculo. */
const live = (url, make) => on('post', url, async (req, res) => {
  const j = job(req), r = range(j, req.body), owner = {};
  res.on('close', () => { if (!res.writableEnded) owner.stop?.(); });
  return make(j, r, { owner }, req.body);
});
live('/api/jobs/:id/focus', focus);
live('/api/jobs/:id/captions', (j, r, o, body) => captions(j, r, o, body.fine === true));

on('post', '/api/jobs/:id/export-start', req => {
  const j = job(req), r = range(j, req.body), o = options(req.body, j);
  return launch(j, 1, (t, progress) => build(j, r, o, req.body.title, t, progress));
});
on('post', '/api/jobs/:id/batch-start', req => {
  const j = job(req), chosen = [...new Set(req.body.indices || [])];
  if (!chosen.length || chosen.some(i => !Number.isInteger(i) || !j.highlights[i])) throw fail('Selecciona al menos un clip de la lista.');
  const o = options({ ...req.body, captions: req.body.captions ? { style: req.body.captions.style } : null }, j);
  return launch(j, chosen.length, async (t, progress) => {
    for (const [n, i] of chosen.entries()) {
      const h = j.highlights[i];
      await build(j, { start: h.start, length: Math.min(MAX_CLIP, h.duration) }, o, h.title, t, p => progress(n + p));
      t.completed = n + 1;
    }
  });
});
on('post', '/api/jobs/:id/focus-clip-start', req => { // versión 9:16 de un clip ya creado, desde el video original
  const j = job(req), c = j.clips.find(c => c.name === req.body.name);
  if (!c) throw fail('Selecciona un video terminado.');
  const { start, length } = c, o = options({ ...c.options, aspect: '9:16', resolution: req.body.resolution, follow: true, zoom: 1 }, j);
  o.captions = c.options.captions;
  return launch(j, 1, (t, progress) => build(j, { start, length }, o, c.title, t, progress, { from: c.name }));
});
on('get', '/api/exports/:id', req => { const t = tasks.get(req.params.id); if (!t) throw fail('Render no encontrado.', 404); const { stop, output, ...data } = t; return data; });
on('post', '/api/exports/:id/cancel', req => { const t = tasks.get(req.params.id); if (t?.status === 'rendering') { t.cancelled = true; t.stop?.(); } return { ok: true }; });

const slug = (c, n = '') => `${c.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60).toLowerCase() || 'clip'}${n}.mp4`;
const clip = req => { const j = job(req), c = CLIP.test(req.params.file) && j.clips.find(c => c.name === req.params.file); if (!c) throw fail('Este clip ya no existe.', 404); return [j, c]; };
on('get', '/api/files/:id/:file', (req, res) => { const [j, c] = clip(req); res.download(clipFile(j, c.name), slug(c), { dotfiles: 'allow' }); });
on('get', '/api/watch/:id/:file', (req, res) => { const [j, c] = clip(req); res.sendFile(clipFile(j, c.name), { dotfiles: 'allow' }); });
on('delete', '/api/files/:id/:file', async req => {
  const [j, c] = clip(req);
  await fs.promises.rm(clipFile(j, c.name), { force: true, maxRetries: 8, retryDelay: 150 });
  j.clips = j.clips.filter(x => x !== c); save(j);
  return { ok: true, downloads: downloads(j) };
});
on('get', '/api/jobs/:id/zip', (req, res) => {
  const j = job(req), files = downloads(j).reverse().map((c, i) => ({ name: c.name, as: `${String(i + 1).padStart(2, '0')}-${slug(c)}` }));
  if (!files.length) throw fail('Todavía no hay clips terminados.', 404);
  const owner = {};
  res.attachment('clips-cortiva.zip').type('application/zip');
  res.on('close', () => { if (!res.writableFinished) owner.stop?.(); });
  python('zip_stream.py', { folder: j.folder, files }, { owner, out: res }).catch(e => res.destroy(e));
});
app.use('/api', (req, res) => res.status(404).json({ error: 'Esta función no existe. Recarga la página.' }));
app.use((e, req, res, next) => { if (res.headersSent) return res.destroy(); res.status(e.status || 500).json({ error: e.status === 413 ? 'La petición es demasiado grande.' : e.message || 'Cortiva tuvo un problema.' }); });

/* ---------- Arranque ---------- */
for (const dir of fs.readdirSync(DATA).filter(d => ID.test(d))) {
  const folder = path.join(DATA, dir);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, 'job.json'), 'utf8')), source = fs.readdirSync(folder).find(f => f.startsWith('source.'));
    for (const f of fs.readdirSync(folder)) if (f.startsWith('render-') || CLIP.test(f) && !j.clips.some(c => c.name === f)) fs.rmSync(path.join(folder, f), { recursive: true, force: true }); // restos de un cierre inesperado
    if (source) jobs.set(j.id, { ...j, folder, source: path.join(folder, source) });
  } catch { if (fs.readdirSync(folder).every(f => f.startsWith('source.'))) fs.rmSync(folder, { recursive: true, force: true }); } // subida sin terminar
}
setInterval(() => { for (const [k, u] of uploads) if (Date.now() - u.seen > 864e5) { uploads.delete(k); fs.rmSync(u.folder, { recursive: true, force: true }); } }, 36e5).unref();
process.on('exit', () => { for (const t of [...tasks.values(), ...analyses.values()]) if (t.status === 'running' || t.status === 'rendering') t.stop?.(true); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit());

findPython();
if (engine.python) python('media.py', {}, { action: 'encoder' }).then(r => { engine.encoder = r.encoder; }, () => {});
const port = Number(process.env.PORT) || 3000;
app.listen(port, process.env.HOST || '127.0.0.1', e => {
  if (e) { console.error(e.code === 'EADDRINUSE' ? `El puerto ${port} está ocupado. Prueba con otro: PORT=3001` : e.message); process.exit(1); }
  console.log(`Cortiva listo en http://localhost:${port}`);
  if (engine.error) console.log(engine.error);
  else if (!hears()) console.log('Para tener subtítulos, pulsa «Activar subtítulos gratis» en la aplicación.');
  if (process.argv.includes('--open') && !process.env.CORTIVA_NO_OPEN) spawn(process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open', [`http://localhost:${port}`], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
});
