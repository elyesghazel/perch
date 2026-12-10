// A thread's composer can unmount while its send is still in flight.
interface Draft {
  readonly text: string;
  readonly sending: boolean;
}

const empty: Draft = { text: "", sending: false };

export class ComposerDrafts {
  private drafts = new Map<string, Draft>();
  private listeners = new Set<() => void>();

  get(thread: string) {
    return this.drafts.get(thread) ?? empty;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  edit(thread: string, change: string | ((text: string) => string)) {
    const draft = this.get(thread);
    const text = typeof change === "string" ? change : change(draft.text);
    if (text !== draft.text) this.save(thread, { ...draft, text });
  }

  async send(thread: string, submit: (text: string) => Promise<string | null>) {
    const draft = this.get(thread);
    if (draft.sending) return;
    const pending = { ...draft, sending: true };
    this.save(thread, pending);
    let error: string | null | undefined;
    try {
      error = await submit(pending.text);
      return error;
    } finally {
      const current = this.get(thread);
      // A newer edit stays in the box even if the earlier text was accepted.
      const text = error === null && current === pending ? "" : current.text;
      this.save(thread, { text, sending: false });
    }
  }

  private save(thread: string, draft: Draft) {
    if (draft.text || draft.sending) this.drafts.set(thread, draft);
    else this.drafts.delete(thread);
    this.listeners.forEach((listener) => listener());
  }
}
