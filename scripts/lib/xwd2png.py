#!/usr/bin/env python3
"""Convert an XWD dump (from `xwd -root`) on stdin to a PNG file.

Dependency-free (stdlib only). Supports 24/32 bpp TrueColor ZPixmap, which is
what Xvfb produces at depth 24.  Usage:  xwd -root | xwd2png.py out.png
"""
import struct
import sys
import zlib


def main() -> None:
    out = sys.argv[1]
    data = sys.stdin.buffer.read()
    hdr = struct.unpack(">25I", data[:100])
    (header_size, _ver, fmt, _depth, width, height, _xoff, byte_order, _bu, _bbo, _pad,
     bpp, bpl, _vclass, rmask, gmask, bmask, _bprgb, _cmap, ncolors) = hdr[:20]
    if fmt != 2 or bpp not in (24, 32):
        sys.exit(f"unsupported xwd: format={fmt} bpp={bpp}")
    off = header_size + ncolors * 12
    step = bpp // 8

    def byte_index(mask: int) -> int:
        shift = (mask & -mask).bit_length() - 1
        idx = shift // 8
        return idx if byte_order == 0 else step - 1 - idx  # 0 = LSBFirst

    ri, gi, bi = byte_index(rmask), byte_index(gmask), byte_index(bmask)
    raw = bytearray()
    for y in range(height):
        row = data[off + y * bpl: off + y * bpl + width * step]
        rgb = bytearray(width * 3)
        rgb[0::3] = row[ri::step]
        rgb[1::3] = row[gi::step]
        rgb[2::3] = row[bi::step]
        raw += b"\x00" + rgb

    def chunk(tag: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    with open(out, "wb") as f:
        f.write(png)


if __name__ == "__main__":
    main()
