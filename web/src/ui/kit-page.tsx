// The kit's reference page (#109): every token and component, dark and light.
// Dev builds serve it at /kit; `npm run kit` writes the static copy in
// docs/design/kit.html. Phone sizes apply to the whole page when it is narrow.

import type { ReactNode } from "react";
import { Icon, Logo, ProviderMark } from "../icons.tsx";
import {
  CallAction, CallConfirm, CallOrb, CallPanel, CallPill, AccountDot, ActivityRow, CardHead, FeedRow, GroupRow, ListCard, ListHead, MeterGroup, MeterRow, NavTabs, NeedCard, ProgressBar, ProviderAvatar,
  MachinePill, ProviderCard, CopyField, SectionLabel, SideAction, StatusTag, TaskRow, ThreadRow,
  Badge, Button, ButtonLink, Card, Checkbox, Chip, Count, Dialog, EmptyState, Field, IconButton, Input, Kbd, KeyButton, LinkButton, ListRow, LongPath, Menu, RowButton, Swatch,
  MenuHead, MenuItem, MenuNote, MenuSeparator, Popover, Pressable, Sheet, RadioCard, RingAvatar, ThemeCard, ThemeGrid, RowStatus, Segmented, Select, SettingRow,
  SettingsGroup, ErrorText, Loading, Note, Skeleton, Slider, SwitchRow, Tabs, Tag, Textarea, Toggle, Tooltip, Banner, ToastStack, Toasts, toast, MenuButton, MenuCheck, MenuLabel, PaneRail, PaneStrip,
  Disclosure, FieldRow, Panel, CodeBlock, SearchField, FormDialog, FormSection, NumberInput, Suggestions, ToggleField, ImageThumbnail, WorkedRow, SecretInput,
} from "./index.ts";
import tokens from "./tokens.css?raw";

const noop = () => {};

/** Every custom property tokens.css declares, with its first (dark) value. */
function declared(css: string): [string, string][] {
  const found = new Map<string, string>();
  for (const [, name, value] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
    if (!found.has(name)) found.set(name, value.replace(/\s+/g, " ").trim());
  }
  return [...found];
}

const isColour = (value: string) => /^(#|rgb|hsl|color-mix)/.test(value);

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="kit-s">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="kit-line">
      <span className="faint">{label}</span>
      {children}
    </div>
  );
}

