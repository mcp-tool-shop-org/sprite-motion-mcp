/** Keep one Blender process and at most one jury in flight per roster.
 * Wait before launching the next jury, so a slow endpoint applies backpressure.
 * Catch errors immediately and preserve input order in the returned report.
 */
export async function runRoster<T extends { name: string }>(
  rows: T[],
  prepare: (row: T) => Promise<void>,
  judge: (row: T) => Promise<string>,
): Promise<string[]> {
  const reports: string[] = [];
  let pending: Promise<void> = Promise.resolve();
  for (const [index, row] of rows.entries()) {
    try {
      await prepare(row);
    } catch (error) {
      reports[index] = "  [SKIP] " + row.name + ": " + String(error).slice(-160);
      continue;
    }
    await pending;
    pending = (async () => {
      try {
        reports[index] = await judge(row);
      } catch (error) {
        reports[index] = "  [ERR] " + row.name + ": " + String(error).slice(-160);
      }
    })();
  }
  await pending;
  return reports;
}
