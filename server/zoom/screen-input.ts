import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

const MAX_MESSAGE_BYTES = 12_500_000;
const MAX_FRAME_BYTES = 12_000_000;
// The voice looks twice a second. Its page blanks a picture that isn't renewed within 2.5 seconds.
const OWN_SCREEN_MS = 500;
const OWN_SCREEN_RENEW_MS = 1_500;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function reject(socket: Duplex, status: string) {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function path() {
  return `/webhooks/zoom/${randomBytes(32).toString('base64url')}/screen`;
}

interface VideoEvent {
  event?: unknown;
  data?: {
    bot?: { id?: unknown };
    data?: { type?: unknown; participant?: { id?: unknown }; buffer?: unknown };
  };
}

function frame(buffer: unknown): Buffer | undefined {
  if (typeof buffer !== 'string' || buffer.length > MAX_FRAME_BYTES) return;
  const png = Buffer.from(buffer, 'base64');
  if (png.length < PNG_SIGNATURE.length || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return;
  return png;
}

function identifier(id: unknown) {
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
}

/**
 * Relay one video source. A shared screen takes precedence over the selected
 * camera, and somebody else's over the agent's own. Recall leaves out what the
 * agent shares, so that comes from here. Filter other cameras before decoding and never buffer frames.
 */
export function screenInput({ signal, origin, getBotId, canReceive }: {
  signal: AbortSignal;
  origin: string;
  getBotId: () => string | undefined;
  canReceive: () => boolean;
}) {
  const sourcePath = path();
  const listenerPath = path();
  const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: MAX_MESSAGE_BYTES });
  let source: WebSocket | undefined;
  let receiver: WebSocket | undefined;
  let focus: string | undefined;
  let showing: 'webcam' | 'screenshare' | 'own' | undefined;
  const presenters = new Set<string>();
  let screenOwner: string | undefined;
  // Frames and participant events arrive over separate sockets. A screen
  // can appear before its start event, or after a reconnect without one.
  let shareUntil = 0;
  let own: { picture: Buffer; sentAt?: number } | undefined;
  let ownTimer: NodeJS.Timeout | undefined;

  function clear() {
    if (showing && receiver?.readyState === WebSocket.OPEN) receiver.send('clear');
    showing = undefined;
  }

  function setCameraFocus(id?: string) {
    if (focus !== id && showing === 'webcam') clear();
    focus = id;
  }

  function setScreenShare(id: string, active: boolean) {
    if (active) {
      if (showing === 'webcam') clear();
      presenters.add(id);
      return;
    }
    const wasSharing = presenters.delete(id);
    if (screenOwner === id || (!screenOwner && wasSharing && !presenters.size)) {
      if (showing === 'screenshare') clear();
      shareUntil = 0;
      screenOwner = undefined;
    }
  }

  function setOwnScreen(picture?: Buffer) {
    own = picture && { picture };
    if (own) {
      if (showing === 'webcam') clear();
      ownTimer ??= setInterval(sendOwnScreen, OWN_SCREEN_MS);
      return;
    }
    clearInterval(ownTimer);
    ownTimer = undefined;
    if (showing === 'own') clear();
  }

  function sendOwnScreen() {
    const now = performance.now();
    if (!own || !canReceive() || receiver?.readyState !== WebSocket.OPEN || receiver.bufferedAmount || now < shareUntil) return;
    if (own.sentAt !== undefined && now - own.sentAt < OWN_SCREEN_RENEW_MS) return;
    own.sentAt = now;
    showing = 'own';
    receiver.send(own.picture, { binary: true });
  }

  const cleanup = () => {
    clearInterval(ownTimer);
    source?.terminate();
    receiver?.terminate();
    source = undefined;
    receiver = undefined;
    server.close();
  };
  signal.addEventListener('abort', cleanup, { once: true });

  function accept(req: IncomingMessage, socket: Duplex, head: Buffer, kind: 'source' | 'receiver') {
    server.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {});
      if (kind === 'source') {
        source = ws;
        ws.on('message', (message, binary) => {
          if (binary || !canReceive() || receiver?.readyState !== WebSocket.OPEN || receiver.bufferedAmount !== 0) return;
          let payload: VideoEvent;
          try { payload = JSON.parse(message.toString()); } catch { return; }
          if (payload?.event !== 'video_separate_png.data') return;
          const expected = getBotId();
          if (!expected || identifier(payload.data?.bot?.id) !== expected) return;
          const data = payload.data?.data;
          if (data?.type !== 'webcam' && data?.type !== 'screenshare') return;
          const id = identifier(data.participant?.id);
          if (id === expected) return;
          if (data.type === 'webcam' && (!focus || id !== focus || presenters.size || own || performance.now() < shareUntil)) return;
          const png = frame(data.buffer);
          if (!png) return;
          if (data.type === 'screenshare') {
            screenOwner = id;
            shareUntil = performance.now() + 2500;
          }
          showing = data.type;
          receiver.send(png, { binary: true });
        });
        ws.on('close', () => {
          if (source !== ws) return;
          source = undefined;
          clear();
        });
      } else {
        receiver = ws;
        ws.on('close', () => { if (receiver === ws) receiver = undefined; });
      }
    });
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (signal.aborted) return reject(socket, '403 Forbidden');
    if (req.url === sourcePath) {
      if (source) return reject(socket, '409 Conflict');
      return accept(req, socket, head, 'source');
    }
    if (req.url === listenerPath) {
      if (!canReceive() || receiver || req.headers.origin !== origin) return reject(socket, '403 Forbidden');
      return accept(req, socket, head, 'receiver');
    }
    return reject(socket, '404 Not Found');
  }

  return { sourcePath, listenerPath, upgrade, setCameraFocus, setScreenShare, setOwnScreen };
}
