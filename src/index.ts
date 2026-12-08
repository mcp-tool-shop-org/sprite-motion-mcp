#!/usr/bin/env node
/**
 * sprite-motion-mcp — drive the rigged-character pipeline headlessly.
 *
 * Proven loop (each step a measured-on-rig recipe in readouts/sprite-motion-knowledge):
 *   decimate → rig (UniRig WSL2) → propose-roles → apply-pose → rigidify → attach-weapon
 *            → export → render → cross-family vision JURY (the blocking critic) → batch_roster.
 *
 * Coordinate parity (load-bearing): poses are role-keyed WORLD-axis deltas (port across skeletons);
 * weapons are a char-root-relative rootTransform (Y-up) → C-convert. The Blender bridge owns the math.
 *
 * Uses the low-level Server + raw JSON-Schema tool defs (the high-level zod tool() inference OOMs tsc).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, formatSelftest, runSelftest } from "./server.js";

if (process.argv.includes("--selftest")) {
  const res = runSelftest();
  if (!res.ok) {
    console.error(`sprite-motion-mcp selftest FAILED: ${res.error}`);
    process.exit(1);
  }
  console.log(formatSelftest(res));
  process.exit(0);
}

const server = createServer();
const transport = new StdioServerTransport();
await server.connect(transport);
console.error("sprite-motion-mcp running on stdio");
