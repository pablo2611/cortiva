'use strict';
/** Alternativa en la nube para entender el diálogo. Solo se usa si hay NVIDIA_API_KEY y no está instalado el módulo de voz local. */
const fs = require('fs'), path = require('path');
const ASR = 'https://2b940e91-a70e-4483-a958-d50408b96589.invocation.api.nvcf.nvidia.com/v1/audio/transcriptions';
const LLM = 'https://integrate.api.nvidia.com/v1/chat/completions';
const auth = () => ({ Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` });

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
async function listen(file, start, length) {
  const f = await fs.promises.open(file), buf = Buffer.alloc(Math.floor(length * 16000) * 2);
  try { await f.read(buf, 0, buf.length, Math.floor(start * 16000) * 2); } finally { await f.close(); }
  const form = new FormData();
  form.append('file', new Blob([wav(buf)], { type: 'audio/wav' }), 'audio.wav');
  form.append('language', 'es-ES');
  const r = await fetch(ASR, { method: 'POST', headers: auth(), body: form, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw Error(`transcripción (${r.status})`);
  const d = await r.json();
  return String(d.text || d.transcript || '').trim().slice(0, 450);
}
async function refine(j, result, a) {
  const parts = result.candidates.flatMap((c, i) => [0, 1, 2].map(k => ({ i, offset: Math.round(c.probe / 3 * k * 10) / 10, length: c.probe / 3 }))), heard = result.candidates.map(() => []);
  let next = 0, done = 0;
  a.stage = 'Escuchando los diálogos';
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < parts.length) {
      const p = parts[next++];
      const text = await listen(path.join(j.folder, 'audio.pcm'), result.candidates[p.i].start + p.offset, p.length).catch(() => '');
      if (text) heard[p.i].push({ offset: p.offset, text });
      a.progress = 60 + Math.round(34 * ++done / parts.length);
    }
  }));
  if (heard.flat().length < parts.length * 0.35) return result.clips;
  a.stage = 'Eligiendo momentos con sentido';
  const data = result.candidates.map((c, i) => ({ band: c.band, candidate: i, frases: heard[i].sort((x, y) => x.offset - y.offset) }));
  const r = await fetch(LLM, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000), body: JSON.stringify({
    model: process.env.NVIDIA_LLM_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b', temperature: 0.15, max_tokens: 1600, chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: 'system', content: 'Responde exclusivamente JSON válido, sin markdown. Usa solo el material proporcionado.' },
      { role: 'user', content: `Eres editor de reels. Elige UN candidato por cada band, el que mejor empiece y tenga sentido completo. offset es el segundo, dentro del candidato, donde conviene empezar. Responde {"picks":[{"band":0,"candidate":0,"offset":0,"score":75,"title":"título de máximo 8 palabras basado en lo que se dice","reason":"motivo de máximo 12 palabras"}]}. Datos: ${JSON.stringify(data).slice(0, 26000)}` }] }) });
  if (!r.ok) throw Error(`selección (${r.status})`);
  const picks = JSON.parse((await r.json()).choices[0].message.content.match(/\{[\s\S]*\}/)[0]).picks || [];
  return result.clips.map(clip => {
    const p = picks.find(p => p.band === clip.band), c = result.candidates[p?.candidate];
    if (!c || c.band !== clip.band) return clip;
    const start = Math.max(c.slotStart, Math.min(c.slotEnd - c.duration, c.start + (Number(p.offset) || 0)));
    return { ...clip, start, end: Math.min(j.duration, start + c.duration), duration: Math.min(j.duration - start, c.duration), title: String(p.title || clip.title).slice(0, 70),
      score: Math.max(1, Math.min(99, Math.round(Number(p.score)) || clip.score)), reason: String(p.reason || clip.reason).slice(0, 95), method: 'dialogue' };
  });
}
module.exports = { refine };
