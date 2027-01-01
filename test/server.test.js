// Real MCP integration tests for sprite-motion-mcp.
//
// These spawn the actual COMPILED server (dist/index.js) as a child process and talk to it over a
// real StdioClientTransport JSON-RPC channel — no mocks, no stubs. Written with Node's built-in
// test runner + assert (node:test / node:assert/strict) so there are ZERO new dependencies.
//
// Run with:  npm test   (which does `npm run build` first, then `node --test test/`)
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..");
const SERVER = join(REPO_ROOT, "dist", "index.js");

const EXPECTED_TOOLS = [
  "list_poses", "load_rig", "decimate_mesh", "rig_mesh", "rigidify_skin",
  "apply_pose", "attach_weapon", "render_turntable", "jury_render", "batch_roster",
];
const HINT_KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];

// Spawn the compiled server over stdio, run `fn`, then always shut the child down.
async function withClient(fn, env) {
  const transport = new StdioClientTransport({
    env,
    command: process.execPath, // absolute path to this node binary (robust on Windows)
    args: [SERVER],
    cwd: REPO_ROOT,
    stderr: "ignore", // suppress the server's "running on stdio" banner so test output stays clean
  });
  const client = new Client({ name: "sprite-motion-mcp-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

test("compiled batch makes one launch per character and skips the jury when Blender is unavailable", async () => {
  const root = mkdtempSync(join(tmpdir(), "motion-"));
  try {
    writeFileSync(join(root, "rig.glb"), Buffer.from([103,108,84,70,2,0,0,0]));
    await withClient(async (client) => {
      const roster = ["first", "second"].map(name => ({ name, char: "rig.glb", roleMap: { hips: "bone_0" } }));
      const result = await client.callTool({ name: "batch_roster", arguments: { roster, outDir: "renders" } });
      assert.match(result.content[0].text, /\[SKIP\] first.*\n.*\[SKIP\] second/);
      const log = readFileSync(join(root, "run-manifest.jsonl"), "utf8").trim().split("\n").map(s => JSON.parse(s));
      assert.deepEqual(log.map(step => step.label), ["pose+render:first", "pose+render:second"]);
      for (const step of log) {
        assert.ok(step.args.some(arg => arg.endsWith("batch_character.py")));
        assert.notEqual(step.code, 0);
      }
    }, { SPRITE_MOTION_WORKDIR: root, SPRITE_MOTION_BLENDER: join(root, "unavailable") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled server checks image type and scopes empty batch output", async () => {
  const root = mkdtempSync(join(tmpdir(), "motion-"));
  try {
    writeFileSync(join(root, "unfinished.png"), "pending");
    await withClient(async (client) => {
      const image = await client.callTool({ name: "jury_render", arguments: {
        image: "unfinished.png", context: "preview", checklist: "pose",
      } });
      assert.match(image.content[0].text, /Invalid workspace asset signature/);
      const batch = await client.callTool({ name: "batch_roster", arguments: { roster: [], outDir: "output" } });
      assert.match(batch.content[0].text, /0 character/);
      assert.ok(existsSync(join(root, "output")));
    }, { SPRITE_MOTION_WORKDIR: root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const bodyOf = (res) => (res.content || []).map((c) => c.text || "").join("\n");

test("tools/list returns all 10 tools, each with 4 boolean annotation hints", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();

    assert.equal(tools.length, 10, `expected 10 tools, got ${tools.length}: ${names.join(", ")}`);
    assert.deepEqual(names, [...EXPECTED_TOOLS].sort(), "tools/list name set mismatch");

    for (const t of tools) {
      assert.ok(
        t.annotations && typeof t.annotations === "object",
        `${t.name}: missing annotations object`,
      );
      for (const k of HINT_KEYS) {
        assert.equal(
          typeof t.annotations[k],
          "boolean",
          `${t.name}: annotations.${k} must be a boolean, got ${typeof t.annotations[k]}`,
        );
      }
    }
  });
});

test("annotations are behavior-accurate: only list_poses is read-only; jury/batch are open-world", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));

    // list_poses is the single pure read; every other tool spawns a subprocess, writes files,
    // or hits the network, so it must NOT claim readOnly.
    const readOnly = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort();
    assert.deepEqual(readOnly, ["list_poses"], `only list_poses should be readOnly, got: ${readOnly.join(", ")}`);
    assert.deepEqual(
      byName.list_poses,
      { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      "list_poses hints should be the pure-read set",
    );

    // The cloud-vision jury (and the batch planner that calls it) reach an open world of external LLMs.
    assert.equal(byName.jury_render.readOnlyHint, false, "jury_render hits the network → not readOnly");
    assert.equal(byName.jury_render.openWorldHint, true, "jury_render queries external LLMs → openWorld");
    assert.equal(byName.batch_roster.openWorldHint, true, "batch_roster calls the jury → openWorld");

    // Blender/WSL tools are local-only: they must not claim open-world.
    for (const n of ["load_rig", "decimate_mesh", "rig_mesh", "rigidify_skin", "apply_pose", "attach_weapon", "render_turntable"]) {
      assert.equal(byName[n].openWorldHint, false, `${n} is local-only → openWorld should be false`);
    }
  });
});

test("calling list_poses succeeds with real bundled pose data", async () => {
  await withClient(async (client) => {
    const res = await client.callTool({ name: "list_poses", arguments: {} });
    assert.notEqual(res.isError, true, "list_poses should not be an error result");

    const body = bodyOf(res);
    assert.match(body, /world-axis-delta/, "expected the pose-space header line");
    assert.match(body, /guard/, "expected the bundled 'guard' pose to be listed");
    assert.match(body, /\(\d+ roles\)/, "expected per-pose role counts from real pose JSON");
  });
});

test("calling a nonexistent tool returns a clean MCP error without crashing the server", async () => {
  await withClient(async (client) => {
    const res = await client.callTool({ name: "does_not_exist", arguments: {} });
    assert.match(bodyOf(res), /unknown tool/i, "expected a clean unknown-tool error result");

    // Prove the server survived the bad call: a follow-up request still works.
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10, "server should still serve all tools after a bad call");
  });
});

test("invalid args return a clean MCP error without crashing the server", async () => {
  await withClient(async (client) => {
    // apply_pose with neither a bundled `pose` name nor inline `roleRotations` is invalid input; the
    // handler must return a clean [error] result (without spawning Blender) rather than throw/crash.
    const res = await client.callTool({
      name: "apply_pose",
      arguments: { char: "/does/not/exist.glb", out: "/tmp/does-not-matter.glb", roleMap: {} },
    });
    assert.match(bodyOf(res), /\[error\]/, "expected a clean [error] result for invalid args");

    // Server still alive and well-behaved.
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10, "server should still serve all tools after invalid args");
  });
});
