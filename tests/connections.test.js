'use strict';
/** Conexiones con clave propia y servidor MCP, contra un servicio simulado con el formato de OpenAI. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cortiva-c-')), OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'cortiva-o-')), PORT = 3978, FAKE = 3979, URL_ = `http://localhost:${PORT}`, KEY = 'clave-de-prueba-123';
const PY = process.env.CORTIVA_PYTHON || 'python', FF = execFileSync(PY, ['-c', 'import imageio_ffmpeg as f;print(f.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim();
const wait = ms => new Promise(r => setTimeout(r, ms)), seen = [];
let mode = 'ok', mcp, fake, n = 0;
const waiting = new Map();
const call = async (url, body, method = body ? 'POST' : 'GET') => { const r = await fetch(URL_ + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const rpc = (method, params) => new Promise((ok, no) => { const id = ++n; waiting.set(id, m => m.error ? no(Object.assign(Error(m.error.message), m.error)) : ok(m.result)); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); return { text: r.content[0].text, bad: !!r.isError }; };
const PHRASE = ['¿Sabes', 'cuál', 'es', 'el', 'error', 'más', 'caro?', 'Nadie'];

test.before(async () => {
  fake = http.createServer((req, res) => {
    const parts = []; req.on('data', d => parts.push(d)).on('end', () => {
      const body = Buffer.concat(parts), json = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
      seen.push({ url: req.url, auth: req.headers.authorization, body: body.toString('latin1').slice(0, 6000) });
      if (req.headers.authorization !== 'Bearer ' + KEY) return json(401, { error: { message: `Incorrect API key provided: ${(req.headers.authorization || '').slice(7)}` } });
      if (req.url === '/v1/models') return json(200, { data: [{ id: 'whisper-x' }, { id: 'chat-x' }] });
      if (req.url === '/v1/chat/completions') return json(200, { choices: [{ message: { content: mode === 'malo' ? 'no sé' : '```json\n{"clips":[{"n":0,"title":"Título del modelo","reason":"Gancho claro","score":91},{"n":7,"title":"inventado"}]}\n```' } }] });
      if (req.url !== '/v1/audio/transcriptions') return json(404, {});
      if (mode === 'caido') return json(400, {});
      const sec = (body.length - body.indexOf('data') - 8) / 32000, words = [], text = []; // como OpenAI: palabras sin signos, texto con ellos
      for (let i = 0, t = 0; t + .4 < sec; i++, t += .5) { const w = PHRASE[i % 8]; words.push({ word: w.replace(/[¿?]/g, ''), start: t, end: t + .4 }); text.push(w); }
      json(200, { language: 'spanish', text: text.join(' '), words, segments: [] });
    });
  }).listen(FAKE, '127.0.0.1');
  execFileSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=60', '-f', 'lavfi', '-i', 'sine=f=300:d=60', '-c:a', 'aac', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(OUT, 'charla.mp4')]);
  mcp = spawn(process.execPath, [path.join(ROOT, 'mcp.js')], { cwd: os.tmpdir(), env: { ...process.env, PORT, CORTIVA_DATA: DATA }, stdio: ['pipe', 'pipe', 'inherit'] });
  let rest = '';
  mcp.stdout.setEncoding('utf8').on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) { const m = JSON.parse(x); waiting.get(m.id)?.(m); waiting.delete(m.id); } });
});
test.after(async () => { mcp.stdin.end(); fake.close(); await wait(700); for (const d of [DATA, OUT]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('MCP: se presenta, abre Cortiva solo y rechaza lo que no entiende', async () => {
  const i = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(i.protocolVersion, '2025-06-18'); assert.equal(i.serverInfo.name, 'cortiva');
  const { tools } = await rpc('tools/list'); assert.equal(tools.length, 8); for (const t of tools) assert.equal(t.inputSchema.type, 'object');
  assert.match((await tool('ver_videos')).text, /No hay videos/); assert.equal((await fetch(URL_ + '/api/status')).status, 200);
  await assert.rejects(rpc('nada'), { code: -32601 }); await assert.rejects(tool('nada'), { code: -32602 });
  for (const [t, a] of [['abrir_video', {}], ['abrir_video', { ruta: path.join(OUT, 'no.mp4') }], ['ver_video', { video: '../../x' }], ['crear_clip', { video: 'a', inicio: 0, fin: 20, titulo: 'x', formato: 'raro' }]]) assert.equal((await tool(t, a)).bad, true);
});
const link = (o = {}) => ({ provider: 'otro', url: `http://localhost:${FAKE}/v1`, key: KEY, model: 'whisper-x', ...o });
test('conexiones: se prueban antes de guardar y la clave no vuelve a salir', async () => {
  const bad = await call('/api/connections/voice', link({ key: 'mala-clave-999' })); assert.equal(bad.status, 400); assert.match(bad.error, /clave no es válida/);
  const badText = await call('/api/connections/text', link({ key: 'mala-clave-999' })); assert.equal(badText.status, 400); assert.doesNotMatch(badText.error, /999/);
  assert.equal(fs.existsSync(path.join(DATA, 'conexiones.json')), false);
  for (const url of ['http://ejemplo.com/v1', 'file:///c:/x', 'nada']) assert.equal((await call('/api/connections/text', link({ url }))).status, 400);
  assert.equal((await call('/api/connections/__proto__', link())).status, 400);
  assert.deepEqual((await call('/api/connections/voice/models', link())).models, ['whisper-x']); assert.deepEqual((await call('/api/connections/text/models', link())).models, ['chat-x']);
  assert.equal((await call('/api/connections/voice', link())).voice.hasKey, true);
  const all = await call('/api/connections'); assert.doesNotMatch(JSON.stringify(all), new RegExp(KEY)); assert.equal((await call('/api/status')).dialogue, true);
  assert.equal((await call('/api/connections/voice', link({ key: '' }))).status, 200); // conserva la guardada
  const n0 = seen.length, other = await call('/api/connections/voice', link({ key: '', url: `http://127.0.0.1:${FAKE}/v1` })); assert.equal(other.status, 400); assert.ok(seen.slice(n0).every(s => !s.auth)); // y nunca la manda a otra dirección
});
let id;
test('el servicio de voz propio busca clips y escribe subtítulos con sus signos', async () => {
  const r = await tool('abrir_video', { ruta: path.join(OUT, 'charla.mp4') }); assert.equal(r.bad, false, r.text);
  id = /video: ([a-f0-9]{16})/.exec(r.text)[1]; assert.match(r.text, /¿Sabes cuál es el error más caro\?/); assert.ok(seen.some(s => /name="model"\r\n\r\nwhisper-x/.test(s.body)));
  const t = await tool('leer_dialogo', { video: id, inicio: 0, fin: 20 }); assert.match(t.text, /\[0\.0–.*¿Sabes cuál es/);
});
test('los títulos los escribe el modelo propio, con el estilo de cada persona', async () => {
  await call('/api/connections/notes', { notes: 'Canal de cocina' }); assert.equal((await call('/api/connections/text', link({ model: 'chat-x' }))).status, 200);
  const r = await tool('buscar_clips', { video: id, cantidad: 2, segundos: 20 }); assert.match(r.text, /«Título del modelo».*potencial 91/); assert.doesNotMatch(r.text, /inventado/);
  assert.ok(seen.some(s => s.url.endsWith('completions') && s.body.includes('Canal de cocina')));
  assert.equal(JSON.stringify((await call('/api/jobs/' + id)).highlights).includes('"text"'), false);
});
test('si un servicio falla, la búsqueda termina igual y lo cuenta', async () => {
  mode = 'malo'; let r = await tool('buscar_clips', { video: id, cantidad: 2 }); assert.match(r.text, /1\. «/); assert.match(r.text, /Aviso: Los títulos son los automáticos/);
  assert.equal((await call('/api/connections/text', null, 'DELETE')).text, null);
  mode = 'caido'; r = await tool('buscar_clips', { video: id, cantidad: 2 }); assert.match(r.text, /1\. «/); assert.match(r.text, /Aviso: Tu servicio de voz falló/);
});
test('MCP: crea un clip y lo guarda sin pisar archivos', async () => {
  mode = 'ok';
  const r = await tool('crear_clip', { video: id, inicio: 2, fin: 18, titulo: 'Mi clip', formato: 'cuadrado' }); assert.equal(r.bad, false, r.text); assert.match(r.text, /Clip listo: «Mi clip».*1080×1080/s);
  for (let i = 0; i < 2; i++) assert.equal((await tool('guardar_clips', { video: id, carpeta: OUT })).bad, false);
  assert.ok(fs.statSync(path.join(OUT, 'mi-clip.mp4')).size > 10000); assert.ok(fs.existsSync(path.join(OUT, 'mi-clip-2.mp4')));
  assert.equal((await tool('guardar_clips', { video: id, carpeta: path.join(OUT, 'no-existe') })).bad, true);
});
test('quitar una conexión borra la clave del disco', async () => {
  assert.match(fs.readFileSync(path.join(DATA, 'conexiones.json'), 'utf8'), new RegExp(KEY));
  await call('/api/connections/voice', null, 'DELETE'); assert.doesNotMatch(fs.readFileSync(path.join(DATA, 'conexiones.json'), 'utf8'), new RegExp(KEY));
});
