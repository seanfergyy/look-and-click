#!/bin/bash
# Double-click to run. Close this window (or press Ctrl+C) to stop.
cd "$(dirname "$0")" || exit 1
[ -d "Gaze Mouse.app" ] || ./helper/build.sh || exit 1
open "Gaze Mouse.app"
if curl -s -o /dev/null http://localhost:8123; then
  open -a "Google Chrome" http://localhost:8123
  exit
fi
(sleep 1; open -a "Google Chrome" http://localhost:8123) &
exec python3 -m http.server 8123 --bind localhost
