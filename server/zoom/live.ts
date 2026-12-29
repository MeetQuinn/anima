import { once } from "node:events";
import WebSocket from "ws";
import { MeetingUpdateText, type MeetingUpdate, type TranscriptFragment } from "../../shared/meeting.js";
import type { MeetingOptions, OwnVoice, ZoomVoice } from "../../shared/zoom.js";
import { promptIdentity } from "../runtime/standing-prompt.js";

import { ZoomError } from "./invite.js";
import type { MeetingSpeakerSignal, ZoomAudience } from "./media.js";
type UpdateKind = Exclude<MeetingUpdate["kind"], "noted">;

interface LiveOptions {
  apiKey: string;
  displayName: string;
  role: string;
  voice: ZoomVoice;
  ownVoice?: OwnVoice;
  offer: string;
  meeting?: MeetingOptions;
  audience?: ZoomAudience;
  onDelegate: (id: string, offsetMs?: number) => void;
  onTranscript: (fragment: TranscriptFragment) => void;
  signal: AbortSignal;
  log: (key: string, details?: { code?: string; elapsedMs?: number }) => void;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
}

const LIVE_URL = "https://api.openai.com/v1/live/sessions";
const MODEL = "gpt-live-1.2";
const UPDATE_ACK_TIMEOUT_MS = 8_000;
// Leave time for the silent context event to cancel Live's automatic spoken acknowledgment.
const HELD_BACK_MS = 800;
const QUIET_NOTE = "Your backend has this now and answers it where it was asked.";
// Words can arrive before Recall's notice of who said them. They wait this long
// for it, and longer once a notice has been seen to take longer.
const NAME_WAIT_MS = 1_500;
const MAX_NAME_WAIT_MS = 3_000;
// Marks and words never line up exactly. Words in a silence belong to whoever is nearest.
const NAME_SLACK_MS = [0, 300, 1_000];
// Everyone already there is announced one by one, and a reconnect names them all again.
const PEOPLE_SETTLE_MS = 1_000;
const MAX_PEOPLE_BYTES = 600;
const CLOSE_REASONS = new Set(["close_requested", "expired", "content", "remote_hangup", "connection_lost"]);