function Tokens() {
  const all = declared(tokens);
  return (
    <>
      <Section title="Colour">
        <div className="kit-grid">
          {all.filter(([, v]) => isColour(v)).map(([name]) => (
            <div key={name} className="kit-swatch">
              <i style={{ background: `var(${name})` }} />
              <code>{name}</code>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Text">
        <div className="kit-type">
          <p className="kit-t-h">Heading - --w-h, --t-h</p>
          <p className="kit-t-read">Reading text, chat and thread titles - --w-body, --fs-read</p>
          <p className="kit-t-row">Row title, label, button - --w-m, --fs-read</p>
          <p>Body and controls - --w-body, --fs</p>
          <p className="kit-t-meta">Secondary meta - --text-2, --fs-s</p>
          <p className="kit-t-meta faint">Faint meta, the 12px floor - --text-3, --fs-s</p>
        </div>
      </Section>
      <Section title="Type, spacing, radii, shadows, motion, layers">
        <div className="kit-grid wide">
          {all.filter(([, v]) => !isColour(v)).map(([name, value]) => (
            <div key={name} className="kit-token">
              <code>{name}</code>
              <span className="faint">{value}</span>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

function Components({ id }: { id: string }) {
  return (
    <>
      <Section title="Button">
        {(["primary", "secondary", "quiet", "deny", "danger"] as const).map((v) => (
          <Line key={v} label={v === "quiet" ? "quiet (ghost)" : v}>
            <Button variant={v}>Save</Button>
            <Button variant={v} size="small">Small</Button>
            <Button variant={v} disabledReason="Needs full access">Disabled</Button>
            <Button variant={v} loading>Loading</Button>
          </Line>
        ))}
        <Line label="link">
          <ButtonLink href="#kit">Download</ButtonLink>
        </Line>
        <Line label="link button">
          <span>Started by <LinkButton>the parent thread</LinkButton>.</span>
          <LinkButton quiet>Manage</LinkButton>
        </Line>
      </Section>
      <Section title="Home call">
        <Line label="pill">
          <CallPill time="01:12" muted={false} onOpen={noop} onMute={noop} onEnd={noop} />
          <CallPill time="01:12" muted speaking onOpen={noop} onMute={noop} onEnd={noop} />
        </Line>
        <Line label="ring">
          <CallOrb state="speaking" />
          <CallOrb state="listening" />
          <CallOrb state="quiet" />
        </Line>
        <Line label="action">
          <CallAction line={{ id: 1, who: "Action", text: "Started", title: "Fix queue tests", where: "app", started: { pane: 1, agent: "a" } }} onOpen={noop} />
          <CallAction line={{ id: 2, who: "Action", text: "Allowed", title: "Bash", where: "Review the diff" }} />
        </Line>
        <div className="kit-call">
          <CallPanel layout="dock" time="01:12" muted={false} speaker onSpeaker={noop} state="listening" status="Waiting for your answer"
            onMute={noop} onEnd={noop} onMinimise={noop} onUndo={noop} onOpen={noop}
            lines={[
              { id: 1, who: "You", text: "What finished?" },
              { id: 2, who: "Action", text: "Started", title: "Fix queue tests", where: "app", started: { pane: 1, agent: "a" } },
              { id: 3, who: "Home", text: "The queue tests are running. Shall I watch CI too?" },
            ]}
            confirm={<CallConfirm code="perch watch ci" note="Say yes or no, or tap."
              actions={<><Button>Deny</Button><Button variant="primary">Allow</Button></>}>Home wants to run <b>Bash</b></CallConfirm>} />
        </div>
      </Section>
      <Section title="Icon button and chip">
        <Line label="icon button">
          <IconButton label="Search"><Icon name="search" /></IconButton>
          <IconButton label="Search" disabledReason="Nothing to search"><Icon name="search" /></IconButton>
          <IconButton label="Search" loading />
          <IconButton label="More" size="small" aria-expanded><Icon name="more" /></IconButton>
        </Line>
        <Line label="primary / round">
          <IconButton variant="primary" label="Send"><Icon name="arrowUp" /></IconButton>
          <IconButton variant="primary" label="Send" disabledReason="Type something first"><Icon name="arrowUp" /></IconButton>
          <IconButton variant="primary" round label="Stop"><Icon name="stop" /></IconButton>
        </Line>
        <Line label="chip / picker">
          <Chip aria-expanded={false}><Icon name="folder" /><b>Folder</b></Chip>
          <Chip aria-expanded>Open</Chip>
          <Chip disabledReason="Pick a folder first">Disabled</Chip>
          <Chip loading>Loading</Chip>
        </Line>
      </Section>
      <Section title="Fields">
        <Line label="input">
          <Input aria-label="Name" placeholder="Name" />
          <Input aria-label="Invalid" aria-invalid defaultValue="Not a path" />
          <Input aria-label="Disabled" disabled title="Needs full access" placeholder="Disabled" />
          <Input aria-label="Loading" aria-busy readOnly defaultValue="Loading" />
          <SearchField aria-label="Search" placeholder="Search" />
          <SearchField large aria-label="Find in past threads" placeholder="Words to find" />
        </Line>
        <Line label="field">
          <Field label="Thread title" hint="Shown in the sidebar and the pane head">
            <Input defaultValue="Fix the login redirect" />
          </Field>
        </Line>
        <Line label="secret">
          <Field label="Staging API key">
            <SecretInput placeholder="Paste the key" />
          </Field>
          <Field label="2FA code">
            <SecretInput code inputMode="numeric" />
          </Field>
          <SecretInput aria-label="Disabled secret" disabled title="Needs full access" />
        </Line>
        <Line label="textarea">
          <Textarea aria-label="Notes" placeholder="Notes" />
          <Textarea aria-label="Disabled notes" disabled title="Needs full access" placeholder="Disabled" />
        </Line>
        <Line label="bare input (inside a box the screen draws)">
          <span className="dlg-in"><Input bare aria-label="Path" placeholder="output/report.pdf" /><Button size="small">Open</Button></span>
        </Line>
        <Line label="slider">
          <Slider aria-label="Size" min={0} max={10} defaultValue={4} />
          <Slider aria-label="Disabled size" min={0} max={10} defaultValue={7} disabled title="Needs full access" />
        </Line>
        <Line label="progress">
          <ProgressBar value={3} max={5} label="Plan" />
          <ProgressBar value={5} max={5} tone="ok" label="Done" />
          <ProgressBar value={70} tone="warn" label="Warm" />
          <ProgressBar value={0} indeterminate label="Checking" />
        </Line>
        <Line label="select">
          <Select aria-label="Size" defaultValue="">
            <option value="">Default</option>
            <option value="13">13 px</option>
            <option value="14">14 px</option>
            <option value="15" disabled>15 px (unavailable)</option>
            <option value="16">16 px</option>
          </Select>
          <Select aria-label="Start new workspaces with" defaultValue="shell">
            <optgroup label="Terminal"><option value="shell">shell</option></optgroup>
            <optgroup label="Agents">
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
            </optgroup>
          </Select>
          <Select aria-label="Disabled size" disabled title="Needs full access"><option>Disabled</option></Select>
          <Select aria-label="Loading size" aria-busy><option>Loading</option></Select>
        </Line>
        <Line label="toggle">
          <Toggle aria-label="On" defaultChecked />
          <Toggle aria-label="Off" />
          <Toggle aria-label="Disabled" disabled title="Needs full access" />
          <Toggle aria-label="Loading" aria-busy />
        </Line>
        <Line label="checkbox">
          <Checkbox aria-label="On" defaultChecked />
          <Checkbox aria-label="Off" />
          <Checkbox aria-label="Disabled" disabled title="Needs full access" />
        </Line>
        <Line label="segmented">
          <Segmented size="small" label="Small" value="b" options={[{ value: "a", label: "Low" }, { value: "b", label: "Medium" }, { value: "c", label: "High" }]} onChange={noop} />
          <Segmented label="Density" value="a" options={[{ value: "a", label: "Comfortable" }, { value: "b", label: "Compact" }]} onChange={noop} />
          <Segmented label="Disabled" value="a" disabled options={[{ value: "a", label: "Full" }, { value: "b", label: "View" }]} onChange={noop} />
        </Line>
        <Line label="number (no spinner)">
          <NumberInput aria-label="Minutes" min={1} max={1440} unit="min" value={60} onValue={noop} />
          <NumberInput aria-label="Cost limit" min={1} value={undefined} placeholder="No limit" onValue={noop} />
          <NumberInput aria-label="Out of range" min={1} max={5} value={9} onValue={noop} />
        </Line>
        <FormSection title="Form section" note="A note under the section's fields.">
          <Field label="Repository" hint="Suggestions fill the field.">
            <Input defaultValue="octo/" />
            <Suggestions label="Suggested repositories">
              <Chip size="small">octo/demo</Chip>
              <Chip size="small">octo/notes</Chip>
            </Suggestions>
            <StatusTag tone="done" icon={<Icon name="check" />}>Found, readable</StatusTag>
          </Field>
          <FieldRow>
            <Field label="Agent preset">
              <Select><option>claude</option></Select>
            </Field>
            <Field label="Working folder">
              <Input className="mono" defaultValue="/srv/project" />
            </Field>
          </FieldRow>
          <ToggleField label="Toggle field" hint="Disabled watchers stay saved but do not run." checked onChange={noop} />
          <ToggleField label="Disabled toggle field" hint="A pull request always gets its own worktree." checked disabled onChange={noop} />
        </FormSection>
        <Disclosure title="Disclosure (closed)" summary="1 at a time · 60 min per run · 3 sub-agents">
          <Field label="Concurrent runs"><NumberInput value={1} onValue={noop} /></Field>
        </Disclosure>
        <Disclosure title="Disclosure (open)" summary="hidden while open" defaultOpen>
          <FieldRow>
            <Field label="Concurrent runs"><NumberInput min={1} max={5} value={1} onValue={noop} /></Field>
            <Field label="Minutes per run"><NumberInput min={1} max={1440} unit="min" value={60} onValue={noop} /></Field>
          </FieldRow>
        </Disclosure>
        <Disclosure title="Details" quiet>
          <Field label="Command or URL"><Input className="mono" defaultValue="npx server" /></Field>
        </Disclosure>
        <div className="set-opts">
          <RadioCard name={`${id}-radio`} title="Selected" checked onSelect={noop}>One sentence about this choice.</RadioCard>
          <RadioCard name={`${id}-radio`} title="Not selected" checked={false} onSelect={noop}>One sentence about this one.</RadioCard>
          <RadioCard name={`${id}-radio`} title="Disabled" checked={false} disabled>Not available yet.</RadioCard>
        </div>
        <ThemeGrid label="Theme">
          <ThemeCard name={`${id}-theme`} theme="perch" schemes={["dark", "light"]} title="Selected" hint="Dark and light" checked onSelect={noop} />
          <ThemeCard name={`${id}-theme`} theme="nord" schemes={["dark"]} title="One variant" hint="Dark only" checked={false} onSelect={noop} />
          <ThemeCard name={`${id}-theme`} theme="gruvbox" schemes={["dark", "light"]} title="Disabled" hint="Not available" checked={false} disabled onSelect={noop} />
        </ThemeGrid>
      </Section>
      <Section title="Activity rows">
        <WorkedRow title="Worked for 58s">
          <ActivityRow icon={<Icon name="term" />} title="Ran 2 commands" detail="npm test">
            <ActivityRow icon={<Icon name="term" />} title="Ran" detail="npm run build" />
            <ActivityRow icon={<Icon name="term" />} title="Ran" detail="npm test" />
          </ActivityRow>
        </WorkedRow>
        <ImageThumbnail name="screenshot.png" small
          fallback={<span className="image-thumb-fallback"><Icon name="file" />screenshot.png</span>} onClick={noop} />
        <ActivityRow quiet icon={<Icon name="brain" />} title="I need to check the page, so I'll send the web-fetch agent to look at it. The repo is new.">
          <div className="act-prose">The full thought opens here.</div>
        </ActivityRow>
        <ActivityRow icon={<Icon name="globe" />} title="Searched the web" detail="stealth-model Qwen4 hugging face" meta="1.8s">
          <pre>{'{ "query": "stealth-model Qwen4 hugging face" }'}</pre>
        </ActivityRow>
        <ActivityRow icon={<Icon name="file" />} title="Read" detail="…/web/src/agent.tsx" meta="0.1s" />
        <ActivityRow icon={<Icon name="term" />} title="Ran" detail="npm test" state="running" />
        <ActivityRow icon={<Icon name="term" />} title="Ran" detail="cargo build" state="failed" meta="12.4s">
          <pre>error[E0308]: mismatched types</pre>
        </ActivityRow>
        <ActivityRow icon={<Icon name="file" />} title="Bash" detail="touch notes.txt" badge={<Badge tone="ok">Allowed</Badge>} data-request="r1">
          <pre>touch notes.txt</pre>
        </ActivityRow>
        <ActivityRow icon={<Icon name="users" />} title="Inspect Hugging Face repo page" sub="Running · web-fetch" state="running" meta="2s" />
      </Section>
      <Section title="Tabs, popover, menu, tooltip">
        <Tabs label="Views" value="a" tabs={[{ value: "a", label: "Thread" }, { value: "b", label: "Changes" }]} onChange={noop} />
        <div className="kit-float">
          <Menu label="Thread actions">
            <MenuItem><Icon name="search" />Find</MenuItem>
            <MenuItem disabledReason="Nothing to copy">Copy</MenuItem>
            <MenuSeparator />
            <MenuItem danger>Delete</MenuItem>
          </Menu>
          <Popover>
            <MenuLabel>Popover</MenuLabel>
            <MenuItem loading>Loading</MenuItem>
          </Popover>
          <Popover role="listbox" aria-label="Permission mode">
            <MenuHead><Icon name="search" />Filter, or a full path</MenuHead>
            <MenuLabel>Permission mode</MenuLabel>
            <MenuItem role="option" icon={<Icon name="shield" />} note="Ask before edits and commands" end="default" checked>Ask</MenuItem>
            <MenuItem role="option" icon={<Icon name="bolt" />} note="Works in the folder, asks to go beyond it">Auto</MenuItem>
            <MenuSeparator />
            <MenuNote className="faint"><kbd>Shift</kbd><kbd>Tab</kbd> cycles the modes.</MenuNote>
          </Popover>
          <Menu label="Helpers">
            <MenuItem>Collapse all helpers</MenuItem>
            <MenuSeparator />
            <MenuLabel>Helpers</MenuLabel>
            <MenuItem><StatusTag tone="need" icon={<Icon name="needCircle" />} />api-docs<span className="r">open</span></MenuItem>
            <MenuSeparator />
            <MenuCheck checked>Expand when it needs me</MenuCheck>
            <MenuCheck checked={false}>Unchecked item</MenuCheck>
          </Menu>
        </div>
        <Line label="menu button">
          <MenuButton label="New automation" variant="primary" content={<><Icon name="plus" />New automation</>}>
            {(close) => <MenuItem onClick={close}><Icon name="clock" />New schedule</MenuItem>}
          </MenuButton>
          <MenuButton chip label="Helpers: 3, 1 needs you" content={<><Icon name="panelRight" /><b>Helpers 3</b><StatusTag tone="need">· 1 needs you</StatusTag></>}>
            {(close) => <MenuItem onClick={close}>Collapse all helpers</MenuItem>}
          </MenuButton>
          <MenuButton above variant="quiet" label="More for the box" content={<Icon name="more" />}>
            {(close) => <MenuItem onClick={close}>Stash draft</MenuItem>}
          </MenuButton>
        </Line>
        <Line label="tooltip (hover or focus)">
          <Tooltip text="Opens the palette"><Button>Hover me</Button></Tooltip>
        </Line>
      </Section>
      <Section title="Folded panes (#238)">
        <div className="kit-strips">
          <PaneStrip name="tests" state="Working" tone="work" icon={<Icon name="arc" className="k-spin" />} detail="cargo test usage" onExpand={noop} />
          <PaneStrip name="api-docs" state="Needs you" tone="need" icon={<Icon name="needCircle" />} detail="Allow Edit docs/usage.md?" onExpand={noop} />
          <PaneStrip name="chart-colours" state="Done" tone="done" icon={<Icon name="doneCircle" />} detail="All series pass 3:1 on both canvases." onExpand={noop} />
          <PaneStrip name="lint" state="Failed" tone="bad" icon={<Icon name="failCircle" />} onExpand={noop} />
        </div>
        <div className="kit-strips is-flat">
          <PaneStrip flat name="tests" state="Working" tone="work" icon={<Icon name="arc" className="k-spin" />} detail="cargo test usage" onExpand={noop} />
          <PaneStrip flat name="api-docs" state="Needs you" tone="need" icon={<Icon name="needCircle" />} onExpand={noop} />
          <PaneStrip flat name="chart-colours" state="Done" tone="done" icon={<Icon name="doneCircle" />} onExpand={noop} />
        </div>
        <div className="kit-strips is-rail">
          <PaneRail>
            <PaneStrip rail name="Make the upload test stop flaking on slow disks" state="Working" tone="work" icon={<Icon name="arc" className="k-spin" />} detail="cargo test usage" onExpand={noop} />
            <PaneStrip rail name="api-docs" state="Needs you" tone="need" icon={<Icon name="needCircle" />} detail="Allow Edit docs/usage.md?" onExpand={noop} />
            <PaneStrip rail name="chart-colours" state="Done" tone="done" icon={<Icon name="doneCircle" />} onExpand={noop} />
          </PaneRail>
        </div>
      </Section>
      <Section title="Dialog / sheet and toast">
        <div className="kit-stage">
          <Dialog label={`Example dialog ${id}`} onClose={noop}>
            <Card>A dialog; on a phone the same panel is a sheet.</Card>
          </Dialog>
        </div>
        <div className="kit-stage is-tall">
          <Dialog size="small" label={`Rename thread ${id}`} title="Rename thread" onClose={noop}>
            <div className="dialog-stack">
              <Field label="Thread title">
                <Input defaultValue="Fix the login redirect" />
              </Field>
              <div className="dialog-actions">
                <Button variant="quiet">Cancel</Button>
                <Button variant="primary">Rename</Button>
              </div>
            </div>
          </Dialog>
        </div>
        <div className="kit-stage is-tall">
          <Dialog size="small" label={`Close thread ${id}`} title="Close thread" onClose={noop}>
            <div className="dialog-stack">
              <p className="muted">Close claude?</p>
              <div className="dialog-actions">
                <Button variant="quiet">Cancel</Button>
                <Button variant="danger">Close thread</Button>
              </div>
            </div>
          </Dialog>
        </div>
        <div className="kit-stage is-sheet">
          <Sheet label={`Example sheet ${id}`} title="Pick a thread" onClose={noop}>
            <Pressable className="kit-sheet-row">Root thread</Pressable>
            <Pressable className="kit-sheet-row">A thread it started</Pressable>
          </Sheet>
        </div>
        <div className="kit-stage is-form">
          <FormDialog label={`New schedule ${id}`} title="New schedule" description="Start an agent with the same prompt at a set time."
            submit="Create schedule" onSubmit={noop} onCancel={noop} error="Pick a folder that exists."
            aside={<Button variant="quiet">Delete</Button>}>
            <Field label="Name"><Input placeholder="e.g. Morning dependency check" /></Field>
            <FormSection title="When it runs">
              <Field group label="Repeats">
                <Segmented label="Repeats" value="daily" onChange={noop}
                  options={[{ value: "daily", label: "Daily" }, { value: "weekdays", label: "Weekdays" }, { value: "hourly", label: "Hourly" }, { value: "cron", label: "Cron" }]} />
              </Field>
            </FormSection>
            <Disclosure title="Limits" summary="1 at a time · 60 min per run"><span /></Disclosure>
            <ToggleField label="Enabled" hint="Disabled schedules stay saved but do not run." checked onChange={noop} />
          </FormDialog>
        </div>
      </Section>
      <Section title="Badge, count, avatar, keys">
        <Line label="badge">
          <Badge>plain</Badge>
          <Badge tone="need">needs you</Badge>
          <Badge tone="work">working</Badge>
          <Badge tone="ok">done</Badge>
          <Badge tone="bad">failed</Badge>
          <Count value={3} label="3 waiting" />
        </Line>
        <Line label="avatar ring">
          {(["needs", "parked", "working", "done", "idle", "exited"] as const).map((s) => (
            <RingAvatar key={s} state={s} title={s}><Icon name="bolt" /></RingAvatar>
          ))}
          <RingAvatar state="exited" failed title="failed"><Icon name="bolt" /></RingAvatar>
        </Line>
        <Line label="keys">
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </Line>
        <Line label="key buttons">
          <span className="kit-keys">
            <KeyButton aria-pressed>Ctrl</KeyButton>
            <KeyButton aria-pressed={false}>Esc</KeyButton>
            <KeyButton aria-label="Up">↑</KeyButton>
            <KeyButton disabled>Tab</KeyButton>
          </span>
        </Line>
        <Line label="swatches">
          <Swatch color={null} label="No colour" aria-pressed={false} />
          <Swatch color="#0090ff" label="Blue" aria-pressed />
          <Swatch color="#30a46c" label="Green" aria-pressed={false} />
          <Swatch color="#e5484d" label="Red" aria-pressed={false} disabled />
        </Line>
        <Line label="long path">
          <span className="kit-path"><LongPath path="/tmp/demo/app/src/features/settings/accounts/colour-picker.tsx" /></span>
        </Line>
      </Section>
      <Section title="List row, card, empty state, skeleton">
        <ListRow lead={<Icon name="folder" />} title="A folder" note="two agents" end={<Button size="small">Open</Button>} />
        <Line label="row button">
          <span className="kit-rows">
            <RowButton size="small" selected><b>M</b> src/app.tsx</RowButton>
            <RowButton size="small"><b>A</b> src/new-file.ts</RowButton>
            <RowButton>A run, opens its pane</RowButton>
            <RowButton size="large">A search hit with room for a snippet</RowButton>
            <RowButton disabled>Not now</RowButton>
          </span>
        </Line>
        <Card>A card groups what belongs together.</Card>
        <Panel>A panel: a quiet raised block in a thread or on a card, like a finished turn or an agent's widget.</Panel>
        <Panel compact>A compact panel: one row, like a file the agent made.</Panel>
        <CodeBlock>{"$ git push\nEverything up-to-date"}</CodeBlock>
        <EmptyState title="Nothing here yet" action={<Button>New task</Button>}>Say what would fill it.</EmptyState>
        <EmptyState compact title="No threads yet" />
        <Skeleton />
        <Loading />
        <Loading>Loading profiles…</Loading>
      </Section>
      <Section title="Toasts (#107)">
        <p className="kit-note">What happened after a press: what, why, what to do. The ring around the X runs down (success 4 s, errors 6 s); hover or focus holds it. An error with a way out stays; work in progress has no timeout. A phone shows them at the top, newest first, swiped up to go.</p>
        <div className="kit-toast-row">
          <ToastStack items={[
            { tone: "bad", title: "Couldn't save the schedule", body: <>The time <code>25:00</code> isn't a real time. Nothing was changed.</>, duration: 6000 },
            { tone: "bad", title: "Couldn't start the thread", body: <><code>~/app</code> isn't a git repository, so perch can't make a worktree there.</>,
              actions: [{ label: "Start without worktree", primary: true, run: noop }, { label: "Pick folder", run: noop }], details: "not a git repository: /home/me/app" },
          ]} />
          <ToastStack items={[
            { tone: "ok", title: "Thread started", body: "Fix the login redirect · app", actions: [{ label: "Open", run: noop }, { label: "Undo", quiet: true, run: noop }], duration: 4000 },
            { tone: "work", title: "Installing dictation…", body: "60 MB to download. You can keep working." },
            { tone: "info", title: "No agent needs you right now", duration: 4000 },
          ]} />
          <ToastStack phone items={[
            { tone: "ok", title: "Allowed", body: "Run a command", duration: 4000 },
            { tone: "bad", title: "Couldn't send your answer", body: "perch isn't connected right now. Wait until it is back, then try again.", actions: [{ label: "Try again", primary: true, run: noop }] },
          ]} />
        </div>
        <Line label="live">
          <Button size="small" onClick={() => toast.ok("Settings saved")}>Success</Button>
          <Button size="small" onClick={() => toast.ok("Thread archived", { body: "Fix the login redirect", undo: noop })}>With undo</Button>
          <Button size="small" onClick={() => toast.fail("Couldn't archive the thread", "wait for the thread to finish or resume it before putting it aside")}>Error</Button>
          <Button size="small" onClick={() => toast.fail("Couldn't send your answer", "not connected", { actions: [{ label: "Try again", primary: true, run: noop }] })}>Error with action</Button>
          <Button size="small" onClick={() => {
            const handle = toast.progress("Installing dictation…", "60 MB to download. You can keep working.");
            window.setTimeout(() => handle.ok("Dictation ready", { body: "The mic works now." }), 2500);
          }}>Progress</Button>
        </Line>
        <Banner tone="bad" busy>Lost the connection to perch. Reconnecting…</Banner>
      </Section>
      <Section title="Errors and notes">
        <ErrorText>Could not reach the server. Check the address and try again.</ErrorText>
        <ErrorText box role="alert">The branch already exists.</ErrorText>
        <Note>Saved to the clipboard.</Note>
      </Section>
      <Section title="Provider cards and copy fields (#248)">
        <ProviderCard mark={<ProviderMark provider="claude" />} name="Claude" status={<StatusTag tone="done" icon={<Icon name="doneCircle" />}>Signed in</StatusTag>}
          detail="Version 2.1.4 · max plan" action={<Button>Manage</Button>} />
        <ProviderCard mark={<ProviderMark provider="codex" />} name="Codex" status={<StatusTag tone="need" icon={<Icon name="needCircle" />}>Not installed</StatusTag>}
          action={<Button variant="primary">Install</Button>}>
          <CopyField label="install command" value="npm install -g @openai/codex" />
        </ProviderCard>
        <CopyField label="device code" value="ABCD-1234" large />
      </Section>
      <Section title="Shell: tabs, status words, avatars (#162)">
        <NavTabs label={`Kinds ${id}`} value="all" onChange={noop} tabs={[
          { value: "all", label: "All", icon: <Icon name="grid" /> },
          { value: "schedules", label: "Schedules", icon: <Icon name="clock" />, count: 1, need: true },
          { value: "watchers", label: "Watchers", icon: <Icon name="bolt" /> },
        ]} />
        <Line label="Status words">
          <StatusTag tone="need" icon={<Icon name="needCircle" />}>Needs you</StatusTag>
          <StatusTag tone="work" icon={<Icon name="arc" className="k-spin" />}>Working</StatusTag>
          <StatusTag tone="done" icon={<Icon name="doneCircle" />}>Done</StatusTag>
          <StatusTag tone="bad" icon={<Icon name="failCircle" />}>Failed</StatusTag>
          <StatusTag tone="pause" icon={<Icon name="pauseCircle" />}>15:40</StatusTag>
        </Line>
        <Line label="Tags">
          <Tag>Ask</Tag>
          <Tag tone="bad-soft" icon={<Icon name="alert" />}>Auto</Tag>
          <Tag tone="bad" icon={<Icon name="shield" />}>Bypass</Tag>
        </Line>
        <Line label="Avatars">
          <ProviderAvatar mark={<ProviderMark provider="claude" />} color="#0090ff" label="Claude, Work" />
          <ProviderAvatar mark={<ProviderMark provider="claude" />} color="#8e4ec6" />
          <ProviderAvatar mark={<ProviderMark provider="codex" />} />
          <ProviderAvatar size="small" mark={<ProviderMark provider="claude" />} color="#0090ff" />
          <ProviderAvatar size="large" mark={<Icon name="clock" />} />
          <ProviderAvatar bare mark={<ProviderMark provider="claude" />} color="#0090ff" />
          <AccountDot color="#0090ff" />
        </Line>
      </Section>
      <Section title="Shell: sidebar rows (variant C)">
        <div style={{ background: "var(--chrome)", padding: "var(--s-2)", borderRadius: "var(--r-lg)" }}>
          <Line label="Machine pills">
            <MachinePill current dot={<span className="sd done" />} name="vps" />
            <MachinePill dot={<span className="sd idle" />} name="laptop" note="idle" onClick={noop} />
            <MachinePill off disabled dot={<span className="sd idle" />} name="pc" onClick={noop} />
          </Line>
          <SideAction icon={<Logo />} label="Home" count={1} countLabel="1 waiting on you" onClick={noop} />
          <SideAction icon={<Icon name="bolt" />} label="Automations" note="next 02:00" onClick={noop} />
          <SideAction current icon={<Icon name="chart" />} label="Usage (open)" note="42%" onClick={noop} />
          <SideAction strong icon={<Icon name="plus" />} label="New task" keys="Alt N" onClick={noop} />
          <SideAction strong current icon={<Icon name="plus" />} label="New task (open)" keys="Alt N" onClick={noop} />
          <SectionLabel actions={<IconButton label="Group and sort" size="small"><Icon name="filter" /></IconButton>}>Threads</SectionLabel>
          <GroupRow icon={<Icon name="folder" />} label="harbor" count={3} open onClick={noop} />
          <ThreadRow title="Add rate limiting to the upload endpoint" onClick={noop}
            status={<StatusTag tone="need" icon={<Icon name="needCircle" />}>Needs you</StatusTag>} meta="lumen-api"
            end={<><AccountDot color="#0090ff" /><ProviderMark provider="claude" /></>} />
          <ThreadRow title="Fix flaky checkout test" selected onClick={noop}
            status={<StatusTag tone="work" icon={<Icon name="arc" />}>Working</StatusTag>} meta="harbor"
            end={<ProviderMark provider="codex" />} />
          <ThreadRow sub title="Read the checkout tests" onClick={noop} end={<StatusTag tone="work" icon={<Icon name="arc" />} />} />
          <ThreadRow title="Write release notes" onClick={noop}
            status={<StatusTag tone="done" icon={<Icon name="doneCircle" />}>Done</StatusTag>} meta="orbit-cli" />
          <ThreadRow title="Regex for log timestamps" onClick={noop} end={<span>1 h</span>} />
          <ThreadRow title="Port the CLI parser" onClick={noop} end={<StatusTag tone="pause" icon={<Icon name="pauseCircle" />}>15:40</StatusTag>} />
          <GroupRow icon={<Icon name="folder" />} label="fieldnotes (closed)" count={4} open={false} onClick={noop}
            note={<StatusTag tone="need" icon={<Icon name="needCircle" />} />} />
        </div>
        <ListCard label="List card">
          <ListRow lead={<ProviderAvatar mark={<ProviderMark provider="claude" />} color="#0090ff" />} title="One row" note="on a card" />
          <ListRow lead={<ProviderAvatar mark={<ProviderMark provider="codex" />} />} title="Another row" note="a hairline between" />
        </ListCard>
      </Section>
      <Section title="Shell: lists and cards">
        <ListHead tone="need" title="Needs you" count={1} />
        <ListCard>
          <TaskRow tone="need" onOpen={noop} lead={<ProviderAvatar mark={<ProviderMark provider="claude" />} color="#0090ff" />}
            title="Add rate limiting to the upload endpoint" where="lumen-api"
            preview={<><span>Run</span><code>npm run migrate -- --env staging</code></>}
            actions={<><Button size="small">Deny</Button><Button size="small" variant="primary">Allow</Button></>} />
        </ListCard>
        <ul className="home-needs-list">
          <NeedCard onOpen={noop} title="Review the login redirect diff" where="harbor" time="12 m"
            lead={<RingAvatar state="needs"><ProviderMark provider="claude" /></RingAvatar>}
            kind="Wants to run Bash" code="npm test -- --watch=false" label="Home" note="Runs the tests once, writes nothing."
            actions={<><Button size="small">Deny</Button><Button size="small" variant="primary">Allow</Button></>} />
          <NeedCard onOpen={noop} openLabel="Details" title="CI on main failed" where="harbor"
            lead={<RingAvatar state="needs"><Icon name="bolt" /></RingAvatar>}
            kind="Watcher · CI failures" label="Run" note="Start an agent with this prompt."
            actions={<><Button size="small">Skip</Button><Button size="small" variant="primary" disabled>Start</Button></>} />
          <NeedCard onOpen={noop} title="Error log summary" kind="Proposes a schedule"
            lead={<RingAvatar state="needs"><Icon name="clock" /></RingAvatar>}
            code="Weekly log summary · 0 7 * * 1" label="Why" note="You asked for this summary three Mondays in a row."
            error="The daemon is offline."
            actions={<><Button size="small">Decline</Button><Button size="small" variant="primary">Add</Button></>} />
        </ul>
        <ListHead title="Running" count={2} aside="Elapsed time of the current turn" />
        <ListCard>
          <TaskRow onOpen={noop} lead={<ProviderAvatar mark={<ProviderMark provider="claude" />} color="#8e4ec6" />}
            title="Fix flaky checkout test" where="harbor" preview="Running npm test -- checkout --repeat 50"
            aside={<><ProgressBar value={3} max={5} label="Plan" />3 of 5</>} time="4m 12s"
            actions={<IconButton label="More" size="small"><Icon name="more" /></IconButton>} />
          <TaskRow onOpen={noop} lead={<ProviderAvatar mark={<ProviderMark provider="codex" />} />}
            title="Bump sharp to 0.34" where="harbor"
            preview={<><StatusTag tone="bad" icon={<Icon name="failCircle" />}>Failed</StatusTag><span>npm install failed</span></>}
            time="25 min ago" />
        </ListCard>
        <Card>
          <CardHead title="Usage" aside="Reported 14:08" />
          <MeterGroup>
            <MeterRow label="5 h" value={42} mark={78} end="14:50" valueText="42% used, 78% of the window passed, resets 14:50" />
            <MeterRow label="Week" value={80} tone="warn" mark={54} end="Fri 19:00" detail={{ text: "Runs out about Thu 21:10", tone: "warn" }} />
            <MeterRow label="5 h" value={91} tone="bad" mark={48} end="16:20" detail={{ text: "Runs out about 15:05", tone: "bad" }} />
            <MeterRow label="Week" value={null} end="" />
          </MeterGroup>
        </Card>
        <Card>
          <CardHead title="Activity" />
          <FeedRow onClick={noop} icon={<StatusTag tone="done" icon={<Icon name="doneCircle" />} />} title="Finished" time="14:07"
            detail="Write release notes for 2.4" />
          <FeedRow onClick={noop} icon={<StatusTag tone="need" icon={<Icon name="needCircle" />} />} title="Asks to run a command"
            time="14:06" detail="Add rate limiting to the upload endpoint" />
        </Card>
      </Section>
      <Section title="Settings rows and statuses">
        <SettingsGroup title="Group" note="A short note under the heading.">
          <SettingRow label="Row" help="one line of help"><Button size="small">Control</Button></SettingRow>
          <SwitchRow label="Switch row" help="the whole text flips it" checked onChange={noop} />
          <SwitchRow label="Disabled switch row" checked={false} disabled onChange={noop} />
          <RowStatus action={<Button size="small">Install</Button>}>Something is missing.</RowStatus>
          <RowStatus tone="bad">Something failed.</RowStatus>
          <RowStatus tone="ok">Ready.</RowStatus>
          <RowStatus tone="info">For your information.</RowStatus>
        </SettingsGroup>
      </Section>
    </>
  );
}

const SCHEMES = ["dark", "light"] as const;

export function KitPage() {
  return (
    <div className="kit-page" data-color-scheme="dark">
      <style>{PAGE}</style>
      <div className="kit-cols">
        {SCHEMES.map((scheme) => (
          <div key={scheme} className="kit-col" data-color-scheme={scheme}>
            <h2>perch kit - {scheme}</h2>
            <Tokens />
            <Components id={scheme} />
          </div>
        ))}
      </div>
      {/* Where the live buttons' toasts appear; the app mounts one at its root. */}
      <Toasts />
    </div>
  );
}

const PAGE = `
html, body { height: auto; overflow: auto; position: static; }
body { margin: 0; }
#root { position: static; transform: none; height: auto; overflow: visible; }
.kit-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(30rem, 100%), 1fr)); }
.kit-col { min-width: 0; padding: var(--s-4); background: var(--canvas); color: var(--text); }
.kit-s { padding: var(--s-3) 0; border-top: 1px solid var(--line); display: grid; gap: var(--s-2); grid-template-columns: minmax(0, 1fr); }
.kit-s h3, .kit-col h2 { margin: 0 0 var(--s-2); font-weight: var(--w-h); }
.kit-line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); }
.kit-line > .faint:first-child { width: 7rem; font-size: var(--fs-s); }
.kit-call { display: flex; height: 40rem; max-width: 24rem; border: 1px solid var(--line); border-radius: var(--r-lg); overflow: hidden; }
.kit-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: var(--s-2); }
.kit-grid.wide { grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); }
.kit-swatch { display: flex; align-items: center; gap: var(--s-2); font-size: var(--t-xs); min-width: 0; }
.kit-swatch i { flex: none; width: 1.5rem; height: 1.5rem; border-radius: var(--r); box-shadow: inset 0 0 0 var(--ring) var(--line-2); }
.kit-token { display: grid; font-size: var(--t-xs); min-width: 0; overflow-wrap: anywhere; }
.kit-type { display: grid; gap: var(--s-1); }
.kit-keys { display: grid; grid-template-columns: repeat(4, 3rem); gap: var(--s-1); }
.kit-path { display: flex; max-width: 14rem; }
.kit-rows { display: grid; width: min(20rem, 100%); }
.kit-type p { margin: 0; }
.kit-t-h { font-size: var(--t-h); font-weight: var(--w-h); letter-spacing: var(--track-h); }
.kit-t-read { font-size: var(--fs-read); }
.kit-t-row { font-size: var(--fs-read); font-weight: var(--w-m); }
.kit-t-meta { font-size: var(--fs-s); color: var(--text-2); }
.kit-t-meta.faint { color: var(--text-3); }
.kit-float { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--s-4); }
.kit-float > .pop { position: static; min-width: 12rem; animation: none; }
.kit-stage { position: relative; height: 9rem; transform: translateZ(0); overflow: hidden; border-radius: var(--r-lg); }
.kit-stage.is-tall { height: 13rem; }
.kit-stage.is-sheet { height: 14rem; }
.kit-stage .sheet-backdrop { position: absolute; }
.kit-sheet-row { display: flex; align-items: center; min-height: var(--h); padding: 0 var(--s-3); border-radius: var(--r-lg); text-align: left; }
.kit-stage.is-form { height: 34rem; }
.kit-stage .backdrop { position: absolute; padding-top: var(--s-6); }
.kit-toast-row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--s-4); }
.kit-note { max-width: 40rem; margin: 0; color: var(--text-3); font-size: var(--fs-s); }
.kit-strips { display: flex; gap: 1px; height: 13rem; border-radius: var(--r-lg); overflow: hidden; background: var(--canvas); }
.kit-strips.is-flat { flex-direction: column; height: auto; }
.kit-strips.is-rail { justify-content: flex-end; height: 20rem; }
`;
