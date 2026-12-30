"""Busca reels en todo el video: sonido, cambios de imagen y rostros primero; diálogo después.

Lee el video una sola vez y solo sus fotogramas clave, así que un video largo se explora en poco tiempo.
Los resultados son sugerencias que conviene revisar.
"""
import importlib.util
import math
import os
import re
import subprocess
import threading

import cv2
import numpy as np

import speech
from common import ASSETS, RATE, popen, probe, run, say, start

TW, TH, COLS = 160, 90, 10


def explore(source, info, folder):
    """Audio a disco, miniaturas para la línea de tiempo y una muestra visual cada pocos segundos."""
    duration, step = info["duration"], max(1.5, info["duration"] / 240)
    k = 480 / info["width"]
    w, h = 480, max(48, round(info["height"] * k / 2) * 2)
    audio = os.path.join(folder, "audio.pcm")
    pick = f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{step:.3f})',scale={w}:{h}:flags=fast_bilinear,showinfo,format=bgr24"
    args = ["-y", "-nostats", "-skip_frame", "nokey", "-i", source, "-map", "0:v:0", "-vf", pick, "-fps_mode", "passthrough",
            "-f", "rawvideo", "pipe:1"]
    if info["audio"]:
        args += ["-map", "0:a:0", "-ac", "1", "-ar", RATE, "-af", "aresample=async=1:first_pts=0", "-f", "s16le", audio]
    p = popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    stamps = []

    def listen():
        for raw in p.stderr:
            m = re.search(rb"pts_time:\s*([\d.]+)", raw)
            if m:
                stamps.append(float(m[1]))
    ear = threading.Thread(target=listen, daemon=True)
    ear.start()
    frames, size = [], w * h * 3
    while len(data := p.stdout.read(size)) == size:
        frames.append(np.frombuffer(data, np.uint8).reshape(h, w, 3))
        if len(frames) % 12 == 0 and stamps:
            say(progress=min(6, int(6 * stamps[-1] / duration)), stage="Explorando todo el video")
    code = p.wait()
    ear.join()
    got = list(zip(stamps, frames))
    if len(got) < min(6, duration / step * 0.3):  # videos casi sin fotogramas clave
        got = seek(source, duration, w, h)
    if code and not got:
        raise RuntimeError("No se pudo leer la imagen del video.")
    if not info["audio"] or not os.path.exists(audio):
        open(audio, "wb").close()
    return got, audio


def seek(source, duration, w, h):
    cap, out = cv2.VideoCapture(source), []
    for t in np.arange(0, duration, max(3.5, duration / 120)):
        cap.set(cv2.CAP_PROP_POS_MSEC, float(t) * 1000)
        ok, frame = cap.read()
        if ok:
            out.append((float(t), cv2.resize(frame, (w, h))))
    cap.release()
    return out


def visual(got):
    """(segundo, movimiento, tamaño del rostro, brillo) de cada muestra y dónde está el rostro principal."""
    h, w = got[0][1].shape[:2]
    net = cv2.FaceDetectorYN.create(os.path.join(ASSETS, "face_detector.onnx"), "", (w, h), 0.62, 0.3, 40)
    out, spots, before = [], [], None
    for t, frame in got:
        gray = cv2.cvtColor(cv2.resize(frame, (160, 90)), cv2.COLOR_BGR2GRAY)
        motion = 0 if before is None else float(cv2.absdiff(gray, before).mean()) / 70
        before = gray
        found = net.detect(frame)[1]
        face = 0 if found is None else max(float(f[2] * f[3]) for f in found) / (w * h)
        big = None if found is None else max(found, key=lambda f: f[2] * f[3])
        spots.append(None if big is None else [round(float(big[0] + big[2] / 2) / w, 3), round(float(big[1] + big[3] / 2) / h, 3)])
        out.append((t, min(1, motion), min(1, face * 10), float(gray.mean()) / 255))
    return out, spots


def strip(got, folder):
    """Mosaico de miniaturas: una sola imagen para toda la línea de tiempo."""
    got = got[:240]
    sheet = np.zeros((math.ceil(len(got) / COLS) * TH, COLS * TW, 3), np.uint8)
    for i, (_, frame) in enumerate(got):
        h, w = frame.shape[:2]
        k = max(TW / w, TH / h)
        big = cv2.resize(frame, (max(TW, round(w * k)), max(TH, round(h * k))), interpolation=cv2.INTER_AREA)
        y0, x0 = (big.shape[0] - TH) // 3, (big.shape[1] - TW) // 2
        y, x = divmod(i, COLS)
        sheet[y * TH:(y + 1) * TH, x * TW:(x + 1) * TW] = big[y0:y0 + TH, x0:x0 + TW]
    cv2.imencode(".jpg", sheet, [cv2.IMWRITE_JPEG_QUALITY, 76])[1].tofile(os.path.join(folder, "strip.jpg"))


