export default async (p, shot, ctx, { startRec, stopRec, click }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await click(p.getByText("fix/tide-timezone").first()); await p.waitForTimeout(1200);
  const close = p.getByRole("button", { name: "Close diff" }); if (await close.count()) { await click(close); await p.waitForTimeout(600); }
  await startRec("room"); await p.waitForTimeout(500);
  const box = p.getByLabel("Prompt for claude").first(); await click(box);
  await p.keyboard.type("@reviewer check the last commit", { delay: 30 }); await p.waitForTimeout(300); await p.keyboard.press("Escape").catch(()=>{});
  await click(p.getByRole("button", { name: "Send" }).first());
  await p.getByText("cache one per timezone").first().waitFor({ timeout: 20000 }); await p.waitForTimeout(1500);
  await click(box); await p.keyboard.type("Cache the formatter like the reviewer said, then ask them to look again.", { delay: 22 });
  await click(p.getByRole("button", { name: "Send" }).first());
  await p.getByText("Ship it").first().waitFor({ timeout: 30000 }); await p.waitForTimeout(2000);
  await stopRec(); await shot("room");
};
