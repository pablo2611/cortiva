"""Transcripción local con faster-whisper. Es opcional: sin él, Cortiva funciona sin subtítulos automáticos."""
import os
import re
import unicodedata

import numpy as np

from common import RATE, say, start


def pcm(path, a, b):
    n = os.path.getsize(path) // 2
    i, j = max(0, int(a * RATE)), min(n, int(b * RATE))
    return np.fromfile(path, "<i2", max(0, j - i), offset=i * 2).astype(np.float32) / 32768


def load(name):
    from faster_whisper import BatchedInferencePipeline, WhisperModel
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    opts = dict(device="cpu", compute_type="int8", cpu_threads=max(2, min(6, (os.cpu_count() or 4) // 3)))
    try:
        m = WhisperModel(name, local_files_only=True, **opts)
    except Exception:
        m = WhisperModel(name, **opts)
    return BatchedInferencePipeline(m)


def tidy(raw):
    """Palabras [inicio, fin, texto] en orden, sin solapes ni duraciones absurdas."""
    out = []
    for s, e, t in sorted(raw):
        s = max(s, out[-1][1]) if out else s
        out.append([round(s, 3), round(min(max(e, s + 0.06), s + 1.6), 3), t])
    return out


def words(engine, audio, a, b, lang=None):
    """Transcribe un tramo. Devuelve las palabras, en segundos del video, y el idioma."""
    sound = pcm(audio, a, b)
    if len(sound) < RATE // 4 or float(np.abs(sound).max()) < 0.003:
        return [], lang
    segments, info = engine.transcribe(sound, batch_size=4, beam_size=1, language=lang, word_timestamps=True)
    out = []
    for s in segments:
        out += [(a + float(w.start), a + float(w.end), w.word.strip()) for w in s.words or [] if w.word.strip()]
        say(progress=min(95, int(100 * s.end * RATE / len(sound))))
    return tidy(out), (lang or info.language if out else lang)


def many(engine, audio, ranges, lang=None, on=None):
    """Transcribe varios tramos de hasta 29 s en una sola pasada: tres veces más rápido que uno a uno."""
    gap, parts, clips, at = RATE // 2, [], [], 0
    for a, b in ranges:
        sound = pcm(audio, a, b)
        clips.append({"start": at / RATE, "end": (at + len(sound)) / RATE})
        parts += [sound, np.zeros(gap, np.float32)]
        at += len(sound) + gap
    sound, found = np.concatenate(parts), [[] for _ in ranges]
    if float(np.abs(sound).max()) < 0.003:
        return found, lang
    segments, info = engine.transcribe(sound, batch_size=4, beam_size=1, language=lang, word_timestamps=True, vad_filter=False, clip_timestamps=clips)
    for s in segments:
        for w in s.words or []:
            i = max((i for i, c in enumerate(clips) if c["start"] <= float(w.start) + 0.05), default=0)
            move = ranges[i][0] - clips[i]["start"]
            if w.word.strip() and float(w.start) < clips[i]["end"]:
                found[i].append((float(w.start) + move, float(w.end) + move, w.word.strip()))
        if on:
            on(min(1, s.end * RATE / len(sound)))
    return [tidy(f) for f in found], lang or info.language


def split_rows(tokens, limit=17):
    """Una o dos filas, lo más parejas posible."""
    size = lambda a, b: len(" ".join(tokens[a:b]))
    if size(0, len(tokens)) <= limit or len(tokens) < 2:
        return [list(range(len(tokens)))]
    k = min(range(1, len(tokens)), key=lambda k: max(size(0, k), size(k, len(tokens))))
    return [list(range(k)), list(range(k, len(tokens)))]


def pages(found, a, b, most=6, limit=32):
    """Agrupa palabras en subtítulos cortos: cambia en pausas, puntos y cuando la línea se llena."""
    found = [w for w in found if a <= (w[0] + w[1]) / 2 < b]
    out, cur = [], []
    for i, w in enumerate(found):
        cur.append({"s": round(max(a, w[0]), 3), "e": round(min(b, w[1]), 3), "t": w[2]})
        nxt = found[i + 1] if i + 1 < len(found) else None
        text = " ".join(x["t"] for x in cur)
        if (not nxt or len(cur) >= most or nxt[0] - w[1] > 0.6 or re.search(r"[.?!…]$", w[2])
                or len(text) + len(nxt[2]) >= limit):
            out.append({"s": cur[0]["s"], "e": cur[-1]["e"], "words": cur})
            cur = []
    for p, q in zip(out, out[1:] + [None]):  # sin parpadeos entre subtítulos seguidos
        gap = (q["s"] if q else b) - p["e"]
        p["e"] = round(p["e"] + (gap if gap < 0.4 else 0.25), 3)
    return out


def sentences(found):
    out, cur = [], []
    for i, w in enumerate(found):
        cur.append(w)
        gap = found[i + 1][0] - w[1] if i + 1 < len(found) else 9
        if re.search(r"[.?!…][\"'»”)]*$", w[2]) or gap > 0.9 or w[1] - cur[0][0] > 16:
            out.append({"s": cur[0][0], "e": w[1], "gap": gap, "text": " ".join(x[2] for x in cur)})
            cur = []
    return out


def plain(s):
    return "".join(c for c in unicodedata.normalize("NFD", s.lower()) if unicodedata.category(c) != "Mn")


HOOK = set("""error errores secreto verdad mentira problema nadie nunca jamas siempre peor mejor increible imagina sabes sabias
descubri aprendi perdi gane dinero miedo muerte amor fracaso exito cambio odio locura importante atencion cuidado
clave razon truco consejo prohibido imposible primera ultimo vida gratis caro
mistake secret truth lie problem nobody never always worst best incredible imagine money fear death love failure success
hate crazy important key reason trick impossible free lost learned""".split())
STRONG = re.compile(r"\d|\b(mil|millon|millones|ciento|noventa|cien|duplic\w+|thousand|million|percent)\b")
WEAK = re.compile(r"^(entonces|bueno|este|pues|y|pero|o sea|osea|asi que|tambien|si|no|ya|ok|okay|aja|eh|em|eso|esa|ese|ahi|so|and|but|well|um|uh|yeah|then|also)\b")
HOUSE = re.compile(r"bienvenid|suscrib|siguenos|(siguiente|proxim[ao])s? (episodio|semana)|gracias por (acompa|la invit|ver|escuch)|pausa|patrocin|"
                   r"nos vemos|hola a todos|agenda de hoy|tomar (un poco de )?agua|mis notas|por correo|cual leemos|"
                   r"welcome|subscribe|sponsor|thanks for|see you|next (week|episode)|take a break")


def hook(text):
    """Cuánto invita a seguir viendo una frase inicial, entre 0 y 1."""
    p = plain(text).strip(" ¿¡\"'-")
    toks = re.findall(r"\w+", p)
    v = 0.3 + 0.3 * ("?" in text) + 0.18 * bool(STRONG.search(p)) + min(0.36, 0.18 * len(HOOK.intersection(toks)))
    v -= 0.2 * (len(toks) < 4) + 0.3 * bool(WEAK.match(p)) + 0.6 * bool(HOUSE.search(p))
    return min(1, max(0, v))


def title(text, limit=64):
    text = text.strip().rstrip(".")
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0].rstrip(",;:") + "…"
    return text[:1].upper() + text[1:]


def main(d):
    """Subtítulos de un tramo."""
    a, b = float(d["start"]), float(d["start"]) + float(d["length"])
    # Medio segundo de margen: la primera palabra se entiende mejor con su contexto.
    found, lang = words(load(d.get("model", "small")), d["audio"], max(0, a - 0.5), b + 0.5, d.get("lang"))
    say(progress=100, pages=pages(found, a, b), lang=lang)


if __name__ == "__main__":
    start(main)
