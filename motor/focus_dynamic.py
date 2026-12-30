"""Enfoque con IA: sigue en vertical a la persona que habla, plano por plano.

Quién habla se estima con el movimiento de la boca y la actividad del audio; no es lectura de labios.
"""
import os
import re
import subprocess
import threading

os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from common import ASSETS, popen, probe, say, start  # noqa: E402

MODEL = os.path.join(ASSETS, "face_detector.onnx")
FPS = 8  # muestras por segundo para caras: con 4 se pierde el movimiento de la boca
SOUND = 4  # medidas de volumen por segundo


class Faces:
    """Detector con una medida del movimiento de la boca de cada cara."""

    def __init__(self, w, h):
        self.size = (w, h)
        # Se busca a 448 px: las mismas caras en menos de la mitad de tiempo que a 640.
        self.k = min(1.0, 448 / max(w, h))
        self.small = (round(w * self.k), round(h * self.k))
        self.net = cv2.FaceDetectorYN.create(MODEL, "", self.small, 0.62, 0.3, 40)
        self.prev = []

    def __call__(self, frame):
        found = self.net.detect(cv2.resize(frame, self.small, interpolation=cv2.INTER_AREA) if self.k < 1 else frame)[1]
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        now, out = [], []
        for f in sorted(found if found is not None else [], key=lambda f: -f[2] * f[3])[:5]:
            x, y, w, h = (float(v) / self.k for v in f[:4])
            cx, cy = x + w / 2, y + h / 2
            mouth, brow = self._patch(gray, x, y, w, h, 0.22, 0.62, 0.78, 0.95), self._patch(gray, x, y, w, h, 0.2, 0.1, 0.8, 0.4)
            motion = 0.0
            near = min(self.prev, key=lambda p: abs(p[0] - cx) + abs(p[1] - cy), default=None)
            if near and abs(near[0] - cx) < w * 0.6 and mouth is not None and near[2] is not None:
                # Se descuenta el movimiento de la frente: girar la cabeza no es hablar.
                motion = max(0.0, float(cv2.absdiff(mouth, near[2]).mean()) - 0.7 * float(cv2.absdiff(brow, near[3]).mean())) / 255
            now.append((cx, cy, mouth, brow))
            out.append([round(cx / self.size[0], 4), round(cy / self.size[1], 4), round(h / self.size[1], 4), round(motion, 4)])
        self.prev = now
        return out

    @staticmethod
    def _patch(gray, x, y, w, h, x0, y0, x1, y1):
        a, b = max(0, int(x + x0 * w)), max(0, int(y + y0 * h))
        part = gray[b:int(y + y1 * h), a:int(x + x1 * w)]
        return cv2.resize(part, (24, 14), interpolation=cv2.INTER_AREA) if min(part.shape) > 2 else None


def _tracks(shot):
    """Une detecciones consecutivas de la misma persona dentro de un plano."""
    tracks = []
    for i, (t, faces) in enumerate(shot):
        used = set()
        for f in faces:
            best = min((k for k in range(len(tracks)) if k not in used and t - tracks[k]["t"] < 2.5),
                       key=lambda k: abs(tracks[k]["x"] - f[0]) + abs(tracks[k]["y"] - f[1]), default=None)
            if best is None or abs(tracks[best]["x"] - f[0]) + abs(tracks[best]["y"] - f[1]) > 0.14:
                tracks.append({"at": {}})
                best = len(tracks) - 1
            used.add(best)
            tracks[best].update(t=t, x=f[0], y=f[1])
            tracks[best]["at"][i] = f
    return tracks


def _speaker(shot, tracks, loud):
    """Índice de la persona a seguir en cada muestra."""
    n = len(shot)
    area, motion = np.zeros((len(tracks), n)), np.zeros((len(tracks), n))
    for k, tr in enumerate(tracks):
        for i, f in tr["at"].items():
            area[k, i], motion[k, i] = f[2] ** 2, f[3]
    span = int(FPS * 1.6) | 1
    motion = np.array([np.convolve(m, np.ones(span) / span, "same") if n >= span else np.full(n, m.mean()) for m in motion])
    present = area.sum(1) / max(1e-9, area.sum(1).max())
    motion[present < 0.12] = 0
    pick = np.zeros(n, int)
    current = int(np.argmax(present))
    for i in range(n):
        order = np.argsort(-motion[:, i])
        top = int(order[0])
        second = motion[order[1], i] if len(order) > 1 else 0
        if loud(shot[i][0]) and motion[top, i] > 0.008 and motion[top, i] > second * 1.6:
            current = top
        elif i not in tracks[current]["at"] and area[:, i].any() and not any(j in tracks[current]["at"] for j in range(i, min(n, i + FPS * 2))):
            current = int(np.argmax(area[:, i]))
        pick[i] = current
    # Los turnos de menos de 1,2 s no merecen mover la cámara.
    i, least = 0, int(FPS * 1.2)
    while i < n:
        j = i
        while j < n and pick[j] == pick[i]:
            j += 1
        if j - i < least and (i or j < n):
            pick[i:j] = pick[i - 1] if i else pick[j]
        i = j
    return pick


