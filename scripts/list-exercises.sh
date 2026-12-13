#!/usr/bin/env bash
# List GitHub Skills exercises (repos in the "skills" org with topic "skills-course").
set -euo pipefail

gh search repos --topic skills-course --owner skills --limit 200 \
  --json name,description -q '.[] | "\(.name)\t\(.description)"' | sort
