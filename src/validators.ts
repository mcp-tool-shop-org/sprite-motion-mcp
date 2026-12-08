import { isAbsolute, relative, resolve } from "node:path";

export const REQUIRED_ROLES = [
  "hips", "spine", "chest", "neck", "head",
  "shoulder.R", "upperArm.R", "foreArm.R", "hand.R", "shoulder.L", "upperArm.L", "foreArm.L", "hand.L",
  "upperLeg.R", "lowerLeg.R", "foot.R", "upperLeg.L", "lowerLeg.L", "foot.L",
] as const;

export const HINT_KEYS = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AxisDegStep {
  axis: [number, number, number];
  deg: number;
}

export interface PoseData {
  format?: string;
  version?: number;
  name: string;
  space?: string;
  roleRotations: Record<string, AxisDegStep[]>;
  note?: string;
}

export interface JurorResult {
  model: string;
  pass: boolean | null;
  issues: string[];
  error?: string;
  raw?: string;
}

export interface JuryVerdict {
  verdict?: string;
  passes?: number;
  of?: number;
  canary?: string;
  jurors?: JurorResult[];
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function validateNonEmptyString(value: unknown, label: string): ValidationResult<string> {
  if (typeof value !== "string") return { ok: false, error: `${label} must be a string.` };
  if (value.length === 0 || value.trim().length === 0) return { ok: false, error: `${label} must be non-empty.` };
  if (/[\0\r\n]/.test(value)) return { ok: false, error: `${label} contains invalid control characters.` };
  return { ok: true, value };
}

export function assertSafeName(value: unknown, label: string): ValidationResult<string> {
  if (typeof value !== "string") return { ok: false, error: `${label} must be a string.` };
  if (value.includes("\0") || value.includes("/") || value.includes("\\") || value.includes("..")) {
    return { ok: false, error: `${label} contains invalid path characters.` };
  }
  if (!SAFE_NAME_RE.test(value)) {
    return { ok: false, error: `${label} must match ${SAFE_NAME_RE.source}.` };
  }
  return { ok: true, value };
}

export function resolveWithinDir(baseDir: string, relativeFile: string, label: string): ValidationResult<string> {
  if (!relativeFile || typeof relativeFile !== "string" || relativeFile.includes("\0")) {
    return { ok: false, error: `${label} path is invalid.` };
  }
  const base = resolve(baseDir);
  const target = resolve(base, relativeFile);
  const rel = relative(base, target);
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
    return { ok: false, error: `${label} escapes base directory.` };
  }
  return { ok: true, value: target };
}

export function validateRoleMap(value: unknown): ValidationResult<Record<string, string>> {
  if (!isPlainObject(value)) return { ok: false, error: "roleMap must be a plain object." };
  const clean: Record<string, string> = {};
  for (const [role, bone] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(role) || role.trim().length === 0 || /[\0\r\n]/.test(role)) {
      return { ok: false, error: `invalid roleMap key: ${role}` };
    }
    const b = validateNonEmptyString(bone, `roleMap[${role}]`);
    if (!b.ok) return b;
    clean[role] = b.value;
  }
  return { ok: true, value: clean };
}

export function validateAxisDegStep(step: unknown, label = "rotation step"): ValidationResult<AxisDegStep> {
  if (!isPlainObject(step)) return { ok: false, error: `${label} must be an object.` };
  const axis = step.axis;
  const deg = step.deg;
  if (!Array.isArray(axis) || axis.length !== 3) {
    return { ok: false, error: `${label}.axis must be a 3-element number array.` };
  }
  const nums: [number, number, number] = [Number(axis[0]), Number(axis[1]), Number(axis[2])];
  if (
    typeof axis[0] !== "number" ||
    typeof axis[1] !== "number" ||
    typeof axis[2] !== "number" ||
    !nums.every(Number.isFinite)
  ) {
    return { ok: false, error: `${label}.axis elements must be finite numbers.` };
  }
  const normSq = nums[0] * nums[0] + nums[1] * nums[1] + nums[2] * nums[2];
  if (normSq <= 1e-12) {
    return { ok: false, error: `${label}.axis must be non-zero.` };
  }
  if (typeof deg !== "number" || !Number.isFinite(deg) || Math.abs(deg) > 3600) {
    return { ok: false, error: `${label}.deg must be a finite number within [-3600, 3600].` };
  }
  return { ok: true, value: { axis: nums, deg } };
}

