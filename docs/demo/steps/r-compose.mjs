export default async (p, shot, ctx, { startRec, stopRec, click, moveTo }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await shot("home");
  await click(p.getByText("fix/tide-timezone").first()); await p.waitForTimeout(1200);
  await p.mouse.move(900, 600);
  await startRec("compose"); await p.waitForTimeout(600);
  const box = p.getByLabel("Prompt for claude"); await click(box);
  await p.keyboard.type("Tide times show in the wrong timezone for harbours abroad. Fix it and add a test.", { delay: 26 });
  await p.waitForTimeout(400); await click(p.getByRole("button", { name: "Send" }));
  await p.getByRole("button", { name: "Allow", exact: true }).waitFor({ timeout: 40000 });
  await p.waitForTimeout(1500); await stopRec(); await shot("thread-approval");
};
