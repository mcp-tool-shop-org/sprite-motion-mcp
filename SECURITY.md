# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 0.1.x   | Yes       |
| < 0.1.0 | No        |

## Threat model

`sprite-motion-mcp` is a **local orchestration server**. It spawns local processes (Blender, python, WSL)
and makes outbound calls to an Ollama endpoint for the vision jury. It does **not** run a network service,
store credentials, accept inbound connections, or publish/push anything.

### Trust boundaries

- **Inputs are file paths + JSON** (mesh/GLB paths, roleMaps, pose data) supplied by the calling agent.
  Tools pass these as **argv** to the bundled scripts via `spawn(..., { shell: false })` — there is **no
  shell interpolation**, so path contents cannot inject shell commands.
- **Bundled pipeline scripts** (`pipeline/*.py`, `*.sh`) are the only code executed in Blender / WSL; they
  are shipped with the package and version-controlled. The server does not execute caller-supplied code.
- **The jury** sends rendered PNGs (base64) to the configured Ollama endpoint. Renders of in-development
  game assets leave the machine when a cloud jury model is used — point `SPRITE_MOTION_OLLAMA` at a local
  model if that matters for a given project.

### What this server will not do

- No `npm publish`, `git push`, release creation, or any irreversible external action. Distribution of the
  (large) rigged GLBs is a separate, Director-gated step. If a `publish_assets` tool is ever added it must
  ship with a named rollback compensator first (see `docs/design.md`).
- No telemetry. No secrets are read or written; configuration is non-secret host paths + a model roster.

### Operator notes

- Set `SPRITE_MOTION_WORKDIR` to a dedicated asset directory (default `_runs`).
  Stage trusted GLB 2.0 meshes, single-character placement JSON and PNG/JPEG images there.
  The server resolves relative inputs and outputs there and accepts absolute paths only inside it.
  WSL paths must refer to the same directory through a mounted drive on Windows.
  Keep unrelated data, links and concurrent writers out of this directory. Header checks
  identify file types. They cannot sandbox Blender, verify embedded assets or prevent
  another process from replacing a file after validation.
- WSL UniRig runs with your WSL user's privileges; the rig script path is configurable
  (`SPRITE_MOTION_RIG_WSL`) and should point only at the audited bundled/staged script.

## Reporting a Vulnerability

If you discover a security vulnerability in `sprite-motion-mcp`, please report it privately:

1. **Do not** open a public issue.
2. Report privately via [GitHub Security Advisories](https://github.com/mcp-tool-shop-org/sprite-motion-mcp/security/advisories/new)
   or by email at **64996768+mcp-tool-shop@users.noreply.github.com**.
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Version affected
   - Potential impact

### Response timeline

| Action | Target |
|--------|--------|
| Acknowledge report | 48 hours |
| Assess severity | 7 days |
| Release fix (critical issues expedited) | 30 days |
| Coordinated public disclosure | Within 90 days (or upon fix release) |

### Disclosure policy

- Please allow up to 90 days for a coordinated fix and advisory before public disclosure.
- Reporters are credited in the changelog/advisory unless anonymity is requested.
- We will not pursue legal action against good-faith security researchers.
