import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { blender, python, wsl } from "./run.js";
import {
  HINT_KEYS,
  REQUIRED_ROLES,
  assertSafeName,
  buildPlacementPayload,
  isPlainObject,
  parseVerdict,
  resolveWithinDir,
  validateNonEmptyString,
  validateOllamaUrl,
  validatePoseData,
  validateRigidifyFactor,
  validateRoleMap,
  validateRoleRotations,
  validateTargetTris,
  validateTurntableParams,
  validateWeaponsMap,
  validateWslPath,
} from "./validators.js";

import { runRoster } from "./batch.js";
import { Workspace } from "./workspace.js";

const files = new Workspace(config.workDir);

function scratch() {
  mkdirSync(config.workDir, { recursive: true });
  return mkdtempSync(join(config.workDir, "_load-"));
}
const text = (s: string) => ({ content: [{ type: "text", text: s }] });
const lines = (out: string, re: RegExp, code: number, err: string) =>
  out.split("\n").filter((l) => re.test(l)).join("\n") || `[error ${code}] ${err.slice(-400)}`;

/** MCP tool behavior hints. All four are declared explicitly on every tool (no reliance on client
 *  defaults) so a client reading tools/list gets a faithful, behavior-accurate picture of each tool. */
export type Hints = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Hints;
  handler: (a: Record<string, unknown>) => Promise<{ content: { type: string; text: string }[] }>;
};

const S = (props: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties: props,
  required,
});
const str = (d: string) => ({ type: "string", description: d });
const num = (d: string) => ({ type: "number", description: d });

let placementSeq = 0;

function writePlacement(
  roleMap: Record<string, string>,
  roleRotations: Record<string, unknown>,
  weapons: unknown[] = [],
) {
  placementSeq += 1;
  mkdirSync(config.workDir, { recursive: true });
  const pj = join(config.workDir, `_placement_${Date.now()}_${placementSeq}.json`);
  writeFileSync(
    pj,
    JSON.stringify(buildPlacementPayload(roleMap, roleRotations as any, weapons), null, 2),
    { flag: "wx" },
  );
  return pj;
}

function loadBundledPose(poseName: string) {
  const safe = assertSafeName(poseName, "pose");
  if (!safe.ok) return { ok: false as const, error: safe.error };
  const resolved = resolveWithinDir(config.posesDir, `${safe.value}.json`, "pose");
  if (!resolved.ok) return { ok: false as const, error: resolved.error };
  const parsed: unknown = JSON.parse(readFileSync(resolved.value, "utf8"));
  const valid = validatePoseData(parsed);
  if (!valid.ok) return { ok: false as const, error: valid.error };
  return { ok: true as const, value: valid.value };
}