export function validateRoleRotations(value: unknown): ValidationResult<Record<string, AxisDegStep[]>> {
  if (!isPlainObject(value)) return { ok: false, error: "roleRotations must be a plain object." };
  const entries = Object.entries(value);
  if (entries.length === 0) return { ok: false, error: "roleRotations must not be empty." };
  const normalized: Record<string, AxisDegStep[]> = {};
  for (const [role, spec] of entries) {
    if (UNSAFE_KEYS.has(role) || role.trim().length === 0 || /[\0\r\n]/.test(role)) {
      return { ok: false, error: `invalid roleRotations key: ${role}` };
    }
    const rawList = Array.isArray(spec) ? spec : [spec];
    if (rawList.length === 0) return { ok: false, error: `roleRotations[${role}] must not be empty.` };
    const steps: AxisDegStep[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const res = validateAxisDegStep(rawList[i], `roleRotations[${role}][${i}]`);
      if (!res.ok) return res;
      steps.push(res.value);
    }
    normalized[role] = steps;
  }
  return { ok: true, value: normalized };
}

export function validatePoseData(value: unknown): ValidationResult<PoseData> {
  if (!isPlainObject(value)) return { ok: false, error: "pose data must be a plain object." };
  const nameRes = assertSafeName(value.name, "pose.name");
  if (!nameRes.ok) return nameRes;
  if (value.format !== undefined && value.format !== "sprite-motion.pose") {
    return { ok: false, error: `unexpected pose format: ${String(value.format)}` };
  }
  if (value.space !== undefined && value.space !== "world-axis-delta") {
    return { ok: false, error: `unexpected pose space: ${String(value.space)}` };
  }
  const rrRes = validateRoleRotations(value.roleRotations);
  if (!rrRes.ok) return rrRes;
  return {
    ok: true,
    value: {
      format: typeof value.format === "string" ? value.format : undefined,
      version: typeof value.version === "number" ? value.version : undefined,
      name: nameRes.value,
      space: typeof value.space === "string" ? value.space : undefined,
      roleRotations: rrRes.value,
      note: typeof value.note === "string" ? value.note : undefined,
    },
  };
}

export function validateWeaponsMap(
  value: unknown,
): ValidationResult<{ entries: [string, string][]; argString: string }> {
  if (!isPlainObject(value)) return { ok: false, error: "weapons must be a plain object." };
  const rawEntries = Object.entries(value);
  if (rawEntries.length === 0) return { ok: false, error: "weapons must contain at least one entry." };
  const entries: [string, string][] = [];
  for (const [asset, glbPath] of rawEntries) {
    if (UNSAFE_KEYS.has(asset)) return { ok: false, error: `invalid weapon asset key: ${asset}` };
    const keyRes = assertSafeName(asset, "weapon asset");
    if (!keyRes.ok) return keyRes;
    if (asset.includes("=") || asset.includes(",")) {
      return { ok: false, error: `weapon asset key cannot contain '=' or ',': ${asset}` };
    }
    const pathRes = validateNonEmptyString(glbPath, `weapons[${asset}]`);
    if (!pathRes.ok) return pathRes;
    if (pathRes.value.includes(",")) {
      return { ok: false, error: `weapons[${asset}] path cannot contain ','.` };
    }
    entries.push([keyRes.value, pathRes.value]);
  }
  return {
    ok: true,
    value: {
      entries,
      argString: entries.map(([k, v]) => `${k}=${v}`).join(","),
    },
  };
}