def loudness(audio, hop):
    """Nivel entre 0 y 1 cada `hop` segundos, relativo al propio video."""
    n = int(RATE * hop)
    count = os.path.getsize(audio) // 2 // n
    if not count:
        return np.zeros(1, np.float32)
    a, out = np.memmap(audio, "<i2", "r"), np.empty(count, np.float32)
    for i in range(0, count, 3000):
        part = np.asarray(a[i * n:min(count, i + 3000) * n], np.float32).reshape(-1, n) / 32768
        out[i:i + len(part)] = np.sqrt((part ** 2).mean(1))
    del a
    db = 20 * np.log10(out + 1e-5)
    lo, hi = np.percentile(db, [10, 97])
    if hi - lo < 3:
        return np.full(count, 0.0 if hi < -55 else 0.5, np.float32)
    return np.clip((db - lo) / (hi - lo), 0, 1)


def planned_windows(duration, count, target):
    """Reparte el video en regiones con reels de 1 a 4 minutos, sin solapes."""
    if target or duration < 600:
        target, size = target or 90, duration / count
        return [(i * size, (i + 1) * size, max(min(15, size), min(target, size * 0.72, 300))) for i in range(count)]
    lengths, goals = [60] * count, [180, 120, 60, 240, 120, 180, 120, 60][:count]
    budget = max(60 * count, int(duration) - 16 - 2 * (count - 1))
    for i, goal in enumerate(goals):
        while lengths[i] + 60 <= goal and sum(lengths) + 60 <= budget:
            lengths[i] += 60
    free, at, out = max(0, duration - 16 - 2 * (count - 1) - sum(lengths)), 8.0, []
    for length in lengths:
        end = at + length + free / count
        out.append((at, end, length))
        at = end + 2
    return out


def rate(level, looks, a, b):
    """Señal audiovisual de un tramo y por qué destaca."""
    sound = level[int(a * 5):max(int(a * 5) + 1, int(b * 5))]
    near = [x for x in looks if a <= x[0] < b]
    loud = float(sound.mean()) if len(sound) else 0.3
    quiet = float((sound < 0.08).mean()) if len(sound) else 0
    face, motion = (float(np.mean([x[i] for x in near])) if near else 0 for i in (2, 1))
    dark = float(np.mean([x[3] < 0.08 for x in near])) if near else 0
    why = [t for ok, t in ((face > 0.11, "Rostros visibles"), (loud > 0.5, "Audio activo"), (motion > 0.35, "Cambios de escena")) if ok]
    return loud * 0.42 + face * 0.35 + motion * 0.23 - quiet * 0.18 - dark * 0.2, why


def candidates(duration, level, looks, windows):
    out = []
    for band, (lo, hi, target) in enumerate(windows):
        last = max(lo, min(duration, hi) - target)
        rated = sorted(((rate(level, looks, s, s + min(40, target))[0], float(s)) for s in np.linspace(lo, last, max(1, min(16, int((last - lo) / 5) + 1)))), reverse=True)
        taken = []
        for signal, s in rated:
            if all(abs(s - o) > 16 for o in taken) and len(taken) < 2:
                taken.append(s)
                out.append({"band": band, "start": round(s, 2), "probe": round(min(28, target), 1), "duration": round(target, 1),
                            "slotStart": round(lo, 2), "slotEnd": round(min(duration, hi), 2), "signal": round(signal, 3)})
    return out


def quiet_near(level, t, reach):
    """El punto más silencioso cerca de t: ahí un corte no parte una palabra."""
    a, b = max(0, int((t - reach) * 5)), min(len(level), int((t + reach) * 5) + 1)
    if b - a < 3:
        return t
    cost = [level[i] + abs(i / 5 - t) * 0.03 for i in range(a, b)]
    return (a + int(np.argmin(cost))) / 5 + 0.1


