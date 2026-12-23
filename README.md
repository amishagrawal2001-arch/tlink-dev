<p align="center">
  <img src="build/icons/256x256.png" width="128" alt="NexTerm logo">
</p>

<h1 align="center">NexTerm</h1>

<p align="center">
  A terminal for network and DevOps engineers, with an AI assistant that can check, troubleshoot and configure your devices.
</p>

<p align="center">
  <a href="https://github.com/amishagrawal2001-arch/tlink-dev/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/amishagrawal2001-arch/tlink-dev?label=release"></a>
  <a href="https://github.com/amishagrawal2001-arch/tlink-dev/actions/workflows/build.yml"><img alt="Build" src="https://github.com/amishagrawal2001-arch/tlink-dev/actions/workflows/build.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/source-MIT-blue"></a>
</p>

![AI Chat finding a link that is down on lab switches](docs/screenshot-ai-chat-health.png)

## Download

Get the installer for your computer from the [latest release](https://github.com/amishagrawal2001-arch/tlink-dev/releases/latest):

| System | File |
| --- | --- |
| macOS, Apple silicon | `tlink-Nexterm-<version>-macos-arm64.dmg` |
| macOS, Intel | `tlink-Nexterm-<version>-macos-x64.dmg` |
| Windows, 64-bit | `tlink-Nexterm-<version>-setup-x64.exe` |
| Windows on ARM | `tlink-Nexterm-<version>-setup-arm64.exe` |
| Linux, 64-bit | `tlink-Nexterm-<version>-linux-x86_64.AppImage` |
| Linux on ARM | `tlink-Nexterm-<version>-linux-arm64.AppImage` |

Files with `-ollama` in the name also include [Ollama](https://ollama.com), for running AI models on your own computer. They are much larger; you can also install Ollama yourself later.

NexTerm looks for updates by itself and installs them from **Settings → Application**.

**First start on a Mac:** the app isn't signed with an Apple Developer ID, so macOS may refuse to open it. Open **System Settings → Privacy & Security** and choose **Open Anyway**.

The app starts with a 30-day trial. After that it needs a NexTerm license: see *License* in the user guide.

## What it does

**Connect**
- SSH with saved profiles, jump hosts, port forwarding and saved passwords
- SFTP file transfers, where a stopped download picks up where it left off
- Telnet, serial and local shells
- Remote Desktop (RDP) to Windows, or to Linux with xrdp
- Tabs, split panes, session sharing, output highlighting and 190+ color schemes

**AI Chat**
- Ask about what is on the screen, or let the agent run read-only commands and work through a problem
- Health checks across several devices: links, BGP, alarms, route churn, and routes that differ between the routing table, the forwarding table and the PFE
- Topology from LLDP, and an eBGP underlay planned over those links (Junos and Junos OS Evolved)
- Configuration changes on Junos, Arista EOS and Cisco IOS, NX-OS and IOS XR: you see the change and approve it before anything is committed
- Works with OpenAI, Anthropic, Google Gemini, Groq, any OpenAI-compatible server, and models on your own computer or server (Ollama, Self-hosted AI)

**Tools**
- gNMI client, metrics collectors (Telegraf, Prometheus) and live [dashboards](docs/dashboards.md)
- API client for device and service APIs

The Arista and Cisco support has been tested on simulated devices only; Junos and Junos OS Evolved also on real switches.

The full user guide is in the app: the **?** icon in the left dock, or type `/help` and a question in AI Chat.

## Build from source

You need [Node.js](https://nodejs.org) 22.12 or newer, [Yarn](https://classic.yarnpkg.com) 1.x and Git.

```bash
git clone https://github.com/amishagrawal2001-arch/tlink-dev.git
cd tlink-dev
yarn install
yarn run build
yarn start
```

Or let the script do all of it, on macOS, Linux, or Windows with Git Bash or WSL (`--help` lists its options). It also installs Ollama, unless you add `--no-install-ollama`:

```bash
./install_tlink.sh
```

A copy started from source keeps its own settings, apart from an installed NexTerm. [HACKING.md](HACKING.md) has the Linux packages to install first, the project layout, and how to build installers and plugins.

## Contributing

[Report a problem or ask for a feature](https://github.com/amishagrawal2001-arch/tlink-dev/issues), or open a pull request. In the app, **Report a Problem** sends a report to the NexTerm team.

## Credits and license

NexTerm is based on [Tabby](https://github.com/Eugeny/tabby) by Eugene Pankov and its [contributors](https://github.com/Eugeny/tabby/graphs/contributors). Thank you to everyone who built it.

The source code is under the [MIT license](LICENSE).
