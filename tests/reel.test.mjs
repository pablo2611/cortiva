import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraAt, cropBox, mergePages, refinePages, rewrite, rows, visible } from '../public/js/reel.js';
const page = (s, e, ...t) => ({ s, e, words: t.map((x, i) => ({ t: x, s: s + (e - s) * i / t.length, e: s + (e - s) * (i + 1) / t.length })) });

test('el recorte nunca sale de la imagen', () => {
  for (const x of [-1, 0, .5, 1, 2]) for (const a of [9 / 16, 1, 16 / 9]) { const [l, t, w, h] = cropBox(1920, 1080, a, 1.4, x, x); assert.ok(l >= 0 && t >= 0 && l + w <= 1920.01 && t + h <= 1080.01); assert.ok(Math.abs(w / h - a) < .01); }
});
test('la cámara salta en los cortes y se suaviza dentro del plano', () => {
  const k = [[0, .2, .4, 1], [2, .2, .4, 0], [3, .6, .4, 0], [5, .9, .4, 1]];
  assert.equal(cameraAt(k, 1)[0], .2); assert.ok(Math.abs(cameraAt(k, 2.5)[0] - .4) < .001); assert.equal(cameraAt(k, 4.99)[0], .6); assert.equal(cameraAt(k, 5)[0], .9); assert.deepEqual(cameraAt([], 1), [.5, .42]);
});
test('corregir un subtítulo conserva su tiempo', () => {
  const p = rewrite(page(10, 12, 'uno', 'dos'), 'uno dos y tres');
  assert.equal(p.words.length, 4); assert.equal(p.words[0].s, 10); assert.ok(Math.abs(p.words.at(-1).e - 12) < .01); assert.equal(rewrite(page(1, 2, 'a'), '  ').words.length, 0);
});
test('ampliar o afinar no pisa lo corregido a mano', () => {
  const mine = rewrite(page(2, 4, 'mal'), 'bien'), old = [page(0, 2, 'a'), mine];
  assert.deepEqual(mergePages(old, [0, 4], [page(2, 4, 'mal'), page(4, 6, 'c')]).map(p => p.words[0].t), ['a', 'bien', 'c']);
  assert.deepEqual(refinePages(old, [page(0, 2, 'A'), page(2.1, 4, 'mal')], 0, 4).map(p => p.words[0].t), ['A', 'bien']);
});
test('filas y tramo visible', () => {
  assert.equal(rows(['corto']).length, 1); assert.equal(rows('una frase bastante larga aquí'.split(' ')).length, 2);
  assert.equal(visible([page(0, 1, 'a'), page(5, 6, 'b'), { s: 5, e: 6, words: [] }], 4, 9).length, 1);
});
