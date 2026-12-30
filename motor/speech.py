"""Transcripción: en este equipo con faster-whisper, o con el servicio que conecte cada persona. Las dos son opcionales."""
import difflib
import io
import json
import os
import re
import sys
import time
import unicodedata
import uuid
import wave

import numpy as np

from common import RATE, say, start


def pcm(path, a, b):
    n = os.path.getsize(path) // 2
    i, j = max(0, int(a * RATE)), min(n, int(b * RATE))
    return np.fromfile(path, "<i2", max(0, j - i), offset=i * 2).astype(np.float32) / 32768


LANGS = dict(spanish="es", english="en", portuguese="pt", french="fr", italian="it", german="de", catalan="ca", galician="gl",
             basque="eu", dutch="nl", polish="pl", russian="ru", turkish="tr", arabic="ar", hindi="hi", japanese="ja", korean="ko", chinese="zh")


class Remote:
    """Servicio de transcripción compatible con OpenAI, con la clave de quien usa Cortiva."""

    def __init__(self, link):
        self.link = link

    def hear(self, sound, lang=None):
        """Palabras [(inicio, fin, texto)] dentro del sonido, y el idioma."""
        import ssl
        import urllib.error
        import urllib.request
        out = io.BytesIO()
        with wave.open(out, "wb") as f:
            f.setnchannels(1)
            f.setsampwidth(2)
            f.setframerate(RATE)
            f.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
        mark, body = uuid.uuid4().hex, b""
        fields = [("model", self.link["model"]), ("response_format", "verbose_json"), ("timestamp_granularities[]", "word"), ("timestamp_granularities[]", "segment")]
        for k, v in fields + ([("language", lang)] if lang else []):
            body += f'--{mark}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
        body += f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + out.getvalue() + f"\r\n--{mark}--\r\n".encode()
        head = {"Content-Type": f"multipart/form-data; boundary={mark}", "User-Agent": "Cortiva/2"}
        if self.link.get("key"):
            head["Authorization"] = "Bearer " + self.link["key"]
        try:
            import certifi
            safe = ssl.create_default_context(cafile=certifi.where())
        except ImportError:
            safe = ssl.create_default_context()
        for tries in range(3):
            try:
                with urllib.request.urlopen(urllib.request.Request(self.link["url"] + "/audio/transcriptions", body, head), timeout=180, context=safe) as r:
                    return self.read(json.loads(r.read()))
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503) and tries < 2:
                    time.sleep(min(20, float(e.headers.get("Retry-After") or 0) if re.fullmatch(r"[\d.]+", e.headers.get("Retry-After") or "") else 2 * (tries + 1)))
                    continue
                why = {401: "la clave no es válida", 403: "tu clave no tiene permiso", 404: "no existe ese modelo o esa dirección", 413: "el audio es demasiado grande para el servicio",
                       429: "llegaste al límite de tu cuenta"}.get(e.code, f"respondió con un error {e.code}")
                raise RuntimeError("Servicio de voz: " + why) from None
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                raise RuntimeError("Servicio de voz: no se pudo conectar") from None
            except ValueError:
                raise RuntimeError("Servicio de voz: no respondió como se esperaba") from None

    @staticmethod
    def read(d):
        said = d.get("segments") or []
        found = [(float(w["start"]), float(w["end"]), str(w["word"]).strip()) for w in d.get("words") or [x for s in said for x in s.get("words") or []] if str(w.get("word", "")).strip()]
        if not found:  # sin tiempos por palabra: se reparten dentro de cada frase
            for s in said:
                parts = str(s.get("text", "")).split()
                size, at = sum(len(p) + 1 for p in parts), float(s["start"])
                for p in parts:
                    end = at + (float(s["end"]) - float(s["start"])) * (len(p) + 1) / size
                    found.append((at, end, p))
                    at = end
        if not found and str(d.get("text", "")).strip():
            raise RuntimeError("Servicio de voz: este modelo no indica cuándo se dice cada palabra. Usa uno de la familia Whisper")
        lang = str(d.get("language") or "").lower()
        return punctuate(found, d.get("text") or " ".join(str(s.get("text", "")) for s in said)), LANGS.get(lang, lang if len(lang) == 2 else None)


def punctuate(found, text):
    """Algunos servicios dan las palabras sueltas sin signos: se recuperan del texto completo."""
    norm = lambda t: re.sub(r"\W", "", t.lower())
    full = [t for t in text.split() if norm(t)]
    a, b = [norm(w[2]) for w in found], [norm(t) for t in full]
    out = list(found)
    for i, j, n in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
        for k in range(n):
            out[i + k] = (*found[i + k][:2], full[j + k])
    return out


def load(name, link=None):
    if link:
        return Remote(link)
    from faster_whisper import BatchedInferencePipeline, WhisperModel
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    opts = dict(device="cpu", compute_type="int8", cpu_threads=max(2, min(6, (os.cpu_count() or 4) // 3)))
    try:
        m = WhisperModel(name, local_files_only=True, **opts)
    except Exception:
        say(stage="Descargando la voz por primera vez")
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
    if isinstance(engine, Remote):
        found, heard = engine.hear(sound, lang)
        return tidy([(a + s, a + e, t) for s, e, t in found]), lang or heard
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

    def place(s, e, t):
        i = max((i for i, c in enumerate(clips) if c["start"] <= s + 0.05), default=0)
        move = ranges[i][0] - clips[i]["start"]
        if t and s < clips[i]["end"]:
            found[i].append((s + move, min(e, clips[i]["end"]) + move, t))

    if isinstance(engine, Remote):
        got, heard = engine.hear(sound, lang)
        for w in got:
            place(*w)
        return [tidy(f) for f in found], lang or heard
    segments, info = engine.transcribe(sound, batch_size=4, beam_size=1, language=lang, word_timestamps=True, vad_filter=False, clip_timestamps=clips)
    for s in segments:
        for w in s.words or []:
            place(float(w.start), float(w.end), w.word.strip())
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
    found, lang = words(load(d.get("model", "small"), d.get("voice")), d["audio"], max(0, a - 0.5), b + 0.5, d.get("lang"))
    say(progress=100, pages=pages(found, a, b), lang=lang)


def test(d):
    """Comprueba la conexión con un segundo de tono suave."""
    load("", d["voice"]).hear(0.05 * np.sin(np.arange(RATE) * 0.15).astype(np.float32))
    say(ok=True)


def prepare(_):
    """Descarga los modelos para que el primer video no tenga que esperar."""
    load("base")
    load("small")
    say(ok=True)


if __name__ == "__main__":
    start({"test": test, "prepare": prepare}.get("".join(sys.argv[1:]), main))
