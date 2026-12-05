export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await startRec("watch"); await p.waitForTimeout(500);
  await click(p.getByText("nightly tests").last()); await p.waitForTimeout(1500);
  await shot("watcher");
  await click(p.getByRole("button", { name: "Run now" })); await p.waitForTimeout(6000);
  await stopRec(); await shot("watcher-ran");
  await click(p.getByText("All watchers")); await p.waitForTimeout(1200); await shot("watchers");
};
