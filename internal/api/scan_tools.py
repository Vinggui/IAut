"""Reads the scan in this folder in the house coordinates that the answer must use.

Meters, y up, floor near y=0, walls along x and z. Needs only numpy and Pillow.

    from scan_tools import *
    s = load()                              # s.tri (n,3,3), s.color (n,3) sRGB, s.normal, s.area
    s.measure([x0,y0,z0], [x1,y1,z1])       # exact bounds, colors, surface heights, wall planes
    s.section(1.2)                          # (m,2,2) x,z line segments where the mesh crosses y=1.2
    s.ortho('plan.png', '-Y', clip=1.2)     # plan without anything above 1.2 m, 1 m grid
    s.ortho('north.png', '-Z', clip=0.5)    # look along -Z, without anything at z > 0.5
    s.view('eye.png', [x,1.5,z], [x,1,z])   # perspective photo from an eye point to a target
    d = drawing(layout)                     # your layout as the same kind of object, to compare
    problems(layout)                        # mistakes that would spoil the result
"""
import base64
import io
import json
import os

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
TYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
SIZES = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
AXES = {'-Y': (1, -1), '-Z': (2, -1), '+Z': (2, 1), '-X': (0, -1), '+X': (0, 1)}
KINDS = ('lamp bulb garage-door ac outlet switch fan sofa bed table chair cabinet bookshelf plant window door other').split()


def _linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def _local(node):
    if 'matrix' in node:
        return np.array(node['matrix'], float).reshape(4, 4).T
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    m = np.eye(4)
    m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * node.get('scale', [1, 1, 1])
    m[:3, 3] = node.get('translation', [0, 0, 0])
    return m


