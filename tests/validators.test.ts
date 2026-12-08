import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_JURY_MODELS, resolveConfig } from "../src/config.js";
import { TOOLS, dispatchTool, formatSelftest, runSelftest } from "../src/server.js";
import {
  HINT_KEYS,
  REQUIRED_ROLES,
  assertSafeName,
  buildPlacementPayload,
  parseVerdict,
  resolveWithinDir,
  validateOllamaUrl,
  validatePoseData,
  validateRigidifyFactor,
  validateRoleMap,
  validateRoleRotations,
  validateTargetTris,
  validateTurntableParams,
  validateWeaponsMap,
  validateWslPath,
} from "../src/validators.js";

const REPO_ROOT = resolve(".");

describe("config resolution", () => {
  it("uses sensible defaults when env is empty", () => {
    const cfg = resolveConfig({});
    expect(cfg.blender).toBe("blender");
    expect(cfg.python).toBe("python");
    expect(cfg.ollama).toBe("http://127.0.0.1:11434");
    expect(cfg.juryModels).toEqual(DEFAULT_JURY_MODELS);
    expect(cfg.juryCanary).toBe("gemini-3-flash-preview:cloud");
  });

  it("trims jury models and falls back to defaults on blank override", () => {
    const cfgCustom = resolveConfig({
      SPRITE_MOTION_JURY: " model-a:cloud , , model-b:cloud ",
      SPRITE_MOTION_OLLAMA: " http://localhost:11434 ",
    });
    expect(cfgCustom.juryModels).toEqual(["model-a:cloud", "model-b:cloud"]);
    expect(cfgCustom.ollama).toBe("http://localhost:11434");

    const cfgBlank = resolveConfig({ SPRITE_MOTION_JURY: " , , " });
    expect(cfgBlank.juryModels).toEqual(DEFAULT_JURY_MODELS);
  });
});

describe("bundled poses & selftest", () => {
  it("validates every bundled pose file in poses/", () => {
    const posesDir = join(REPO_ROOT, "poses");
    const files = readdirSync(posesDir).filter((f) => f.endsWith(".json")).sort();
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      const parsed: unknown = JSON.parse(readFileSync(join(posesDir, file), "utf8"));
      const res = validatePoseData(parsed);
      expect(res.ok, `${file} failed validation: ${res.ok ? "" : res.error}`).toBe(true);
    }
  });

  it("runSelftest validates all 10 tools and pose files", () => {
    const res = runSelftest();
    expect(res.ok).toBe(true);
    expect(res.tools).toHaveLength(10);
    expect(res.poses).toContain("guard");
    expect(formatSelftest(res)).toMatch(/^sprite-motion-mcp selftest OK — tools:/);
  });

  it("compiled dist/index.js --selftest exits 0 and lists all tools", () => {
    const out = execFileSync(process.execPath, [join(REPO_ROOT, "dist", "index.js"), "--selftest"], {
      encoding: "utf8",
    });
    expect(out).toContain("sprite-motion-mcp selftest OK");
    for (const tool of TOOLS) {
      expect(out).toContain(tool.name);
      for (const k of HINT_KEYS) {
        expect(typeof tool.annotations[k]).toBe("boolean");
      }
    }
  });
});