export function validateTargetTris(value: unknown, defaultVal = 150000): ValidationResult<number> {
  if (value === undefined) return { ok: true, value: defaultVal };
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > 50_000_000) {
    return { ok: false, error: "targetTris must be an integer between 1 and 50000000." };
  }
  return { ok: true, value };
}

export function validateRigidifyFactor(value: unknown, defaultVal = 0.75): ValidationResult<number> {
  if (value === undefined) return { ok: true, value: defaultVal };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    return { ok: false, error: "factor must be a finite number between 0 and 1." };
  }
  return { ok: true, value };
}

export function validateTurntableParams(params: {
  views?: unknown;
  size?: unknown;
  tag?: unknown;
}): ValidationResult<{ views: number; size: number; tag: string }> {
  const views = params.views === undefined ? 8 : params.views;
  if (typeof views !== "number" || !Number.isFinite(views) || !Number.isInteger(views) || views < 1 || views > 64) {
    return { ok: false, error: "views must be an integer between 1 and 64." };
  }
  const size = params.size === undefined ? 768 : params.size;
  if (typeof size !== "number" || !Number.isFinite(size) || !Number.isInteger(size) || size < 64 || size > 4096) {
    return { ok: false, error: "size must be an integer between 64 and 4096." };
  }
  const tagRaw = params.tag === undefined ? "view" : params.tag;
  const tagRes = assertSafeName(tagRaw, "tag");
  if (!tagRes.ok) return tagRes;
  return { ok: true, value: { views, size, tag: tagRes.value } };
}

export function validateWslPath(value: unknown): ValidationResult<string> {
  const s = validateNonEmptyString(value, "wslMeshPath");
  if (!s.ok) return s;
  if (!s.value.startsWith("/")) {
    return { ok: false, error: "wslMeshPath must be an absolute POSIX/WSL path starting with '/'." };
  }
  return s;
}

export function validateOllamaUrl(value: unknown): ValidationResult<string> {
  const s = validateNonEmptyString(value, "ollama");
  if (!s.ok) return s;
  try {
    const parsed = new URL(s.value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "ollama URL must use http or https." };
    }
    return { ok: true, value: s.value };
  } catch {
    return { ok: false, error: "ollama URL is malformed." };
  }
}

export function parseVerdict(stdout: string): JuryVerdict {
  const lines = stdout.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
  const last = lines.pop();
  if (!last) return {};
  try {
    const parsed: unknown = JSON.parse(last);
    if (!isPlainObject(parsed)) return {};
    const out: JuryVerdict = {};
    if (typeof parsed.verdict === "string") out.verdict = parsed.verdict;
    if (typeof parsed.passes === "number" && Number.isFinite(parsed.passes)) out.passes = parsed.passes;
    if (typeof parsed.of === "number" && Number.isFinite(parsed.of)) out.of = parsed.of;
    if (typeof parsed.canary === "string") out.canary = parsed.canary;
    if (Array.isArray(parsed.jurors)) {
      out.jurors = parsed.jurors.filter(isPlainObject).map((j) => ({
        model: typeof j.model === "string" ? j.model : "unknown",
        pass: typeof j.pass === "boolean" ? j.pass : null,
        issues: Array.isArray(j.issues) ? j.issues.map((x) => String(x)) : [],
        error: typeof j.error === "string" ? j.error : undefined,
        raw: typeof j.raw === "string" ? j.raw : undefined,
      }));
    }
    return out;
  } catch {
    return {};
  }
}

export function buildPlacementPayload(
  roleMap: Record<string, string>,
  roleRotations: Record<string, AxisDegStep[]>,
  weapons: unknown[] = [],
) {
  return {
    format: "sprite-motion.placement",
    version: 4,
    space: "gltf-y-up",
    roleMap,
    pose: { space: "world-axis-delta", roleRotations },
    weapons,
  };
}
