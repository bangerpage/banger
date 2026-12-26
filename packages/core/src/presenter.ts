import { html, type TemplateResult } from "lit";
import { initialsOf, type PresenterAccount, type PresenterDeck, type PresenterStatus } from "./presenter-status.js";
import type { BangState } from "./state.js";

interface StateMessage {
  type: "state";
  stop: number;
  step: number;
  sender: string;
}

interface LanguageMessage {
  type: "lang";
  lang: string;
  sender: string;
}

/** Asks the other windows of the group where they are. They answer with a `lang` and a `state` message, never with another `hello`. */
interface HelloMessage {
  type: "hello";
  sender: string;
}

type SyncMessage = StateMessage | LanguageMessage | HelloMessage;

const SYNC_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The sync group named in the address, or null when it is missing or malformed. */
export function syncIdOf(search: string): string | null {
  const value = new URLSearchParams(search).get("sync");
  return value !== null && SYNC_ID.test(value) ? value : null;
}

export function newSyncId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function channelNameFor(origin: string, pathname: string, syncId: string | null): string {
  return `bang:${origin}${pathname}${syncId === null ? "" : `?sync=${syncId}`}`;
}

/** Keeps the audience window and the presenter window on the same state. Received states are never re-sent. */
export class PresenterSync {
  private readonly channel: BroadcastChannel;
  private readonly id = Math.random().toString(36).slice(2);

  constructor(syncId: string | null = null) {
    this.channel = new BroadcastChannel(channelNameFor(location.origin, location.pathname, syncId));
  }

  send(state: BangState): void {
    const message: StateMessage = { type: "state", stop: state.stop, step: state.step, sender: this.id };
    this.channel.postMessage(message);
  }

  sendLanguage(lang: string): void {
    const message: LanguageMessage = { type: "lang", lang, sender: this.id };
    this.channel.postMessage(message);
  }

  sendHello(): void {
    const message: HelloMessage = { type: "hello", sender: this.id };
    this.channel.postMessage(message);
  }

  onHello(callback: () => void): void {
    this.channel.addEventListener("message", (event: MessageEvent<SyncMessage>) => {
      if (event.data?.type === "hello" && event.data.sender !== this.id) callback();
    });
  }

  onRemoteLanguage(callback: (lang: string) => void): void {
    this.channel.addEventListener("message", (event: MessageEvent<SyncMessage>) => {
      const data = event.data;
      if (data?.type === "lang" && typeof data.lang === "string" && data.sender !== this.id) callback(data.lang);
    });
  }

  onRemote(callback: (state: BangState) => void): void {
    this.channel.addEventListener("message", (event: MessageEvent<SyncMessage>) => {
      const data = event.data;
      if (data?.type === "state" && data.sender !== this.id && Number.isFinite(data.stop) && Number.isFinite(data.step)) callback({ stop: data.stop, step: data.step });
    });
  }

  close(): void {
    this.channel.close();
  }
}

export interface PresenterView {
  stop: number;
  stopCount: number;
  step: number;
  steps: number;
  notes: string;
  language?: string;
  elapsedMs: number;
  status?: PresenterStatus;
  onPrev: () => void;
  onNext: () => void;
  onResetTimer: () => void;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

const ACCOUNT_NOTES = {
  logged_out: "Not logged in to banger.page",
  invalid: "banger.page did not accept the token (run banger login)",
  unavailable: "banger.page is not reachable",
} as const;

function renderAccount(account: PresenterAccount): TemplateResult {
  if (account.state !== "logged_in") return html`<span class="presenter-note">${ACCOUNT_NOTES[account.state]}</span>`;
  return html`<span class="presenter-avatar">${initialsOf(account)}${account.avatarUrl
      ? html`<img class="presenter-avatar-img" referrerpolicy="no-referrer" alt="" src=${account.avatarUrl} @error=${(event: Event) => ((event.target as HTMLImageElement).hidden = true)} />`
      : ""}</span>
    <span class="presenter-user" title=${`@${account.username}`}>${account.displayName ?? `@${account.username}`}</span>`;
}

function renderDeck(deck: PresenterDeck): TemplateResult | "" {
  switch (deck.state) {
    case "none":
      return "";
    case "published":
      return html`<span class="presenter-visibility" data-visibility=${deck.visibility}>${deck.visibility === "unlisted" ? "Unlisted (link only)" : "Public"}</span>
        ${deck.version !== undefined ? html`<span class="presenter-version">v${deck.version}</span>` : ""}
        ${deck.url ? html`<span class="presenter-deck-url">${deck.url}</span>` : ""}`;
    case "unpublished":
      return html`<span class="presenter-deck-note">Unpublished${deck.url ? ` ${deck.url}` : ""}</span>`;
    case "missing":
      return html`<span class="presenter-deck-note">Not found on banger.page (the local record is out of date)</span>`;
    case "unverified":
      return html`<span class="presenter-deck-note">Last published from this folder: ${deck.url ? `${deck.url} ` : ""}(not verified)</span>`;
  }
}

export function renderPresenter(view: PresenterView): TemplateResult {
  return html`<div class="presenter">
    <div class="presenter-head">
      <span class="presenter-stop">Stop ${view.stop + 1} / ${view.stopCount}</span>
      <span class="presenter-step">Step ${view.step + 1} / ${view.steps + 1}</span>
      ${view.language !== undefined ? html`<span class="presenter-language">${view.language}</span>` : ""}
      <span class="presenter-timer">
        <span class="presenter-elapsed">${formatElapsed(view.elapsedMs)}</span>
        <button type="button" class="presenter-reset" @click=${view.onResetTimer}>Reset</button>
      </span>
    </div>
    ${view.status ? html`<div class="presenter-account">${renderAccount(view.status.account)}${renderDeck(view.status.deck)}</div>` : ""}
    <div class="presenter-notes">${view.notes}</div>
    <div class="presenter-buttons">
      <button type="button" class="presenter-prev" @click=${view.onPrev}>Previous</button>
      <button type="button" class="presenter-next" @click=${view.onNext}>Next</button>
    </div>
  </div>`;
}

/** The presenter's address for the deck at `href`, with the parameters in one order: the same address does not reload a window that already shows it. */
export function presenterUrl(href: string, syncId: string | null): string {
  const url = new URL(href);
  const rest = [...url.searchParams].filter(([key]) => key !== "mode" && (key !== "sync" || syncId === null));
  const own = syncId === null ? [["mode", "presenter"]] : [["mode", "presenter"], ["sync", syncId]];
  url.search = new URLSearchParams([...own, ...rest]).toString();
  // Opening an address with a fragment over the same page only moves within it; without one the browser loads the page again.
  return syncId !== null && url.hash === "" ? `${url.href}#` : url.href;
}

export function openPresenter(syncId: string | null = null): Window | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const name = syncId !== null ? `bang-presenter-${syncId}` : "bang-presenter";
  return window.open(presenterUrl(location.href, syncId), name, "popup,width=1100,height=720");
}
