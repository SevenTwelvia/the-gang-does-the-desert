#!/bin/sh
# Stands in for the media user's helper when setuid is ignored (no-new-privileges): it refuses,
# as the real one does (sandbox/media-sandbox.c).
echo "media-sandbox: the switch to the media user didn't happen" >&2
exit 126