def camera(samples, cuts, duration, loud=lambda t: True):
    """Claves [t, x, y, salto]. La cámara se comporta como un trípode: está quieta y
    solo se recoloca, con suavidad, cuando el sujeto sale de la zona cómoda."""
    keys = []

    def put(t, x, y, jump=0):
        keys.append([round(t, 3), round(min(1, max(0, x)), 4), round(min(1, max(0, y)), 4), jump])

    edges = [0.0, *cuts, duration + 1]
    times = np.array([s[0] for s in samples]) if samples else np.zeros(0)
    for a, b in zip(edges, edges[1:]):
        i0, i1 = np.searchsorted(times, [a + 0.02 if a else -1, b])
        shot = samples[i0:i1]
        tracks = _tracks(shot)
        if not tracks:
            put(a, 0.5, 0.42, 1)
            continue
        pick, i, hold = _speaker(shot, tracks, loud), 0, None
        while i < len(shot):
            j = i
            while j < len(shot) and pick[j] == pick[i]:
                j += 1
            at = tracks[pick[i]]["at"]
            idx = [k for k in range(i, j) if k in at] or [min(at, key=lambda k: abs(k - i))]
            pos = lambda k: np.median([[at[q][0], at[q][1]] for q in idx if abs(q - k) <= FPS] or [[at[idx[0]][0], at[idx[0]][1]]], axis=0)
            x, y = pos(idx[0])
            t = a if hold is None else shot[i][0]
            if hold is not None and abs(x - hold[0]) < 0.12:
                put(t, *hold)
                put(t + 0.6, x, y)
            else:
                put(t, x, y, 1)
            hold = (x, y)
            for k in idx:
                x, y = pos(k)
                if (abs(x - hold[0]) > 0.055 or abs(y - hold[1]) > 0.09) and shot[k][0] > keys[-1][0] + 0.1:
                    x, y = pos(min(idx[-1], k + FPS))  # se adelanta al movimiento
                    put(shot[k][0], *hold)
                    put(min(b - 0.02, shot[k][0] + 0.7), x, y)
                    hold = (x, y)
            i = j
    return keys


def watch(source, info, a, length):
    """Recorre solo el tramo pedido: ocho muestras por segundo, cortes de plano y nivel de audio."""
    k = min(1, 640 / max(info["width"], info["height"]))
    w, h = (max(2, round(v * k / 2) * 2) for v in (info["width"], info["height"]))
    # round=up: cada muestra es el fotograma de ese instante, nunca uno posterior a un corte.
    graph = f"[0:v:0]scale={w}:{h}:flags=fast_bilinear,scdet=threshold=8:sc_pass=0,fps={FPS}:start_time=0:round=up,format=bgr24[v]"
    args = ["-loglevel", "info", "-nostats", "-ss", f"{a:.3f}", "-t", f"{length:.3f}", "-i", source]
    if info["audio"]:
        graph += ";[0:a:0]aresample=8000,asetnsamples=2000,astats=metadata=1:reset=1:measure_perchannel=none,ametadata=print:key=lavfi.astats.Overall.RMS_level[a]"
    args += ["-filter_complex", graph, "-map", "[v]", "-f", "rawvideo", "pipe:1"]
    if info["audio"]:
        args += ["-map", "[a]", "-f", "null", "-"]
    p = popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    cuts, sound = [], []

    def listen():
        for raw in p.stderr:
            m = re.search(rb"lavfi\.scd\.time:\s*([\d.]+)", raw)
            if m:
                cuts.append(float(m[1]))
            m = re.search(rb"RMS_level=(-?[\d.]+|-inf)", raw)
            if m:
                sound.append(max(-90.0, float(m[1])))
    ear = threading.Thread(target=listen, daemon=True)
    ear.start()
    faces, samples, size = Faces(w, h), [], w * h * 3
    while len(data := p.stdout.read(size)) == size:
        samples.append([len(samples) / FPS, faces(np.frombuffer(data, np.uint8).reshape(h, w, 3))])
        if len(samples) % 16 == 0:
            say(progress=min(99, int(100 * len(samples) / FPS / length)))
    p.wait()
    ear.join()
    if not samples:
        raise RuntimeError("No se pudo leer este tramo del video.")
    return samples, [c for c in cuts if 0.1 < c < length - 0.1], sound


def main(d):
    a = float(d["start"])
    info = probe(d["source"])
    length = min(float(d["length"]), info["duration"] - a)
    samples, cuts, sound = watch(d["source"], info, a, length)
    floor = np.percentile(sound, 20) + 6 if sound else 0
    loud = lambda t: bool(sound) and sound[min(len(sound) - 1, int(t * SOUND))] > floor
    keys = camera(samples, cuts, length, loud)
    say(progress=100, keys=keys, cuts=len(cuts), faces=round(sum(1 for s in samples if s[1]) / len(samples), 2))


if __name__ == "__main__":
    start(main)
