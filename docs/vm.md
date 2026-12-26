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

## Which tool?

| Tool | Guest OS | Cost / licence | Ease | How the app gets in |
| --- | --- | --- | --- | --- |
| [Tart](https://github.com/openai/tart) | macOS (or Linux) on Apple Silicon | Free for internal use and non-commercial education/research (FSL-1.1-ALv2, not for competing commercial use; converts to Apache-2.0 after two years) | Scripted: [`vm/tart-macos.sh`](../vm/tart-macos.sh); ~25 GB image download | Download the `darwin-arm64` dmg inside the guest |
| [Multipass](https://multipass.run) | Ubuntu (no desktop by default) | Free (Canonical) | Scripted: [`vm/multipass/up.sh`](../vm/multipass/up.sh); needs an RDP client | Cloud-init installs XFCE + xrdp and the `linux-arm64` `.deb` |
| [UTM](https://mac.getutm.app/) | Linux (arm64 ISO) or macOS (IPSW) | Free from the website; the App Store build is paid and funds the project | Manual wizard | `sudo apt install ./GitHub-Copilot-linux-arm64.deb` in the guest (or the dmg on macOS) |
| [VirtualBuddy](https://github.com/insidegui/VirtualBuddy) | macOS | Free, open source | Manual: IPSW restore | Download the `darwin-arm64` dmg inside the guest |
| Lima / Colima | Linux, headless | Free, open source | n/a for this | No desktop, so not for the app; good as a container engine only |

Pick **Tart** for the closest match to a Mac install and the most scripting, **Multipass**
for a lightweight Linux guest that can also run Docker or Podman (see
[Container engine inside the Linux guest](#container-engine-inside-the-linux-guest)), and
**UTM** if you prefer a GUI wizard.

## Rules that apply to every path

- **Disks on the internal APFS volume, not exFAT.** VM disks use clones and sparse files,
  which exFAT drives (such as `/Volumes/Samsung_T5`) do not support. `tart-macos.sh` refuses a
  Tart home on exFAT (`TART_HOME` defaults to `~/.tart`) and checks free space. Multipass
  keeps instance disks on the system volume by default; do not relocate them to an exFAT drive.
  In UTM, create VMs on the internal volume.
- **Apple's macOS licence allows 2 macOS VMs per Mac.** This applies to Tart, UTM and
  VirtualBuddy macOS guests together. Linux guests do not count against it.
- **Check host compatibility for your tool and guest image.** Some newer macOS guest
  versions can run on older hosts. See [VirtualBuddy's installation notes](https://github.com/insidegui/VirtualBuddy#installing-macos-or-linux)
  for supported combinations and any required Apple device support files.
- **Resource suggestions** (not benchmarked; the reference host is an Apple Silicon Mac with
  32 GB RAM and 10 CPUs):

  | Path | CPUs | Memory | Disk |
  | --- | --- | --- | --- |
  | Tart macOS | 4 | 8 GB | the image's disk; grow with `--disk <gb>` (Tart can only grow it) |
  | Multipass Ubuntu desktop | 4 | 8 GB | 40 GB (Canonical recommends at least 10 GB and 2 GB RAM for `ubuntu-desktop`) |
  | UTM Ubuntu | 4 | 8 GB | 40-64 GB |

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

Multipass images have no desktop. Canonical's documented route to a GUI is to install a
desktop plus `xrdp` and connect with an RDP client. `up.sh` does that with cloud-init.

1. Install Multipass (not done by the script; macOS 14 or newer, may ask for your admin password):
   `brew install --cask multipass`.
2. Install an RDP client: Microsoft Remote Desktop / Windows App from the Mac App Store (free).
3. Choose **one** command to create the VM (Ubuntu 24.04, 4 CPUs, 8 GB RAM, 40 GB disk by default):

   ```bash
   vm/multipass/up.sh up                  # without a container engine
   vm/multipass/up.sh up --with-docker    # with Docker
   vm/multipass/up.sh up --with-podman    # with Podman
   ```

   Engine flags only apply on first launch. Running `up` again starts an existing VM if needed;
   it does not install or switch engines. Run `vm/multipass/up.sh -h` for all options.
   Names must contain only letters, digits, and hyphens, start with a letter, and end with a letter or digit.
   `up --dry-run` prints the `multipass launch` command and the rendered
   [`cloud-init.yaml`](../vm/multipass/cloud-init.yaml) without launching anything.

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

## Path C: UTM (manual Ubuntu arm64 guest)

1. Get UTM free from <https://mac.getutm.app/> (or `brew install --cask utm`). The App Store
   build costs money and funds the project.
2. Download an Ubuntu **arm64** desktop ISO. Do not use amd64: on Apple Silicon it would
   force slow emulation.
3. In UTM choose **Create a New Virtual Machine -> Virtualize -> Linux**, select the ISO, and
   give it about 4 CPUs, 8 GB RAM and 40-64 GB disk. Install Ubuntu, then remove the ISO from
   the VM's drive.
4. In the guest:

   ```bash
   sudo apt update && sudo apt install -y git curl
   curl -fL -O https://github.com/github/app/releases/latest/download/GitHub-Copilot-linux-arm64.deb
   sudo apt install ./GitHub-Copilot-linux-arm64.deb
   ```

5. Launch the app from the menu and sign in via the browser.

UTM can also run a macOS guest from an IPSW; use the `darwin-arm64` dmg as in Path A (the
2-VM limit applies).

## Other tools

- **VirtualBuddy** (`brew install --cask virtualbuddy`): free, open source, macOS guests,
  manual IPSW restore. Same install steps as Path A inside the guest.
- **Lima / Colima**: headless Linux VMs, useful as a container engine but with no desktop, so
  they cannot show the app's UI.

## Container engine inside the Linux guest

A Linux guest can run Docker or Podman natively (no nested virtualization), so one Multipass
VM can host both the Copilot app and the local Skills exercises. The two are options, not
requirements, and mutually exclusive in `up.sh`:

| Flag | What `up.sh` installs in the guest | Verify (inside the guest) |
| --- | --- | --- |
| `--with-docker` | Docker Engine from [Docker's official apt repository](https://docs.docker.com/engine/install/ubuntu/) (`docker-ce`, `docker-ce-cli`, `containerd.io`, buildx and compose plugins); adds `ubuntu` to the `docker` group | `docker info` (log in again first so the group applies) |
| `--with-podman` | Podman from Ubuntu's `podman` package | `podman info` |

For installing and configuring a container engine on the host, or in a guest you set up by
hand (for example the UTM path), follow the [container engine guide](container-engines.md)
([Docker](container-engines.md#option-a-docker),
[Podman](container-engines.md#option-b-podman-and-podman-desktop)) instead of duplicating it here.

To run a Skills exercise in the guest, clone this repository there and install a current
[Node.js LTS release](https://nodejs.org/en/download) for Linux with npm and `npx`. The launcher
requires Node.js 20 or newer; the default Ubuntu 24.04 `nodejs` package supplies Node.js 18.
Run `node --version` and `npx --version` in the terminal you'll use for the launcher.
With `--with-docker`, use
[`scripts/launch.sh`](../scripts/launch.sh), which uses Docker. With `--with-podman`, use the
[explicit Dev Containers CLI commands](container-engines.md#run-an-exercise-with-either-engine)
from the engine guide; Podman setup there has not yet been validated against the pilot exercises.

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
  UTM commands above.
- **The app does not open a window or exits at once:** run it from a terminal inside the RDP
  session (find its executable with `dpkg -L <package-name>`), keep the output, and share it
  when asking for help in <https://github.com/github/app>.
- **Sign-in does not open a browser:** install one in the guest (for example
  `sudo apt install firefox`), then retry.
- **Docker or Podman problems:** see [container-engines.md](container-engines.md).

## Status and how to verify

| Path | Files | Static checks done | Status |
| --- | --- | --- | --- |
| Tart (macOS guest) | `vm/tart-macos.sh` | `bash -n` (including macOS `/bin/bash` 3.2), `-h`, `--dry-run`, exFAT and free-space refusals | **Unverified: not yet run end to end** |
| Multipass (Ubuntu + RDP) | `vm/multipass/up.sh`, `vm/multipass/cloud-init.yaml` | `bash -n`, YAML parse of the template and rendered output, `bash -n` of the script embedded in cloud-init, `--dry-run`, a run against a stub `multipass` | **Unverified: not yet run end to end** |
| UTM manual (Ubuntu arm64) | this document | none (manual steps) | **Unverified: not yet run end to end** |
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

**Multipass**

- [ ] `brew install --cask multipass`, then `multipass version` works
- [ ] `vm/multipass/up.sh up` (add `--with-docker` or `--with-podman`) finishes and prints host, user and password
- [ ] The RDP client reaches an XFCE desktop (not a black screen)
- [ ] `dpkg -l | grep -i copilot` shows the app and it launches
- [ ] Sign-in completes in the browser
- [ ] A session starts
- [ ] With an engine flag: `docker info` or `podman info` works

**UTM**

- [ ] Ubuntu arm64 installs and boots to a desktop
- [ ] `sudo apt install ./GitHub-Copilot-linux-arm64.deb` succeeds and the app launches
- [ ] Sign-in completes in the browser
- [ ] A session starts

When a path passes, change its status above to **Verified**, with the date and the app
version you tried.
