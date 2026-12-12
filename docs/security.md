# Security model

[Back to the README](../README.md)

perch runs agents on your machine and answers only to devices you paired.

- **Loopback only.** The daemon listens on 127.0.0.1 and never speaks TLS itself. Put a TLS proxy such as `tailscale serve` in front to reach it from your phone: see [Phone and remote](remote.md). The one exception is the container image, whose entrypoint sets `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`; publish its port on the host's loopback only (see [Docker](install.md#docker)).
- **Pairing codes expire.** `perch pair` prints a single-use link and QR code, valid for 5 minutes. Revoke devices any time with `perch devices revoke`.
- **Tokens scripts can't read.** A paired browser keeps its token in an HttpOnly cookie. The app renews it while the device is in use; after 30 days without use, the pairing ends.
- **No insecure flag.** Clients verify the certificate against the webpki roots. Plain `http://` and `ws://` are accepted for 127.0.0.1, ::1 and localhost only, so a device token never crosses the network unencrypted.
- **Nothing approves by itself.** Permission prompts wait in the inbox. Schedules and watchers never run in Auto or Bypass unless you pick that for that one automation, and an unattended run is never more permissive than the person who set it up: see [the details](agents.md#what-an-unattended-run-does-at-a-permission-prompt).
- **Agents are guarded, not sandboxed.** The [guardrails](agents.md#agents-that-run-agents) keep cooperative agents in line: each pane has a secret token and agents only control panes they started. Anything running as you can still talk to perch as you, and agents run with your own account's access.
- **Secrets stay out of chat.** An agent that needs a password or token asks for it in a [private card](agents.md#secrets-an-agent-asks-for); the value goes to a file, never into the conversation, and is deleted after 10 minutes.
- **Thread access is opt-in and read-only.** Agents can search and read other threads only when you turn it on, and propose actions only as inbox cards: see [Threads an agent reads and proposes](agents.md#threads-an-agent-reads-and-proposes).
- **Connector.** The remote MCP connector is off until you configure it, its port is loopback only, and every task waits for your approval in the inbox: see [Remote MCP connector](remote.md#remote-mcp-connector).
- **Docker images** are signed with cosign and carry an SBOM and provenance: see [Docker](install.md#docker) for the verify commands.
- **Desktop app.** The window runs the daemon's page as remote content with a minimal set of Tauri commands, and refuses downloads and permission requests except the microphone: see [Desktop app](desktop.md).
