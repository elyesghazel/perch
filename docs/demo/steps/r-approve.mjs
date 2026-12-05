export default async (p, shot, ctx, { startRec, stopRec, controls }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(2000);
  await shot("inbox");
  await startRec("approve"); await p.waitForTimeout(1200);
  const card = p.locator("*:has(> * :text('npm test'))").filter({ has: p.getByRole("button", { name: "Open" }) }).last();
  let open = card.getByRole("button", { name: "Open" });
  if (!(await open.count())) open = p.getByRole("button", { name: "Open" }).first();
  await open.first().tap(); await p.waitForTimeout(1500);
  const allow = p.getByRole("button", { name: "Allow", exact: true });
  await allow.scrollIntoViewIfNeeded(); await p.waitForTimeout(700);
  await allow.tap();
  await p.getByText("Ready to commit").waitFor({ timeout: 20000 }); await p.waitForTimeout(800);
  await p.mouse.wheel(0, 2000).catch(() => {}); await p.waitForTimeout(1200);
  await stopRec(); await shot("done");
};