def talk(engine, audio, cands, duration, level, looks):
    """Escucha los candidatos y elige en cada región la mejor frase para empezar y una frase completa para acabar."""
    chosen = {}
    heard, lang = speech.many(engine, audio, [(c["start"], min(duration, c["start"] + c["probe"])) for c in cands],
                              on=lambda p: say(progress=8 + int(60 * p), stage="Escuchando los diálogos"))
    for c, found in zip(cands, heard):
        said = speech.sentences(found)
        # La primera frase del tramo suele estar cortada a la mitad.
        said = said[1:-1] if len(said) > 3 else said
        for i, s in enumerate(said):
            if s["s"] + c["duration"] > min(duration, c["slotEnd"] + 12):
                continue
            opening = speech.hook(s["text"])
            value = 0.62 * opening + 0.38 * max(0, c["signal"])
            if c["band"] not in chosen or value > chosen[c["band"]][0]:
                # Si la entrada es floja, el título sale de la mejor frase cercana.
                name = max(said[i:i + 4], key=lambda x: speech.hook(x["text"]) + 0.2 * (x is s))
                chosen[c["band"]] = value, s, c, opening, name["text"], said[i:]
    picks = [(band, chosen[band]) for band in sorted(chosen)]
    if not picks:
        return {}, lang
    goals = [min(duration, s["s"] + c["duration"]) for _, (_, s, c, *_) in picks]
    tails, _ = speech.many(engine, audio, [(max(0, g - 16), min(duration, g + 8)) for g in goals], lang,
                           on=lambda p: say(progress=68 + int(30 * p), stage="Buscando buenos finales"))
    out = {}
    for (band, (value, s, c, opening, name, rest)), goal, found in zip(picks, goals, tails):
        a = max(0, s["s"] - 0.15)
        ends = [x for x in speech.sentences(found)[:-1] if x["e"] - a >= min(15, c["duration"])]
        best = min(ends, key=lambda x: abs(x["e"] - goal) - 4 * min(1, x["gap"]) + 8 * ("?" in x["text"][-2:]), default=None)
        b = min(duration, best["e"] + min(0.4, best["gap"] * 0.6)) if best else quiet_near(level, goal, 3)
        why = ["Abre con una pregunta" if "?" in s["text"] else "Frase de apertura fuerte" if opening >= 0.6 else "Empieza en frase completa"]
        why += ["Cierra en frase completa"] if best else []
        why += rate(level, looks, a, b)[1][:1]
        after = rest[-1]["e"]
        heard_all = [x["text"] for x in rest if x["s"] < b] + [x["text"] for x in speech.sentences(found) if after <= x["s"] < b]
        out[band] = {"text": " ".join(heard_all)[:1500], "start": round(a, 2), "end": round(b, 2), "title": speech.title(name), "score": round(max(1, min(99, 38 + value * 62))),
                     "reason": " · ".join(why), "method": "dialogue"}
    return out, lang


def main(d):
    source, folder = d["source"], d["folder"]
    count = max(2, min(8, int(d.get("count", 5))))
    target = min(300, max(0, float(d.get("targetDuration") or 0)))  # 0: duración variada
    info = probe(source)
    duration = info["duration"]
    count = min(count, max(1, int(duration // 15)))
    say(progress=2, stage="Explorando todo el video")
    got, audio = explore(source, info, folder)
    strip(got, folder)
    (looks, spots), level = visual(got), loudness(audio, 0.2)
    wave = loudness(audio, max(0.1, duration / 3000))
    say(progress=7, stage="Escuchando los diálogos" if d.get("dialogue") else "Comparando momentos", map={"times": [round(t, 2) for t, _ in got[:240]], "spots": spots[:240], "cols": COLS, "w": TW, "h": TH,
                                                     "wave": [round(float(v), 2) for v in wave]})
    windows = planned_windows(duration, count, target)
    cands, clips, lang = candidates(duration, level, looks, windows), {}, None
    note, local = None, d.get("dialogue") and importlib.util.find_spec("faster_whisper")
    if float(level.max()) > 0:
        if d.get("voice"):
            try:
                clips, lang = talk(speech.load("", d["voice"]), audio, cands, duration, level, looks)
                local = False
            except RuntimeError as e:  # el servicio falló: se sigue con lo que haya en el equipo
                note = str(e).replace("Servicio de voz: ", "")
        if local:
            clips, lang = talk(speech.load("base"), audio, cands, duration, level, looks)
    out = []
    for band, (lo, hi, _) in enumerate(windows):
        clip = clips.get(band)
        if not clip:
            c = max((c for c in cands if c["band"] == band), key=lambda c: c["signal"])
            a, b = quiet_near(level, c["start"], 2), quiet_near(level, c["start"] + c["duration"], 3)
            signal, why = rate(level, looks, a, b)
            clip = {"start": round(max(0, a), 2), "end": round(min(duration, b), 2), "title": f"Momento en {int(a // 60)}:{int(a % 60):02d}",
                    "score": round(max(1, min(80, 38 + signal * 50))), "reason": " · ".join(why) or "Actividad en este tramo", "method": "visual"}
        if out and clip["start"] < out[-1]["end"]:
            clip["start"] = round(out[-1]["end"] + 0.1, 2)
        clip["duration"] = round(clip["end"] - clip["start"], 2)
        if clip["duration"] >= min(8, duration):
            out.append({**clip, "band": band})
    say(progress=100, clips=out, candidates=cands, lang=lang, audio=info["audio"], note=note)


if __name__ == "__main__":
    start(main)
