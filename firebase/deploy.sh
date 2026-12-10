#!/usr/bin/env bash
# Uploads Pluminus notification code and security rules to Firebase.
# Run in Google Cloud Shell:  bash pluminus-site/firebase/deploy.sh
set -e
cd "$(dirname "$0")"
echo "== Pluminus: installing =="
npm ci --prefix functions --no-audit --no-fund >/dev/null
FB="npx -y firebase-tools@latest"
if ! $FB projects:list >/dev/null 2>&1; then
  echo "== Pluminus: sign in to Firebase (follow the link, then paste the code here) =="
  $FB login --no-localhost
fi
echo "== Pluminus: uploading (takes 2-5 minutes) =="
$FB deploy --only functions,firestore:rules --project pluminus-d9362 --force
echo "== Pluminus: DONE =="
