#!/bin/sh
# Downloads freely licensed photos of the demo machine types from Wikimedia
# Commons (with credits) and switches the demo to use them.
#   ./scripts/fetch-demo-photos.sh
# Needs Docker (runs the downloader in a Node container) and internet access.
set -e
cd "$(dirname "$0")/.."

docker info >/dev/null 2>&1 || { echo "Docker isn't running. Start Docker Desktop first."; exit 1; }

echo "Fetching photos from Wikimedia Commons..."
docker run --rm -v "$PWD:/work" -w /work node:22-alpine node scripts/fetch-demo-photos.mjs app/public/img/photos

# Point each machine type that now has a photo at it.
SQL=""
for pair in "Air hockey table:air-hockey" "Basketball shooter:basketball" "Racing simulator:racing" \
            "Claw crane:claw" "Bowling pinsetter:bowling" "Pool table:pool"; do
  NAME=${pair%%:*}; SLUG=${pair##*:}
  [ -f "app/public/img/photos/$SLUG.jpg" ] && SQL="$SQL UPDATE machine_type SET picture_url = '/img/photos/$SLUG.jpg' WHERE name = '$NAME';"
done

echo "Rebuilding the app with the photos..."
docker compose up -d --build app >/dev/null 2>&1
if [ -n "$SQL" ]; then
  docker compose exec -T postgres sh -c "psql -q -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"$SQL\""
  echo "Done. Machine types now use the photos (credits: app/public/img/photos/CREDITS.md)."
  echo "To keep them in the repo: git add app/public/img/photos && git commit -m 'Add demo machine photos' && git push"
else
  echo "No photos were downloaded; the icons stay."
fi
