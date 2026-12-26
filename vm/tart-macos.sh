#!/usr/bin/env bash
# Run the GitHub Copilot desktop app in a macOS VM using Tart (Apple Silicon only).
# Status: Unverified: not yet run end to end (see docs/vm.md).
#
# Usage: vm/tart-macos.sh <command> [options]
#   install   brew install openai/tools/tart (asks first; --yes skips the prompt)
#   create    clone the base image (~25 GB download), then apply --cpus/--memory/--disk
#   run       boot the VM in a window (blocks until you close it)
#   stop      stop the VM
#   delete    delete the VM (asks first; --yes skips the prompt)
#   status    list Tart VMs and show the IP of a running one
#
# Options:
#   --name <vm>        VM name (default: copilot-vm)
#   --image <ref>      base image for create (default: ghcr.io/cirruslabs/macos-tahoe-base:latest)
#   --cpus <n>         CPU count applied by create
#   --memory <gb>      memory in GB applied by create
#   --disk <gb>        disk size in GB applied by create (Tart can only grow a disk)
#   --min-free-gb <n>  free space required on the Tart volume (default: 60)
#   -y, --yes          do not ask for confirmation
#   -n, --dry-run      print the commands that would change anything; run nothing
#   -h, --help         show this help
#
# Tart keeps VMs in $TART_HOME (default ~/.tart). Keep it on the internal APFS
# volume; exFAT drives break clones and sparse files.
set -euo pipefail

usage() { sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p;}' "$0"; exit "${1:-1}"; }
die() { echo "error: $*" >&2; exit 1; }
warn() { echo "warning: $*" >&2; }

VM_NAME=copilot-vm
IMAGE=ghcr.io/cirruslabs/macos-tahoe-base:latest
CPUS=""; MEMORY_GB=""; DISK_GB=""
MIN_FREE_GB=60
IMAGE_GB=25
YES=0; DRY_RUN=0
APP_DMG=GitHub-Copilot-darwin-arm64.dmg
APP_URL=https://github.com/github/app/releases/latest/download/$APP_DMG

run() {
  if [ "$DRY_RUN" = 1 ]; then echo "+ $*"; else "$@"; fi
}

confirm() {
  [ "$YES" = 1 ] && return 0
  if [ "$DRY_RUN" = 1 ]; then echo "(dry run) would ask: $1"; return 0; fi
  [ -t 0 ] || die "no terminal to ask '$1'; re-run with --yes"
  printf '%s [y/N] ' "$1"
  read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) die "aborted" ;; esac
}

parse_positive_decimal() { # <flag> <value>
  local value
  case "$2" in ''|*[!0-9]*) die "$1 needs a positive whole number, got '$2'" ;; esac
  # Strip leading zeroes so Bash arithmetic doesn't interpret the value as octal.
  value=${2#"${2%%[!0]*}"}
  [ "${value:-0}" -gt 0 ] || die "$1 needs a positive whole number, got '$2'"
  printf '%s\n' "$value"
}

check_platform() {
  [ "$(uname -s)" = Darwin ] || die "Tart needs macOS (found $(uname -s))"
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] \
    || die "Tart needs an Apple Silicon Mac (arm64)"
}

require_tart() {
  command -v tart >/dev/null && return 0
  if [ "$DRY_RUN" = 1 ]; then warn "tart is not installed (dry run continues)"; return 0; fi
  die "tart not found; run: $0 install"
}

tart_home() { echo "${TART_HOME:-$HOME/.tart}"; }

# Nearest existing ancestor of $1, as a physical path (resolves /Volumes/<internal disk> -> /).
existing_dir() {
  local p=$1
  while [ ! -d "$p" ]; do p=$(dirname "$p"); done
  (cd -P "$p" && pwd -P)
}

# Filesystem type of the volume holding $1, from df + mount.
fs_type() {
  local mp
  mp=$(df -P "$1" | tail -n 1 | sed -E 's/^.*[[:space:]][0-9]+%[[:space:]]+//')
  mount | grep -F " on $mp (" | head -n 1 | sed -E 's/^.*\(([A-Za-z0-9_]+)[,)].*$/\1/'
}