def load(folder=HERE):
    path = next(os.path.join(folder, n) for n in ('scan.glb', 'scan.gltf') if os.path.exists(os.path.join(folder, n)))
    with open(path, 'rb') as f:
        data, binary = f.read(), b''
    if data[:4] == b'glTF':
        at, doc = 12, None
        while at + 8 <= len(data):
            size, kind = np.frombuffer(data, '<u4', 2, at)
            chunk = data[at + 8:at + 8 + int(size)]
            if kind == 0x4E4F534A:
                doc = json.loads(chunk)
            elif kind == 0x004E4942:
                binary = chunk
            at += 8 + int(size)
    else:
        doc = json.loads(data)
    buffers = [base64.b64decode(b['uri'].split(',', 1)[1]) if 'uri' in b else binary for b in doc.get('buffers', [])]

    def read(view, offset, dtype, width, count):
        v = doc['bufferViews'][view]
        item = np.dtype(dtype).itemsize * width
        raw = np.ndarray((count, width), dtype, buffers[v['buffer']], v.get('byteOffset', 0) + offset, (v.get('byteStride') or item, np.dtype(dtype).itemsize))
        return np.array(raw)

    def accessor(index):
        a = doc['accessors'][index]
        dtype, width = TYPES[a['componentType']], SIZES[a['type']]
        out = read(a['bufferView'], a.get('byteOffset', 0), dtype, width, a['count']) if 'bufferView' in a else np.zeros((a['count'], width), dtype)
        if 'sparse' in a:
            s = a['sparse']
            at = read(s['indices']['bufferView'], s['indices'].get('byteOffset', 0), TYPES[s['indices']['componentType']], 1, s['count'])[:, 0]
            out[at] = read(s['values']['bufferView'], s['values'].get('byteOffset', 0), dtype, width, s['count'])
        if a.get('normalized') and dtype is not np.float32:
            return np.maximum(out / float(np.iinfo(dtype).max), -1)
        return out

    images = {}

    def texture(index):
        source = doc['textures'][index].get('source')
        if source is None:
            source = next((e['source'] for e in doc['textures'][index].get('extensions', {}).values() if 'source' in e), None)
        if source is None:
            return None
        if source not in images:
            image = doc['images'][source]
            if 'uri' in image:
                raw = base64.b64decode(image['uri'].split(',', 1)[1])
            else:
                v = doc['bufferViews'][image['bufferView']]
                raw = buffers[v['buffer']][v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
            images[source] = np.asarray(Image.open(io.BytesIO(raw)).convert('RGB'))
        return images[source]

    with open(os.path.join(folder, 'transform.json')) as f:
        root = np.array(json.load(f), float).reshape(4, 4).T
    triangles, colors = [], []

    def walk(index, parent):
        node = doc['nodes'][index]
        world = parent @ _local(node)
        for p in doc['meshes'][node['mesh']]['primitives'] if 'mesh' in node else []:
            if p.get('mode', 4) not in (4, 5, 6) or 'POSITION' not in p['attributes']:
                continue
            points = accessor(p['attributes']['POSITION']).astype(float)
            order = accessor(p['indices'])[:, 0].astype(np.int64) if 'indices' in p else np.arange(len(points))
            mode, n = p.get('mode', 4), len(order)
            if mode == 5:
                faces = np.stack([order[:-2], order[1:-1], order[2:]], 1)
                faces[1::2] = faces[1::2, ::-1]
            elif mode == 6:
                faces = np.stack([np.full(n - 2, order[0]), order[1:-1], order[2:]], 1)
            else:
                faces = order[:n // 3 * 3].reshape(-1, 3)
            material = doc['materials'][p['material']] if 'material' in p else {}
            pbr = material.get('pbrMetallicRoughness', {})
            color = np.ones((len(faces), 3)) * np.array(pbr.get('baseColorFactor', [1, 1, 1, 1])[:3], float)
            if 'COLOR_0' in p['attributes']:
                color = color * accessor(p['attributes']['COLOR_0'])[:, :3][faces].mean(1)
            ref = pbr.get('baseColorTexture')
            pixels = texture(ref['index']) if ref else None
            if pixels is not None:
                change = ref.get('extensions', {}).get('KHR_texture_transform', {})
                uv = accessor(p['attributes']['TEXCOORD_%d' % change.get('texCoord', ref.get('texCoord', 0))])[faces].astype(float).mean(1)
                uv = uv * change.get('scale', [1, 1]) + change.get('offset', [0, 0])
                h, w = pixels.shape[:2]
                color = color * _linear(pixels[(uv[:, 1] % 1 * h).astype(int) % h, (uv[:, 0] % 1 * w).astype(int) % w] / 255.0)
            triangles.append((points @ world[:3, :3].T + world[:3, 3])[faces])
            colors.append((_srgb(color) * 255).round())
        for child in node.get('children', []):
            walk(child, world)

    for index in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(index, root)
    return Mesh(np.concatenate(triangles), np.concatenate(colors))


class Mesh:
    def __init__(self, tri, color):
        cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        size = np.linalg.norm(cross, axis=1)
        keep = np.isfinite(size) & (size > 1e-12)
        self.tri, self.color = tri[keep], color[keep].astype(np.uint8)
        self.normal, self.area = cross[keep] / size[keep, None], size[keep] / 2
        self.center = self.tri.mean(1)
        self._points = None

    def bounds(self):
        return self.tri.min((0, 1)), self.tri.max((0, 1))

    def inside(self, low, high):
        """Mask of the triangles whose center lies in the box."""
        return ((self.center >= low) & (self.center <= high)).all(1)

    def measure(self, low, high):
        m = self.inside(low, high)
        if not m.any():
            return {'empty': True}
        tri, area, normal, center = self.tri[m], self.area[m], self.normal[m], self.center[m]

        def levels(pick, axis):
            if not pick.any():
                return []
            total, edges = np.histogram(center[pick, axis], np.arange(low[axis], high[axis] + 0.05, 0.05), weights=area[pick])
            return [[round(float(edges[i] + 0.025), 2), round(float(total[i]), 2)] for i in np.argsort(-total)[:5] if total[i] > 0.02]

        shade, index = np.unique(self.color[m] // 32, axis=0, return_inverse=True)
        weight = np.bincount(index.ravel(), area)
        return {
            'min': tri.min((0, 1)).round(3).tolist(), 'max': tri.max((0, 1)).round(3).tolist(), 'area': round(float(area.sum()), 2),
            'colors': [['#%02x%02x%02x' % tuple(np.average(self.color[m][index.ravel() == i], axis=0, weights=area[index.ravel() == i]).round().astype(int)),
                        round(float(weight[i] / area.sum()), 2)] for i in np.argsort(-weight)[:5]],
            'surfaces_y_area': levels(abs(normal[:, 1]) > 0.9, 1),
            'planes_x_area': levels(abs(normal[:, 0]) > 0.9, 0), 'planes_z_area': levels(abs(normal[:, 2]) > 0.9, 2),
        }

    def section(self, height):
        d = self.tri[:, :, 1] - height
        hit = (d.min(1) < 0) & (d.max(1) >= 0)
        out = []
        for t, s in zip(self.tri[hit], d[hit]):
            ends = [t[i] + (t[j] - t[i]) * (s[i] / (s[i] - s[j])) for i, j in ((0, 1), (1, 2), (2, 0)) if (s[i] < 0) != (s[j] < 0)]
            out.append([ends[0][[0, 2]], ends[1][[0, 2]]])
        return np.array(out).reshape(-1, 2, 2)

    def _cloud(self):
        if self._points is None:
            random = np.random.default_rng(1)
            count = np.maximum(1, self.area / self.area.sum() * 2_000_000).astype(int)
            index = np.repeat(np.arange(len(count)), count)
            a, b = random.random((2, len(index)))
            a, b = np.where(a + b > 1, 1 - a, a), np.where(a + b > 1, 1 - b, b)
            t = self.tri[index]
            shade = 0.75 + 0.25 * abs(self.normal[index] @ np.array([0.3, 0.85, 0.43]))
            self._points = t[:, 0] + (t[:, 1] - t[:, 0]) * a[:, None] + (t[:, 2] - t[:, 0]) * b[:, None], (self.color[index] * shade[:, None]).astype(np.uint8)
        return self._points

    @staticmethod
    def _paint(x, y, depth, color, width, height, dot):
        image = np.full((height, width, 3), 255, np.uint8)
        order = np.argsort(-depth)
        x, y, color = x[order], y[order], color[order]
        spread = [(i, j) for i in range(dot) for j in range(dot)]
        px = np.concatenate([np.stack([x + i, y + j], 1) for i, j in spread], 1).reshape(-1, 2)
        color = np.repeat(color, len(spread), 0)
        ok = (px >= 0).all(1) & (px[:, 0] < width) & (px[:, 1] < height)
        image[px[ok, 1], px[ok, 0]] = color[ok]
        return Image.fromarray(image)

    def ortho(self, path, look='-Y', clip=None, low=None, high=None, width=1000):
        axis, sign = AXES[look]
        points, color = self._cloud()
        bounds = self.bounds()
        low, high = np.array(bounds[0] if low is None else low, float), np.array(bounds[1] if high is None else high, float)
        ok = ((points >= low) & (points <= high)).all(1)
        if clip is not None:
            ok &= points[:, axis] * sign >= clip * sign
        points, color = points[ok], color[ok]
        # Screen right and up, as seen when looking in that direction.
        right, up = {'-Y': ((0, 1), (2, -1)), '-Z': ((0, 1), (1, 1)), '+Z': ((0, -1), (1, 1)), '-X': ((2, -1), (1, 1)), '+X': ((2, 1), (1, 1))}[look]
        scale = (width - 60) / (high - low)[right[0]]
        height = int((high - low)[up[0]] * scale) + 60

        def place(value, way, flip):
            a, s = way
            offset = (value - low[a]) if s > 0 else (high[a] - value)
            return (height - 30 - offset * scale) if flip else (30 + offset * scale)

        image = self._paint(place(points[:, right[0]], right, False).astype(int), place(points[:, up[0]], up, True).astype(int),
                            points[:, axis] * sign, color, width, height, 2)
        draw = ImageDraw.Draw(image)
        for way, flip in ((right, False), (up, True)):
            for value in range(int(np.ceil(low[way[0]])), int(np.floor(high[way[0]])) + 1):
                at = place(value, way, flip)
                draw.line([(0, at), (width, at)] if flip else [(at, 0), (at, height)], (90, 140, 220))
                draw.text((2, at + 1) if flip else (at + 2, 2), '%s=%d' % ('xyz'[way[0]], value), (0, 0, 160))
        image.save(path)
        return path

    def view(self, path, eye, target, fov=75, width=900, height=640):
        points, color = self._cloud()
        eye, target = np.array(eye, float), np.array(target, float)
        forward = (target - eye) / np.linalg.norm(target - eye)
        right = np.cross(forward, [0, 1, 0])
        right = right / np.linalg.norm(right) if np.linalg.norm(right) > 1e-6 else np.array([1.0, 0, 0])
        up = np.cross(right, forward)
        d = points - eye
        depth = d @ forward
        ok = depth > 0.1
        d, depth, color = d[ok], depth[ok], color[ok]
        f = height / 2 / np.tan(np.radians(fov) / 2)
        image = self._paint((width / 2 + d @ right / depth * f).astype(int), (height / 2 - d @ up / depth * f).astype(int), depth, color, width, height, 3)
        image.save(path)
        return path


def _solid(shape):
    """Unit primitive centered on x and z, standing on y=0."""
    if shape == 'sphere':
        u, v = np.meshgrid(np.linspace(0, 2 * np.pi, 17), np.linspace(0, np.pi, 9))
        grid = np.stack([np.sin(v) * np.cos(u) / 2, 0.5 - np.cos(v) / 2, np.sin(v) * np.sin(u) / 2], -1)
    elif shape == 'cylinder':
        u = np.linspace(0, 2 * np.pi, 25)
        grid = np.stack([np.stack([r * np.cos(u) / 2, np.full(25, y), r * np.sin(u) / 2], -1) for r, y in ((0, 0), (1, 0), (1, 1), (0, 1))])
    else:
        c = np.array([[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5], [-.5, -.5]])
        grid = np.stack([np.stack([r * c[:, 0], np.full(5, y), r * c[:, 1]], -1) for r, y in ((0, 0), (1, 0), (1, 1), (0, 1))])
    a, b, c, d = grid[:-1, :-1], grid[:-1, 1:], grid[1:, 1:], grid[1:, :-1]
    return np.concatenate([np.stack([a, b, c], -2).reshape(-1, 3, 3), np.stack([a, c, d], -2).reshape(-1, 3, 3)])


def _rgb(text, default='#c8c8c8'):
    text = text if isinstance(text, str) and len(text) == 7 else default
    return [int(text[i:i + 2], 16) for i in (1, 3, 5)]


def drawing(layout):
    """The layout as a Mesh. Walls are left out so that views from outside stay open."""
    tri, color = [], []

    def add(shape, at, size, tint, turn=0, center=(0, 0)):
        t = _solid(shape) * size + at
        a = np.radians(turn)
        x, z = t[..., 0].copy(), t[..., 2].copy()
        t[..., 0], t[..., 2] = x * np.cos(a) + z * np.sin(a) + center[0], -x * np.sin(a) + z * np.cos(a) + center[1]
        tri.append(t)
        color.append(np.tile(_rgb(tint), (len(t), 1)))

    for r in layout['rooms']:
        add('box', [0, -0.02, 0], [r['maxX'] - r['minX'], 0.02, r['maxZ'] - r['minZ']], r.get('floorColor'), 0,
            ((r['minX'] + r['maxX']) / 2, (r['minZ'] + r['maxZ']) / 2))
        for o in r['objects']:
            where, base = (o['x'], o['z']), o.get('bottom') or 0
            parts = o.get('parts') or [{'shape': o.get('shape'), 'x': 0, 'y': 0, 'z': 0, 'width': o.get('width') or 0.4, 'height': o.get('height') or 0.4, 'depth': o.get('depth') or 0.4}]
            for p in parts:
                add(p.get('shape'), [p.get('x', 0), p.get('y', 0) + base, p.get('z', 0)], [p['width'], p['height'], p['depth']],
                    p.get('color') or o.get('color'), o.get('rotation') or 0, where)
    return Mesh(np.concatenate(tri).astype(float), np.concatenate(color))


def problems(layout):
    found = []
    seen = set()
    for r in layout.get('rooms') or [{}]:
        name = r.get('name')
        if not all(isinstance(r.get(k), (int, float)) for k in ('minX', 'maxX', 'minZ', 'maxZ')) or not name:
            found.append('a room needs name, minX, maxX, minZ and maxZ')
            continue
        if not (1 <= r['maxX'] - r['minX'] <= 30 and 1 <= r['maxZ'] - r['minZ'] <= 30):
            found.append('%s: each side must be 1 to 30 m' % name)
        if not r.get('objects'):
            found.append('%s: no objects' % name)
        for o in r.get('objects', []):
            label = '%s/%s' % (name, o.get('label') or o.get('id'))
            if not o.get('id') or o['id'] in seen:
                found.append(label + ': missing or repeated id')
            seen.add(o.get('id'))
            if o.get('kind') not in KINDS:
                found.append(label + ': unknown kind')
            if not all(isinstance(o.get(k), (int, float)) for k in ('x', 'z', 'width', 'height', 'depth')):
                found.append(label + ': needs x, z, width, height and depth')
                continue
            a = np.radians(o.get('rotation') or 0)
            half = abs(np.cos(a)) * np.array([o['width'], o['depth']]) / 2 + abs(np.sin(a)) * np.array([o['depth'], o['width']]) / 2
            if o['x'] - half[0] < r['minX'] - 0.1 or o['x'] + half[0] > r['maxX'] + 0.1 or o['z'] - half[1] < r['minZ'] - 0.1 or o['z'] + half[1] > r['maxZ'] + 0.1:
                found.append(label + ': extends outside the room')
            if len(o.get('parts') or []) > 40:
                found.append(label + ': more than 40 parts')
    return found
