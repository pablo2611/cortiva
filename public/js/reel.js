/** Cálculos de un clip, sin interfaz. El exportador (motor/media.py) hace estas mismas cuentas. */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export function cameraAt(keys, t) {
  if (!keys?.length) return [.5, .42];
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m][0] <= t) lo = m + 1; else hi = m; }
  const a = keys[Math.max(0, lo - 1)], b = keys[lo];
  if (!b || !lo || b[3]) return [a[1], a[2]];
  let p = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
  p = p * p * (3 - 2 * p);
  return [a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p];
}
export function cropBox(sw, sh, aspect, zoom, cx, cy) {
  let [cw, ch] = sw / sh > aspect ? [sh * aspect, sh] : [sw, sw / aspect];
  cw /= zoom; ch /= zoom;
  return [clamp(cx * sw - cw / 2, 0, sw - cw), clamp(cy * sh - ch * .42, 0, sh - ch), cw, ch];
}
export function rows(tokens, limit = 17) {
  const len = (a, b) => tokens.slice(a, b).join(' ').length, ids = tokens.map((_, i) => i);
  if (len(0, ids.length) <= limit || ids.length < 2) return [ids];
  let best = 1, least = Infinity;
  for (let k = 1; k < ids.length; k++) { const m = Math.max(len(0, k), len(k, ids.length)); if (m < least) { least = m; best = k; } }
  return [ids.slice(0, best), ids.slice(best)];
}
/** Cambia el texto de un subtítulo repartiendo su tiempo según lo largo de cada palabra. */
export function rewrite(page, text) {
  const tokens = text.trim().split(/\s+/).filter(Boolean), a = page.words[0]?.s ?? page.s, b = page.words.at(-1)?.e ?? page.e;
  if (tokens.length === page.words.length) return { ...page, edited: true, words: page.words.map((w, i) => ({ ...w, t: tokens[i] })) };
  const total = tokens.reduce((n, t) => n + t.length + 1, 0);
  let at = a;
  return { ...page, edited: true, words: tokens.map(t => { const s = at; at += (b - a) * (t.length + 1) / total; return { t, s: +s.toFixed(3), e: +at.toFixed(3) }; }) };
}
/** Une los subtítulos nuevos con los que ya había: lo que la persona corrigió no se pierde. */
export function mergePages(old, covered, fresh) {
  if (!old || !covered) return fresh;
  const mid = p => (p.s + p.e) / 2, inside = p => mid(p) >= covered[0] && mid(p) <= covered[1];
  return [...old, ...fresh.filter(p => !inside(p))].sort((x, y) => x.s - y.s).filter((p, i, all) => !i || p.s >= all[i - 1].s + .05);
}
/** Sustituye el borrador por el texto afinado, salvo lo corregido a mano. */
export function refinePages(old, fresh, a, b) {
  const kept = (old || []).filter(p => p.edited || (p.s + p.e) / 2 < a || (p.s + p.e) / 2 > b), hits = p => kept.some(k => Math.min(p.e, k.e) - Math.max(p.s, k.s) > .3 * Math.min(p.e - p.s, k.e - k.s));
  return [...kept, ...fresh.filter(p => !hits(p))].sort((x, y) => x.s - y.s);
}
export const visible = (pages, a, b) => (pages || []).filter(p => p.words.length && p.e > a + .05 && p.s < b - .05);
