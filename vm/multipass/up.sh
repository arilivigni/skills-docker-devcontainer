#!/usr/bin/env bash
# Run the GitHub Copilot desktop app in an Ubuntu desktop VM using Multipass.
# The guest gets XFCE + xrdp (connect with an RDP client), git, curl, gh, a browser
# (Firefox, best effort) and the Copilot .deb for the guest architecture.
# Optionally adds Docker or Podman.
# Status: Unverified: not yet run end to end (see docs/vm.md).
#
# Usage: vm/multipass/up.sh <command> [options]
#   up            create and provision the VM, or start it again if it exists
#   down          stop the VM
#   delete        delete and purge the VM (asks first; --yes skips the prompt)
#   status        show the VM state (multipass info)
#   connect-info  print the RDP host, port and user
#
# Options:
#   --name <vm>      VM name (default: copilot-desktop)
#   --cpus <n>       CPUs (default: 4)
#   --memory <gb>    memory in GB (default: 8)
#   --disk <gb>      disk in GB (default: 40)
#   --with-docker    install Docker Engine from Docker's apt repository and add
#                    the ubuntu user to the docker group
#   --with-podman    install Podman from Ubuntu's package
#                    (choose one on first launch; neither changes an existing VM)
#   -y, --yes        do not ask for confirmation
#   -n, --dry-run    show the launch command and rendered cloud-init; run nothing
#   -h, --help       show this help
#
# IMAGE overrides the Ubuntu image (default: 24.04). Multipass keeps instance
# disks on the system volume; do not move them to an exFAT drive.
set -euo pipefail

usage() { sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p;}' "$0"; exit "${1:-1}"; }
die() { echo "error: $*" >&2; exit 1; }
warn() { echo "warning: $*" >&2; }

NAME=copilot-desktop
CPUS=4
MEMORY_GB=8
DISK_GB=40
ENGINE=none
YES=0; DRY_RUN=0
IMAGE=${IMAGE:-24.04}
LAUNCH_TIMEOUT=1800
RDP_USER=ubuntu
TEMPLATE="$(cd "$(dirname "$0")" && pwd)/cloud-init.yaml"
CFG=""
trap '[ -z "$CFG" ] || rm -f "$CFG"' EXIT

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

require_multipass() {
  command -v multipass >/dev/null && return 0
  if [ "$DRY_RUN" = 1 ]; then warn "multipass is not installed (dry run continues)"; return 0; fi
  die "multipass not found; install it first (macOS 14 or newer): brew install --cask multipass"
}

check_host() {
  if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
    warn "built for an Apple Silicon Mac; this host is $(uname -s)/$(uname -m), so the guest will not be arm64"
  fi
  [ -f "$TEMPLATE" ] || die "missing $TEMPLATE"
}

check_disk() {
  local avail_kb avail_gb need=$((DISK_GB + 5))
  avail_kb=$(df -Pk / | awk 'NR==2 {print $4}')
  avail_gb=$((avail_kb / 1024 / 1024))
  [ "$avail_gb" -ge "$need" ] || die "only ${avail_gb} GB free on the system volume; need ${need} GB for a ${DISK_GB} GB disk"
  echo "ok: ${avail_gb} GB free on the system volume"
}

check_name() {
  [[ "$NAME" =~ ^[A-Za-z]([A-Za-z0-9-]*[A-Za-z0-9])?$ ]] \
    || die "invalid --name '$NAME': letters, digits and hyphens only; must start with a letter and end with a letter or digit"
}

instance_exists() { multipass info "$NAME" >/dev/null 2>&1; }
instance_state() { multipass info "$NAME" 2>/dev/null | awk '/^State:/ {print $2; exit}'; }
instance_ip() { multipass info "$NAME" 2>/dev/null | awk '/^IPv4:/ {print $2; exit}'; }

