'use strict';
/** Arranca Cortiva de verdad con videos creados al momento. Necesita Python preparado. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cortiva-')), PORT = 3977, URL_ = `http://localhost:${PORT}`;
const PY = process.env.CORTIVA_PYTHON || 'python', FF = execFileSync(PY, ['-c', 'import imageio_ffmpeg as f;print(f.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim();
const wait = ms => new Promise(r => setTimeout(r, ms));
let server, id;
const boot = async () => { server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT, CORTIVA_DATA: DATA }, stdio: ['ignore', 'inherit', 'inherit'] }); for (let i = 0; i < 80; i++) { try { if ((await fetch(URL_ + '/api/status')).ok) return; } catch { await wait(150); } } throw Error('no arrancó'); };
const call = async (url, body, method = body ? 'POST' : 'GET') => { const r = await fetch(URL_ + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const upload = async (file, name = path.basename(file)) => {
  const data = fs.readFileSync(file), s = await call('/api/uploads/start', { name, size: data.length });
  for (let i = 0; i < s.total; i++) assert.equal((await fetch(`${URL_}/api/uploads/${s.id}/chunk/${i}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: data.subarray(i * s.chunkSize, (i + 1) * s.chunkSize) })).status, 200);
  return call(`/api/uploads/${s.id}/finish`, {});
};
const analysed = async j => { for (;;) { const v = await call('/api/jobs/' + j); if (v.analysis?.status !== 'running') return v; await wait(250); } };
const finished = async t => { for (;;) { const v = await call('/api/exports/' + t); if (v.status !== 'rendering') return v; await wait(200); } };
const make = (name, size, audio, sec = 40) => { const f = path.join(DATA, '..', name); execFileSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=25:d=${sec}`, ...(audio ? ['-f', 'lavfi', '-i', `sine=f=300:d=${sec}`, '-c:a', 'aac'] : []), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', f]); return f; };
const probe = f => { try { execFileSync(FF, ['-hide_banner', '-i', f], { stdio: 'pipe' }); } catch (e) { return String(e.stderr); } };
test.before(boot);
test.after(async () => { server.kill(); await wait(400); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('sube, busca reels sin solapes y prepara la línea de tiempo', async () => {
  ({ id } = await upload(make('cortiva-a.mp4', '1280x720', true), 'Mi charla ñ.mp4')); assert.ok(id);
  const j = await analysed(id);
  assert.equal(j.analysis.error, null); assert.equal(j.title, 'Mi charla ñ'); assert.ok(j.highlights.length);
  j.highlights.forEach((h, i) => { assert.ok(h.start >= 0 && h.end <= j.duration + .1); if (i) assert.ok(h.start >= j.highlights[i - 1].end); });
  const m = await call(`/api/jobs/${id}/map`); assert.ok(m.times.length > 5 && m.wave.length > 50); assert.equal((await fetch(`${URL_}/api/jobs/${id}/strip.jpg`)).headers.get('content-type'), 'image/jpeg');
});
const captions = { style: 'resaltado', y: .7, size: 1, pages: [{ s: 2, e: 5, words: [{ t: 'Hola:', s: 2, e: 3 }, { t: "l'área {x} \\N", s: 3, e: 5 }] }] };
for (const [aspect, resolution, want] of [['9:16', '360x640', '360x640'], ['1:1', '720x720', '720x720'], ['16:9', '1280x720', '1280x720'], ['original', null, '1280x720']])
  test(`exporta ${aspect} con el tamaño pedido y subtítulos`, async () => {
    const t = await finished((await call(`/api/jobs/${id}/export-start`, { start: 1, length: 15, aspect, resolution, captions, fadeOut: true, follow: aspect === '9:16', title: 'Prueba ' + aspect })).id);
    assert.equal(t.error, null);
    const f = path.join(DATA, id, path.basename(t.url)), info = probe(f);
    assert.match(info, new RegExp(want)); assert.match(info, /Duration: 00:00:1(4\.9|5\.0)/); assert.match(info, /Audio: aac/);
  });
test('descarga, ZIP, rangos y borrado', async () => {
  const { downloads: d } = await call('/api/jobs/' + id); assert.equal(d.length, 4);
  assert.match((await fetch(URL_ + d[0].url)).headers.get('content-disposition'), /prueba-original\.mp4/);
  assert.equal((await fetch(URL_ + d[0].previewUrl, { headers: { Range: 'bytes=0-9' } })).status, 206);
  const zip = Buffer.from(await (await fetch(`${URL_}/api/jobs/${id}/zip`)).arrayBuffer()); assert.equal(zip.subarray(0, 2).toString(), 'PK'); assert.ok(zip.length > d.reduce((n, x) => n + x.size, 0));
  assert.equal((await call(d[0].url, null, 'DELETE')).downloads.length, 3);
});
test('enfoque de un clip ya creado conserva el original para comparar', async () => {
  const c = (await call('/api/jobs/' + id)).downloads.find(x => x.aspect === '16:9');
  assert.equal((await finished((await call(`/api/jobs/${id}/focus-clip-start`, { name: c.name, resolution: '360x640' })).id)).status, 'done');
  const d = (await call('/api/jobs/' + id)).downloads[0]; assert.equal(d.from, c.name); assert.equal(d.beforePreviewUrl, c.previewUrl); assert.equal(d.width, 360);
});
test('cancela sin dejar restos y sobrevive a un reinicio', async () => {
  const { id: t } = await call(`/api/jobs/${id}/export-start`, { start: 0, length: 40, aspect: '9:16', resolution: '1080x1920', enhance: true, follow: true });
  assert.equal((await call(`/api/jobs/${id}/export-start`, { start: 0, length: 20 })).status, 409);
  await wait(900); await call(`/api/exports/${t}/cancel`, {}); assert.equal((await finished(t)).status, 'cancelled'); await wait(700);
  assert.equal(fs.readdirSync(path.join(DATA, id)).filter(f => f.startsWith('clip-')).length, 4);
  server.kill(); await wait(500); await boot();
  const j = await call('/api/jobs/' + id); assert.equal(j.downloads.length, 4); assert.ok(j.highlights.length);
});
test('video vertical sin audio', async () => {
  const { id: v } = await upload(make('cortiva-b.mp4', '406x720', false, 20)); const j = await analysed(v);
  assert.equal(j.audio, false); assert.equal(j.analysis.error, null);
  const t = await finished((await call(`/api/jobs/${v}/batch-start`, { indices: [0], aspect: '9:16', resolution: '360x640', captions: null })).id); assert.equal(t.status, 'done');
  assert.equal((await call('/api/jobs/' + v, null, 'DELETE')).ok, true); assert.equal(fs.existsSync(path.join(DATA, v)), false);
});
test('rechaza archivos falsos, tramos imposibles y accesos ajenos', async () => {
  const bad = path.join(DATA, '..', 'cortiva-falso.mp4'); fs.writeFileSync(bad, 'no soy un video');
  assert.match((await upload(bad)).error, /No se pudo abrir/); assert.equal(fs.readdirSync(DATA).length, 1);
  assert.equal((await call('/api/uploads/start', { name: 'x.exe', size: 5 })).status, 400);
  assert.equal((await fetch(`${URL_}/api/voice/install`, { method: 'POST', headers: { Origin: 'https://otra.web' } })).status, 403); assert.equal((await fetch(`${URL_}/api/voice`).then(r => r.json())).status, 'idle');
  for (const r of [{ start: -1, length: 20 }, { start: 35, length: 20 }, { start: 0, length: 5 }]) assert.equal((await call(`/api/jobs/${id}/export-start`, r)).status, 400);
  assert.notEqual((await fetch(`${URL_}/api/watch/${id}/..%2F..%2Fjob.json`)).status, 200);
  assert.equal((await fetch(`${URL_}/api/jobs/${id}`, { method: 'DELETE', headers: { Origin: 'https://otra.web' } })).status, 403);
  assert.equal(await new Promise(r => http.get({ port: PORT, path: '/api/jobs', agent: false, headers: { Host: 'otra.web' } }, x => { x.resume(); x.on('end', () => r(x.statusCode)); })), 403);
});
