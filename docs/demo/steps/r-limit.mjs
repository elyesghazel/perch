export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await click(p.getByText("swell").first()); await p.waitForTimeout(1200);
  await startRec("limit"); await p.waitForTimeout(1200);
  await click(p.getByRole("button", { name: "Continue on Codex" }), 500);
  await p.getByText("Continued from Claude").first().waitFor({ timeout: 30000 }); await p.waitForTimeout(2000);
  await stopRec(); await shot("continued");
};