export const TOOLS: Tool[] = [
  {
    name: "list_poses",
    description: "List the bundled combat key-poses (role-keyed, applicable to any tagged character via its roleMap).",
    inputSchema: S({}),
    // Pure read of the bundled pose library — no subprocess, no file writes, no network.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => {
      const poses = readdirSync(config.posesDir)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => {
          const d = JSON.parse(readFileSync(join(config.posesDir, f), "utf8"));
          return `${d.name}  (${Object.keys(d.roleRotations || {}).length} roles) — ${(d.note || "").split(".")[0]}`;
        });
      return text("Combat key-poses (sprite-motion.pose, world-axis-delta):\n- " + poses.join("\n- "));
    },
  },
  {
    name: "load_rig",
    description:
      "Import a rigged GLB and report its armature (bones + world head/tail) so a roleMap can be confirmed (UNCERTAINTY_GATED: the auto-proposal must be human-confirmed).",
    inputSchema: S({ glb: str("workspace path to a rigged .glb") }, ["glb"]),
    // Spawns Blender to inspect a GLB; reads the input and writes only throwaway scratch (never a
    // caller-chosen path), so it is non-destructive; deterministic inspection; purely local (no network).
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ glb }) => {
      const glbRes = validateNonEmptyString(glb, "glb");
      if (!glbRes.ok) return text(`[error] ${glbRes.error}`);
      const r = await blender("bones.py", ["--glb", files.mesh(glbRes.value), "--out", scratch()], "load_rig");
      const bones = r.stdout.split("\n").filter((l) => /ARM=|^\s+bone_|\[mesh bbox\]/.test(l)).join("\n");
      return text(
        (r.code === 0 ? "[loaded]\n" : `[error ${r.code}]\n${r.stderr.slice(-400)}\n`) +
          bones +
          "\n\nConfirm a roleMap (role → boneName) for the required roles: " +
          REQUIRED_ROLES.join(", "),
      );
    },
  },
  {
    name: "decimate_mesh",
    description:
      "Decimate a dense TRELLIS mesh to a game-weight tri count WITH sliver cleanup (removes the ribbon/shard armor artifacts — measured fix).",
    inputSchema: S({ input: str("dense GLB"), out: str("output GLB"), targetTris: num("default 150000") }, [
      "input",
      "out",
    ]),
    // Spawns Blender and overwrites the caller's output GLB (destructive if `out` exists); the decimation
    // is a deterministic geometric op, so re-running with the same args reproduces the same file; local.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ input, out, targetTris }) => {
      const inRes = validateNonEmptyString(input, "input");
      if (!inRes.ok) return text(`[error] ${inRes.error}`);
      const outRes = validateNonEmptyString(out, "out");
      if (!outRes.ok) return text(`[error] ${outRes.error}`);
      const trisRes = validateTargetTris(targetTris, 150000);
      if (!trisRes.ok) return text(`[error] ${trisRes.error}`);
      const r = await blender(
        "decimate.py",
        ["--in", files.mesh(inRes.value), "--out", files.output(outRes.value), "--target", String(trisRes.value)],
        "decimate",
      );
      return text(lines(r.stdout, /\[(before|after|clean|export)\]|DECIMATE OK/, r.code, r.stderr));
    },
  },
  {
    name: "rig_mesh",
    description: "Auto-rig a clean mesh via UniRig in WSL2 (skeleton + learned skin + merge). Returns <input>_rigged.glb.",
    inputSchema: S({ wslMeshPath: str("/mnt/-style WSL path to the input mesh GLB") }, ["wslMeshPath"]),
    // Spawns WSL UniRig; writes *_skeleton.fbx / *_skin.fbx / *_rigged.glb (destructive, overwrites on
    // re-run). It is a GENERATIVE learned rig (skeleton + learned skin), so it is NOT idempotent; the
    // model runs locally in WSL (no network / open world).
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    handler: async ({ wslMeshPath }) => {
      const pathRes = validateWslPath(wslMeshPath);
      if (!pathRes.ok) return text(`[error] ${pathRes.error}`);
      const script = config.rigScriptWslPath || "/mnt/e/AI-Models/_wsl_rig_mesh.sh";
      const r = await wsl(script, [files.wslMesh(pathRes.value)], "rig_mesh");
      return text(
        (r.code === 0 ? "[rigged]\n" : `[wsl exit ${r.code}]\n`) +
          r.stdout.split("\n").filter((l) => /SKEL_OK|SKIN_OK|RIGGED_OK|_FAIL|DONE/.test(l)).join("\n"),
      );
    },
  },
  {
    name: "rigidify_skin",
    description:
      "Rigidify limb + torso armor skin (push verts toward the dominant bone) so rigid plate creases instead of melting under posing. Measured: posed jury 0/3 → 2/3.",
    inputSchema: S({ glb: str("rigged GLB"), out: str("output GLB"), factor: num("0..1, default 0.75") }, ["glb", "out"]),
    // Spawns Blender and overwrites the caller's output GLB (destructive if `out` exists); the rigidify
    // is a deterministic factor-based skin-weight op, so re-running with the same args reproduces it; local.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ glb, out, factor }) => {
      const glbRes = validateNonEmptyString(glb, "glb");
      if (!glbRes.ok) return text(`[error] ${glbRes.error}`);
      const outRes = validateNonEmptyString(out, "out");
      if (!outRes.ok) return text(`[error] ${outRes.error}`);
      const factorRes = validateRigidifyFactor(factor, 0.75);
      if (!factorRes.ok) return text(`[error] ${factorRes.error}`);
      const r = await blender(
        "clean_skin.py",
        ["--glb", files.mesh(glbRes.value), "--apply", "--rigidify", String(factorRes.value), "--out", files.output(outRes.value)],
        "rigidify",
      );
      return text(lines(r.stdout, /elbow-band|\[clean\]|\[export\]|CLEAN DONE/, r.code, r.stderr));
    },
  },
  {
    name: "apply_pose",
    description:
      "Apply a combat key-pose (named from the library, or inline world-axis roleRotations) to a rigged+role-mapped character. ROM-capped, DQS-baked.",
    inputSchema: S(
      {
        char: str("rigged (ideally rigidified) GLB"),
        out: str("output GLB"),
        roleMap: { type: "object", description: "role → boneName for this character", additionalProperties: { type: "string" } },
        pose: str("a bundled pose name: guard/idle/anticipation/strike/recovery/hurt"),
        roleRotations: { type: "object", description: "inline {role: [{axis:[x,y,z],deg}]} if not using a bundled pose" },
      },
      ["char", "out", "roleMap"],
    ),
    // Spawns Blender and overwrites the caller's output GLB (destructive if `out` exists); applying a
    // fixed set of world-axis rotations is deterministic, so re-running with the same args reproduces it; local.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ char, out, roleMap, pose, roleRotations }) => {
      const charRes = validateNonEmptyString(char, "char");
      if (!charRes.ok) return text(`[error] ${charRes.error}`);
      const outRes = validateNonEmptyString(out, "out");
      if (!outRes.ok) return text(`[error] ${outRes.error}`);
      const rmRes = validateRoleMap(roleMap);
      if (!rmRes.ok) return text(`[error] ${rmRes.error}`);

      let rr: Record<string, unknown> | undefined;
      if (roleRotations !== undefined) {
        const rrRes = validateRoleRotations(roleRotations);
        if (!rrRes.ok) return text(`[error] ${rrRes.error}`);
        rr = rrRes.value;
      } else if (pose !== undefined) {
        if (typeof pose !== "string") return text("[error] pose must be a string.");
        const loaded = loadBundledPose(pose);
        if (!loaded.ok) return text(`[error] ${loaded.error}`);
        rr = loaded.value.roleRotations;
      }
      if (!rr) return text("[error] provide a `pose` name or inline `roleRotations`.");
      const source = files.mesh(charRes.value);
      const target = files.output(outRes.value);
      const pj = writePlacement(rmRes.value, rr);
      const r = await blender("apply_placement.py", ["--char", source, "--placement", pj, "--out", target], "apply_pose");
      return text(lines(r.stdout, /\[posed|\[export\]|BRIDGE DONE/, r.code, r.stderr));
    },
  },
  {
    name: "attach_weapon",
    description:
      "Attach a weapon GLB to a character via a v4 placement (rootTransform + grip/tip), riding the posed hand bone (WYSIWYG, no auto-orientation).",
    inputSchema: S(
      {
        char: str("rigged GLB"),
        out: str("output GLB"),
        placement: str("a sprite-motion.placement v4 JSON path (carries roleMap?, pose?, weapons[])"),
        weapons: {
          type: "object",
          description: "asset → weapon GLB path, e.g. {halberd:'weapons/halberd.glb'}",
          additionalProperties: { type: "string" },
        },
      },
      ["char", "out", "placement", "weapons"],
    ),
    // Spawns Blender and overwrites the caller's output GLB (destructive if `out` exists); the WYSIWYG
    // placement (no auto-orientation) is deterministic, so re-running with the same args reproduces it; local.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ char, out, placement, weapons }) => {
      const charRes = validateNonEmptyString(char, "char");
      if (!charRes.ok) return text(`[error] ${charRes.error}`);
      const outRes = validateNonEmptyString(out, "out");
      if (!outRes.ok) return text(`[error] ${outRes.error}`);
      const placeRes = validateNonEmptyString(placement, "placement");
      if (!placeRes.ok) return text(`[error] ${placeRes.error}`);
      const wRes = validateWeaponsMap(weapons);
      if (!wRes.ok) return text("[error] " + wRes.error);
      const assets = wRes.value.entries.map(([key, value]) => {
        const path = files.mesh(value);
        if (path.includes(",")) throw new Error("Weapon path cannot contain a comma");
        return key + "=" + path;
      });
      const r = await blender(
        "apply_placement.py",
        ["--char", files.mesh(charRes.value), "--placement", files.placement(placeRes.value), "--weapons", assets.join(","), "--out", files.output(outRes.value)],
        "attach_weapon",
      );
      return text(lines(r.stdout, /\[placed|\[posed|\[export\]|BRIDGE DONE/, r.code, r.stderr));
    },
  },
  {
    name: "render_turntable",
    description: "Render a lit N-view turntable of a GLB (grey ambient + 3-point) for inspection + the jury. view 0=front, 2=right, 4=back.",
    inputSchema: S({ glb: str("GLB"), outDir: str("output dir"), views: num("default 8"), size: num("default 768"), tag: str("filename tag") }, [
      "glb",
      "outDir",
    ]),
    // Spawns Blender and writes/overwrites PNG views into the output dir (destructive if they exist); the
    // fixed-view, fixed-lighting render is deterministic, so re-running with the same args reproduces them; local.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ glb, outDir, views, size, tag }) => {
      const glbRes = validateNonEmptyString(glb, "glb");
      if (!glbRes.ok) return text(`[error] ${glbRes.error}`);
      const outDirRes = validateNonEmptyString(outDir, "outDir");
      if (!outDirRes.ok) return text(`[error] ${outDirRes.error}`);
      const ttRes = validateTurntableParams({ views, size, tag });
      if (!ttRes.ok) return text(`[error] ${ttRes.error}`);
      const { views: v, size: s, tag: t } = ttRes.value;
      const directory = files.views(outDirRes.value, t, v);
      const r = await blender(
        "turntable.py",
        ["--glb", files.mesh(glbRes.value), "--out", directory, "--views", String(v), "--size", String(s), "--tag", t],
        "render",
      );
      return text(lines(r.stdout, /\[bbox\]|MONTAGE|TURNTABLE DONE/, r.code, r.stderr) + `\n(views in ${directory}: ${t}_0..${v - 1}.png)`);
    },
  },
  {
    name: "jury_render",
    description:
      "EXTERNAL_VERIFIER: run the cross-family cloud-vision jury on a render (the blocking critic). Optional bug-free reference anchors it (kills false positives on dark/ornate assets). Returns PASS/FAIL.",
    inputSchema: S(
      {
        image: str("test render PNG"),
        context: str("what the asset is"),
        checklist: str("defect categories to flag"),
        reference: str("a verified-clean render of the same character"),
        intended: str("intended features to never flag"),
      },
      ["image", "context", "checklist"],
    ),
    // Spawns Python which queries external CLOUD-VISION LLMs (openWorldHint: true). It reads the render
    // and prints a verdict but writes no files (non-destructive); the multi-model jury is non-deterministic,
    // so it is NOT idempotent.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    handler: async ({ image, context, checklist, reference, intended }) => {
      const imgRes = validateNonEmptyString(image, "image");
      if (!imgRes.ok) return text(`[error] ${imgRes.error}`);
      const ctxRes = validateNonEmptyString(context, "context");
      if (!ctxRes.ok) return text(`[error] ${ctxRes.error}`);
      const chkRes = validateNonEmptyString(checklist, "checklist");
      if (!chkRes.ok) return text(`[error] ${chkRes.error}`);
      const ollamaRes = validateOllamaUrl(config.ollama);
      if (!ollamaRes.ok) return text(`[error] ${ollamaRes.error}`);

      const args = [
        "--image",
        files.image(imgRes.value),
        "--context",
        ctxRes.value,
        "--checklist",
        chkRes.value,
        "--models",
        config.juryModels.join(","),
        "--canary",
        config.juryCanary,
        "--ollama",
        ollamaRes.value,
      ];
      if (reference !== undefined && reference !== "") {
        const refRes = validateNonEmptyString(reference, "reference");
        if (!refRes.ok) return text(`[error] ${refRes.error}`);
        args.push("--reference", files.image(refRes.value));
      }
      if (intended !== undefined && intended !== "") {
        const intRes = validateNonEmptyString(intended, "intended");
        if (!intRes.ok) return text(`[error] ${intRes.error}`);
        args.push("--intended", intRes.value);
      }
      const r = await python("jury.py", args, "jury");
      const v = parseVerdict(r.stdout);
      const detail = (v.jurors || [])
        .map(
          (j) =>
            `  [${j.pass ? "pass" : j.pass === false ? "FAIL" : "n/a"}]${j.model === v.canary ? " (canary)" : ""} ${j.model}: ${(j.issues || []).join("; ") || j.error || ""}`,
        )
        .join("\n");
      return text(
        `[${v.verdict || "ERROR"}] ${v.passes ?? "?"}/${v.of ?? "?"} jury pass` +
          (v.verdict && v.verdict !== "PASS" ? "  ← ANDON: do not export/ship until resolved (canary-only FAIL = soft warning)" : "") +
          `\n${detail}` +
          (r.code !== 0 && !v.verdict ? `\n[error] ${r.stderr.slice(-300)}` : ""),
      );
    },
  },
  {
    name: "batch_roster",
    description:
      "Planner: run the pipeline across a roster (idempotent per character). Each character: pose → render → JURY gate. Halts a character on a jury FAIL (ANDON); others continue.",
    inputSchema: S(
      {
        roster: { type: "array", description: "[{name, char, roleMap, pose?, reference?, intended?}]", items: { type: "object" } },
        outDir: str("output dir"),
        checklist: str("defect checklist (has a default)"),
      },
      ["roster", "outDir"],
    ),
    // Orchestrates Blender (writes posed GLBs + render PNGs, destructive) AND the Python cloud-vision jury
    // per character, so it reaches external LLMs (openWorldHint: true). The jury gate is non-deterministic,
    // so the run as a whole is NOT idempotent.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    handler: async ({ roster, outDir, checklist }) => {
      if (!Array.isArray(roster)) return text("[error] roster must be an array.");
      const outDirRes = validateNonEmptyString(outDir, "outDir");
      if (!outDirRes.ok) return text(`[error] ${outDirRes.error}`);
      const ollamaRes = validateOllamaUrl(config.ollama);
      if (!ollamaRes.ok) return text(`[error] ${ollamaRes.error}`);

      const validatedEntries: {
        name: string;
        char: string;
        posed: string;
        viewDir: string;
        roleMap: Record<string, string>;
        pose: string;
        roleRotations: Record<string, unknown>;
        reference?: string;
        intended?: string;
      }[] = [];

      const directory = files.directory(outDirRes.value);
      const names = new Set<string>();
      for (let i = 0; i < roster.length; i++) {
        const c = roster[i];
        if (!isPlainObject(c)) return text(`[error] roster[${i}] must be an object.`);
        const nameRes = assertSafeName(c.name, `roster[${i}].name`);
        if (!nameRes.ok) return text(`[error] ${nameRes.error}`);
        const charRes = validateNonEmptyString(c.char, `roster[${i}].char`);
        if (!charRes.ok) return text(`[error] ${charRes.error}`);
        const rmRes = validateRoleMap(c.roleMap);
        if (!rmRes.ok) return text(`[error] roster[${i}]: ${rmRes.error}`);
        const poseName = c.pose === undefined ? "guard" : c.pose;
        if (typeof poseName !== "string") return text(`[error] roster[${i}].pose must be a string.`);
        const loaded = loadBundledPose(poseName);
        if (!loaded.ok) return text(`[error] roster[${i}]: ${loaded.error}`);
        const key = nameRes.value.toLowerCase();
        if (names.has(key)) return text("[error] duplicate roster name");
        names.add(key);
        validatedEntries.push({
          posed: files.output(join(directory, nameRes.value + "_" + poseName + ".glb")),
          viewDir: files.views(join(directory, nameRes.value + "_views"), nameRes.value, 8),
          name: nameRes.value,
          char: files.mesh(charRes.value),
          roleMap: rmRes.value,
          pose: poseName,
          roleRotations: loaded.value.roleRotations,
          reference: typeof c.reference === "string" && c.reference.trim() ? files.image(c.reference) : undefined,
          intended: typeof c.intended === "string" && c.intended.trim() ? c.intended : undefined,
        });
      }

      mkdirSync(directory, { recursive: true });
      const chk =
        typeof checklist === "string" && checklist.trim().length > 0
          ? checklist
          : "torn/melted/collapsed geometry at a bent joint; a detached limb; holes in the armor; not a coherent armored humanoid";
      const out: string[] = [`[batch_roster] ${validatedEntries.length} character(s)`];
      const reports = await runRoster(validatedEntries, async c => {
        const pj = writePlacement(c.roleMap, c.roleRotations);
        const rendered = await blender("batch_character.py", [
          "--char", c.char, "--placement", pj, "--posed", c.posed,
          "--views-dir", c.viewDir, "--tag", c.name,
        ], "pose+render:" + c.name);
        if (rendered.code !== 0 || !rendered.stdout.split(/\r?\n/).includes("BATCH CHARACTER READY")) {
          throw new Error("pose/render failed " + rendered.stderr.slice(-120));
        }
      }, async c => {
        const { posed, viewDir } = c;
        const args = [
          "--image",
          files.image(join(viewDir, `${c.name}_0.png`)),
          "--context",
          `the ${c.name} game character in a ${c.pose} pose, front view, grey bg`,
          "--checklist",
          chk,
          "--models",
          config.juryModels.join(","),
          "--canary",
          config.juryCanary,
          "--ollama",
          ollamaRes.value,
        ];
        if (c.reference) args.push("--reference", c.reference);
        if (c.intended) args.push("--intended", c.intended);
        const rj = await python("jury.py", args, `jury:${c.name}`);
        if (rj.code !== 0) throw new Error("jury process failed");
        const v = parseVerdict(rj.stdout);
        return (
          `  [${v.verdict || "ERR"}] ${c.name}  (${v.passes ?? "?"}/${v.of ?? "?"})  -> ${posed}` +
            (v.verdict && v.verdict !== "PASS" ? "  ⛔ ANDON HALT (review before ship)" : "")
        );
      });
      for (const report of reports) out.push(report);
      out.push(`\nIdempotent: re-run to refresh. Compensator: delete <name>_*.glb to revert a character.`);
      return text(out.join("\n"));
    },
  },
];

