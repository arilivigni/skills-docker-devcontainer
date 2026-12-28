#!/usr/bin/env bash
# Run the GitHub Copilot desktop app in an Ubuntu desktop VM using Multipass.
# The guest gets XFCE + xrdp (connect with an RDP client), git, curl, gh, a browser
# (Firefox, best effort) and the Copilot .deb for the guest architecture.
# Optionally adds Docker or Podman.
# Hosts: macOS 14+ (Apple Silicon or Intel), Linux (snap), and Windows 10/11 from
# Git Bash or WSL (WSL uses the Windows multipass.exe). The guest matches the host
# CPU architecture (arm64 or amd64).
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
# MULTIPASS_BIN selects the Multipass client (default: multipass.exe in WSL,
# otherwise multipass, falling back to multipass.exe).
# IMAGE overrides the Ubuntu image (default: 24.04; 26.04 with --with-podman,
# because Ubuntu 24.04 packages Podman 4.9 and the launcher needs Podman 5+). Keep Multipass instance
# disks on a local native filesystem (APFS, NTFS, ext4...), not exFAT or FAT.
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
IMAGE_SET=${IMAGE:+1}
IMAGE=${IMAGE:-24.04}
PODMAN_IMAGE=26.04
LAUNCH_TIMEOUT=1800
RDP_USER=ubuntu
TEMPLATE="$(cd "$(dirname "$0")" && pwd)/cloud-init.yaml"
CFG=""
MULTIPASS=multipass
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

host_os() {
  case "$(uname -s)" in
    Darwin) echo macos ;;
    Linux) if grep -qi microsoft /proc/version 2>/dev/null; then echo wsl; else echo linux; fi ;;
    MINGW*|MSYS*|CYGWIN*) echo windows ;;
    *) echo other ;;
  esac
}
HOST_OS=$(host_os)
# Keep Git Bash from rewriting POSIX paths in arguments passed to multipass.exe.
if [ "$HOST_OS" = windows ]; then export MSYS_NO_PATHCONV=1; fi

install_hint() {
  case "$HOST_OS" in
    macos) echo "macOS 14 or newer: brew install --cask multipass, or the installer from https://canonical.com/multipass/install" ;;
    linux) echo "Linux: sudo snap install multipass" ;;
    windows) echo "Windows 10/11: the installer from https://canonical.com/multipass/install (or: winget install Canonical.Multipass)" ;;
    wsl) echo "WSL: install Multipass on Windows (https://canonical.com/multipass/install); this script then uses multipass.exe" ;;
    *) echo "see https://canonical.com/multipass/install" ;;
  esac
}

require_multipass() {
  if [ -n "${MULTIPASS_BIN:-}" ]; then
    command -v "$MULTIPASS_BIN" >/dev/null || die "MULTIPASS_BIN=$MULTIPASS_BIN not found"
    MULTIPASS=$MULTIPASS_BIN; return 0
  fi
  # In WSL, target the Windows Multipass instances even if a Linux client is also installed.
  if [ "$HOST_OS" = wsl ] && command -v multipass.exe >/dev/null; then MULTIPASS=multipass.exe; return 0; fi
  if command -v multipass >/dev/null; then MULTIPASS=multipass; return 0; fi
  if command -v multipass.exe >/dev/null; then MULTIPASS=multipass.exe; return 0; fi
  if [ "$DRY_RUN" = 1 ]; then warn "multipass is not installed (dry run continues)"; return 0; fi
  die "multipass not found; install it first. $(install_hint)"
}

mp() { "$MULTIPASS" "$@"; }

check_host() {
  [ -f "$TEMPLATE" ] || die "missing $TEMPLATE"
  [ "$HOST_OS" != other ] || warn "untested host $(uname -s); Multipass supports macOS, Linux and Windows"
  echo "host: $HOST_OS/$(uname -m) (the Ubuntu guest uses the same CPU architecture)"
}

