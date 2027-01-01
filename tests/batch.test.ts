import { expect, it } from "vitest";
import { runRoster } from "../src/batch.js";

it("overlaps one jury with one build and drains both before returning", async () => {
  const trace: string[] = [];
  let ready!: () => void;
  const secondBuild = new Promise<void>(resolve => { ready = resolve; });
  let judging = 0;
  let peak = 0;
  const result = await runRoster(["a", "b", "c"].map(name => ({ name })), async ({ name }) => {
    trace.push("build " + name);
    if (name === "b") ready();
  }, async ({ name }) => {
    trace.push("judge " + name);
    peak = Math.max(peak, ++judging);
    if (name === "a") await secondBuild;
    await Promise.resolve();
    trace.push("done " + name);
    judging--;
    return name;
  });
  expect(trace.slice(0, 4)).toEqual(["build a", "judge a", "build b", "done a"]);
  expect([peak, judging]).toEqual([1, 0]);
  expect(result).toEqual(["a", "b", "c"]);
});

it("skips failed builds, reports jury errors and continues in roster order", async () => {
  const judged: string[] = [];
  const reports = await runRoster([{ name: "a" }, { name: "b" }, { name: "c" }], async row => {
    if (row.name === "b") throw new Error("incomplete");
  }, async row => {
    judged.push(row.name);
    if (row.name === "a") throw new Error("offline");
    return "PASS";
  });
  expect(judged).toEqual(["a", "c"]);
  expect(reports).toEqual([expect.stringContaining("[ERR] a"), expect.stringContaining("[SKIP] b"), "PASS"]);
});
