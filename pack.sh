#!/data/data/com.termux/files/usr/bin/sh
set -e
OUT="$HOME/storage/downloads/pack-llm.txt"
rm -f "$OUT"
{
  echo "=== AGENTS.md ==="
  cat "$HOME/local-llm-stack/AGENTS.md"
  echo ""
  echo "=== STATE.md ==="
  cat "$HOME/local-llm-stack/STATE.md"
} > "$OUT"
SHA=$(sha256sum "$OUT" | awk '{print substr($1,1,12)}')
echo "<<<END_OF_PACK: pack-llm.txt | sha256=${SHA}>>>" >> "$OUT"
ls -lh "$OUT"
tail -n 2 "$OUT"
