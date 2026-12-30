import { $, $$, api, esc, toast } from './util.js';

const box = $('#connections');
let data = null, changed = false, after = () => {};
const WORDS = {
  voice: { title: 'Escuchar y subtitular', off: d => d.localVoice ? 'Ahora se hace en este equipo, gratis y sin enviar nada. Conecta un servicio si quieres que vaya más rápido.' : 'La opción gratis funciona en este equipo, sin claves. O conecta un servicio, si prefieres.', sends: 'Se enviará el audio de los tramos que se escuchen.' },
  text: { title: 'Títulos con IA', off: () => 'Ahora los títulos son frases del propio video. Conecta un modelo para que los escriba.', sends: 'Se enviará la transcripción de los clips, nunca el video.' },
};
function card(kind) {
  const w = WORDS[kind], c = data[kind], list = data.providers[kind], cur = c?.provider || Object.keys(list)[0];
  return `<form class="link-card" data-kind="${kind}"><div class="link-head"><h4>${w.title}</h4><span class="chip ${c || kind === 'voice' && data.localVoice ? 'on' : ''}">${c ? esc(list[c.provider]?.name || c.provider) : kind === 'voice' && data.localVoice ? 'En este equipo' : 'Sin conectar'}</span></div>
    <p class="tip">${c ? `Conectado con ${esc(c.model)}.` : w.off(data)}</p>
    ${kind === 'voice' && !c && !data.localVoice ? '<div><button type="button" class="primary-btn" data-voice>Activar subtítulos gratis</button></div>' : ''}
    <div class="link-fields"><label class="field">Servicio<select name="provider">${Object.entries(list).map(([k, p]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label class="field" data-url>Dirección<input name="url" type="url" placeholder="https://mi-servicio.com/v1" spellcheck="false"></label>
      <label class="field" data-key><span>Tu clave <a target="_blank" rel="noopener noreferrer">Conseguir una</a></span><input name="key" type="password" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span>Modelo <button type="button" class="link-btn" data-models>Ver modelos</button></span><input name="model" placeholder="Pega tu clave y pulsa «Ver modelos»" list="models-${kind}" autocomplete="off" spellcheck="false"><datalist id="models-${kind}"></datalist></label></div>
    <p class="link-error hidden" role="alert"></p>
    <div class="link-foot"><small>${w.sends}</small>${c ? '<button type="button" class="link-btn danger" data-forget>Quitar</button>' : ''}<button class="primary-btn">Probar y guardar</button></div></form>`;
}
function draw() {
  const m = data.mcp, args = [m.script], env = m.port === 3000 ? {} : { env: { PORT: String(m.port) } };
  const json = JSON.stringify({ mcpServers: { cortiva: { command: m.command, args, ...env } } }, null, 2), cli = `claude mcp add cortiva ${m.port === 3000 ? '' : `-e PORT=${m.port} `}-- ${m.command} "${m.script}"`;
  $('#linksBody').innerHTML = `<section class="link-card"><div class="link-head"><h4>Claude y otros asistentes</h4><span class="chip on">Sin claves · MCP</span></div>
      <p class="tip">Pídele a tu asistente «abre este video y saca los tres mejores reels». Usa tu propia cuenta de Claude, Cursor u otra aplicación compatible con MCP.</p>
      <div class="copy"><span>Claude Code: pega esto en la terminal</span><pre>${esc(cli)}</pre><button type="button" class="small-btn" data-copy="0">Copiar</button></div>
      <details><summary>Claude Desktop, Cursor y otros</summary><div class="copy"><span>Añade esto a su configuración de MCP y reinicia la aplicación</span><pre>${esc(json)}</pre><button type="button" class="small-btn" data-copy="1">Copiar</button></div></details></section>
    ${card('voice')}${card('text')}
    <form class="link-card" id="notesForm"><div class="link-head"><h4>Tu estilo</h4></div><p class="tip">Cuenta de qué va tu canal y cómo quieres los títulos. Se usa con «Títulos con IA».</p>
      <textarea name="notes" rows="3" maxlength="1500" aria-label="Tu estilo" placeholder="Ej.: Canal de finanzas para gente joven. Títulos cercanos, sin signos de exclamación.">${esc(data.notes)}</textarea><div class="link-foot"><small></small><button class="primary-btn">Guardar</button></div></form>`;
  $$('[data-copy]', box).forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText([cli, json][b.dataset.copy]); b.textContent = 'Copiado'; } catch { getSelection().selectAllChildren(b.previousElementSibling); b.textContent = 'Pulsa Ctrl+C'; } setTimeout(() => { b.textContent = 'Copiar'; }, 2000); });
  $$('form[data-kind]', box).forEach(wire);
  $('#notesForm').onsubmit = async e => { e.preventDefault(); try { data = await api('/api/connections/notes', { notes: e.target.notes.value }); toast('Estilo guardado.'); } catch (err) { toast(err.message); } };
}
function wire(f) {
  const kind = f.dataset.kind, list = data.providers[kind], saved = data[kind], err = $('.link-error', f), main = $('.primary-btn', f);
  const say = t => { err.textContent = t || ''; err.classList.toggle('hidden', !t); };
  const fit = () => {
    const p = list[f.provider.value], same = saved?.provider === f.provider.value, a = $('[data-key] a', f);
    $('[data-url]', f).classList.toggle('hidden', !p.custom); f.url.value = same ? saved.url : ''; f.url.disabled = !p.custom;
    $('[data-key]', f).classList.toggle('hidden', !!p.keyless && !p.custom); a.classList.toggle('hidden', !p.keys); if (p.keys) a.href = p.keys;
    f.key.value = ''; f.key.placeholder = same && saved.hasKey ? 'Guardada. Escribe otra para cambiarla' : p.keyless ? 'Opcional' : 'Pégala aquí';
    f.model.value = same ? saved.model : p.model || ''; $('datalist', f).innerHTML = ''; say();
  };
  const body = () => ({ provider: f.provider.value, url: f.url.value, key: f.key.value, model: f.model.value });
  f.provider.onchange = fit; fit();
  $('[data-models]', f).onclick = async e => {
    const b = e.target; b.disabled = true; say();
    try { const { models } = await api(`/api/connections/${kind}/models`, body()); $('datalist', f).innerHTML = models.map(m => `<option value="${esc(m)}">`).join(''); b.textContent = models.length ? `${models.length} disponibles` : 'Escríbelo a mano'; f.model.value = ''; f.model.focus(); try { f.model.showPicker(); } catch { /* el navegador lo abre al escribir */ } }
    catch (x) { say(x.message); }
    b.disabled = false;
  };
  f.onsubmit = async e => {
    e.preventDefault(); say(); main.disabled = true; main.textContent = 'Probando…';
    try { data = await api('/api/connections/' + kind, body()); changed = true; draw(); toast('Conexión probada y guardada en este equipo.'); }
    catch (x) { say(x.message); main.disabled = false; main.textContent = 'Probar y guardar'; }
  };
  const off = $('[data-forget]', f);
  if (off) off.onclick = async () => { try { data = await api('/api/connections/' + kind, undefined, { method: 'DELETE' }); changed = true; draw(); toast('Conexión quitada y clave borrada.'); } catch (x) { say(x.message); } };
}
export function connections(done) {
  after = done;
  for (const b of $$('[data-links]')) b.onclick = async () => { try { data = await api('/api/connections'); changed = false; draw(); box.showModal(); box.scrollTop = 0; } catch (e) { toast(e.message); } };
  $('#linksClose').onclick = () => box.close();
  box.onclick = e => { if (e.target === box) box.close(); };
  box.onclose = () => { $('#linksBody').innerHTML = ''; if (changed) after(); };
}
