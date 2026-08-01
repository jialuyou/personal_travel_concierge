#!/bin/sh
# Gives the server a virtual display, but only when it is going to open a
# browser.
#
# The display is needed because United rejects headless Chromium outright, so
# the providers run headed and headed Chromium needs an X server that a
# container does not have. Xvfb supplies a fake one.
#
# It is conditional because wrapping every start in xvfb-run makes a deployment
# that never opens a browser depend on an X server starting correctly, and on
# some hosts it simply does not — which presents as a container that is up,
# answers nothing, and logs nothing at all.
set -e

if [ -n "${BROWSER_PROVIDERS:-}" ]; then
  # -a picks a free display number, so a restart never collides with a lock
  # file left behind by a container that was killed rather than stopped.
  exec xvfb-run -a "$@"
fi

exec "$@"
