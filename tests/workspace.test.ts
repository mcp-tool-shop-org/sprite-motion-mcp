import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Workspace } from "../src/workspace.js";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workspace-"));
  roots.push(root);
  return { root, files: new Workspace(root) };
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("anchors new directories and checks every existing output component", () => {
  const { root, files } = fixture();
  expect(files.directory(".")).toBe(root);
  expect(files.views("new", "side", 3)).toBe(join(root, "new"));
  expect(files.output("next.glb")).toBe(join(root, "next.glb"));
  expect(() => files.output("next.txt")).toThrow(/output/);
  expect(() => files.directory(root + "-other")).toThrow(/WORKDIR/);
  expect(() => files.directory("nul")).toThrow(/filename/);
  writeFileSync(join(root, "existing.glb"), "pending");
  expect(files.output("existing.glb")).toBe(join(root, "existing.glb"));
  linkSync(join(root, "existing.glb"), join(root, "second.glb"));
  expect(() => files.output("second.glb")).toThrow(/regular/);
  symlinkSync(root, join(root, "shortcut"), "junction");
  expect(() => files.views("shortcut", "front", 1)).toThrow(/directory/);
});

it("recognizes staged headers and validates a single placement", () => {
  const { root, files } = fixture();
  const mesh = join(root, "rig.glb");
  writeFileSync(mesh, Buffer.from([103,108,84,70,2,0,0,0]));
  expect(files.mesh(mesh)).toBe(mesh);
  const wsl = process.platform === "win32" ? "/mnt/" + mesh[0].toLowerCase() + mesh.slice(2).replaceAll("\\", "/") : mesh;
  expect(files.wslMesh(wsl)).toBe(wsl);
  writeFileSync(join(root, "a.jpg"), Buffer.from([255,216,255]));
  expect(files.image("a.jpg")).toBe(join(root, "a.jpg"));
  expect(() => files.image("rig.glb")).toThrow(/type/);
  expect(() => files.image("missing.png")).toThrow(/Missing/);
  writeFileSync(join(root, "bad.png"), "");
  expect(() => files.image("bad.png")).toThrow(/signature/);
  expect(() => files.placement("a.jpg")).toThrow(/JSON/);
  const file = join(root, "pose.json");
  writeFileSync(file, JSON.stringify({ characters: [] }));
  expect(() => files.placement(file)).toThrow(/single/);
  writeFileSync(file, JSON.stringify({ format: "sprite-motion.placement" }));
  expect(files.placement("pose.json")).toBe(file);
});
