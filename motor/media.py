"""Inspección y exportación de clips: una sola orden de FFmpeg por clip."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

from common import ASSETS, ENCODERS, find_encoder, popen, probe, run, say, start
from speech import split_rows

STYLES = json.loads(open(os.path.join(ASSETS, "estilos.json"), encoding="utf-8").read())
FONT_K = 1.562  # libass mide la altura completa de la fuente; el navegador, el cuerpo


def camera_at(keys, t):
    lo, hi = 0, len(keys)
    while lo < hi:
        mid = (lo + hi) // 2
        if keys[mid][0] <= t:
            lo = mid + 1
        else:
            hi = mid
    a = keys[max(0, lo - 1)]
    if lo >= len(keys) or lo == 0 or keys[lo][3]:
        return a[1], a[2]
    b = keys[lo]
    p = (t - a[0]) / max(1e-6, b[0] - a[0])
    p = p * p * (3 - 2 * p)
    return a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p


def crop_box(sw, sh, aspect, zoom, cx, cy):
    """Recorte dentro de la imagen, con la cara algo por encima del centro. La vista previa usa esta misma cuenta."""
    cw, ch = (sh * aspect, sh) if sw / sh > aspect else (sw, sw / aspect)
    cw, ch = int(cw / zoom) // 2 * 2, int(ch / zoom) // 2 * 2
    x, y = min(sw - cw, max(0, cx * sw - cw / 2)), min(sh - ch, max(0, cy * sh - ch * 0.42))
    return cw, ch, int(x) // 2 * 2, int(y) // 2 * 2


def color(hex_):
    h = hex_.lstrip("#")
    return f"&H00{h[4:6]}{h[2:4]}{h[0:2]}&"


def stamp(t):
    c = max(0, round(t * 100))
    return f"{c // 360000}:{c // 6000 % 60:02d}:{c // 100 % 60:02d}.{c % 100:02d}"


def ass(captions, size, begin, length):
    """Subtítulos ASS. El lado corto del lienzo siempre mide 1080."""
    q, k = STYLES[captions["style"]], 1080 / min(size)
    w, h, body = round(size[0] * k), round(size[1] * k), q["size"] * captions.get("size", 1)
    line = color(q["box"] or q["line"])
    out = ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {w}", f"PlayResY: {h}", "WrapStyle: 2", "ScaledBorderAndShadow: yes",
           "YCbCr Matrix: TV.709", "", "[V4+ Styles]",
           "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,"
           "ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
           f"Style: c,Cortiva Montserrat,{body * FONT_K:.2f},{color(q['fill'])},&H00FFFFFF&,{line},&H64000000&,0,0,0,0,100,100,0,0,"
           f"{3 if q['box'] else 1},{q['outline']},0,5,0,0,0,1", "", "[Events]",
           "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text"]
    clean = lambda t: re.sub(r"[{}\\\r\n]", " ", t.upper() if q["upper"] else t)
    for page in captions["pages"]:
        words, a, b = page["words"], max(0, page["s"] - begin), min(length, page["e"] - begin)
        if not words or b - a < 0.02:
            continue
        rows = split_rows([x["t"] for x in words])
        marks = [a, *(max(a, x["s"] - begin) for x in words[1:]), b] if q["active"] else [a, b]
        for n, (s, e) in enumerate(zip(marks, marks[1:])):
            if e - s < 0.01:
                continue
            for i, row in enumerate(rows):
                y = h * captions.get("y", 0.76) + (i - (len(rows) - 1) / 2) * body * q["lh"]
                text = " ".join(f"{{\\1c{color(q['active'])}}}{clean(words[j]['t'])}{{\\1c{color(q['fill'])}}}" if q["active"] and j == n
                                else clean(words[j]["t"]) for j in row)
                out.append(f"Dialogue: 0,{stamp(s)},{stamp(e)},c,,0,0,0,,{{\\an5\\pos({w / 2:.0f},{y:.1f})}}{text}")
    return "\n".join(out) + "\n"


def export(d):
    source, output, info = os.path.abspath(d["source"]), os.path.abspath(d["output"]), probe(d["source"])
    begin = max(0, float(d["start"]))
    length = max(0.5, min(float(d["length"]), 300, info["duration"] - begin))
    sw, sh, aspect = info["width"], info["height"], d.get("aspect", "original")
    captions = d.get("captions") if (d.get("captions") or {}).get("pages") else None
    fade = min(2.0, length / 3) if d.get("fadeOut") else 0
    if aspect == "original" and not captions and not d.get("enhance") and not fade:
        # Corte directo: instantáneo y sin perder calidad. Si el formato no cabe en MP4, se vuelve a codificar.
        code, _ = run(["-y", "-ss", begin, "-i", source, "-t", length, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
                       "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", output])
        if code == 0 and os.path.getsize(output) > 1024:
            return say(progress=100, path=output, mode="copy", width=sw, height=sh)
    fps = info["fps"]
    while fps > 31:
        fps /= 2
    fps = round(max(10, fps), 3)
    w, h = (sw // 2 * 2, sh // 2 * 2) if aspect == "original" else (int(d["width"]), int(d["height"]))
    folder = tempfile.mkdtemp(prefix="render-", dir=os.path.dirname(output))
    try:
        video = f"[0:v:0]fps={fps}" + (f",scale={sw}:{sh}" if info["sar"] else "")
        if aspect != "original":
            zoom, keys = max(1, min(2, float(d.get("zoom") or 1))), d.get("keys")
            spot = lambda n: crop_box(sw, sh, w / h, zoom, *(camera_at(keys, n / fps) if keys else (float(d["focusX"]), float(d["focusY"]))))
            cw, ch, x, y = last = spot(0)
            moves = []
            for n in range(1, int(length * fps) + 1) if keys else ():
                now = spot(n)
                if now != last:
                    moves.append(f"{(n - 0.5) / fps:.4f} crop@cam x {now[2]}, crop@cam y {now[3]};")
                    last = now
            if moves:
                with open(os.path.join(folder, "cam.cmd"), "w") as f:
                    f.write("\n".join(moves))
                video += ",sendcmd=f=cam.cmd"
            video += f",crop@cam={cw}:{ch}:{x}:{y},scale={w}:{h}:flags=bicubic"
        elif (w, h) != (sw, sh):
            video += f",crop={w}:{h}:0:0"
        video += ",setsar=1"
        if d.get("enhance"):
            video += ",hqdn3d=1.4:1.4:4:4,eq=contrast=1.04:saturation=1.06,unsharp=5:5:0.35"
        if captions:
            # Nombres sin ruta: los dos puntos y las barras de Windows rompen los filtros de FFmpeg.
            with open(os.path.join(folder, "text.ass"), "w", encoding="utf-8") as f:
                f.write(ass(captions, (w, h), begin, length))
            os.mkdir(os.path.join(folder, "fonts"))
            shutil.copy(os.path.join(ASSETS, "Subtitulos.ttf"), os.path.join(folder, "fonts"))
            video += ",ass=text.ass:fontsdir=fonts"
        sound = "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000"
        if fade:
            video += f",fade=t=out:st={length - fade:.3f}:d={fade:.3f}"
            sound += f",afade=t=out:st={length - fade:.3f}:d={fade:.3f}"
        tries = [d["encoder"]] if d.get("encoder") in ENCODERS else []
        for name in dict.fromkeys(tries + ["libx264"]):
            opts, pix = ENCODERS[name]
            args = ["-y", "-v", "error", "-nostats", "-progress", "pipe:1", "-ss", f"{begin:.3f}", "-t", f"{length:.3f}", "-i", source,
                    "-filter_complex", f"{video},format={pix}[v]" + (f";[0:a:0]{sound}[a]" if info["audio"] else ""), "-map", "[v]"]
            args += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] if info["audio"] else []
            args += ["-t", f"{length:.3f}", "-c:v", name, *opts, "-g", round(fps * 2), "-movflags", "+faststart", "out.mp4"]
            with open(os.path.join(folder, "log.txt"), "w+", encoding="utf-8", errors="replace") as log:
                p, last = popen(args, cwd=folder, stdout=subprocess.PIPE, stderr=log), -1
                for raw in p.stdout:
                    m = re.match(rb"out_time_us=(\d+)", raw)
                    pct = min(99, int(int(m[1]) / 1e4 / length)) if m else 0
                    if pct > last:
                        say(progress=pct)
                        last = pct
                code = p.wait()
                log.seek(0)
                error = log.read().strip()[-400:]
            if code == 0:
                os.replace(os.path.join(folder, "out.mp4"), output)
                return say(progress=100, path=output, mode=name, width=w, height=h)
        raise RuntimeError("No se pudo crear el clip: " + error)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


ACTIONS = {"inspect": lambda d: say(**probe(d["source"])), "export": export, "encoder": lambda d: say(encoder=find_encoder())}
if __name__ == "__main__":
    start(ACTIONS[sys.argv[1]])
