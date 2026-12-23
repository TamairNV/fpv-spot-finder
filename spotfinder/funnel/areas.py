"""Funnel areas: US boxes from config/areas_us.toml, and England's regions (what the ranking is learned from)."""

from __future__ import annotations

import tomllib

from ..config import ROOT, Region, load_regions

US_DIR = ROOT / "config" / "us"   # the funnel trains on England, so it runs with England's config folder too
BLOCK = 1000  # metres: one square the funnel keeps or drops


def load_us() -> dict[str, Region]:
    with open(US_DIR / "areas_us.toml", "rb") as f:
        raw = tomllib.load(f)
    return {k: Region(key=k, name=r["name"], bbox=tuple(int(v) for v in r["bbox"]), osm=tuple(r["osm"]), crs=r["crs"])
            for k, r in raw.items()}


def load(key: str) -> Region:
    region = (load_us() | load_regions()).get(key)
    if region is None:
        raise SystemExit(f"Unknown area '{key}'")
    if any(v % BLOCK for v in region.bbox):
        raise ValueError(f"{key}: bbox must be on whole kilometres")
    return region


def block_shape(region: Region) -> tuple[int, int]:
    return region.height // BLOCK, region.width // BLOCK


def in_us(region: Region) -> bool:
    return region.key in load_us()
