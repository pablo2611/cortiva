export const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const esc = x => String(x ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const pad = n => String(n).padStart(2, '0');
export function time(sec, tenths = false) {
  const n = Math.max(0, tenths ? Math.round(sec * 10) / 10 : Math.floor(sec)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, s = tenths ? (n % 60).toFixed(1).padStart(4, '0') : pad(Math.floor(n % 60));
  return h ? `${h}:${pad(m)}:${s}` : `${m}:${s}`;
}
export function lasting(sec) { const n = Math.max(0, Math.round(sec)), m = Math.floor(n / 60), s = n % 60; return m ? s ? `${m} min ${s} s` : `${m} min` : `${s} s`; }
export const left = s => s == null || !Number.isFinite(+s) ? 'Calculando tiempo restante' : s < 60 ? `Quedan unos ${Math.max(1, Math.ceil(s))} s` : `Quedan unos ${Math.ceil(s / 60)} min`;
export const size = b => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(1) + ' MB';
export const wait = ms => new Promise(r => setTimeout(r, ms));
export const reveal = el => el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' });
let hide;
export function toast(text) { const el = $('#toast'); el.textContent = text; el.classList.remove('hidden'); clearTimeout(hide); hide = setTimeout(() => el.classList.add('hidden'), 5500); }
export async function api(url, body, options = {}) {
  let r;
  try { r = await fetch(url, body === undefined ? options : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options }); }
  catch (e) { throw e.name === 'AbortError' ? e : Error('Sin conexión con Cortiva. Comprueba que sigue abierto en tu equipo.'); }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw Object.assign(Error(data?.error || 'Cortiva tuvo un problema. Inténtalo de nuevo.'), { status: r.status });
  return data;
}
/** Miniatura del mosaico para un segundo del video. */
export function thumb(map, id, t) {
  if (!map?.times?.length) return '';
  let i = 0;
  while (i + 1 < map.times.length && map.times[i + 1] <= t) i++;
  const rows = Math.ceil(map.times.length / map.cols), x = i % map.cols, y = Math.floor(i / map.cols);
  return `background-image:url(/api/jobs/${id}/strip.jpg?v=${map.times.length});background-size:${map.cols * 100}% ${rows * 100}%;background-position:${100 * x / (map.cols - 1)}% ${rows > 1 ? 100 * y / (rows - 1) : 0}%`;
}
/** Arrastre con ratón, dedo o lápiz. */
export function drag(el, { start, move, end }) {
  el.addEventListener('pointerdown', e => {
    if (e.button || start?.(e) === false) return;
    e.preventDefault(); e.stopPropagation(); el.setPointerCapture(e.pointerId); el.classList.add('dragging');
    const go = ev => move(ev), stop = ev => { el.classList.remove('dragging'); el.removeEventListener('pointermove', go); el.removeEventListener('pointerup', stop); el.removeEventListener('pointercancel', stop); end?.(ev); };
    el.addEventListener('pointermove', go); el.addEventListener('pointerup', stop); el.addEventListener('pointercancel', stop);
  });
}