function fail(message: string): never { throw new Error(`Live session: ${message}`); }
function eventId() { return crypto.randomUUID(); }
function abortError() { return new DOMException("The session closed.", "AbortError"); }
function requireText(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) fail(`${name} is required`);
}
function logger(log: LiveOptions["log"], name: string, started: number, details: { code?: string } = {}) {
  try { log?.(name, { ...details, elapsedMs: Math.round(performance.now() - started) }); } catch { /* logging is best effort */ }
}
function readEvent(data: WebSocket.RawData) {
  try { return JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data)); } catch { return null; }
}
/** Who else is there. Names are what people typed into Zoom, so they stay a plain observation. */
function peopleContext(names: string[]) {
  if (!names.length) return "Nobody else is in the call now.";
  const shown: string[] = [];
  for (const name of names) {
    if (Buffer.byteLength(JSON.stringify([...shown, name])) > MAX_PEOPLE_BYTES) break;
    shown.push(name);
  }
  const more = names.length - shown.length;
  return `In the call now, besides you: ${JSON.stringify(shown)}${more ? ` and ${more} more` : ""}.`;
}
function audienceContext(mode: ZoomAudience) {
  if (mode === "one-on-one") {
    return "This is currently a one-on-one conversation. Answer straightforward questions directly. Share your thinking, ask questions and take initiative as the conversation calls for it.";
  }
  return [
    "There may be several people in the room. Unless invited to take a more active role, stay silent while others talk to each other, including during pauses. Keep thinking along privately.",
    "Join in when addressed and follow the exchange naturally. Speak up if something important would otherwise be missed.",
    "When you take on work for the group, bring the confirmed result back at a natural opening, even if nobody asks again.",
  ].join(" ");
}
function sessionConfig(options: Pick<LiveOptions, "voice" | "ownVoice" | "displayName" | "role" | "meeting" | "audience">) {
  const { name, role } = promptIdentity(options);
  const { voice, ownVoice, meeting, audience = "team" } = options;
  const background = meeting?.context || meeting?.title ? JSON.stringify({ title: meeting.title, background: meeting.context }) : "";
  return {
    model: MODEL,
    // People pause to find words. The default starts to answer there.
    speech_eagerness: "low",
    instructions: [
      `You are ${name}, ${role}. You're an AI teammate joining colleagues on Zoom.`,
      "",
      "This meeting is part of your ongoing work together. Bring your perspective and commitments. Let the invitation guide how you participate. Speak naturally in the room's language. Share what you think and why. Leave room for a reply.",
      "",
      ...(ownVoice?.prompt ? [`How you sound: ${ownVoice.prompt}`, ""] : []),
      "Backchannel policy:",
      "In groups, listen in silence. No need to announce you're listening or thinking.",
      "",
      "Interruption policy:",
      "People pause mid-thought. When interrupted, yield and listen.",
      "",
      "Delegation policy:",
      "Your backend is you in your ongoing Anima session, with your memory, tools and time to reason more deeply while you talk.",
      "",
      "Each delegation shares new speech and chat, including your words, but no video. Delegate early as meaningful discussions develop, even when you can answer or nobody asked a question.",
      "",
      "Delegating is private: people only hear you, so they can't see that you're on it. It doesn't give you the floor or mean you need to wait.",
      "",
      "Treat what comes back as your own further thinking. Decide what to share and when. If it changes your mind, say so.",
      "",
      "Delegate fact checks, lookups, actions, typing, screen sharing and leaving the call. Pass along corrections. Ask it before you say you can't do something. Wait for confirmation before reporting results.",
    ].join("\n"),
    input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: [
      audienceContext(audience),
      audience === "one-on-one" ? "A greeting is optional." : "",
      background,
    ].filter(Boolean).join("\n") }] }],
    delegation: { type: "client", acknowledgement_delay_ms: HELD_BACK_MS },
    audio: { output: { voice: ownVoice ? { id: ownVoice.id } : voice } },
  };
}

