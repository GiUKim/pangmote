<h1 align="center">
  <img src="docs/img/banner-en.svg" alt="Pangmote" width="880">
</h1>

<p align="center">
  <b>Use your own PC somewhere else as if you sat at it</b><br>
  <sub>Direct P2P connection &nbsp;·&nbsp; End-to-end encrypted &nbsp;·&nbsp; Every monitor in a window of its own &nbsp;·&nbsp; No account &nbsp;·&nbsp; No port to open &nbsp;·&nbsp; Free, MIT</sub>
</p>

<p align="center">
  <a href="https://github.com/GiUKim/pangmote/releases/latest/download/Pangmote-Windows-x64.zip"><img src="docs/img/download-windows-en.svg" alt="Download for Windows" width="280"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/GiUKim/pangmote/releases/latest/download/Pangmote-Linux-x64.tar.gz"><img src="docs/img/download-linux-en.svg" alt="Download for Linux" width="280"></a>
</p>

<p align="center">
  <sub><a href="https://play.google.com/store/apps/details?id=kr.pangmote.app">Android app (Google Play)</a> &nbsp;·&nbsp; <a href="https://github.com/GiUKim/pangmote/releases">All versions</a> &nbsp;·&nbsp; <a href="https://pangmote.com/?lang=en">pangmote.com</a> &nbsp;·&nbsp; <a href="README.md">한국어</a></sub>
</p>

Pangmote is a remote desktop for your own PCs. It is made for people who work on a PC with several monitors and want
all of them on the PC in front of them. The picture, the sound and your input go straight from one PC to the other over
WebRTC. A small relay only introduces the two PCs to each other, and it cannot read what they say.

<p align="center">
  <img src="docs/img/demo/highlights-en.gif" alt="Working in Blender on a remote Ubuntu PC from Windows, dragging the rendered file into a Windows folder, controlling the same PC from a phone, and working while the office monitor is black" width="800"><br>
  <sub>Recorded from real sessions. The phone and monitor frames, the finger marks and the captions are drawn in, and waiting times are shortened.</sub>
</p>

<p align="center">
  <img src="docs/img/site/app-list-en.png" alt="The list of PCs: five PCs with their system, computer name and last connection, two of them connected" width="760">
</p>

