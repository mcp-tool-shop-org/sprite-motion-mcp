import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

// The operator controls the root and owns its contents. Never follow file
// aliases below it, including a dangling link in a future output path.
export class Workspace {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(name: string, kind: "directory" | "input" | "output") {
    const rel = relative(this.root, resolve(this.root, name));
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep) || (!rel && kind !== "directory")) {
      throw new Error("Path must stay inside SPRITE_MOTION_WORKDIR");
    }
    let current = this.root;
    const parts = rel ? rel.split(sep) : [];
    for (const [index, part] of parts.entries()) {
      if (/[:\\]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) {
        throw new Error("Invalid workspace filename");
      }
      current = join(current, part);
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) {
        if (kind === "input") throw new Error("Missing workspace input");
        continue;
      }
      const directory = index < parts.length - 1 || kind === "directory";
      if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
        throw new Error("Expected an ordinary workspace directory or unlinked regular file");
      }
    }
    return current;
  }

  directory(name: string) {
    return this.path(name, "directory");
  }

  output(name: string, extension = ".glb") {
    if (extname(name).toLowerCase() !== extension) throw new Error("Expected " + extension + " output");
    return this.path(name, "output");
  }

  private header(name: string, signatures: Record<string, number[]>) {
    const signature = signatures[extname(name).toLowerCase()];
    if (!signature) throw new Error("Expected workspace asset of type " + Object.keys(signatures).join(", "));
    const file = this.path(name, "input");
    const fd = openSync(file, "r");
    try {
      const bytes = Buffer.alloc(signature.length);
      if (readSync(fd, bytes) !== bytes.length || !bytes.equals(Buffer.from(signature))) {
        throw new Error("Invalid workspace asset signature");
      }
    } finally {
      closeSync(fd);
    }
    return file;
  }

  mesh(name: string) {
    return this.header(name, { ".glb": [0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0] });
  }

  image(name: string) {
    const jpeg = [0xff, 0xd8, 0xff];
    return this.header(name, { ".png": [137, 80, 78, 71, 13, 10, 26, 10], ".jpg": jpeg, ".jpeg": jpeg });
  }

  placement(name: string) {
    if (extname(name).toLowerCase() !== ".json") throw new Error("Expected JSON placement");
    const file = this.path(name, "input");
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        data.format === "sprite-motion.placements" || "characters" in data) {
      throw new Error("Expected a single character placement");
    }
    return file;
  }

  views(name: string, tag: string, count: number) {
    const dir = this.directory(name);
    for (let i = 0; i < count; i++) this.output(join(dir, tag + "_" + i + ".png"), ".png");
    this.output(join(dir, "_" + tag + "_strip.png"), ".png");
    return dir;
  }

  wslMesh(name: string) {
    const windows = process.platform === "win32";
    if (windows && !/^\/mnt\/[a-z]\//.test(name)) throw new Error("Expected a mounted workspace drive");
    const file = this.mesh(windows ? name[5] + ":/" + name.slice(7) : name);
    const stem = file.slice(0, -4);
    this.output(stem + "_skeleton.fbx", ".fbx");
    this.output(stem + "_skin.fbx", ".fbx");
    this.output(stem + "_rigged.glb");
    return windows ? "/mnt/" + file[0].toLowerCase() + file.slice(2).replaceAll("\\", "/") : file;
  }
}
