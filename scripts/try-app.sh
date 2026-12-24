#!/usr/bin/env bash
# Tries the app in $1, a meeting-recorder.dmg, on a Mac with an Apple chip, before it is published.
# Run it from the repository. It reads the sample meeting on the GPU and on the CPU, then opens the
# app for a moment. Everything happens in a temporary folder, away from an installed app and its
# meetings.
set -euo pipefail

dmg=$1
work=$(mktemp -d)
running=
clean_up() {
  if [[ -n $running ]]; then kill "$running" 2>/dev/null || true; fi
  hdiutil detach -quiet "$work/dmg" 2>/dev/null || true
  rm -rf "$work"
}
trap clean_up EXIT

mkdir "$work/dmg"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/dmg" "$dmg"
app="$work/dmg/Meeting Recorder.app"
programs="$app/Contents/MacOS"
codesign --verify --deep --strict "$app"
plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"

read -r url sha256 < <(sed -nE 's/^const (URL|SHA256): &str = "(.+)";/\2/p' app/src-tauri/src/model.rs | xargs)
data="$work/Library/Application Support/$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
mkdir -p "$data/models"
model="$data/models/$(basename "$url")"
curl -fsSL --retry 3 -o "$model" "$url"
echo "$sha256  $model" | shasum -a 256 -c

for device in metal cpu; do
  meeting="$work/$device"
  mkdir "$meeting"
  cp samples/mic.wav "$meeting/mic.wav"
  cp samples/remote.wav "$meeting/system.wav"
  touch "$meeting/recording.lock"
  "$programs/meeting-recorder" recover "$meeting" > /dev/null
  "$programs/meeting-recorder" transcribe "$meeting" --models "$data/models" --engine "$device=$programs" |
    tee "$work/$device.json"
  grep -q '"text": "[^"]' "$work/$device.json"
done

HOME=$work CFFIXED_USER_HOME=$work "$programs/meeting-recorder-app" > "$work/app.log" 2>&1 &
running=$!
sleep 10
if ! kill -0 "$running"; then
  cat "$work/app.log"
  exit 1
fi
cat "$work/app.log"
echo "The app works."