describe("validators", () => {
  it("assertSafeName & resolveWithinDir reject path traversal and control chars", () => {
    expect(assertSafeName("guard", "pose").ok).toBe(true);
    expect(assertSafeName("char_01-a.b", "name").ok).toBe(true);
    for (const bad of ["", "../guard", "..\\guard", "a/b", "a\\b", ".hidden", "guard\0", "a b"]) {
      expect(assertSafeName(bad, "pose").ok, `expected ${JSON.stringify(bad)} to fail`).toBe(false);
    }

    const base = join(REPO_ROOT, "poses");
    expect(resolveWithinDir(base, "guard.json", "pose").ok).toBe(true);
    expect(resolveWithinDir(base, "../package.json", "pose").ok).toBe(false);
    expect(resolveWithinDir(base, "/etc/passwd", "pose").ok).toBe(false);
    expect(resolveWithinDir(base, ".", "pose").ok).toBe(false);
  });

  it("validateRoleMap rejects prototype pollution keys and non-string bones", () => {
    expect(validateRoleMap({ hips: "bone_0", "hand.R": "bone_9" }).ok).toBe(true);
    expect(validateRoleMap(null).ok).toBe(false);
    expect(validateRoleMap([]).ok).toBe(false);
    expect(validateRoleMap({ hips: "" }).ok).toBe(false);
    expect(validateRoleMap({ ["constructor"]: "bone_0" }).ok).toBe(false);
    const protoPolluted = JSON.parse('{"__proto__":"bone_0"}') as unknown;
    expect(validateRoleMap(protoPolluted).ok).toBe(false);
    expect(REQUIRED_ROLES).toHaveLength(19);
  });

  it("validateRoleRotations rejects zero-norm axes, NaN/Infinity, and empty maps", () => {
    expect(
      validateRoleRotations({
        spine: [{ axis: [1, 0, 0], deg: -8 }],
        chest: { axis: [0, 0, 1], deg: 12 },
      }).ok,
    ).toBe(true);
    expect(validateRoleRotations({}).ok).toBe(false);
    expect(validateRoleRotations({ spine: [{ axis: [0, 0, 0], deg: 10 }] }).ok).toBe(false);
    expect(validateRoleRotations({ spine: [{ axis: [1, 0, 0], deg: Number.NaN }] }).ok).toBe(false);
    expect(validateRoleRotations({ spine: [{ axis: [1, Number.POSITIVE_INFINITY, 0], deg: 10 }] }).ok).toBe(false);
  });

  it("validateWeaponsMap rejects delimiter injection and unsafe asset names", () => {
    const ok = validateWeaponsMap({ halberd: "/mnt/e/halberd.glb", shield: "C:/shield.glb" });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.argString).toBe("halberd=/mnt/e/halberd.glb,shield=C:/shield.glb");
    }
    expect(validateWeaponsMap({}).ok).toBe(false);
    expect(validateWeaponsMap({ "bad=key": "/a.glb" }).ok).toBe(false);
    expect(validateWeaponsMap({ "../bad": "/a.glb" }).ok).toBe(false);
    expect(validateWeaponsMap({ halberd: "/a,b.glb" }).ok).toBe(false);
  });

  it("numeric and URL validators enforce bounds and schemes", () => {
    expect(validateTargetTris(undefined)).toEqual({ ok: true, value: 150000 });
    expect(validateTargetTris(0).ok).toBe(false);
    expect(validateTargetTris(-1).ok).toBe(false);
    expect(validateTargetTris(12.5).ok).toBe(false);

    expect(validateRigidifyFactor(undefined)).toEqual({ ok: true, value: 0.75 });
    expect(validateRigidifyFactor(0).ok).toBe(true);
    expect(validateRigidifyFactor(1).ok).toBe(true);
    expect(validateRigidifyFactor(1.1).ok).toBe(false);
    expect(validateRigidifyFactor(Number.NaN).ok).toBe(false);

    expect(validateTurntableParams({}).ok).toBe(true);
    expect(validateTurntableParams({ views: 0 }).ok).toBe(false);
    expect(validateTurntableParams({ size: 32 }).ok).toBe(false);
    expect(validateTurntableParams({ tag: "../evil" }).ok).toBe(false);

    expect(validateWslPath("/mnt/e/mesh.glb").ok).toBe(true);
    expect(validateWslPath("C:\\mesh.glb").ok).toBe(false);

    expect(validateOllamaUrl("http://127.0.0.1:11434").ok).toBe(true);
    expect(validateOllamaUrl("https://ollama.example.com").ok).toBe(true);
    expect(validateOllamaUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateOllamaUrl("not a url").ok).toBe(false);
  });

  it("parseVerdict handles null, primitives, arrays, and malformed lines safely", () => {
    expect(parseVerdict("")).toEqual({});
    expect(parseVerdict("null")).toEqual({});
    expect(parseVerdict("[1,2,3]")).toEqual({});
    expect(parseVerdict("not json")).toEqual({});
    expect(
      parseVerdict('log line\n{"verdict":"PASS","passes":2,"of":3,"jurors":[{"model":"m1","pass":true,"issues":[]}]}'),
    ).toEqual({
      verdict: "PASS",
      passes: 2,
      of: 3,
      jurors: [{ model: "m1", pass: true, issues: [], error: undefined, raw: undefined }],
    });
  });

  it("buildPlacementPayload produces v4 gltf-y-up structure", () => {
    const p = buildPlacementPayload({ hips: "bone_0" }, { spine: [{ axis: [1, 0, 0], deg: -5 }] });
    expect(p.format).toBe("sprite-motion.placement");
    expect(p.version).toBe(4);
    expect(p.space).toBe("gltf-y-up");
    expect(p.pose.space).toBe("world-axis-delta");
  });
});

describe("tool dispatch validation (offline, no subprocess)", () => {
  it("list_poses returns bundled combat poses", async () => {
    const res = await dispatchTool("list_poses", {});
    expect(res.content[0].text).toContain("guard");
    expect(res.content[0].text).toContain("strike");
  });

  it("rejects path traversal and invalid params cleanly without spawning Blender/WSL", async () => {
    const rPose = await dispatchTool("apply_pose", {
      char: "/tmp/a.glb",
      out: "/tmp/b.glb",
      roleMap: { hips: "bone_0" },
      pose: "../../package",
    });
    expect(rPose.content[0].text).toContain("[error]");

    const rDec = await dispatchTool("decimate_mesh", {
      input: "/tmp/a.glb",
      out: "/tmp/b.glb",
      targetTris: -100,
    });
    expect(rDec.content[0].text).toContain("[error]");

    const rRig = await dispatchTool("rigidify_skin", {
      glb: "/tmp/a.glb",
      out: "/tmp/b.glb",
      factor: 2.5,
    });
    expect(rRig.content[0].text).toContain("[error]");

    const rWsl = await dispatchTool("rig_mesh", { wslMeshPath: "C:\\bad\\path.glb" });
    expect(rWsl.content[0].text).toContain("[error]");

    const rTurntable = await dispatchTool("render_turntable", {
      glb: "/tmp/a.glb",
      outDir: "/tmp/out",
      tag: "../escape",
    });
    expect(rTurntable.content[0].text).toContain("[error]");

    const rBatch = await dispatchTool("batch_roster", {
      outDir: "/tmp/out",
      roster: [{ name: "../escape", char: "/tmp/a.glb", roleMap: { hips: "b0" } }],
    });
    expect(rBatch.content[0].text).toContain("[error]");
  });
});
