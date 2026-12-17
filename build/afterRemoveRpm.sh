#!/bin/sh
# Runs after the .rpm is removed, in place of electron-builder's own script. That one
# also runs at the end of an update, where it deletes the new version's command, and it
# leaves the app's empty folders behind.

# How many versions are still installed: 0 when the app is removed, 1 when it's updated.
if [ "$1" -ge 1 ]; then
    exit 0
fi

if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove orpheus-api '/opt/Orpheus API/orpheus-api'
else
    rm -f /usr/bin/orpheus-api
fi

if [ -d '/opt/Orpheus API' ]; then
    find '/opt/Orpheus API' -depth -type d -empty -delete
fi
