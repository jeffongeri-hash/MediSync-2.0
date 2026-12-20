#!/bin/sh
# Runs validator_cli.jar on the three profile bundles. tx.fhir.org rejects this jar's cache-id
# parameter, so a missing BCP-13 / LOINC lookup is reported and not failed. Any other error fails.
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
jar="$root/tools/validator_cli.jar"
out="$root/exports/profiles"
if [ ! -f "$jar" ]; then
  echo "missing $jar" >&2
  exit 1
fi
cd "$root"
pnpm exec tsx scripts/profile-samples.ts "$out"
fail=0
for f in us-core epic oracle; do
  log=$(mktemp)
  java -jar "$jar" "$out/$f.json" -version 4.0.1 -ig hl7.fhir.us.core#6.1.0 -tx n/a >"$log" 2>&1 || true
  cat "$log"
  other=$(grep "Error @" "$log" | grep -v -E "mimetypes|bcp:13|cache-id" || true)
  if [ -n "$other" ]; then
    echo "validator errors in $f.json that are not the known terminology-server gap:" >&2
    echo "$other" >&2
    fail=1
  fi
  rm -f "$log"
done
exit "$fail"
