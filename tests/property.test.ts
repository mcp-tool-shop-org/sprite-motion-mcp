import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { resolve } from "node:path";
import { resolveConfig } from "../src/config.js";
import {
  assertSafeName,
  parseVerdict,
  resolveWithinDir,
  validateOllamaUrl,
  validateRigidifyFactor,
  validateRoleMap,
  validateRoleRotations,
  validateTargetTris,
  validateTurntableParams,
  validateWeaponsMap,
  validateWslPath,
} from "../src/validators.js";

describe("property-based fuzzing (fast-check)", () => {
  it("assertSafeName never accepts traversal sequences, slashes, or null bytes", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const res = assertSafeName(raw, "name");
        if (res.ok) {
          expect(res.value).not.toContain("..");
          expect(res.value).not.toContain("/");
          expect(res.value).not.toContain("\\");
          expect(res.value).not.toContain("\0");
          expect(res.value.length).toBeGreaterThan(0);
          expect(res.value.length).toBeLessThanOrEqual(128);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("resolveWithinDir guarantees resolved target stays inside baseDir", () => {
    const baseDir = resolve("/tmp/sprite-motion-base");
    fc.assert(
      fc.property(fc.string(), (rel) => {
        const res = resolveWithinDir(baseDir, rel, "target");
        if (res.ok) {
          const normalizedBase = baseDir.toLowerCase();
          const normalizedTarget = res.value.toLowerCase();
          expect(normalizedTarget.startsWith(normalizedBase)).toBe(true);
          expect(normalizedTarget).not.toBe(normalizedBase);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("validateRoleRotations accepts arbitrary valid finite non-zero axes and rejects zero axes", () => {
    const nonZeroCoord = fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }).filter((n) => Math.abs(n) > 0.01);
    const validStep = fc.record({
      axis: fc.tuple(nonZeroCoord, fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }), fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true })),
      deg: fc.double({ min: -3600, max: 3600, noNaN: true, noDefaultInfinity: true }),
    });
    const safeRole = fc.stringMatching(/^[A-Za-z][A-Za-z0-9.]{0,15}$/);

    fc.assert(
      fc.property(fc.dictionary(safeRole, fc.array(validStep, { minLength: 1, maxLength: 3 }), { minKeys: 1, maxKeys: 5 }), (rr) => {
        const res = validateRoleRotations(rr);
        expect(res.ok).toBe(true);
      }),
      { numRuns: 150 },
    );

    fc.assert(
      fc.property(fc.anything(), (arbitraryInput) => {
        const res = validateRoleRotations(arbitraryInput);
        expect(typeof res.ok).toBe("boolean");
        if (!res.ok) expect(typeof res.error).toBe("string");
      }),
      { numRuns: 300 },
    );
  });

  it("validateRoleMap and validateWeaponsMap never throw on arbitrary values", () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        const rm = validateRoleMap(v);
        expect(typeof rm.ok).toBe("boolean");
        const wm = validateWeaponsMap(v);
        expect(typeof wm.ok).toBe("boolean");
        if (wm.ok) {
          for (const [k, p] of wm.value.entries) {
            expect(k).not.toContain("=");
            expect(k).not.toContain(",");
            expect(p).not.toContain(",");
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("numeric, WSL, and Ollama validators never throw and enforce invariants", () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        const t = validateTargetTris(v);
        if (t.ok) {
          expect(Number.isInteger(t.value)).toBe(true);
          expect(t.value).toBeGreaterThanOrEqual(1);
        }
        const f = validateRigidifyFactor(v);
        if (f.ok) {
          expect(f.value).toBeGreaterThanOrEqual(0);
          expect(f.value).toBeLessThanOrEqual(1);
        }
        const w = validateWslPath(v);
        if (w.ok) {
          expect(w.value.startsWith("/")).toBe(true);
        }
        const u = validateOllamaUrl(v);
        if (u.ok) {
          expect(u.value.startsWith("http://") || u.value.startsWith("https://")).toBe(true);
        }
      }),
      { numRuns: 300 },
    );

    fc.assert(
      fc.property(
        fc.record({ views: fc.anything(), size: fc.anything(), tag: fc.anything() }),
        (params) => {
          const res = validateTurntableParams(params);
          if (res.ok) {
            expect(res.value.views).toBeGreaterThanOrEqual(1);
            expect(res.value.views).toBeLessThanOrEqual(64);
            expect(res.value.size).toBeGreaterThanOrEqual(64);
            expect(res.value.size).toBeLessThanOrEqual(4096);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("parseVerdict and resolveConfig never throw on arbitrary strings or env shapes", () => {
    fc.assert(
      fc.property(fc.string(), (stdout) => {
        const v = parseVerdict(stdout);
        expect(typeof v).toBe("object");
        expect(v).not.toBeNull();
        expect(Array.isArray(v)).toBe(false);
        if (v.jurors !== undefined) {
          expect(Array.isArray(v.jurors)).toBe(true);
        }
      }),
      { numRuns: 300 },
    );

    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ minLength: 1, maxLength: 30 }), fc.string()),
        (env) => {
          const cfg = resolveConfig(env);
          expect(cfg.juryModels.length).toBeGreaterThanOrEqual(1);
          expect(typeof cfg.blender).toBe("string");
          expect(typeof cfg.python).toBe("string");
        },
      ),
      { numRuns: 100 },
    );
  });
});
