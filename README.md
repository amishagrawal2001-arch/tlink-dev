<p align="center">
  <img src="build/icons/256x256.png" width="128" alt="NexTerm logo">
</p>

<h1 align="center">NexTerm</h1>

<p align="center">
  A terminal for network and DevOps engineers, with an AI assistant that can check, troubleshoot and configure your devices.
</p>

<p align="center">
  <a href="https://github.com/amishagrawal2001-arch/tlink-dev/actions/workflows/build.yml"><img alt="Build" src="https://github.com/amishagrawal2001-arch/tlink-dev/actions/workflows/build.yml/badge.svg?branch=main"></a>
</p>

NexTerm is a commercial product from [Tyllink](https://www.tyllink.net/products/tyllink-nexterm). It runs on macOS, Windows and Linux and comes with a 30-day free trial.

- **Try or buy it:** [NexTerm on tyllink.net](https://www.tyllink.net/products/tyllink-nexterm)
- **Questions and support:** [contact Tyllink](https://www.tyllink.net/contact)

> The code can be seen here, but NexTerm's own code isn't open source. It may not be copied, reverse engineered, or given to AI tools to copy or rebuild it: see [LICENSE](LICENSE).

![AI Chat finding a link that is down on lab switches](docs/screenshot-ai-chat-health.png)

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

## Development

[HACKING.md](HACKING.md) has the project layout and how to build and start the app.

## License

Copyright (c) 2026 NexTerm Developers. All rights reserved.

NexTerm also contains code from other projects, which stays under its own license. [LICENSE](LICENSE) has the details.