check_volume() {
  local dir fs avail_kb avail_gb need
  dir=$(existing_dir "$(tart_home)")
  fs=$(fs_type "$dir")
  case "$fs" in
    exfat|msdos|ntfs|ufsd*)
      die "Tart home $(tart_home) is on a volume formatted $fs ($dir); use the internal APFS volume (unset TART_HOME or point it at an APFS path)" ;;
  esac
  case "$dir" in
    /Volumes/*) [ "$fs" = apfs ] || die "Tart home $(tart_home) is on $dir ($fs); use the internal APFS volume" ;;
  esac
  need=$MIN_FREE_GB
  if [ -n "$DISK_GB" ] && [ $((IMAGE_GB + DISK_GB)) -gt "$need" ]; then need=$((IMAGE_GB + DISK_GB)); fi
  avail_kb=$(df -Pk "$dir" | awk 'NR==2 {print $4}')
  avail_gb=$((avail_kb / 1024 / 1024))
  [ "$avail_gb" -ge "$need" ] \
    || die "only ${avail_gb} GB free on $dir; need ${need} GB (override with --min-free-gb)"
  echo "ok: Tart home $(tart_home) is on $fs with ${avail_gb} GB free"
}

vm_exists() {
  local names name
  names=$(tart list --source local --quiet) || die "could not list local Tart VMs"
  [ -n "$names" ] || return 1
  while IFS= read -r name; do
    [ "$name" != "$VM_NAME" ] || return 0
  done <<< "$names"
  return 1
}

next_steps() {
  cat <<EOF

Next steps (inside the VM window):
  1. Open Terminal in the guest and download the Copilot app:
       curl -fL -o ~/Downloads/$APP_DMG $APP_URL
       open ~/Downloads/$APP_DMG
     Install the app from the disk image (usually by dragging it to Applications) and launch it.
  2. Git must be installed in the guest (git --version; macOS offers to install
     the Command Line Tools if it is missing).
  3. Sign in: the app opens your browser to authorise with your GitHub account
     (needs a Copilot plan or your own model provider).
  4. Start a session.
Cirrus Labs images log in as admin / admin (https://tart.run/quick-start/).
Reminders: Apple's macOS licence allows 2 macOS VMs per Mac. Check that your
chosen Tart image supports this host ($(sw_vers -productVersion 2>/dev/null || echo unknown)).
Status: Unverified: not yet run end to end.
EOF
}

cmd_install() {
  check_platform
  if command -v tart >/dev/null; then echo "tart already installed: $(tart --version)"; return 0; fi
  command -v brew >/dev/null || die "Homebrew not found; install it from https://brew.sh or get Tart from https://github.com/openai/tart"
  confirm "Install Tart with Homebrew (brew install openai/tools/tart)?"
  run brew install openai/tools/tart
}

cmd_create() {
  local set_args=()
  check_platform; require_tart; check_volume
  if [ "$DRY_RUN" != 1 ] && vm_exists; then die "VM '$VM_NAME' already exists; pick another --name or run: $0 delete --name $(printf '%q' "$VM_NAME")"; fi
  confirm "Download $IMAGE (~${IMAGE_GB} GB) and create VM '$VM_NAME'?"
  run tart clone "$IMAGE" "$VM_NAME"
  if [ -n "$CPUS" ]; then set_args+=(--cpu "$CPUS"); fi
  if [ -n "$MEMORY_GB" ]; then set_args+=(--memory $((MEMORY_GB * 1024))); fi
  if [ -n "$DISK_GB" ]; then set_args+=(--disk-size "$DISK_GB"); fi
  if [ ${#set_args[@]} -gt 0 ]; then run tart set "$VM_NAME" "${set_args[@]}"; fi
  echo "Created VM '$VM_NAME'. Boot it with: $0 run --name $(printf '%q' "$VM_NAME")"
  next_steps
}

cmd_run() {
  check_platform; require_tart
  if [ "$DRY_RUN" != 1 ]; then vm_exists || die "VM '$VM_NAME' not found; run: $0 create --name $(printf '%q' "$VM_NAME")"; fi
  next_steps
  run tart run "$VM_NAME"
}

cmd_stop() {
  check_platform; require_tart
  run tart stop "$VM_NAME"
}

cmd_delete() {
  check_platform; require_tart
  confirm "Delete VM '$VM_NAME' and its disk?"
  run tart delete "$VM_NAME"
}

cmd_status() {
  check_platform; require_tart
  tart list
  echo
  tart ip "$VM_NAME" 2>/dev/null | sed "s/^/$VM_NAME IP: /" || true
  echo "Tart home: $(tart_home) ($(fs_type "$(existing_dir "$(tart_home)")"))"
}

COMMAND=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage 0 ;;
    -y|--yes) YES=1; shift ;;
    -n|--dry-run) DRY_RUN=1; shift ;;
    --name|--image|--cpus|--memory|--disk|--min-free-gb)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --name) VM_NAME=$2 ;;
        --image) IMAGE=$2 ;;
        --cpus) CPUS=$(parse_positive_decimal "$1" "$2") ;;
        --memory) MEMORY_GB=$(parse_positive_decimal "$1" "$2") ;;
        --disk) DISK_GB=$(parse_positive_decimal "$1" "$2") ;;
        --min-free-gb) MIN_FREE_GB=$(parse_positive_decimal "$1" "$2") ;;
      esac
      shift 2 ;;
    -*) die "unknown option: $1 (see -h)" ;;
    *) [ -z "$COMMAND" ] || die "unexpected argument: $1"; COMMAND=$1; shift ;;
  esac
done

case "$COMMAND" in
  install|create|run|stop|delete|status) "cmd_$COMMAND" ;;
  "") usage ;;
  *) die "unknown command: $COMMAND (see -h)" ;;
esac
