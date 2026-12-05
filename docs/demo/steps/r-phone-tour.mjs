export default async (p, shot, ctx, { startRec, stopRec }) => {
  await p.goto("http://127.0.0.1:7979/"); await p.waitForTimeout(1500);
  await startRec("phone-tour"); await p.waitForTimeout(1200);
  for (const tab of ["Overview", "Watchers", "Agents"]) { await p.getByRole("button", { name: tab, exact: true }).tap().catch(e => console.log(e.message.split("\n")[0])); await p.waitForTimeout(1600); await shot("tab-" + tab); }
  await stopRec();
};