# Where Multipass keeps instance disks on this host (best effort).
storage_path() {
  case "$HOST_OS" in
    linux) if [ -d /var/snap/multipass/common ]; then echo /var/snap/multipass/common; else echo /; fi ;;
    windows) if [ -n "${PROGRAMDATA:-}" ] && command -v cygpath >/dev/null; then cygpath -u "$PROGRAMDATA"; else echo /; fi ;;
    wsl) if [ -d /mnt/c ]; then echo /mnt/c; else echo /; fi ;;
    *) echo / ;;
  esac
}

check_disk() {
  local path avail_kb avail_gb need=$((DISK_GB + 5))
  path=$(storage_path)
  avail_kb=$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {print $4}' || true)
  case "$avail_kb" in
    ''|*[!0-9]*) warn "could not check free space on $path; make sure ${need} GB are free"; return 0 ;;
  esac
  avail_gb=$((avail_kb / 1024 / 1024))
  [ "$avail_gb" -ge "$need" ] || die "only ${avail_gb} GB free on $path; need ${need} GB for a ${DISK_GB} GB disk"
  echo "ok: ${avail_gb} GB free on $path"
}

check_name() {
  [[ "$NAME" =~ ^[A-Za-z]([A-Za-z0-9-]*[A-Za-z0-9])?$ ]] \
    || die "invalid --name '$NAME': letters, digits and hyphens only; must start with a letter and end with a letter or digit"
}

# multipass.exe prints CRLF line endings; strip CR before parsing.
instance_info() { mp info "$NAME" 2>/dev/null | tr -d '\r'; }
instance_exists() { mp info "$NAME" >/dev/null 2>&1; }
instance_state() { instance_info | awk '/^State:/ {print $2; exit}'; }
instance_ip() { instance_info | awk '/^IPv4:/ {print $2; exit}'; }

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
    echo "            $MULTIPASS exec $NAME -- sudo passwd $RDP_USER"
  fi
  cat <<EOF

Connect with any RDP client, for example:
  macOS:   Windows App (free, Mac App Store)
  Windows: Remote Desktop Connection (built in: mstsc)
  Linux:   Remmina with its RDP plugin
Add a connection with the host and user above and accept the certificate
warning (xrdp uses a self-signed certificate). The IP can change after a
restart; re-run: $0 connect-info --name $NAME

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
    if [ "$state" != Running ]; then run "$MULTIPASS" start "$NAME"; fi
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

  # Pass cloud-init on stdin: the Linux snap can't read the host's /tmp, and
  # multipass.exe can't read Git Bash or WSL paths.
  run "$MULTIPASS" launch "$IMAGE" --name "$NAME" --cpus "$CPUS" --memory "${MEMORY_GB}G" \
    --disk "${DISK_GB}G" --cloud-init - --timeout "$LAUNCH_TIMEOUT" < "$CFG" || launch_rc=$?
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
  mp exec "$NAME" -- cloud-init status --wait || provision_rc=$?
  if [ "$provision_rc" -ne 0 ]; then
    warn "cloud-init check failed (exit $provision_rc); inspect: $MULTIPASS exec $NAME -- sudo tail -n 100 /var/log/cloud-init-output.log"
  fi
  connect_info "$password"
  return "$provision_rc"
}

cmd_down() { require_multipass; run "$MULTIPASS" stop "$NAME"; }

cmd_delete() {
  require_multipass
  confirm "Delete and purge VM '$NAME' and its disk?"
  run "$MULTIPASS" delete --purge "$NAME"
}

cmd_status() { require_multipass; mp info "$NAME"; }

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
    if [ "$ENGINE" = podman ]; then
      if [ -z "$IMAGE_SET" ]; then
        IMAGE=$PODMAN_IMAGE
      else
        case "$IMAGE" in
          24.04|noble|22.04|jammy|20.04|focal)
            warn "Ubuntu $IMAGE packages Podman older than 5; scripts/launch.sh --engine podman needs Podman 5+ (use IMAGE=$PODMAN_IMAGE or newer)" ;;
        esac
      fi
    fi
    "cmd_${COMMAND//-/_}"
    ;;
  "") usage ;;
  *) die "unknown command: $COMMAND (see -h)" ;;
esac
