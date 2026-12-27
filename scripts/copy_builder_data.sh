#!/bin/sh
# Copy a region's pipeline data (rasters, OSM/Overture extracts, scored cells) into the API's pipeline
# folder, so "Build a spot" (server/spotter_api/builder.py) and 3D models on request can use it.
#
#   scripts/copy_builder_data.sh <from data dir> <to pipeline dir> [region]
#   e.g. scripts/copy_builder_data.sh ~/fpv-scoring/data-lines ~/data/fpv-spot-finder-data/pipeline newcastle
#
# Copies <from>/cache/<region> and <from>/out/<region>. Symlinks in the source are followed (the API
# container can't see the lab's folders). These are real copies, not hard links: the pipeline rewrites some
# of these files in place (land_1m.tif, legal20.npz), and a hard link would change the source too.
# Safe while the API runs: each file is copied next to its place under a temporary name, then renamed over
# the old one (a rename is atomic), so a reader sees the old file or the new one, never a gap or half a file.
# A file it replaces is kept in ~/backups (a hard link to the old file, so no extra disk).
# Re-run it after every re-score of the region, in the same step as publishing the new web data.
set -eu
FROM=$1
TO=$2
REGION=${3:-newcastle}
STAMP=$(date +%Y%m%d-%H%M%S)
df -h "$TO" | tail -1
for part in cache out; do
  src="$FROM/$part/$REGION"
  dst="$TO/$part/$REGION"
  [ -d "$src" ] || { echo "missing $src" >&2; exit 1; }
  mkdir -p "$dst"
  for f in "$src"/*; do
    name=$(basename "$f")
    if [ -f "$dst/$name" ] && [ ! -L "$dst/$name" ] && cmp -s "$f" "$dst/$name"; then
      continue  # already the same
    fi
    tmp="$dst/.$name.new-$STAMP"
    rm -rf "$tmp"
    cp -rL --preserve=timestamps "$f" "$tmp"
    if [ -e "$dst/$name" ] || [ -L "$dst/$name" ]; then  # (-L: a broken symlink counts too)
      mkdir -p "$HOME/backups"
      keep="$HOME/backups/builder-data-${REGION}-${part}-${name}_${STAMP}"
      if [ -d "$dst/$name" ] && [ ! -L "$dst/$name" ]; then
        mv "$dst/$name" "$keep"  # a folder can't be renamed over: a moment without it
      else
        ln -P "$dst/$name" "$keep" 2>/dev/null || cp -P --preserve=all "$dst/$name" "$keep"
      fi
      echo "kept the old $dst/$name in ~/backups"
    fi
    mv -T "$tmp" "$dst/$name"
  done
  echo "$part: $(du -sh "$dst" | cut -f1) in $dst"
done
