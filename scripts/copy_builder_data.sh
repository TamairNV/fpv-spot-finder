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
# Never overwrites: a file already there with different contents is moved to ~/backups first.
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
    if [ -e "$dst/$name" ]; then
      if [ -f "$dst/$name" ] && cmp -s "$f" "$dst/$name"; then
        continue  # already the same
      fi
      mkdir -p "$HOME/backups"
      mv "$dst/$name" "$HOME/backups/builder-data-${REGION}-${part}-${name}_${STAMP}"
      echo "kept the old $dst/$name in ~/backups"
    fi
    cp -rL --preserve=timestamps "$f" "$dst/$name"
  done
  echo "$part: $(du -sh "$dst" | cut -f1) in $dst"
done
