'use strict';
/** Un corte de plano justo tras el inicio no debe contaminar el primer encuadre. */
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const { execFileSync } = require('child_process');
const PY = process.env.CORTIVA_PYTHON || 'python', ROOT = path.join(__dirname, '..');
const code = `
import sys, os, json, tempfile, subprocess
sys.path.insert(0, 'motor')
import numpy as np, imageio_ffmpeg, focus_dynamic as f
from common import probe
# El detector se sustituye por el brillo medio: interesa qué fotograma se toma, no las caras.
class Light:
    def __init__(self, w, h): pass
    def __call__(self, frame): return round(float(frame.mean()))
f.Faces = Light
p = os.path.join(tempfile.mkdtemp(), 'corte.mp4')
subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'color=white:s=320x180:r=25:d=2', '-filter_complex', '[0][1]concat', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p], check=True)
sys.stdout, real = open(os.devnull, 'w'), sys.stdout
out = [[s[1] > 128 for s in f.watch(p, probe(p), a, 1.5)[0]][:5] for a in (1.84, 1.69, 1.673)]
print(json.dumps(out), file=real)
os.remove(p); os.rmdir(os.path.dirname(p))
`;
test('cada muestra de cámara es el fotograma de su instante', () => {
  const out = JSON.parse(execFileSync(PY, ['-B', '-c', code], { cwd: ROOT, encoding: 'utf8' }));
  // Cortes a 0,16 s, 0,31 s y 0,327 s del inicio; una muestra cada 0,125 s.
  assert.deepEqual(out, [[false, false, true, true, true], [false, false, false, true, true], [false, false, false, true, true]]);
});