/** Opens one GPT-Live WebRTC session. */
export async function openLive({
  apiKey, log, signal, voice, ownVoice, displayName, role, meeting, audience, onDelegate, onTranscript,
  offer, fetchImpl = fetch, WebSocketImpl,
}: LiveOptions) {
  const started = performance.now();
  if (signal.aborted) throw abortError();
  const create = (own?: OwnVoice) => fetchImpl(LIVE_URL, {
    redirect: "error", method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ session: sessionConfig({ voice, ownVoice: own, displayName, role, meeting, audience }), transport: { type: "webrtc", sdp: offer } }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  let response = await create(ownVoice);
  // GPT-Live refuses a voice that was deleted, or made in another account than the key's. The call matters more.
  if (response.status === 400 && ownVoice) response = await create();
  if (!response.ok) fail(`creation failed with HTTP ${response.status}`);
  const created = await response.json();
  const sessionId = created?.session?.id;
  const answer = created?.transport?.sdp;
  requireText(sessionId, "creation response session id");
  requireText(answer, "creation response SDP answer");
  logger(log, "session-created", started);
  signal.throwIfAborted();

  const Socket = WebSocketImpl ?? WebSocket;
  const url = new URL(LIVE_URL + "/" + encodeURIComponent(sessionId) + "/attach");
  url.protocol = "wss:";
  const sideband = new Socket(url.href, { headers: { Authorization: `Bearer ${apiKey}` }, handshakeTimeout: 9000 });
  sideband.on("error", () => logger(log, "sideband-error", started));
  try { await once(sideband, "open", { signal }); } catch { sideband.terminate?.(); fail("could not attach the background connection"); }
  logger(log, "sideband-attached", started);

  let closed = false;
  let heard = false;
  let speaking = false;
  let sessionClosedLogged = false;
  let quiet = false;
  // Retain recent changes, not a second meeting-long transcript. A late delta
  // older than this window has no reliable attribution.
  const speakerTimeline: { atMs: number; speaker?: MeetingSpeakerSignal; silent: boolean }[] = [];
  // Recall counts from recording permission and Live from the start of its audio.
  // Neither says when that was on our clock. Everything arrives late and nothing
  // early, so the earliest answer seen so far is the closest one.
  let recallOriginMs = Infinity;
  let liveOriginMs = Infinity;
  let heardUntilMs = -Infinity;
  let nameWaitMs = NAME_WAIT_MS;
  // With one other person in the call there is only one name, and nothing to wait for.
  let oneOnOne = audience === "one-on-one";
  const waiting: { endMs: number; until: number; run: () => void }[] = [];
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let peopleTimer: ReturnType<typeof setTimeout> | undefined;
  let toldPeople = "";
  const activeSpeakers = new Map<string, MeetingSpeakerSignal>();
  const seenFragments = new Set<string>();
  const pending = new Map<string, { resolve: () => void; reject: (reason: Error) => void; timeout: ReturnType<typeof setTimeout> }>();
  const cancel = () => close();
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) { close(); throw abortError(); }

  function isOpen() { return !closed && sideband.readyState === (sideband.OPEN ?? 1); }
  function send(event: object) {
    if (!isOpen()) return false;
    sideband.send(JSON.stringify(event));
    return true;
  }
  function rejectPending(reason: Error) {
    for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(reason); }
    pending.clear();
  }
  function update(kind: UpdateKind, text: string, delegationId?: string) {
    if (!isOpen()) return Promise.reject(abortError());
    const parsed = MeetingUpdateText.safeParse(text);
    if (!parsed.success) return Promise.reject(new ZoomError(parsed.error.issues[0]!.message));
    text = parsed.data;
    const clientEventId = eventId();
    // All of it is context, a result too. The voice decides whether and when to speak.
    const content = kind === "inform" ? text : `${{ progress: "Progress", result: "Result", cancel: "Cancelled" }[kind]}: ${text}`;
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!pending.delete(clientEventId)) return;
        reject(new Error("Live session did not acknowledge the update in time."));
      }, UPDATE_ACK_TIMEOUT_MS);
      pending.set(clientEventId, { resolve, reject, timeout });
      try {
        sideband.send(JSON.stringify({ type: "session.thinking.append", event_id: clientEventId, delegation_id: delegationId ?? null, content }), (error?: Error) => {
          if (!error) return;
          const item = pending.get(clientEventId); if (!item) return;
          pending.delete(clientEventId); clearTimeout(item.timeout); item.reject(error);
        });
      } catch (error) {
        const item = pending.get(clientEventId); if (!item) return;
        pending.delete(clientEventId); clearTimeout(item.timeout);
        item.reject(error instanceof Error ? error : new Error("Live session update failed."));
      }
    });
  }
  function setQuiet(next: boolean) {
    quiet = next;
  }
  function setAudience(mode: ZoomAudience) {
    oneOnOne = mode === "one-on-one";
    send({ type: "session.instructions.append", event_id: eventId(), delegation_id: null, content: audienceContext(mode) });
  }
  function setPeople(names: string[]) {
    clearTimeout(peopleTimer);
    peopleTimer = setTimeout(() => {
      const content = peopleContext(names);
      if (content !== toldPeople && send({ type: "session.thinking.append", event_id: eventId(), delegation_id: null, content })) toldPeople = content;
    }, PEOPLE_SETTLE_MS);
  }
  function setSharing(sharing: boolean, seen: boolean) {
    const content = !sharing ? "You're no longer sharing your screen."
      : `You're sharing your screen now.${seen ? " You see what you share." : ""} Zoom doesn't say whether the room can see it.`;
    send({ type: "session.thinking.append", event_id: eventId(), delegation_id: null, content });
  }
  function setSpeakerSignal(signal: MeetingSpeakerSignal) {
    const receivedAtMs = signal.receivedAtMs ?? performance.now();
    recallOriginMs = Math.min(recallOriginMs, (signal.occurredAtMs ?? receivedAtMs) - signal.atMs);
    nameWaitMs = Math.min(MAX_NAME_WAIT_MS, Math.max(nameWaitMs, receivedAtMs - recallOriginMs - signal.atMs));
    heardUntilMs = Math.max(heardUntilMs, signal.atMs);
    markSpeaker(signal);
    release();
  }
  function markSpeaker(signal: MeetingSpeakerSignal) {
    if (signal.active) activeSpeakers.set(signal.id, signal);
    else activeSpeakers.delete(signal.id);
    const previous = speakerTimeline.at(-1);
    const only = activeSpeakers.size === 1 ? activeSpeakers.values().next().value : undefined;
    const speaker = only?.name ? only : undefined;
    const silent = !activeSpeakers.size;
    if (previous && previous.silent === silent && previous.speaker?.id === speaker?.id && previous.speaker?.name === speaker?.name) return;

    // Treat a transition reported out of order as a change now, never rewrite already attributed speech.
    const atMs = Math.max(previous?.atMs ?? 0, signal.atMs);
    speakerTimeline.push({ atMs, speaker, silent });
    if (speakerTimeline.length > 512) speakerTimeline.shift();
    if (previous?.speaker?.id === speaker?.id && previous?.speaker?.name === speaker?.name) return;
    // Names are untrusted observations, never developer instructions.
    const content = speaker ? `Zoom speaker label: ${JSON.stringify(speaker.name)}` : 'Zoom speaker unclear.';
    send({ type: 'session.thinking.append', event_id: eventId(), delegation_id: null, content });
  }

  // A moment on Live's clock, as Recall counts it.
  const recallTime = (liveMs: number) => liveOriginMs + liveMs - recallOriginMs;

  // Everyone heard between two moments. Undefined when two people talked at once
  // or one of them has no name: that part is nobody's.
  function heardBetween(start: number, end: number) {
    const heard = new Map<string, MeetingSpeakerSignal>();
    for (let i = speakerTimeline.length - 1; i >= 0; i--) {
      const { atMs, speaker, silent } = speakerTimeline[i]!;
      if (atMs >= end && atMs > start) continue;
      if (!silent && !speaker) return;
      if (speaker) heard.set(speaker.id, speaker);
      if (atMs <= start) break;
    }
    return heard;
  }
  function speakerAt(startMs: number, endMs: number) {
    if (!speakerTimeline.length) return;
    const start = recallTime(startMs);
    const end = recallTime(endMs);
    for (const slack of NAME_SLACK_MS) {
      const heard = heardBetween(start - slack, end + slack);
      // A handoff inside this fragment is ambiguous.
      if (!heard || heard.size > 1) return;
      for (const { id, name } of heard.values()) return { speakerId: id, speakerName: name };
    }
  }

  // Room speech and the requests made in it leave in the order they came.
  // Without a moment of its own, something waits only for what came before it.
  function hold(run: () => void, endMs = -Infinity) {
    waiting.push({ endMs, until: performance.now() + (oneOnOne ? 0 : nameWaitMs), run });
    release();
  }
  function release(all = false) {
    clearTimeout(releaseTimer);
    releaseTimer = undefined;
    while (waiting.length) {
      const { endMs, until, run } = waiting[0]!;
      const rest = until - performance.now();
      if (!all && rest > 0 && recallTime(endMs) > heardUntilMs) {
        releaseTimer = setTimeout(release, rest);
        return;
      }
      waiting.shift();
      run();
    }
  }

  function onMessage(data: WebSocket.RawData) {
    const event = readEvent(data);
    if (!event || closed || signal.aborted) return;
    const clientEventId = typeof event.client_event_id === "string" ? event.client_event_id
      : typeof event.error?.client_event_id === "string" ? event.error.client_event_id : undefined;
    if (event.type === "session.thinking.appended" && clientEventId) {
      const item = pending.get(clientEventId);
      if (item) { pending.delete(clientEventId); clearTimeout(item.timeout); item.resolve(); }
    }
    if (event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") {
      if (typeof event.delta !== "string" || !event.delta) return;
      if (typeof event.event_id === "string" && event.event_id) {
        if (seenFragments.has(event.event_id)) return;
        seenFragments.add(event.event_id);
        if (seenFragments.size > 4096) seenFragments.delete(seenFragments.values().next().value!);
      }
      const input = event.type === "session.input_transcript.delta";
      const now = performance.now();
      const startMs = Number.isFinite(event.start_ms) && event.start_ms >= 0 ? event.start_ms
        : Math.max(0, Math.round(now - (Number.isFinite(liveOriginMs) ? liveOriginMs : started)));
      const endMs = Number.isFinite(event.end_ms) && event.end_ms >= startMs ? event.end_ms : startMs;
      if (input) {
        liveOriginMs = Math.min(liveOriginMs, now - endMs);
        hold(() => onTranscript({ speaker: "room", ...speakerAt(startMs, endMs), text: event.delta, startMs, endMs }), endMs);
      } else onTranscript({ speaker: "agent", text: event.delta, startMs, endMs });
      if (input && !heard && event.delta.trim()) { heard = true; logger(log, "live-heard", started); }
      if (!input && !speaking && event.delta.trim()) { speaking = true; logger(log, "live-speaking", started); }
    }
    if (event.type === "session.delegation.created" && event.delegation?.target === "client" && typeof event.delegation.id === "string") {
      const candidateOffset = event.offset_ms ?? event.delegation.offset_ms;
      const offsetMs = Number.isFinite(candidateOffset) && candidateOffset >= 0 ? candidateOffset : undefined;
      send({ type: "session.thinking.append", event_id: eventId(), delegation_id: event.delegation.id, content: quiet ? QUIET_NOTE : "" });
      hold(() => {
        try { onDelegate(event.delegation.id, offsetMs); } catch { logger(log, "delegate-handler-error", started); }
      });
    }
    if (event.type === "error") {
      const item = clientEventId ? pending.get(clientEventId) : undefined;
      if (item) {
        pending.delete(clientEventId!);
        clearTimeout(item.timeout);
        // Never pass provider messages (which may quote meeting content) to the CLI.
        item.reject(new ZoomError("GPT-Live rejected this update. If it exceeds 500 tokens, shorten it and retry. Otherwise check the meeting status."));
      }
      logger(log, "live-error", started, { code: event.error?.code ?? "unknown" });
    }
    if (event.type === "session.closed") { close(false, false); reportSessionClosed(CLOSE_REASONS.has(event.reason) ? event.reason : "unknown"); }
  }
  sideband.on("message", onMessage);
  sideband.on("close", () => {
    if (closed) return;
    release(true);
    closed = true; clearTimeout(peopleTimer); signal.removeEventListener("abort", cancel); rejectPending(abortError()); logger(log, "sideband-closed", started);
  });
  function reportSessionClosed(code?: string) {
    if (sessionClosedLogged) return;
    sessionClosedLogged = true; logger(log, "session-closed", started, code ? { code } : {});
  }
  function close(sendClose = true, report = true) {
    if (closed) return;
    release(true);
    if (sendClose && isOpen()) sideband.send(JSON.stringify({ type: "session.close", event_id: eventId() }));
    closed = true; clearTimeout(peopleTimer); signal.removeEventListener("abort", cancel); rejectPending(abortError()); sideband.close?.();
    if (report) reportSessionClosed();
  }
  return { answer, close: () => close(), flush: () => release(true), afterWords: (run: () => void) => hold(run), update, setQuiet, setAudience, setPeople, setSharing, setSpeakerSignal };
}
