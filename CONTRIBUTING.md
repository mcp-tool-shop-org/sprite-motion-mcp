# Contributing to sprite-motion-mcp

Thank you for contributing to `mcp-tool-shop-org/sprite-motion-mcp`.

## Development Setup

### Prerequisites

- **Node.js 22+** and **npm**
- **Python 3.10+** (standard library only for offline unit and fuzz corpus tests)
- Optional for live asset runs (never required for CI/unit tests): **Blender 5.x**, **WSL2 UniRig**, and **Ollama**

### Local Verification

1. Install dependencies and run TypeScript typecheck + `--selftest`:

   ```bash
   npm ci
   npm run verify
   ```

2. Run the Node stdio MCP integration tests and Vitest unit + `fast-check` property-based tests:

   ```bash
   npm test
   ```

3. Run the pure-CPU Python pipeline and Atheris fuzz-corpus tests:

   ```bash
   python -m unittest discover -s tests -v
   ```

4. Check dependency advisories and Atlas architecture boundaries:

   ```bash
   npm audit --audit-level=high
   npx --yes @dogfood-lab/atlas@1.28.0 check
   ```

## Testing & Safety Rules

- Automated tests under `test/`, `tests/`, and `fuzz/` must remain **100% offline**: never spawn Blender, WSL UniRig, GPU workloads, or external Ollama endpoints in tests.
- Never weaken path-containment guards (`assertSafeName`, `resolveWithinDir`, `safe_output_stem`) or URL scheme checks (`validateOllamaUrl`).
- Do not include personal names, local home paths, tokens, or secrets in code, tests, or fixtures.
- Regenerate `atlas/` via `npx --yes @dogfood-lab/atlas@1.28.0 map` whenever source layout or boundary globs change.

## Pull Request Guidelines

- Keep changes focused and ensure `npm run verify`, `npm test`, `python -m unittest discover -s tests -v`, `npm audit --audit-level=high`, and `npx --yes @dogfood-lab/atlas@1.28.0 check` pass.
- Report security vulnerabilities privately per [SECURITY.md](SECURITY.md) rather than opening a public issue.
