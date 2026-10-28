# QA 확인용 PNG 시험 자료 생성기(io-png 1회차).
# fast-png와 무관한 도구(PIL, ImageMagick)로 PNG를 만들고, 기대 RGBA는 PIL로 따로 계산한다.
# 실행: python3 -I _workspace/qa-probes/fixtures/io-png/make_fixtures.py
import base64
import json
import os
import random
import struct
import subprocess
import zlib

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
rng = random.Random(20261014)


def path(name):
    return os.path.join(HERE, name)


def ihdr(file):
    with open(file, 'rb') as f:
        b = f.read()
    assert b[:8] == b'\x89PNG\r\n\x1a\n'
    w, h, depth, ctype, _comp, _filt, inter = struct.unpack('>IIBBBBB', b[16:29])
    names = []
    o = 8
    while o < len(b):
        ln = struct.unpack('>I', b[o:o + 4])[0]
        names.append(b[o + 4:o + 8].decode('latin-1'))
        o += 12 + ln
    return {'width': w, 'height': h, 'depth': depth, 'colorType': ctype, 'interlace': inter, 'chunks': names}


def expected_rgba(file):
    im = Image.open(file)
    im.load()
    if im.mode in ('I', 'I;16', 'I;16B'):
        # PIL은 16비트 회색을 RGBA로 바꿀 때 상위 바이트를 쓰지 않고 잘라 낸다. 원래 값의 상위 8비트를 직접 계산한다
        vals = list(im.getdata())
        trns = im.info.get('transparency')
        out = bytearray()
        for v in vals:
            g = v >> 8
            out += bytes([g, g, g, 0 if trns is not None and v == trns else 255])
        return bytes(out)
    return im.convert('RGBA').tobytes()


manifest = []


def add(name, expect_error=False, expected_from=None):
    info = ihdr(path(name))
    entry = {'file': name, **info, 'expectError': expect_error}
    if not expect_error:
        entry['rgba'] = base64.b64encode(expected_rgba(path(expected_from or name))).decode()
    manifest.append(entry)


def magick(*args):
    subprocess.run(['magick', *args], check=True)


# 1) PIL RGBA 8비트: 알파 0인데 RGB가 0이 아닌 화소, 반투명, 불투명이 섞인 무작위 화소. 300×200이라 IDAT가 여러 개로 나뉠 수 있다
W, H = 300, 200
rgba = bytearray()
for i in range(W * H):
    a = rng.choice([0, 0, 1, 128, 254, 255, 255, rng.randrange(256)])
    rgba += bytes([rng.randrange(256), rng.randrange(256), rng.randrange(256), a])
Image.frombytes('RGBA', (W, H), bytes(rgba)).save(path('pil_rgba8.png'))
add('pil_rgba8.png')

# 2) PIL RGB 8비트
rgb = bytes(rng.randrange(256) for _ in range(7 * 5 * 3))
Image.frombytes('RGB', (7, 5), rgb).save(path('pil_rgb8.png'))
add('pil_rgb8.png')

# 3) PIL 회색 8비트, 회색+알파 8비트
Image.frombytes('L', (9, 4), bytes(rng.randrange(256) for _ in range(36))).save(path('pil_l8.png'))
add('pil_l8.png')
Image.frombytes('LA', (6, 3), bytes(rng.randrange(256) for _ in range(36))).save(path('pil_la8.png'))
add('pil_la8.png')

# 4) PIL 회색 8비트 + tRNS(값 77)
gray = bytearray(rng.randrange(256) for _ in range(40))
gray[3] = 77
gray[17] = 77
Image.frombytes('L', (10, 4), bytes(gray)).save(path('pil_l8_trns.png'), transparency=77)
add('pil_l8_trns.png')

# 5) PIL 인덱스 색 8비트 + tRNS(앞 두 항목만 반투명·투명)
pal_img = Image.new('P', (11, 6))
palette = [rng.randrange(256) for _ in range(16 * 3)]
pal_img.putpalette(palette)
pal_img.putdata([rng.randrange(16) for _ in range(66)])
pal_img.save(path('pil_p8_trns.png'), transparency=bytes([0, 100]))
add('pil_p8_trns.png')

# 6) PIL 인덱스 색 4비트, 2비트(너비가 바이트 경계에 맞지 않음)
for bits, n in ((4, 16), (2, 4)):
    im = Image.new('P', (13, 5))
    im.putpalette([rng.randrange(256) for _ in range(n * 3)])
    im.putdata([rng.randrange(n) for _ in range(65)])
    name = f'pil_p{bits}.png'
    im.save(path(name), bits=bits)
    add(name)

# 7) PIL 1비트(mode '1'), 너비 11
one = Image.new('1', (11, 3))
one.putdata([rng.choice([0, 255]) for _ in range(33)])
one.save(path('pil_1bit.png'))
add('pil_1bit.png')

# 8) PIL 회색 16비트
g16 = Image.new('I;16', (5, 2))
g16.putdata([0, 1, 255, 256, 0x7fff, 0x8000, 0xabcd, 0xff00, 0xfffe, 0xffff])
g16.save(path('pil_gray16.png'))
add('pil_gray16.png')

# 9) ImageMagick: 인터레이스 8비트 RGBA(gAMA·cHRM·bKGD·tIME·tEXt 같은 보조 청크가 붙는다)
magick(path('pil_rgba8.png'), '-interlace', 'PNG', '-define', 'png:color-type=6', '-define', 'png:bit-depth=8', path('im_rgba8_adam7.png'))
add('im_rgba8_adam7.png', expected_from='pil_rgba8.png')

# 10) ImageMagick: 16비트 RGB, 16비트 RGBA(인터레이스), 16비트 회색+알파. 8비트 원본을 ×257로 늘리므로 상위 8비트가 원래 값이다
magick(path('pil_rgb8.png'), '-define', 'png:color-type=2', '-define', 'png:bit-depth=16', path('im_rgb16.png'))
add('im_rgb16.png', expected_from='pil_rgb8.png')
magick(path('pil_rgba8.png'), '-interlace', 'PNG', '-define', 'png:color-type=6', '-define', 'png:bit-depth=16', path('im_rgba16_adam7.png'))
add('im_rgba16_adam7.png', expected_from='pil_rgba8.png')
magick(path('pil_la8.png'), '-define', 'png:color-type=4', '-define', 'png:bit-depth=16', path('im_la16.png'))
add('im_la16.png', expected_from='pil_la8.png')

# 11) ImageMagick: 인터레이스 8비트 회색, 인터레이스 8비트 인덱스 색
magick(path('pil_l8.png'), '-interlace', 'PNG', '-define', 'png:color-type=0', '-define', 'png:bit-depth=8', path('im_l8_adam7.png'))
add('im_l8_adam7.png', expected_from='pil_l8.png')
magick(path('pil_rgb8.png'), '-interlace', 'PNG', '-colors', '16', 'PNG8:' + path('im_p8_adam7.png'))
add('im_p8_adam7.png')

# 12) 비트 깊이 8 미만 인터레이스: 구현이 Error로 거절한다고 보고했다
magick(path('pil_1bit.png'), '-interlace', 'PNG', '-define', 'png:color-type=0', '-define', 'png:bit-depth=1', path('im_gray1_adam7.png'))
add('im_gray1_adam7.png', expect_error=True)

with open(path('manifest.json'), 'w') as f:
    json.dump(manifest, f, indent=1)
for m in manifest:
    print(m['file'], 'ct', m['colorType'], 'depth', m['depth'], 'interlace', m['interlace'], m['chunks'])
