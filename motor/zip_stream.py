"""Envía un ZIP de los MP4 terminados sin escribir otra copia en el disco."""
import os
import sys
import zipfile

from common import start


def main(d):
    with zipfile.ZipFile(sys.stdout.buffer, "w", zipfile.ZIP_STORED) as z:
        for f in d["files"]:
            z.write(os.path.join(d["folder"], f["name"]), f["as"])


if __name__ == "__main__":
    start(main)
