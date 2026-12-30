"""Lo que comparten todos los scripts: entrada, salida y FFmpeg."""
import functools
import json
import os
import re
import subprocess
import sys

FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
RATE = 16000


def say(**event):
    print(json.dumps(event), flush=True)


def start(main):
    """Los datos llegan por la entrada estándar: Windows limita la línea de órdenes a 32 KB."""
    try:
        main(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    except Exception as e:
        print(str(e) or type(e).__name__, file=sys.stderr)
        sys.exit(1)


@functools.lru_cache(1)
def ffmpeg():
    path = os.environ.get("CORTIVA_FFMPEG")
    if not path:
        import imageio_ffmpeg
        path = imageio_ffmpeg.get_ffmpeg_exe()
    return path


def popen(args, **kw):
    return subprocess.Popen([ffmpeg(), "-hide_banner", "-nostdin", *map(str, args)], creationflags=FLAGS, **kw)


def run(args, timeout=None):
    p = subprocess.run([ffmpeg(), "-hide_banner", "-nostdin", *map(str, args)], capture_output=True,
                       creationflags=FLAGS, timeout=timeout)
    return p.returncode, p.stderr.decode("utf-8", "replace")


def probe(path):
    """Duración, tamaño ya girado (los móviles graban tumbado y lo marcan), fps y audio."""
    _, log = run(["-i", path], timeout=60)
    head = log.split("At least one output file")[0]
    m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", head)
    v = next((x for x in head.splitlines() if re.search(r"Stream #.*Video:", x) and "attached pic" not in x), None)
    size = re.search(r"[ ,](\d{2,5})x(\d{2,5})", v or "")
    if not m or not size:
        raise RuntimeError("El archivo no contiene un video válido.")
    w, h = int(size[1]), int(size[2])
    sar = re.search(r"SAR (\d+):(\d+)", v)
    odd = bool(sar and int(sar[1]) and int(sar[2]) and sar[1] != sar[2])
    if odd:
        w = round(w * int(sar[1]) / int(sar[2]) / 2) * 2
    rot = re.search(r"rotation of (-?[\d.]+) degrees", head)
    if rot and round(abs(float(rot[1]))) % 180 == 90:
        w, h = h, w
    rate = re.search(r"([\d.]+) fps", v) or re.search(r"([\d.]+) tbr", v)
    fps = float(rate[1]) if rate else 30.0
    return {"duration": int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3]), "video": True, "width": w, "height": h,
            "fps": fps if 1 <= fps <= 240 else 30.0, "sar": odd, "audio": bool(re.search(r"Stream #.*Audio:", head))}


ENCODERS = {
    "h264_nvenc": (["-preset", "p5", "-rc", "vbr", "-cq", "21", "-b:v", "0"], "yuv420p"),
    "h264_videotoolbox": (["-q:v", "62"], "yuv420p"),
    "h264_qsv": (["-preset", "medium", "-global_quality", "21"], "nv12"),
    "h264_amf": (["-quality", "balanced", "-rc", "cqp", "-qp_i", "20", "-qp_p", "22"], "yuv420p"),
    "libx264": (["-preset", "veryfast", "-crf", "20"], "yuv420p"),
}


def find_encoder():
    """Primer codificador por hardware que de verdad funciona en este equipo; si no hay, el de CPU."""
    for name, (opts, pix) in ENCODERS.items():
        if name == "libx264":
            break
        try:
            code, _ = run(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=0.4", "-pix_fmt", pix,
                           "-c:v", name, *opts, "-f", "null", "-"], timeout=20)
        except subprocess.TimeoutExpired:
            continue
        if code == 0:
            return name
    return "libx264"
