export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await click(p.getByText("fix/tide-timezone").first()); await p.waitForTimeout(1200);
  await startRec("swarm"); await p.waitForTimeout(500);
  const box = p.getByLabel("Prompt for claude").first(); await click(box);
  await p.keyboard.type("Split the review: one agent per file, then merge their notes.", { delay: 28 });
  await click(p.getByRole("button", { name: "Send" }).first());
  await p.getByText("None of them blocks the merge").first().waitFor({ timeout: 40000 }); await p.waitForTimeout(2200);
  await stopRec(); await shot("swarm");
};
