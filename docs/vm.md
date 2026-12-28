# Run the GitHub Copilot desktop app in a VM

> **Status: Unverified.** The scripts and cloud-init in [`vm/`](../vm) were checked
> statically only (syntax, YAML parsing, `--help`/`--dry-run` output, and a run against a
> stub `multipass`). Nothing here has been run end to end: no VM image was downloaded and
> no VM was started. See [Status and how to verify](#status-and-how-to-verify) before you
> rely on any path.

## Why a VM

The [GitHub Copilot app](https://docs.github.com/en/copilot/get-started/quickstart-copilot-app)
is a desktop GUI. A container has no desktop to show it on, so it is not a substitute. To try
the app in isolation you need a VM running a desktop OS. You need a GitHub account, a Copilot
plan (or your own model provider) and Git installed in the guest; sign-in happens in a browser.

Releases are at <https://github.com/github/app/releases>. Stable download URLs follow
`https://github.com/github/app/releases/latest/download/<asset>`:

| Guest | Asset |
| --- | --- |
| macOS, Apple Silicon | `GitHub-Copilot-darwin-arm64.dmg` |
| macOS, Intel | `GitHub-Copilot-darwin-x64.dmg` |
| Linux arm64 | `GitHub-Copilot-linux-arm64.deb` / `.rpm` / `.AppImage` |
| Linux x64 | `GitHub-Copilot-linux-x64.deb` / `.rpm` / `.AppImage` |
| Windows | `.exe` / `.msi` |

## Choose by host

Every option gives the app its own desktop. Match the guest's CPU architecture to the host
(arm64 on Apple Silicon or Windows on Arm, x64 on Intel/AMD) to avoid slow emulation.

| Your host | Scripted (recommended) | Manual alternatives |
| --- | --- | --- |
| macOS, Apple Silicon | [Multipass](#path-b-multipass-ubuntu-desktop-over-rdp) (Ubuntu) or [Tart](#path-a-tart-macos-guest) (macOS guest) | [UTM, VirtualBox](#path-c-manual-ubuntu-desktop-guest-any-host), VirtualBuddy |
| macOS, Intel | [Multipass](#path-b-multipass-ubuntu-desktop-over-rdp) | [UTM, VirtualBox](#path-c-manual-ubuntu-desktop-guest-any-host) |
| Windows 10/11 (Home, Pro, Enterprise, Education) | [Multipass](#path-b-multipass-ubuntu-desktop-over-rdp), run from Git Bash or WSL | [Hyper-V, VirtualBox](#path-c-manual-ubuntu-desktop-guest-any-host); [Windows Sandbox](#path-d-windows-guest-windows-hosts) for a disposable Windows guest |
| Linux | [Multipass](#path-b-multipass-ubuntu-desktop-over-rdp) (snap) | [GNOME Boxes, virt-manager, VirtualBox](#path-c-manual-ubuntu-desktop-guest-any-host) |

**Multipass is the most portable:** the same `vm/multipass/up.sh` works on all three hosts.

## Which tool?

| Tool | Hosts | Guest OS | Cost / licence | Ease | How the app gets in |
| --- | --- | --- | --- | --- | --- |
| [Multipass](https://canonical.com/multipass) | macOS 14+ (Apple Silicon or Intel), Windows 10/11, Linux | Ubuntu (no desktop by default) | Free (Canonical) | Scripted: [`vm/multipass/up.sh`](../vm/multipass/up.sh); needs an RDP client | Cloud-init installs XFCE + xrdp and the `.deb` for the guest architecture (`linux-arm64` or `linux-x64`) |
| [Tart](https://github.com/openai/tart) | macOS, Apple Silicon only | macOS (or Linux) | Free for internal use and non-commercial education/research (FSL-1.1-ALv2, not for competing commercial use; converts to Apache-2.0 after two years) | Scripted: [`vm/tart-macos.sh`](../vm/tart-macos.sh); ~25 GB image download | Download the `darwin-arm64` dmg inside the guest |
| [VirtualBox](https://www.virtualbox.org/) (7.1+) | Windows, Linux, macOS (Intel or Apple Silicon) | Linux, Windows | Free (GPLv3 base package) | Manual wizard | Install the Linux `.deb` (or the Windows installer) in the guest |
| [Hyper-V](https://learn.microsoft.com/windows-server/virtualization/hyper-v/overview) | Windows Pro, Enterprise, Education | Linux, Windows | Included with Windows | Manual (Hyper-V Manager) | Same as VirtualBox |
| [GNOME Boxes](https://apps.gnome.org/Boxes/) / [virt-manager](https://virt-manager.org/) | Linux | Linux, Windows | Free, open source | Manual wizard | Same as VirtualBox |
| [UTM](https://mac.getutm.app/) | macOS | Linux (ISO) or macOS (IPSW) | Free from the website; the App Store build is paid and funds the project | Manual wizard | Install the Linux `.deb` in the guest (or the dmg on macOS) |
| [VirtualBuddy](https://github.com/insidegui/VirtualBuddy) | macOS, Apple Silicon | macOS | Free, open source | Manual: IPSW restore | Download the `darwin-arm64` dmg inside the guest |
| [Windows Sandbox](https://learn.microsoft.com/windows/security/application-security/application-isolation/windows-sandbox/) | Windows Pro, Enterprise, Education | Windows (disposable) | Included with Windows | Manual, no install wizard | Run the Windows installer inside the sandbox |
| Lima / Colima | macOS, Linux | Linux, headless | Free, open source | n/a for this | No desktop, so not for the app; good as a container engine only |

Pick **Multipass** for the same scripted Ubuntu desktop on any host, which can also run Docker
or Podman (see [Container engine inside the Linux guest](#container-engine-inside-the-linux-guest)),
**Tart** for the closest match to a Mac install on Apple Silicon, and a **manual** tool if you
prefer a GUI wizard or already use one.

## Rules that apply to every path

- **Keep VM disks on a local, native filesystem** (APFS on macOS, NTFS on Windows, ext4, XFS
  or Btrfs on Linux), not on exFAT or FAT external drives (such as `/Volumes/Samsung_T5`):
  VM disks use clones and sparse files those filesystems do not support. `tart-macos.sh`
  refuses a Tart home on exFAT (`TART_HOME` defaults to `~/.tart`) and checks free space.
  `up.sh` checks free space where Multipass stores instances (the system volume on macOS,
  `/var/snap/multipass/common` on Linux, `%ProgramData%` on Windows).
- **Hardware virtualization must be on** (Intel VT-x or AMD-V in the firmware on PCs; always on
  for Apple Silicon). On Windows, Multipass, Hyper-V, WSL 2 and Docker Desktop share Windows'
  hypervisor; VirtualBox can run alongside them but may be slower.
- **Apple's macOS licence allows 2 macOS VMs per Mac.** This applies to Tart, UTM and
  VirtualBuddy macOS guests together. Linux and Windows guests do not count against it.
- **Check host compatibility for your tool and guest image.** Some newer macOS guest
  versions can run on older hosts. See [VirtualBuddy's installation notes](https://github.com/insidegui/VirtualBuddy#installing-macos-or-linux)
  for supported combinations and any required Apple device support files.
- **Resource suggestions** (not benchmarked; the reference host is an Apple Silicon Mac with
  32 GB RAM and 10 CPUs; leave the host at least 4 GB RAM and 2 CPUs):

  | Path | CPUs | Memory | Disk |
  | --- | --- | --- | --- |
  | Tart macOS | 4 | 8 GB | the image's disk; grow with `--disk <gb>` (Tart can only grow it) |
  | Multipass Ubuntu desktop | 4 | 8 GB | 40 GB (Canonical recommends at least 10 GB and 2 GB RAM for `ubuntu-desktop`) |
  | Manual Ubuntu desktop (UTM, VirtualBox, Hyper-V, Boxes, virt-manager) | 4 | 8 GB | 40-64 GB |
  | Windows Sandbox | uses host defaults | 4 GB minimum, 8 GB recommended | discarded on close |

  The Tart and Multipass scripts read resource values as positive decimal integers, even with leading zeros.

## Path A: Tart (macOS guest)

Needs an Apple Silicon Mac. Tart runs macOS (or Linux) VMs with Apple's Virtualization.framework.

```bash
vm/tart-macos.sh -h                                   # all options
vm/tart-macos.sh install                              # brew install openai/tools/tart (asks first)
vm/tart-macos.sh create --cpus 4 --memory 8 --disk 80 # clones ghcr.io/cirruslabs/macos-tahoe-base:latest (~25 GB)
vm/tart-macos.sh run                                  # opens the VM window
```

Use `--dry-run` with any command to print what it would do without running it, `--yes` to
skip the confirmation prompts, `--name <vm>` for another VM name (default `copilot-vm`) and
`--image <ref>` for another base image. `stop`, `delete` and `status` do what they say.
Quote a VM name that contains spaces, for example `--name 'copilot desktop'`.

Inside the VM window (the Cirrus Labs images log in as `admin` / `admin`):

```bash
curl -fL -o ~/Downloads/GitHub-Copilot-darwin-arm64.dmg \
  https://github.com/github/app/releases/latest/download/GitHub-Copilot-darwin-arm64.dmg
open ~/Downloads/GitHub-Copilot-darwin-arm64.dmg
```

Install the app from the disk image, launch it and sign in with your GitHub account in the
browser. Check `git --version` in the guest; macOS offers to install the Command Line Tools if
Git is missing.

Manual equivalent (from the [Tart quick start](https://tart.run/quick-start/)):
`brew install openai/tools/tart`, `tart clone ghcr.io/cirruslabs/macos-tahoe-base:latest tahoe-base`, `tart run tahoe-base`.

## Path B: Multipass (Ubuntu desktop over RDP)

Works on macOS, Windows and Linux hosts. Multipass images have no desktop. Canonical's
documented route to a GUI is to install a desktop plus `xrdp` and connect with an RDP client.
`up.sh` does that with cloud-init. The guest uses the host's CPU architecture.

1. Install Multipass (not done by the script; may ask for an administrator password):

   | Host | Install | Notes |
   | --- | --- | --- |
   | macOS 14+ (Apple Silicon or Intel) | `brew install --cask multipass` or the [installer](https://canonical.com/multipass/install) | |
   | Windows 10/11 (Home, Pro, Enterprise, Education) | The [installer](https://canonical.com/multipass/install), or `winget install Canonical.Multipass` | Enable hardware virtualization in the firmware. Run `up.sh` from **Git Bash** (or from WSL, where it calls the Windows `multipass.exe` even if a Linux `multipass` is also installed; set `MULTIPASS_BIN=multipass` to use the Linux client instead). |
   | Linux | `sudo snap install multipass` | Needs snapd and KVM (`/dev/kvm`). |

   Check with `multipass version` in the shell you will use.
2. Install an RDP client on the host:

   | Host | RDP client |
   | --- | --- |
   | macOS | Windows App (formerly Microsoft Remote Desktop; free, Mac App Store) |
   | Windows | Remote Desktop Connection (built in; run `mstsc`) or Windows App |
   | Linux | Remmina with its RDP plugin (for example `sudo apt install remmina remmina-plugin-rdp`) |

3. Choose **one** command to create the VM (Ubuntu 24.04, 4 CPUs, 8 GB RAM, 40 GB disk by default;
   `--with-podman` uses Ubuntu 26.04 LTS instead, because 24.04 packages Podman 4.9 and the
   launcher needs Podman 5+):

   ```bash
   vm/multipass/up.sh up                  # without a container engine
   vm/multipass/up.sh up --with-docker    # with Docker
   vm/multipass/up.sh up --with-podman    # with Podman
   ```

   Engine flags only apply on first launch. Running `up` again starts an existing VM if needed;
   it does not install or switch engines. Run `vm/multipass/up.sh -h` for all options.
   Names must contain only letters, digits, and hyphens, start with a letter, and end with a letter or digit.
   `up --dry-run` prints the `multipass launch` command and the rendered
   [`cloud-init.yaml`](../vm/multipass/cloud-init.yaml) without launching anything. The script
   passes cloud-init to Multipass on stdin, so it works with the Linux snap and with
   `multipass.exe` on Windows.

4. First boot installs XFCE, xrdp, `dbus-x11`, Git, curl, the GitHub CLI (`gh`), Firefox (best
   effort; sign-in needs a browser) and the Copilot `.deb` that matches the guest architecture
   (`dpkg --print-architecture`: `arm64` uses `linux-arm64`, `amd64` uses `linux-x64`). `up`
   waits for cloud-init, then prints the RDP details **once**, including a random password
   generated for this run (never hard-coded). The guest's cloud-init data retains the initial
   password in plaintext; change the login password after you log in with `passwd`.
   Lost it? `multipass exec <name> -- sudo passwd ubuntu`.
   If the cloud-init check fails, `up` still prints the connection details but exits nonzero.
5. Connect with the RDP client: host = the IP from `multipass info` (`vm/multipass/up.sh
   connect-info` prints it; it can change after a restart), port `3389`, user `ubuntu`, and
   accept the self-signed certificate warning. The xrdp session starts XFCE (`~/.xsession`
   runs `startxfce4`).
6. In the XFCE session open the Copilot app from the Applications menu and sign in.

Stop with `up.sh down`; remove with `up.sh delete` (`multipass delete --purge`).

## Path C: Manual Ubuntu desktop guest (any host)

Pick the hypervisor for your host, then follow the same guest steps:

| Host | Tool | Create the VM |
| --- | --- | --- |
| macOS | [UTM](https://mac.getutm.app/) (free from the website, or `brew install --cask utm`; the App Store build is paid and funds the project) | **Create a New Virtual Machine -> Virtualize -> Linux**, then select the ISO |
| Windows Pro, Enterprise, Education | Hyper-V (**Turn Windows features on or off -> Hyper-V**) | Hyper-V Manager -> **New -> Virtual Machine**, Generation 2; turn off Secure Boot or set its template to **Microsoft UEFI Certificate Authority** |
| Linux | [GNOME Boxes](https://apps.gnome.org/Boxes/) or [virt-manager](https://virt-manager.org/) | **+ / New VM**, then select the ISO |
| Windows, Linux or macOS | [VirtualBox](https://www.virtualbox.org/wiki/Downloads) 7.1+ | **New**, then select the ISO |

1. Download an [Ubuntu desktop ISO](https://ubuntu.com/download/desktop) for the host's CPU
   architecture: **amd64** on Intel/AMD hosts, **arm64** on Apple Silicon or Windows on Arm.
   A mismatched ISO forces slow emulation or does not boot.
2. Give the VM about 4 CPUs, 8 GB RAM and 40-64 GB disk on a local native filesystem. Install
   Ubuntu, then remove the ISO from the VM's drive.
3. In the guest, install Git, curl and the Copilot package for the guest's architecture:

   ```bash
   sudo apt update && sudo apt install -y git curl
   case "$(dpkg --print-architecture)" in
     arm64) asset=GitHub-Copilot-linux-arm64.deb ;;
     amd64) asset=GitHub-Copilot-linux-x64.deb ;;
     *) echo "no Copilot .deb for $(dpkg --print-architecture)" >&2; asset= ;;
   esac
   [ -n "$asset" ] && curl -fL -O "https://github.com/github/app/releases/latest/download/$asset" \
     && sudo apt install "./$asset"
   ```

4. Launch the app from the menu and sign in via the browser.

UTM can also run a macOS guest from an IPSW; use the `darwin-arm64` dmg as in Path A (the
2-VM limit applies). Hyper-V, VirtualBox, Boxes and virt-manager can also run a Windows guest;
install the app with the Windows installer as in Path D.

## Path D: Windows guest (Windows hosts)

[Windows Sandbox](https://learn.microsoft.com/windows/security/application-security/application-isolation/windows-sandbox/)
is a disposable Windows desktop included with Windows 10/11 Pro, Enterprise and Education
(AMD64, or Arm64 on Windows 11 22H2+). Everything in it is discarded when you close it.

1. [Install Windows Sandbox](https://learn.microsoft.com/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-install)
   (**Turn Windows features on or off -> Windows Sandbox**, then restart), and open it from the
   Start menu.
2. In the sandbox's browser, download and install [Git for Windows](https://git-scm.com/download/win)
   and the Copilot app's Windows installer from <https://github.com/github/app/releases/latest>
   (`-x64` or `-arm64` to match the host).
3. Launch the app and sign in via the browser.

For a Windows guest that persists, create one in Hyper-V or VirtualBox (Path C's table) from a
Windows ISO, then follow steps 2-3 inside it.

## Other tools

- **VirtualBuddy** (`brew install --cask virtualbuddy`, Apple Silicon only): free, open
  source, macOS guests, manual IPSW restore. Same install steps as Path A inside the guest.
- **Lima / Colima** (macOS, Linux): headless Linux VMs, useful as a container engine but with
  no desktop, so they cannot show the app's UI.

## Container engine inside the Linux guest

A Linux guest can run Docker or Podman natively (no nested virtualization), so one Multipass
VM can host both the Copilot app and the local Skills exercises. The two are options, not
requirements, and mutually exclusive in `up.sh`:

| Flag | What `up.sh` installs in the guest | Verify (inside the guest) |
| --- | --- | --- |
| `--with-docker` | Docker Engine from [Docker's official apt repository](https://docs.docker.com/engine/install/ubuntu/) (`docker-ce`, `docker-ce-cli`, `containerd.io`, buildx and compose plugins); adds `ubuntu` to the `docker` group | `docker info` (log in again first so the group applies) |
| `--with-podman` | Podman from Ubuntu's `podman` package on an Ubuntu 26.04 LTS guest (Podman 5.x; the launcher needs Podman 5+). Setting `IMAGE=24.04` or older prints a warning, because those releases package Podman 4.x or older | `podman --version` (5 or newer), then `podman info` |

For installing and configuring a container engine on the host, or in a guest you set up by
hand (for example the [manual path](#path-c-manual-ubuntu-desktop-guest-any-host)), follow the [container engine guide](container-engines.md)
([Docker](container-engines.md#option-a-docker),
[Podman](container-engines.md#option-b-podman-and-podman-desktop)) instead of duplicating it here.

To run a Skills exercise in the guest, clone this repository there and install a current
[Node.js LTS release](https://nodejs.org/en/download) for Linux with npm and `npx`. The launcher
requires Node.js 20 or newer; Ubuntu 24.04's `nodejs` package supplies Node.js 18.
Run `node --version` and `npx --version` in the terminal you'll use for the launcher.
Then use [`scripts/launch.sh`](../scripts/launch.sh) with your learner copy,
`<your-username>/skills-<exercise>`, and the engine you installed:
`scripts/launch.sh <your-username>/skills-<exercise>` with `--with-docker` (Docker is the default), or
`scripts/launch.sh <your-username>/skills-<exercise> --engine podman` with `--with-podman` (check `podman --version`
reports 5 or newer first; in a manual guest, follow the
[Podman Linux guidance](container-engines.md#option-b-podman-and-podman-desktop) if your
distribution packages an older version). The launcher applies its
engine-specific adapters, port mappings and cleanup either way; see
[Run an exercise with either engine](container-engines.md#run-an-exercise-with-either-engine).
Podman is supported by the launcher, but its exercise compatibility is not yet verified (see
the [README pilot results](../README.md#compatibility-evidence)).

Podman Desktop and `podman machine` also use a small headless Linux VM, but that VM is only
the container engine. It is not a guest desktop and cannot show the Copilot app's UI; use one
of the paths above for the app.

## Troubleshooting first launch (unverified)

These are starting points, not tested fixes. No app flags are documented here because none
have been verified.

- **cloud-init did not finish or reported an error** (Multipass): `multipass exec <name> -- cloud-init status --long`
  and `multipass exec <name> -- sudo tail -n 100 /var/log/cloud-init-output.log`. After fixing
  the cause, `sudo /usr/local/sbin/provision-copilot-vm.sh` in the guest repeats the
  provisioning.
- **Black screen or immediate return to the xrdp login:** check that `~/.xsession` exists and
  contains `exec startxfce4`, then look at `sudo tail /var/log/xrdp-sesman.log` and
  `~/.xsession-errors`.
- **The app is not in the menu:** `dpkg -l | grep -i copilot`. To install it by hand, use the
  [Path C guest commands](#path-c-manual-ubuntu-desktop-guest-any-host).
- **The app does not open a window or exits at once:** run it from a terminal inside the RDP
  session (find its executable with `dpkg -L <package-name>`), keep the output, and share it
  when asking for help in <https://github.com/github/app>.
- **Sign-in does not open a browser:** install one in the guest (for example
  `sudo apt install firefox`), then retry.
- **Docker or Podman problems:** see [container-engines.md](container-engines.md).
- **Windows host, Git Bash:** Git Bash rewrites Linux paths such as `/var/log/...` in arguments
  to Windows programs. `up.sh` disables this for its own calls; when you type `multipass exec`
  commands yourself, prefix them with `MSYS_NO_PATHCONV=1` or run them in PowerShell.
- **Windows host, `multipass launch` fails:** check that hardware virtualization is enabled in
  the firmware and see Canonical's [Windows driver notes](https://canonical.com/multipass/docs/stable/how-to-guides/install-multipass/).
- **Linux host, snap Multipass:** check `snap services multipass` and that `/dev/kvm` exists
  (`sudo apt install cpu-checker && kvm-ok`).
- **RDP cannot reach the guest:** use the current IP from `up.sh connect-info`; VPN or firewall
  software on the host can block the Multipass network.

## Status and how to verify

| Path | Files | Static checks done | Status |
| --- | --- | --- | --- |
| Tart (macOS guest) | `vm/tart-macos.sh` | `bash -n` (including macOS `/bin/bash` 3.2), `-h`, `--dry-run`, exFAT and free-space refusals | **Unverified: not yet run end to end** |
| Multipass (Ubuntu + RDP) | `vm/multipass/up.sh`, `vm/multipass/cloud-init.yaml` | `bash -n`, YAML parse of the template and rendered output, `bash -n` of the script embedded in cloud-init, `--dry-run`, runs against a stub `multipass` simulating macOS, Linux, Windows Git Bash (CRLF output) and WSL (`multipass.exe`) hosts | **Unverified: not yet run end to end on any host** |
| Manual Ubuntu (UTM, VirtualBox, Hyper-V, Boxes, virt-manager) | this document | none (manual steps) | **Unverified: not yet run end to end** |
| Windows Sandbox | this document | none (manual steps) | **Unverified: not yet run end to end** |
| VirtualBuddy, Lima/Colima | this document | none | Not covered by scripts |

To verify a path, install the tool (this may prompt for your admin password), download the
image (Tart is about 25 GB), and check each box:

**Tart**

- [ ] `vm/tart-macos.sh install`, then `tart --version` works
- [ ] `vm/tart-macos.sh create --cpus 4 --memory 8` finishes and `tart list` shows `copilot-vm`
- [ ] `vm/tart-macos.sh run` shows a macOS desktop
- [ ] The dmg installs and the app launches
- [ ] Sign-in completes in the browser
- [ ] A session starts

**Multipass** (repeat on each host you need: macOS, Windows, Linux)

- [ ] Multipass installed for the host (see Path B), then `multipass version` works
- [ ] `vm/multipass/up.sh up` (add `--with-docker` or `--with-podman`) finishes and prints host, user and password
- [ ] The host's RDP client reaches an XFCE desktop (not a black screen)
- [ ] `dpkg -l | grep -i copilot` shows the app and it launches
- [ ] Sign-in completes in the browser
- [ ] A session starts
- [ ] With an engine flag: `docker info` or `podman info` works

**Manual Ubuntu** (record the host and tool)

- [ ] Ubuntu installs from the ISO matching the host architecture and boots to a desktop
- [ ] The Path C commands install the app and it launches
- [ ] Sign-in completes in the browser
- [ ] A session starts

**Windows Sandbox**

- [ ] Git for Windows and the app install, and the app launches
- [ ] Sign-in completes in the browser
- [ ] A session starts

When a path passes, change its status above to **Verified**, with the date, the host (OS and
CPU) and the app version you tried.
