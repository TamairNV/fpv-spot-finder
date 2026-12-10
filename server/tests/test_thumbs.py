import io

import numpy as np
from PIL import Image

from spotter_api import thumbs


def _png(tmp_path, n=160):
    g = np.zeros((n, n, 3), np.uint8)
    g[..., 2] = 60                      # flat ground, 30 m
    g[40:60, 40:60] = (160, 60, 60)     # wood, 15 m
    g[90:100, 90:100] = (200, 40, 60)   # building, 10 m
    p = tmp_path / "1-2.png"
    Image.fromarray(g).save(p)
    return p


def test_render_is_a_small_webp(tmp_path):
    det = {"gaps_list": [[0, 0, 5, 9, 10.0, 10.0]], "lone_list": [[0, 0, 5, -20.0, 5.0]],
           "line": {"moves": [["gap", 0, 0, 10.0, 10.0, None], ["run", 0, 0, 40.0, 10.0, [0, 0, 20.0, 12.0]]]}}
    out = thumbs.render(_png(tmp_path), det, {"dx": -30.0, "dy": -30.0})
    im = Image.open(io.BytesIO(out))
    assert im.format == "WEBP" and im.size == (120, 120)
    assert len(out) < 9000


def test_render_without_overlay_or_with_odd_sizes(tmp_path):
    for n in (160, 161, 90):
        assert Image.open(io.BytesIO(thumbs.render(_png(tmp_path, n)))).size == (120, 120)


def test_shade_colours(tmp_path):
    a = thumbs.shade(np.asarray(Image.open(_png(tmp_path))))
    assert a.shape == (120, 120, 3)
    assert tuple(a[5, 5]) == (172, 196, 136)      # flat grass, unshaded
    r, g, b = a[30, 30].astype(int)               # the middle of the wood
    assert g > r and g > b
    assert tuple(a[75, 75]) == (232, 226, 214)    # building roof
