import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';

const token = () => randomBytes(32).toString('base64url');

// Unlike the camera page, this viewer never requests microphone or audio access.
// Blank the last frame on disconnect, including when the dashboard disappears.
function viewer(socketPath: string) {
  return `<!doctype html><meta name="referrer" content="no-referrer">
<style>body{margin:0;background:#000}img,iframe{display:block;width:100vw;height:100vh;object-fit:contain;border:0}</style>
<img alt=""><script>
const screenImage = document.querySelector('img');
const socket = new WebSocket('wss://' + location.host + '${socketPath}');
let webpage;
let drawing = false;
let next;
let timer;
function clearFrame() {
  clearTimeout(timer);
  URL.revokeObjectURL(screenImage.src);
  screenImage.removeAttribute('src');
  webpage?.remove();
}
socket.onmessage = async ({data}) => {
  if (typeof data === 'string') {
    if (!webpage && data.startsWith('https://')) {
      webpage = document.createElement('iframe');
      webpage.setAttribute('sandbox', 'allow-scripts');
      webpage.referrerPolicy = 'no-referrer';
      webpage.src = data;
      document.body.replaceChildren(webpage);
    }
    clearTimeout(timer);
    timer = setTimeout(clearFrame, 6000);
    return;
  }
  if (webpage) return;
  // Skip pictures it has no time for, but never the last: a still page sends no other.
  next = data;
  if (drawing) return;
  drawing = true;
  while (next) {
    const url = URL.createObjectURL(next);
    next = undefined;
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (socket.readyState !== WebSocket.OPEN) { URL.revokeObjectURL(url); break; }
      clearFrame();
      screenImage.src = url;
      timer = setTimeout(clearFrame, 6000);
    } catch { URL.revokeObjectURL(url); }
  }
  drawing = false;
};
socket.onclose = clearFrame;
</script>`;
}

type Upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

export class ScreenOutput {
  private readonly pages = new Map<string, string>();
  private readonly sockets = new Map<string, Upgrade>();

  register(app: FastifyInstance) {
    app.get<{ Params: { token: string } }>('/webhooks/zoom/:token/present', async ({ params, method }, reply) => {
      reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Permissions-Policy', 'microphone=(), camera=(), display-capture=(), autoplay=(), geolocation=()')
        .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src blob:; connect-src wss:; frame-src https:; frame-ancestors 'none'");
      const path = this.pages.get(params.token);
      if (!path) return reply.code(404).send();
      if (method === 'HEAD') return reply.code(204).send();
      this.pages.delete(params.token);
      return reply.type('text/html; charset=utf-8').send(viewer(path));
    });
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const accept = this.sockets.get(req.url ?? '');
    if (!accept) return false;
    accept(req, socket, head);
    return true;
  }

  publish(origin: string, signal: AbortSignal, connected: () => void, disconnected: () => void, webpage?: string) {
    signal.throwIfAborted();
    const key = token();
    const path = '/webhooks/zoom/' + token() + '/frames';
    const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 256 });
    let viewer: WebSocket | undefined;
    // A still window or page sends no other frame, so the newest one always gets through.
    let newest: Buffer | undefined;
    let sending = false;
    const sendNewest = () => {
      if (!newest || sending || viewer?.readyState !== WebSocket.OPEN) return;
      const frame = newest;
      newest = undefined;
      sending = true;
      viewer.send(frame, () => { sending = false; sendNewest(); });
    };
    let heartbeat: NodeJS.Timeout | undefined;
    this.pages.set(key, path);
    this.sockets.set(path, (req, socket, head) => {
      if (req.headers.origin !== origin || this.pages.has(key)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      server.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.delete(path);
        viewer = ws;
        // Recall grants meeting audio to top-level pages. Never navigate one to an arbitrary URL.
        if (webpage) ws.send(new URL(webpage).href);
        else sendNewest();
        connected();
        let alive = true;
        ws.on('pong', () => { alive = true; });
        heartbeat = setInterval(() => {
          if (!alive) return ws.terminate();
          alive = false;
          ws.ping();
          ws.send('live');
        }, 2500);
        ws.on('error', () => ws.terminate());
        ws.once('close', () => { if (!signal.aborted) disconnected(); });
      });
    });
    signal.addEventListener('abort', () => {
      this.pages.delete(key);
      this.sockets.delete(path);
      newest = undefined;
      clearInterval(heartbeat);
      viewer?.terminate();
      server.close();
    }, { once: true });
    return {
      url: origin + '/webhooks/zoom/' + key + '/present',
      send(jpeg: Buffer) {
        if (signal.aborted) return;
        newest = jpeg;
        sendNewest();
      },
    };
  }
}
