import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

import { mixedBridge } from './mixed.js';
import { meetingPage, meter, type MeetingPageOptions } from './page.js';
import { screenInput } from './screen-input.js';
import { ScreenOutput } from './screen-output.js';

export type ZoomAudience = 'one-on-one' | 'team';

export interface MeetingSpeakerSignal {
  id: string;
  name?: string;
  active: boolean;
  /** Since Recall started recording. */
  atMs: number;
  /** On this process's clock (performance.now): when it reached us, and when it happened. */
  receivedAtMs?: number;
  occurredAtMs?: number;
}

export interface ZoomChatMessage {
  participantId: string;
  name?: string;
  text: string;
  to: 'everyone' | 'only_bot';
}

export interface ZoomMediaOptions extends MeetingPageOptions {
  receiveCamera?: boolean;
  signal: AbortSignal;
  publicUrl: string;
  getBotId: () => string | undefined;
  canSend: () => boolean;
  onEvent: (key: string, details?: { ms?: number }) => void;
  onAudience?: (mode: ZoomAudience, soleParticipant?: { id: string; name: string }) => void;
  /** Who else is in the call, as Zoom names them. */
  onPeople?: (names: string[]) => void;
  onSpeaker?: (signal: MeetingSpeakerSignal) => void;
  onChat?: (message: ZoomChatMessage) => void;
  onParticipantLeave?: (id: string) => void;
  connect: (offer: string) => Promise<{ answer: string; close: () => void }>;
}

interface Page {
  options: ZoomMediaOptions;
  used: boolean;
  bridge: ReturnType<typeof mixedBridge>;
  screen?: ReturnType<typeof screenInput>;
}

const mediaPath = '/webhooks/zoom/';
const token = () => randomBytes(32).toString('base64url');
type Route = { Params: { token: string } };

export class ZoomMedia {
  readonly output = new ScreenOutput();
  private pages = new Map<string, Page>();
  private sockets = new Map<string, Pick<Page['bridge'], 'upgrade'>>();

  publish(options: ZoomMediaOptions) {
    const { signal, publicUrl } = options;
    signal.throwIfAborted();
    const id = token();
    const mixedPath = mediaPath + token() + '/mixed';
    const screen = options.receiveScreen ? screenInput({
      signal, origin: publicUrl, getBotId: options.getBotId, canReceive: options.canSend,
    }) : undefined;
    const bridge = mixedBridge({
      ...options, origin: publicUrl, mixedPath,
      onCameraFocus: options.receiveCamera ? screen?.setCameraFocus : undefined,
      onScreenShare: screen?.setScreenShare,
    });
    this.pages.set(id, { options, bridge, screen, used: false });
    this.sockets.set(mixedPath, bridge);
    this.sockets.set(bridge.listenerPath, bridge);
    if (screen) {
      this.sockets.set(screen.sourcePath, screen);
      this.sockets.set(screen.listenerPath, screen);
    }
    signal.addEventListener('abort', () => {
      this.pages.delete(id);
      this.sockets.delete(mixedPath);
      this.sockets.delete(bridge.listenerPath);
      if (screen) {
        this.sockets.delete(screen.sourcePath);
        this.sockets.delete(screen.listenerPath);
      }
    }, { once: true });
    return {
      pageUrl: publicUrl + mediaPath + id + '/',
      mixedAudioUrl: publicUrl.replace(/^https:/, 'wss:') + mixedPath,
      ...(screen ? { screenVideoUrl: publicUrl.replace(/^https:/, 'wss:') + screen.sourcePath, setOwnScreen: screen.setOwnScreen } : {}),
    };
  }

  register(app: FastifyInstance) {
    this.output.register(app);
    app.server.on('upgrade', (req, socket, head) => {
      if (this.output.upgrade(req, socket, head)) return;
      const bridge = this.sockets.get(req.url ?? '');
      if (bridge) bridge.upgrade(req, socket, head);
      else socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    });
    app.register(async (scope) => {
      const path = mediaPath + ':token/';
      scope.addHook('onRequest', async (req, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
          .header('X-Content-Type-Options', 'nosniff');
        const page = this.pages.get((req.params as Route['Params']).token);
        if (!page) return reply.code(404).send();
        if (req.method === 'POST' && !page.options.canSend()) return reply.code(403).send();
      });
      scope.get<Route>(path, async ({ params, method }, reply) => {
        const page = this.pages.get(params.token);
        if (!page) return reply.code(404).send();
        if (method === 'HEAD') return reply.code(204).send();
        return reply.type('text/html; charset=utf-8').send(meetingPage(page.options));
      });
      scope.get(path + 'meter.js', async (_, reply) => reply.type('text/javascript').send(meter));
      scope.head<Route>(path + 'offer', async ({ params }, reply) =>
        reply.code(this.pages.get(params.token)?.options.canSend() ? 204 : 202).send());
      scope.post<Route>(path + 'event', { bodyLimit: 512 }, async ({ params, body }, reply) => {
        const page = this.pages.get(params.token);
        const event = body as { type?: string } | undefined;
        if (page && event?.type && ['peer-ready', 'peer-failed', 'mic-failed', 'audio-failed'].includes(event.type)) {
          page.options.onEvent(event.type);
        }
        return reply.code(204).send();
      });
      scope.post<Route>(path + 'offer', { bodyLimit: 100_000 }, async ({ params, body }, reply) => {
        const page = this.pages.get(params.token);
        if (!page || page.used || !page.options.canSend()) return reply.code(403).send();
        if (typeof body !== 'string' || !body.startsWith('v=0') || !body.includes('m=audio')) return reply.code(400).send();
        page.used = true;
        const { signal, connect, onEvent } = page.options;
        try {
          const live = await connect(body);
          if (signal.aborted) {
            live.close();
            return reply.code(410).send();
          }
          signal.addEventListener('abort', live.close, { once: true });
          const headers: Record<string, string> = { 'X-Audio-Path': page.bridge.listenerPath };
          if (page.screen) headers['X-Screen-Path'] = page.screen.listenerPath;
          return reply.headers(headers).type('application/sdp').send(live.answer);
        } catch {
          onEvent('live-failed');
          return reply.code(502).send();
        }
      });
    });
  }
}
