#!/bin/sh

set -eu

cd /app/Backend

echo "[firebase] Installing Backend dependencies..."
yarn install --frozen-lockfile

echo "[firebase] Building Backend functions..."
yarn build

cd /app

# Personal data must not go to Firebase/data, which is in Git: see FIREBASE_DATA_DIR in the README
DATA_DIR="${FIREBASE_DATA_DIR:-./Firebase/data}"

exec firebase emulators:start --import="$DATA_DIR" --export-on-exit="$DATA_DIR"
