"""Checks scan_tools.py on a generated room. Needs numpy and Pillow: python -m unittest scan_tools_test.py"""
import io
import json
import math
import os
import struct
import tempfile
import unittest

import numpy as np
from PIL import Image

import scan_tools


def room(folder):
    """A 4 x 3 m floor and a textured red box, stored turned by 30 degrees and shifted, as scanners do."""
    corner = np.array([[x, y, z] for x in (0, 1) for y in (0, 1) for z in (0, 1)], float)
    faces = np.array([[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]])
    floor = np.array([[-2, 0, -1.5], [2, 0, -1.5], [2, 0, 1.5], [-2, 0, 1.5]], float)
    box = corner * [1, 0.5, 2] + [-1.5, 0, -1]
    angle = math.radians(30)
    turn = np.array([[math.cos(angle), 0, math.sin(angle)], [0, 1, 0], [-math.sin(angle), 0, math.cos(angle)]])
    shift = np.array([5.0, -1.0, 2.0])
    stored = np.eye(4)
    stored[:3, :3], stored[:3, 3] = turn, shift
    back = np.linalg.inv(stored)
    image = io.BytesIO()
    Image.new('RGB', (4, 4), (200, 40, 40)).save(image, 'PNG')
    chunks = [(floor @ turn.T + shift).astype('<f4').tobytes(), np.array([0, 2, 1, 0, 3, 2], '<u2').tobytes(),
              (box @ turn.T + shift).astype('<f4').tobytes(), faces.astype('<u2').tobytes(), np.zeros((8, 2), '<f4').tobytes(), image.getvalue()]
    views, binary = [], b''
    for chunk in chunks:
        views.append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(chunk)})
        binary += chunk + b'\0' * (-len(chunk) % 4)
    doc = {
        'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'children': [1]}, {'mesh': 0}],
        'buffers': [{'byteLength': len(binary)}], 'bufferViews': views, 'images': [{'bufferView': 5, 'mimeType': 'image/png'}], 'textures': [{'source': 0}],
        'materials': [{}, {'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
        'accessors': [{'bufferView': i, 'componentType': t, 'count': n, 'type': k} for i, t, n, k in (
            (0, 5126, 4, 'VEC3'), (1, 5123, 6, 'SCALAR'), (2, 5126, 8, 'VEC3'), (3, 5123, 36, 'SCALAR'), (4, 5126, 8, 'VEC2'))],
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1, 'material': 0},
                                   {'attributes': {'POSITION': 2, 'TEXCOORD_0': 4}, 'indices': 3, 'material': 1}]}],
    }
    text = json.dumps(doc).encode()
    text += b' ' * (-len(text) % 4)
    with open(os.path.join(folder, 'scan.glb'), 'wb') as f:
        f.write(struct.pack('<4sIIII', b'glTF', 2, 28 + len(text) + len(binary), len(text), 0x4E4F534A) + text + struct.pack('<II', len(binary), 0x004E4942) + binary)
    with open(os.path.join(folder, 'transform.json'), 'w') as f:
        json.dump(back.T.ravel().tolist(), f)


LAYOUT = {'rooms': [{'name': 'Test', 'minX': -2, 'maxX': 2, 'minZ': -1.5, 'maxZ': 1.5, 'objects': [
    {'id': 'box', 'kind': 'bed', 'x': -1, 'z': 0, 'width': 1, 'height': 0.5, 'depth': 2, 'color': '#c82828'},
    {'id': 'lamp', 'kind': 'lamp', 'x': 1, 'z': 0, 'width': 0.7, 'height': 1, 'depth': 0.1, 'rotation': 90, 'parts': [
        {'shape': 'sphere', 'x': 0.3, 'y': 0.8, 'z': 0, 'width': 0.1, 'height': 0.1, 'depth': 0.1}]}]}]}


class ScanToolsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        room(self.folder.name)
        self.scan = scan_tools.load(self.folder.name)

    def test_measures_in_house_coordinates_with_texture_colors(self):
        np.testing.assert_allclose(self.scan.bounds(), [[-2, 0, -1.5], [2, 0.5, 1.5]], atol=1e-5)
        got = self.scan.measure([-1.6, 0.1, -1.1], [-0.4, 0.6, 1.1])
        np.testing.assert_allclose(got['max'], [-0.5, 0.5, 1], atol=1e-3)
        self.assertEqual(got['colors'][0][0], '#c82828')
        self.assertEqual(self.scan.measure([5, 5, 5], [6, 6, 6]), {'empty': True})
        lines = self.scan.section(0.25).reshape(-1, 2)
        np.testing.assert_allclose([lines.min(0), lines.max(0)], [[-1.5, -1], [-0.5, 1]], atol=1e-5)

    def test_plan_and_wall_views_are_not_mirrored(self):
        path = os.path.join(self.folder.name, 'out.png')

        def red(look):
            self.scan.ortho(path, look, width=400)
            pixels = np.asarray(Image.open(path)).astype(int)
            found = np.argwhere((pixels[..., 0] > 120) & (pixels[..., 1] < 90) & (pixels[..., 2] < 90))
            return found[:, 1].mean() / pixels.shape[1]
        # The box is on the west side: left on the plan and facing north, right facing south.
        self.assertLess(red('-Y'), 0.5)
        self.assertLess(red('-Z'), 0.5)
        self.assertGreater(red('+Z'), 0.5)
        self.scan.view(path, [0, 1.5, 3], [0, 0, 0])
        with Image.open(path) as image:
            self.assertEqual(image.size, (900, 640))

    def test_layout_drawing_matches_the_scan_and_turns_counterclockwise(self):
        drawn = scan_tools.drawing(LAYOUT)
        box = [[-1.6, 0.05, -1.1], [-0.4, 0.6, 1.1]]
        self.assertEqual(drawn.measure(*box)['max'], self.scan.measure(*box)['max'])
        lamp = drawn.measure([0.5, 0.7, -1], [1.5, 1, 1])
        np.testing.assert_allclose([lamp['min'][2], lamp['max'][2]], [-0.35, -0.25], atol=0.01)

    def test_problems(self):
        self.assertEqual(scan_tools.problems(LAYOUT), [])
        broken = json.loads(json.dumps(LAYOUT))
        broken['rooms'][0]['objects'][0].update(x=3, kind='spaceship')
        self.assertEqual(len(scan_tools.problems(broken)), 2)


if __name__ == '__main__':
    unittest.main()
