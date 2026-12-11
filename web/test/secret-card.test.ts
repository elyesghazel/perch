import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { SecretRequestMeta } from "../src/protocol.ts";
import { answerRequest, blankValues, isCodeField, secretOutcome, secretPanes, secretsOf, timeLeft, waitingSecrets } from "../src/secret-view.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const key: SecretRequestMeta = {
  id: 1,
  agent: "a-1",
  pane: 4,
  fields: [{ name: "api_key", label: "Staging API key" }],
  reason: "to deploy",
  created_ms: 10,
  expires_ms: 600_010,
};
const login: SecretRequestMeta = {
  id: 2,
  agent: "a-2",
  fields: [
    { name: "user", label: "User name" },
    { name: "otp", label: "Authenticator" },
  ],
  reason: "to sign in",
  created_ms: 20,
  expires_ms: 30_020,
};

test("requests are listed newest first, per thread, and none while unknown", () => {
  assert.deepEqual(waitingSecrets(null), []);
  assert.deepEqual(waitingSecrets([key, login]).map((s) => s.id), [2, 1]);
  assert.deepEqual(secretsOf([key, login], "a-1").map((s) => s.id), [1]);
  assert.deepEqual(secretsOf([key, login], undefined), []);
  assert.deepEqual([...secretPanes([key, login])], [4]);
});

test("an answer sends exactly the fields asked for, each one filled", () => {
  assert.deepEqual(blankValues(login), { user: "", otp: "" });
  assert.deepEqual(answerRequest(login, { user: "me" }), { error: "Fill in Authenticator, or decline." });
  assert.deepEqual(answerRequest(key, { api_key: "k", other: "x" }), {
    req: { op: "secret_answer", id: 1, values: { api_key: "k" } },
  });
});

test("one-time code fields are recognised for the phone's code autofill", () => {
  assert.ok(isCodeField({ name: "otp", label: "Authenticator" }));
  assert.ok(isCodeField({ name: "x", label: "2FA code" }));
  assert.ok(isCodeField({ name: "sms_code", label: "From the text" }));
  assert.ok(!isCodeField({ name: "api_key", label: "Staging API key" }));
  assert.ok(!isCodeField({ name: "password", label: "Encoded password" }));
});

test("the time left and a daemon answer read for people", () => {
  assert.equal(timeLeft(key, 10), "10 min left");
  assert.equal(timeLeft(login, 0), "under a minute left");
  assert.equal(timeLeft(login, 40_000), "expired");
  assert.equal(secretOutcome({ Ok: { ok: true } }), null);
  assert.equal(secretOutcome({ Ok: { ok: false, error: "no secret request 1 waiting" } }), "no secret request 1 waiting");
  assert.equal(secretOutcome({ Err: "gone" }), "gone");
});

test("the kit's secret input is masked and never filled, kept or spellchecked", () => {
  const form = read("../src/ui/form.tsx");
  const input = form.slice(form.indexOf("export function SecretInput"), form.indexOf("/** Choices under a field"));
  assert.ok(input.includes('type="password"'));
  assert.ok(input.includes('autoComplete={code ? "one-time-code" : "off"}'));
  assert.ok(input.includes("spellCheck={false}"));
  assert.ok(input.includes('autoCapitalize="off"'));
  assert.ok(input.includes('autoCorrect="off"'));
  // The props that would undo it can't be passed.
  assert.match(input, /Omit<ComponentPropsWithRef<"input">, "type" \| "autoComplete" \| "spellCheck" \| "autoCapitalize" \| "autoCorrect">/);
  assert.ok(input.indexOf("{...rest}") < input.indexOf('type="password"'), "rest comes first, the mask wins");
});

test("the card uses the kit, shows the agent's words as text and empties the inputs before sending", () => {
  const card = read("../src/secrets.tsx");
  assert.ok(!/<input\b/.test(card), "no raw input: the kit's SecretInput");
  assert.ok(card.includes("<SecretInput"));
  assert.ok(!card.includes("dangerouslySetInnerHTML"));
  assert.ok(card.includes("{visible(field.label)}") && card.includes("{visible(request.reason)}"));
  assert.ok(!/console\.|localStorage|sessionStorage/.test(card), "nothing typed is logged or kept");
  const submit = card.slice(card.indexOf("async function submit"), card.indexOf("async function decline"));
  assert.ok(submit.indexOf("setValues(blankValues(request))") < submit.indexOf("await send("), "cleared before it is sent");
  const decline = card.slice(card.indexOf("async function decline"));
  assert.ok(decline.indexOf("setValues(blankValues(request))") < decline.indexOf("await send("));
  assert.ok(card.includes('variant="primary"') && card.includes('variant="deny"'));
});

test("the card shows in the inbox and in its thread, only from the daemon's list", () => {
  const app = read("../src/App.tsx");
  assert.ok(app.includes('case "secrets":'));
  assert.match(app, /case "proposals":\s*setProposals\(message\.proposals\);\s*break;\s*case "secrets":\s*setSecrets\(message\.secrets\);\s*break;/);
  assert.ok(app.includes("<SecretCard"));
  const needs = read("../src/needs-you.ts");
  assert.ok(needs.includes("if (carded.has(pane.id) || asking.has(pane.id)) continue;"), "the card replaces the plain item");
  assert.ok(app.includes("const inboxCount = needs.length;"), "a card counts once, not as card and item");
  const agent = read("../src/agent.tsx");
  assert.ok(agent.includes("host.secrets?.of(agent.id).map("));
  assert.ok(agent.includes("inThread"));
});

test("the card renders masked fields, plain text and both buttons at phone width", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  try {
    const { SecretCard } = await server.ssrLoadModule("/src/secrets.tsx");
    const request: SecretRequestMeta = {
      ...login,
      reason: "<img src=x onerror=alert(1)> sign in",
      fields: [
        { name: "user", label: "<b>User</b>" },
        { name: "otp", label: "2FA code" },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(SecretCard, { request, thread: "Deploy", live: true, send: async () => ({ Ok: { ok: true } }) }),
    );
    assert.equal(html.match(/type="password"/g)?.length, 2, html);
    assert.ok(html.includes('autoComplete="off"') || html.includes('autocomplete="off"'), html);
    assert.ok(/autocomplete="one-time-code"/i.test(html), html);
    assert.equal(html.match(/spellcheck="false"/gi)?.length, 2, html);
    assert.ok(!/<img|<b>/.test(html), "the agent's words are text");
    assert.ok(html.includes("&lt;b&gt;User&lt;/b&gt;"));
    assert.ok(html.includes(">Submit<") && html.includes(">Decline<"));
    assert.ok(!/value="[^"]+"/.test(html.replace(/type="submit"/g, "")), "no value is rendered");
  } finally {
    await server.close();
  }
  // Phone width: the fields take the card's width, the buttons wrap.
  const css = read("../src/styles.css");
  assert.match(css, /\.secret-form \.k-input \{\s*width: 100%;\s*min-width: 0;/);
  assert.match(css, /\.actions \{\s*display: flex;\s*flex-wrap: wrap;/);
});
