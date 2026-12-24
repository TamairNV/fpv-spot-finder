"""Publish the extent of each region's installed simulator squares."""
import argparse
import json
from pathlib import Path
from tempfile import NamedTemporaryFile


def worlds(data):
    regions = []
    for region in json.loads((data / 'regions.json').read_text()):
        key = region['key']
        folder = data / key
        try:
            meta = json.loads((folder / 'meta.json').read_text())
            if not meta.get('sources', {}).get('world'):
                continue
            index = json.loads((folder / 'world/index.json').read_text())
            if not index.get('tiles'):
                continue
            x, y = zip(*(map(int, tile.split('_')) for tile in index['tiles']))
            size = index['size']
            bbox = [min(x)*size, min(y)*size, (max(x)+1)*size, (max(y)+1)*size]
            regions.append(dict(key=key, bbox=bbox, rev=index.get('rev', '')))
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            continue
    return dict(v=1, regions=regions)


def publish(data, manifest):
    with NamedTemporaryFile('w', dir=data, delete=False) as out:
        json.dump(manifest, out, separators=(',', ':'))
        out.write('\n')
    tmp = Path(out.name)
    tmp.chmod(0o644)
    tmp.replace(data / 'worlds.json')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, required=True)
    data = parser.parse_args().data
    publish(data, worlds(data))
