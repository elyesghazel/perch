export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await click(p.getByText("fix/tide-timezone").first()); await p.waitForTimeout(1500);
  await startRec("ship"); await p.waitForTimeout(500);
  await click(p.getByRole("button", { name: "Open diff" })); await p.waitForTimeout(1600);
  await shot("diff");
  const msg = p.getByLabel("Commit message"); await click(msg); await p.keyboard.press("Control+a");
  await p.keyboard.type("fix: show tide times in the harbour's timezone", { delay: 22 }); await p.waitForTimeout(300);
  await click(p.getByRole("button", { name: "Commit", exact: true }).last()); await p.waitForTimeout(1800);
  await click(p.getByRole("button", { name: "Push", exact: true }).last()); await p.getByRole("button", { name: /Open a pull request/ }).waitFor(); await p.waitForTimeout(900);
  await click(p.getByRole("button", { name: /Open a pull request/ }).last()); await p.waitForTimeout(1200);
  await click(p.getByRole("button", { name: "Create PR", exact: true }).last());
  await p.getByText(/pull\/14/).first().waitFor({ timeout: 15000 }); await p.waitForTimeout(1500);
  await stopRec(); await shot("pr");
};