export async function dispatchTool(name: string, args: unknown) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return text(`[error] unknown tool ${name}`);
  const safeArgs = args === undefined ? {} : args;
  if (!isPlainObject(safeArgs)) return text(`[error] ${t.name}: arguments must be an object`);
  try {
    return await t.handler(safeArgs);
  } catch (e) {
    return text(`[error] ${t.name}: ${String(e).slice(0, 400)}`);
  }
}

export interface SelftestResult {
  ok: boolean;
  tools: string[];
  poses: string[];
  error?: string;
}

export function runSelftest(): SelftestResult {
  const names = new Set<string>();
  for (const t of TOOLS) {
    if (!t.name || names.has(t.name)) {
      return { ok: false, tools: [], poses: [], error: `duplicate or empty tool name: ${t.name}` };
    }
    names.add(t.name);
    if (!isPlainObject(t.inputSchema) || t.inputSchema.type !== "object") {
      return { ok: false, tools: [], poses: [], error: `${t.name}: invalid inputSchema` };
    }
    for (const k of HINT_KEYS) {
      if (typeof t.annotations[k] !== "boolean") {
        return { ok: false, tools: [], poses: [], error: `${t.name}: missing boolean hint ${k}` };
      }
    }
  }
  const poses: string[] = [];
  for (const f of readdirSync(config.posesDir).filter((x) => x.endsWith(".json")).sort()) {
    const raw: unknown = JSON.parse(readFileSync(join(config.posesDir, f), "utf8"));
    const res = validatePoseData(raw);
    if (!res.ok) {
      return { ok: false, tools: [], poses: [], error: `${f}: ${res.error}` };
    }
    poses.push(res.value.name);
  }
  return { ok: true, tools: TOOLS.map((t) => t.name), poses };
}

export function formatSelftest(res: SelftestResult): string {
  return `sprite-motion-mcp selftest OK — tools: ${res.tools.join(", ")}`;
}

export function createServer(): Server {
  const server = new Server({ name: "sprite-motion-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: t.annotations,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    dispatchTool(req.params.name, req.params.arguments),
  );
  return server;
}