gen_password() {
  local pw
  pw=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20 || true)
  [ ${#pw} -eq 20 ] || die "could not generate a password"
  echo "$pw"
}

connect_info() { # connect_info [password]
  local ip
  ip=$(instance_ip || true)
  echo
  echo "RDP connection to '$NAME'"
  echo "  Host:     ${ip:-<none: is the VM running? see: $0 status --name $NAME>}"
  echo "  Port:     3389"
  echo "  User:     $RDP_USER"
  if [ -n "${1:-}" ]; then
    echo "  Password: $1"
    echo "  (printed only on first launch; the guest's cloud-init data retains the initial password in plaintext)"
    echo "  Change it after logging in with: passwd"
  else
    echo "  Password: not displayed here; use the password printed on first launch or reset it with:"
    echo "            multipass exec $NAME -- sudo passwd $RDP_USER"
  fi
  cat <<EOF

Connect with Microsoft Remote Desktop / Windows App (free, Mac App Store):
add a PC with the host and user above and accept the certificate warning
(xrdp uses a self-signed certificate). The IP can change after a restart;
re-run: $0 connect-info --name $NAME

In the XFCE session, open the Copilot app from the Applications menu and sign
in (it opens a browser; needs a Copilot plan or your own model provider).
Problems on first launch: docs/vm.md#troubleshooting-first-launch-unverified
Status: Unverified: not yet run end to end.
EOF
}

cmd_up() {
  local password launch_rc=0 provision_rc=0 state
  check_host; require_multipass
  if [ "$DRY_RUN" != 1 ] && instance_exists; then
    state=$(instance_state)
    if [ "$state" != Running ]; then run multipass start "$NAME"; fi
    echo "VM '$NAME' already exists (state: ${state:-unknown}); not re-provisioning."
    connect_info
    return 0
  fi
  check_disk
  confirm "Launch '$NAME' ($CPUS CPUs, ${MEMORY_GB} GB RAM, ${DISK_GB} GB disk; downloads an Ubuntu $IMAGE image and several hundred MB of packages)?"

  if [ "$DRY_RUN" = 1 ]; then password=DRY-RUN-NOT-A-PASSWORD; else password=$(gen_password); fi
  CFG=$(mktemp "${TMPDIR:-/tmp}/copilot-vm-cloud-init.XXXXXX")
  sed -e "s/__PASSWORD__/$password/" -e "s/__CONTAINER_ENGINE__/$ENGINE/" "$TEMPLATE" > "$CFG"
  if grep -Eq '__(PASSWORD|CONTAINER_ENGINE)__' "$CFG"; then die "cloud-init placeholders were not replaced"; fi

  run multipass launch "$IMAGE" --name "$NAME" --cpus "$CPUS" --memory "${MEMORY_GB}G" \
    --disk "${DISK_GB}G" --cloud-init "$CFG" --timeout "$LAUNCH_TIMEOUT" || launch_rc=$?
  case "$launch_rc" in
    0) ;;
    75) warn "multipass timed out waiting for first boot; cloud-init may still be running" ;;
    *) die "multipass launch failed (exit $launch_rc)" ;;
  esac

  if [ "$DRY_RUN" = 1 ]; then
    echo; echo "# Rendered cloud-init (password is a placeholder in dry-run):"; cat "$CFG"
    return 0
  fi

  echo "Waiting for cloud-init to finish (desktop, xrdp and app install)..."
  multipass exec "$NAME" -- cloud-init status --wait || provision_rc=$?
  if [ "$provision_rc" -ne 0 ]; then
    warn "cloud-init check failed (exit $provision_rc); inspect: multipass exec $NAME -- sudo tail -n 100 /var/log/cloud-init-output.log"
  fi
  connect_info "$password"
  return "$provision_rc"
}

cmd_down() { require_multipass; run multipass stop "$NAME"; }

cmd_delete() {
  require_multipass
  confirm "Delete and purge VM '$NAME' and its disk?"
  run multipass delete --purge "$NAME"
}

cmd_status() { require_multipass; multipass info "$NAME"; }

cmd_connect_info() { require_multipass; instance_exists || die "VM '$NAME' not found; run: $0 up --name $NAME"; connect_info; }

COMMAND=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage 0 ;;
    -y|--yes) YES=1; shift ;;
    -n|--dry-run) DRY_RUN=1; shift ;;
    --with-docker)
      [ "$ENGINE" != podman ] || die "--with-docker and --with-podman are mutually exclusive"
      ENGINE=docker; shift ;;
    --with-podman)
      [ "$ENGINE" != docker ] || die "--with-docker and --with-podman are mutually exclusive"
      ENGINE=podman; shift ;;
    --name|--cpus|--memory|--disk)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --name) NAME=$2 ;;
        --cpus) CPUS=$(parse_positive_decimal "$1" "$2") ;;
        --memory) MEMORY_GB=$(parse_positive_decimal "$1" "$2") ;;
        --disk) DISK_GB=$(parse_positive_decimal "$1" "$2") ;;
      esac
      shift 2 ;;
    -*) die "unknown option: $1 (see -h)" ;;
    *) [ -z "$COMMAND" ] || die "unexpected argument: $1"; COMMAND=$1; shift ;;
  esac
done

case "$COMMAND" in
  up|down|delete|status|connect-info)
    check_name
    "cmd_${COMMAND//-/_}"
    ;;
  "") usage ;;
  *) die "unknown command: $COMMAND (see -h)" ;;
esac
