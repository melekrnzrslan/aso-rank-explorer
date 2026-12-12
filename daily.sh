#!/bin/zsh
# Daily job: download App Store Connect traffic, refresh the iTunes positions for every country, then read the
# real positions on the iPhone.
# Starts the site's server for the refresh if it is not already running, and stops it again afterwards.
cd "$(dirname "$0")"
NODE=/opt/homebrew/bin/node
started=""
if ! curl -s -o /dev/null http://127.0.0.1:8787/api/meta; then
  $NODE server.js >> data/server.log 2>&1 &
  started=$!
  sleep 2
fi
$NODE traffic.mjs
$NODE refresh.mjs
$NODE phone-probe/run.mjs --country ca --from us,ca,gb,au
if [[ -n "$started" ]]; then kill "$started"; fi
