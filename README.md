# Discord Drover (Proxy Settings for Discord)

Discord Drover is a program that forces the Discord application for Windows to use a specified proxy server (HTTP or SOCKS5) for TCP connections (chat, updates). This may be necessary because the original Discord application lacks proxy settings, and the global system proxy is also not used.

Additionally, the program slightly modifies Discord's outgoing UDP traffic, which helps bypass some local restrictions on voice chats.

The program works locally at the specific process level (without drivers) and does not affect the operating system globally. This approach serves as an alternative to using a global VPN (such as TUN interfaces and others).

## Installation

Download the base Windows installer from the [upstream releases](https://github.com/hdrover/discord-drover/releases/latest). For voice UDP forwarding, also download or clone this fork and follow the [voice UDP setup](#optional-voice-udp-proxy-on-windows).

### Automatic Installation

For an easier setup, use the included installer `drover.exe`. Run the program and fill in the proxy settings, then click **Install** to automatically place the necessary files in the correct folder.

In regions like the UAE, where Discord works but voice chat is blocked, you can use **Direct mode** to bypass voice chat restrictions without a proxy.

To uninstall the program and remove all associated files, run `drover.exe` again and click **Uninstall**.

### Manual Installation

If you prefer manual installation, copy the `version.dll` and `drover.ini` files into the folder containing the `Discord.exe` file (not `Update.exe`). The proxy is specified in the `drover.ini` file under the `proxy` parameter.

### Example `drover.ini` Configuration:

```ini
[drover]
; Proxy can use http or socks5 protocols
proxy = http://127.0.0.1:1080
```

- **proxy**: Defines the main proxy server to use for Discord (HTTP or SOCKS5). If left empty, no proxy will be used, but UDP manipulation will still occur to bypass voice chat restrictions (same as Direct mode in the installer).

## Features

### Optional voice UDP proxy on Windows

The `voice-udp` extension forwards Discord voice and outgoing stream media through an unauthenticated local IPv4 SOCKS5 relay. It reads `udp_proxy` from the active app's `drover.ini`. The existing `proxy` setting controls TCP. Discord handles media encryption and IP discovery as usual. During a reconnect, each native UDP port has its own SOCKS5 association so replies reach the socket that sent the packet.

Use Node.js to install the extension into a versioned Discord directory that already contains Drover. The final argument is the local SOCKS5 port and defaults to 7890.

```powershell
node voice-udp/setup.cjs install "$env:LOCALAPPDATA/Discord/app-1.0.9271" 7890
```

The installer adds `udp_proxy = socks5://127.0.0.1:7890`, places the relay next to the voice module, and appends its entry point. Discord loads it on its next full launch. With Node.js installed, double-click [启动 Discord.cmd](./启动%20Discord.cmd) to check the selected Discord Stable version, restore the relay if a module update replaced it, and open Discord. Use [仅检查并修复.cmd](./仅检查并修复.cmd) to check and repair the extension without launching Discord. If Discord is already running, fully quit and reopen it to load the extension. Both commands expect the base Drover DLL and the official Discord voice module to be installed. They keep an existing `drover.ini` and use `voice-udp/drover.example.ini` as a fallback if that file is missing.

For a Mihomo profile whose catch-all group selects DIRECT, place `AND,((NETWORK,udp),(PROCESS-NAME,Discord.exe)),社交社区` before broader matching rules and select a UDP-capable node in that group. This example uses the standard Windows Discord executable and a group named 社交社区.

To remove the extension, run the following command and relaunch Discord when convenient.

```powershell
node voice-udp/setup.cjs remove "$env:LOCALAPPDATA/Discord/app-1.0.9271"
```

Run `node voice-udp/test.cjs --long` with a local Mihomo instance on port 7890 that routes localhost directly. The test sends synthetic packets between local sockets, including a 32-second idle interval and a server change. Set `DROVER_TEST_PORT` to use another local port.

### Base DLL features

- Forces Discord to use a specified proxy for TCP connections.
- Slight interference with UDP traffic for bypassing voice chat restrictions. In Direct mode, no proxy is used, only UDP manipulation is performed.
- Supports HTTP proxies with authentication (login and password).
- No drivers or system-level modifications are required.
- Works locally at the process level, offering an alternative to global VPN solutions.
- Supports Discord Canary and PTB versions in addition to the main version.

## Optional `drover-packet.bin`

If a `drover-packet.bin` file is present, its contents are sent at the start of each new outgoing UDP connection, before the built-in UDP manipulation. This can help bypass voice chat restrictions on networks where the built-in manipulation alone is not enough.

The file is re-read before every new connection, so its contents can be edited or replaced while Discord is running. There is no need to restart Discord to try a different packet; starting a new voice connection is enough.

The file is optional. The built-in UDP manipulation is always performed. `drover-packet.bin` only adds an extra payload before it.
