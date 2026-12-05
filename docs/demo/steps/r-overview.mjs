export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await startRec("overview"); await p.waitForTimeout(500);
  await click(p.getByRole("button", { name: /^Overview/ }).first()); await p.waitForTimeout(3500);
  await stopRec(); await shot("overview");
  await click(p.getByRole("button", { name: /^Usage/ }).first()); await p.waitForTimeout(1000); await shot("usage");
};