| | Host (the PC you control) | Client (what you control it from) |
|---|---|---|
| **Windows 10 / 11**, 64-bit | Yes | Yes |
| **Linux**, X11 session | Yes | Yes |
| **Linux**, GNOME on Wayland | Yes, without sound so far | Not tested separately |
| **Android** | No | [App](https://play.google.com/store/apps/details?id=kr.pangmote.app) |
| **Any PC with Chrome or Edge** | No | One HTML file, nothing to install |
| **macOS** | No | Browser only, not tested |

Linux is tested on Ubuntu 22.04, 24.04 and 26.04. Under GNOME on Wayland (the only session of Ubuntu 26.04) sound does not
work yet, and files dropped onto the remote screen go onto its clipboard, so paste them with Ctrl+V. When that screen
is locked, Pangmote asks you for that PC's password and unlocks it.

## Getting started

1. **Install it on both PCs.** Download, **extract everything**, and run `Pangmote.exe` on Windows or `Start-Pangmote` on Linux. It is the
   same app on both.
2. **On the PC you want to control,** choose **Share this PC**, press **Copy key**, and keep the key in a password manager.
3. **On the PC in front of you,** choose **Connect to another PC**, press **Add PC**, paste the key, and press
   **Add and connect**.

You need the key once. After the first connection the host knows this PC as a registered device, and you just press
**Connect**. If you lose that PC, block it on the host; the others keep working.

**On a phone:** press **Add a phone** in the host window and scan the QR code with the Android app.

On Windows the first start shows "Windows protected your PC", because the program is not code-signed yet
(see [Code signing](#code-signing-policy)). Press **More info**, then **Run anyway**.
The first window can take about 20 seconds while Windows scans the program. Started from inside the zip, nothing appears:
extract it first. On a Windows 11 PC with Smart App Control turned on, unsigned programs like this one are blocked.

### Ubuntu, from a terminal

```bash
cd ~ && wget -qO- https://github.com/GiUKim/pangmote/releases/latest/download/Pangmote-Linux-x64.tar.gz | tar -xz

# Ubuntu 23.10 and later, once: Chromium's sandbox needs its helper
sudo chown root:root ~/Pangmote/chrome-sandbox && sudo chmod 4755 ~/Pangmote/chrome-sandbox

~/Pangmote/pangmote.sh --shortcuts   # an entry in the app menu
~/Pangmote/pangmote.sh               # start (--host or --client goes straight there)
```

Run over SSH, it opens on the desktop you are signed in to on that PC, and `~/Pangmote/pangmote.sh --show-key` prints the
access key in your terminal. The PC needs a signed-in desktop session.

## See it in use

<table>
  <tr>
    <td align="center" valign="top" width="50%">
      <img src="docs/img/demo/drag-out-en.gif" alt="A file dragged off the remote Ubuntu screen into a Windows folder" width="370"><br>
      <b>Remote Ubuntu to your Windows PC</b><br>
      <sub>Drag a file off the remote screen and out of the window.</sub>
    </td>
    <td align="center" valign="top" width="50%">
      <img src="docs/img/demo/drag-in-en.gif" alt="A 3D model file from Windows dropped into Blender on the remote Ubuntu PC" width="370"><br>
      <b>Your Windows PC to remote Ubuntu</b><br>
      <sub>Drop a 3D model straight into Blender.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="docs/img/demo/phone-3d-en.gif" alt="A 3D model on the remote PC turned with a finger on a phone, then rendered" width="370"><br>
      <b>3D work from a phone</b><br>
      <sub>Turn the model with your finger and render it.</sub>
    </td>
    <td align="center" valign="top">
      <img src="docs/img/demo/privacy-en.gif" alt="The office monitor is black while its PC is used from home to write code" width="370"><br>
      <b>Privacy mode</b><br>
      <sub>The office monitors stay black while you work.<br>Windows 10 (2004) and later, once allowed at that PC.</sub>
    </td>
  </tr>
</table>

## What it does

- **Monitors.** Spread the host's monitors over yours, one full screen each, and drag them around in **Settings ▾ > Monitor layout**
  to change which goes where. Or see all of them in one window, or one at its actual size.
- **Several PCs at once.** Each PC opens in a window of its own, Windows and Linux side by side.
- **Files.** Drag files and folders from the remote screen to your PC and the other way round, or copy and paste them.
- **One clipboard.** Copy on one PC, paste on the other. What a password manager marks as private stays where it is.
- **Keys go where you expect.** In fullscreen <kbd>Alt</kbd>+<kbd>Tab</kbd> and the <kbd>Win</kbd> key go to the host. In a
  window they stay on your PC, and the **Actions** menu sends them when you need them.
- **The lock screen (Windows hosts).** Turn on **Remote control on the lock screen** once, with administrator approval at
  that PC, and you can type the password from afar. The PC can also be restarted from the client.
- **Administrator windows (Windows hosts, from 0.23.0).** Installers, Task Manager and permission prompts (UAC) work from your
  registered devices, once you have allowed them at that PC. Read [what that means](#administrator-windows-and-uac) first.
- **Privacy mode (Windows 10 2004 and later).** Turns the host's monitors black while you work on it, once you have allowed
  it at that PC. Any mouse movement or key press there brings the picture back.
- **One-time codes.** Let somebody help you without giving them the key: a code works once, for ten minutes, and you
  confirm the request on your screen.
- **Networks without the internet.** Turn on **Connect on the same network** under **Advanced settings** in the host
  window and the host does the relay's job itself. With internet you never need it: two PCs on one network connect
  directly on their own.
- **Updates.** The app tells you about a new version and installs it when you say so. If the new one does not start, it goes
  back to the old one.
- **12 languages,** switched in the app at any time.

### Keyboard shortcuts

| Keys | |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> / <kbd>→</kbd> | Previous / next monitor |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd>…<kbd>9</kbd> | That monitor |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd> | All monitors in one window |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↓</kbd> | Fit to window / actual size |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd> | Fullscreen on / off |

These are not sent to the host. Turn them off under **Settings ▾ > Shortcuts** if a program there needs them.

### On a phone

<img src="docs/img/site/phone-list-en.png" alt="The Android app's list of PCs" width="200" align="right">

The whole screen is a touchpad: the pointer moves as far as your finger, so small buttons are easy to hit. You can switch
to direct touch instead.

| Fingers | |
|---|---|
| Drag one | Move the pointer |
| Drag one to the edge of the phone's screen and stay | The pointer keeps going that way |
| Tap | Click |
| Hold, then let go | Right-click |
| Hold, then move | Drag |
| Drag two up or down | Scroll |
| Swipe two sideways | Next monitor |
| Pinch | Zoom |

Tap a text field on the PC and the phone's keyboard comes up by itself, in most programs.

While the pointer moves slowly or stands still, the part around it is shown larger in the black margin beside or above the
PC's picture. Held upright this uses more data while the PC's screen scrolls; turn it off under **Settings ▾ > Magnifier in the empty space**.
(Both from 0.24.0 on the PC.)

The Android app shows one ad banner under its list of PCs, never while a PC is open. The PC program has no ads.

<br clear="right">

## Before you rely on it

- **It hands over the whole PC.** Whoever has the access key can try to connect. New devices have to be approved on the host
  (on by default in a new install). If a key may have leaked, press **Generate new key** and delete the registered devices.
- **No independent security audit.** One person makes this. The code is here for you to read, and
  [SECURITY.md](SECURITY.md) says how to report a problem.
- **Some networks do not allow a direct connection.** The two PCs then meet at the project's own TURN server in Singapore,
  which passes on what they encrypted for each other. That is slower and less sharp (6 Mbps at most), and the server is a
  small shared one with a daily and a monthly limit. A network that blocks the way to that server as well does not connect.
  You can add a TURN server of your own (see [Settings](#settings)). Mobile networks have not been tested widely.
- **One client at a time** per host.
- **After a reboot** a Windows host is back once somebody signs in. A restart from Pangmote or by Windows Update usually signs
  you in again by itself. After a power cut the PC waits at the sign-in screen, where Pangmote does not run.
- **Windows' permission prompts (UAC) and programs running as administrator** can be used only from registered devices you
  allowed at that PC (see below). From anywhere else, such as a browser or a one-time code, they can be seen but not controlled,
  except Task Manager, which Pangmote opens so that you can use it.
- **Tested mostly on 1080p monitors.** 4K, ultrawide, portrait and mixed scaling should work, but have not been verified.
- **On a work PC,** check that your company allows remote access tools.
- **Never give your key or a one-time code to somebody who calls you.** No bank, authority or company asks for it.

### Administrator windows and UAC

Read this before you turn on **Remote control of administrator windows too** in the host window's **Remote control on the lock
screen** card.

- **It is allowed at the PC only,** with Windows' own prompt, and only for apps registered with that PC (the PC app from
  0.23.0, the Android app from 0.4.0). A device you register later has to be allowed there again.
- **An allowed device is the same as an administrator of that PC.** Pangmote's own administrator windows take no remote input,
  but an administrator command window can change anything, Pangmote's settings included. Allow only devices you use
  yourself, and block a lost one in the host window at once.
- **If malware already runs on the host PC, the picture cannot be trusted.** It could show you a false one to make you press
  "Yes". Answer "No" to a prompt you did not cause.
- The input is encrypted by the allowed device, and the system service checks for itself that it came from there. The host
  program only passes it on and can neither read nor make it, so another program cannot gain administrator rights by
  posing as the host.

## How it works

```
Host PC ──(encrypted handshake)──▶ relay.pangmote.com ◀──(encrypted handshake)── Client
   └───────────── screen, sound, input, files: directly, WebRTC (DTLS/SRTP) ─────────────┘
```

Only when a network blocks the direct way does the second line run through a TURN server on the relay's machine, still
encrypted between the two PCs.

- Both sides only make outgoing connections, so there is no port to open on your router.
- The handshake is sealed with AES-256-GCM, with keys derived from the 256-bit access key or from a device's own token.
  The relay passes on what it cannot read. It is an [ntfy](https://ntfy.sh) server, and its whole setup is in
  [relay/](relay/). You can run your own.
- The certificates that protect the direct connection are part of that sealed handshake, so the relay cannot put itself in
  the middle.
- On Windows the screen is captured with DXGI Desktop Duplication and sent as AV1 or H.264. On Linux it comes from XDamage
  and shared memory, or from PipeWire on GNOME.
- Installed updates and the page a host sends to the client app are signed with Ed25519, and the app checks them.

What Pangmote sends, and to whom, is in [PRIVACY.md](PRIVACY.md). It collects no usage data.

## Settings

The host reads `%APPDATA%\my-remote-host\config.json` (Linux: `~/.config/my-remote-host/config.json`) when it starts. Quit
the host from its tray icon before you edit the file. The `keyEnc` entry is your encrypted access key: leave it alone, and do not
show the file to anyone.

| Entry | Default | |
|---|---|---|
| `server` | `https://relay.pangmote.com` | The relay. Any ntfy-compatible server that accepts messages from web pages; export the client file again after changing it |
| `iceServers` | two public STUN servers | Where a TURN server goes: `[{ "urls": "turn:turn.example.com:3478", "username": "…", "credential": "…" }]`. It is then used instead of the project's |
| `turn` | `auto` | `off`: never go through the project's TURN server; where no direct connection is possible, connecting fails |
| `codec` | `auto` | `AV1`, `H264`, `H264HQ`, `VP9`, `VP8` |
| `maxFps` | `60` | |
| `maxTotalMbps` | `60` | For all monitors you are looking at, together |
| `audio`, `clipboard` | `true` | |

The [Korean README](README.md#설정) lists all of them. The folders keep the program's old name, My Remote, so that updates do
not lose your key.

## Building and testing

Windows needs nothing installed first: `setup.ps1` fetches a portable Node.js when there is none and runs `npm install`.

```powershell
git clone https://github.com/GiUKim/pangmote.git
cd pangmote
powershell -ExecutionPolicy Bypass -File setup.ps1    # ends with the self-test
.\start-host.bat                                      # the host
.\start-client.bat                                    # the client app
```

On Linux: `./setup.sh`, `./start-host.sh`, `./start-client.sh`. `local-test.bat` or `./local-test.sh` tries it on one PC
with a view-only client.

- `npm run selftest` in `host/` runs the host and a client against each other on this PC and sends nothing to the internet.
- `npm run bench` measures delay, smoothness and picture quality.
- [CI](.github/workflows/ci.yml) runs the self-test on Windows and Linux for every change, and rebuilds the committed native
  binaries from their source to compare them byte for byte.
- [CLAUDE.md](CLAUDE.md) holds the design notes: how each part works, what went wrong before, and what has and has not been
  tested.

Problems and ideas go to [Issues](https://github.com/GiUKim/pangmote/issues). When a connection fails, **Settings ▾ >
Diagnostics** in the client makes a report without keys, names or full addresses; read it through, then attach it.

## Support

Something does not work? Open the problem report (host window, under the log) or `Settings ▾` → `Diagnostics` (client), read it, and
press `Send to the developer`. Nothing is sent before that, and keys and names are left out ([what goes where](PRIVACY.md)).

Pangmote is free. If it is useful to you, you can support it through [GitHub Sponsors](https://github.com/sponsors/GiUKim) or
[Buy Me a Coffee](https://buymeacoffee.com/pangmote). Using it at work? [Tell us what you need](https://github.com/GiUKim/pangmote/issues/new?template=business.yml).

## License, privacy, code signing

[MIT](LICENSE) · [Privacy policy](PRIVACY.md)

### Code signing policy

**`Pangmote.exe` is not code-signed yet**, so Windows warns at its first start. The project means to use a free certificate
for open-source programs from the [SignPath Foundation](https://signpath.org). Who will build, review and approve a signed
program is in the [policy in the main README](README.md#code-signing-policy).
