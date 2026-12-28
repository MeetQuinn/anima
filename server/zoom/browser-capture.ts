import { WebSocket } from 'ws';

import { ZoomError } from './invite.js';

const ANSWER_TIMEOUT_MS = 5_000;
// Chrome sends up to 60 pictures a second while something moves. The upload is the agent's own line.
const FRAME_INTERVAL_MS = 100;
const NOT_HEADLESS = 'That browser has a window on this computer. Start one with --headless, or share the window.';

interface Message {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: unknown;
  params?: { sessionId?: number | string; data?: string; visible?: boolean; targetInfo?: { targetId: string; type: string } };
}

/** Send what a headless browser shows, for as long as somebody else drives it. This never clicks, types or opens anything. */
export async function captureBrowser(address: string, signal: AbortSignal, onFrame: (jpeg: Buffer) => void): Promise<void> {
  signal.throwIfAborted();
  const browser = new WebSocket(address, { handshakeTimeout: ANSWER_TIMEOUT_MS, followRedirects: false, perMessageDeflate: false });
  const waiting = new Map<number, (message: Message) => void>();
  let calls = 0;
  // The tabs that draw, by session, with the newest picture of each. A popup or a second window
  // draws beside the one it came from, so only the last to come to the front is shown.
  const drawing = new Map<string, string | undefined>();
  let shown: string | undefined;
  let timer: NodeJS.Timeout | undefined;

  const call = (method: string, params: object = {}, sessionId?: string) => new Promise<Message>(resolve => {
    waiting.set(++calls, resolve);
    browser.send(JSON.stringify({ id: calls, method, params, sessionId }), () => undefined);
  });
  const show = () => {
    if (timer) return;
    const picture = [...drawing.values()].at(-1);
    if (!picture || picture === shown) return;
    shown = picture;
    onFrame(Buffer.from(picture, 'base64'));
    timer = setTimeout(() => { timer = undefined; show(); }, FRAME_INTERVAL_MS);
  };
  const leave = (sessionId: string) => {
    drawing.delete(sessionId);
    show();
  };
  const watch = async (targetId: string) => {
    const { result } = await call('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = result?.sessionId as string | undefined;
    if (!sessionId) return;
    // Without this, Chrome accepts the screencast and never sends a picture.
    await call('Page.enable', {}, sessionId);
    await call('Page.startScreencast', { format: 'jpeg', quality: 65, maxWidth: 1920, maxHeight: 1080 }, sessionId);
  };
  const receive = (message: Message) => {
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    } else if (message.method === 'Target.targetCreated' && message.params?.targetInfo?.type === 'page') {
      void watch(message.params.targetInfo.targetId);
    } else if (message.method === 'Target.detachedFromTarget') {
      leave(String(message.params?.sessionId));
    } else if (message.method === 'Page.screencastVisibilityChanged' && message.sessionId) {
      if (!message.params?.visible) leave(message.sessionId);
      else if (!drawing.has(message.sessionId)) drawing.set(message.sessionId, undefined);
    } else if (message.method === 'Page.screencastFrame' && message.sessionId) {
      void call('Page.screencastFrameAck', { sessionId: message.params?.sessionId }, message.sessionId);
      // A last picture can still come from a tab that has just gone to the back.
      if (!drawing.has(message.sessionId)) return;
      drawing.set(message.sessionId, message.params?.data);
      show();
    }
  };
  browser.on('message', data => {
    try { receive(JSON.parse(String(data)) as Message); } catch { /* Whatever this is, it isn't a browser's message. */ }
  });
  // Every failure also closes the connection.
  browser.on('error', () => undefined);
  const closed = new Promise<void>(resolve => { browser.once('close', () => resolve()); });
  const opened = new Promise<boolean>(resolve => { browser.once('open', () => resolve(true)); });
  const stop = () => browser.terminate();
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (!await Promise.race([opened, closed])) {
      throw new ZoomError('No browser answers at that address. Check that it is still running, and get its address again.', 409);
    }
    // A browser with a window can be somebody's own. Showing windows is a choice its owner makes in the settings.
    const commandLine = (await Promise.race([call('SystemInfo.getInfo'), closed]))?.result?.commandLine;
    if (typeof commandLine !== 'string' || !/\s--headless\b/.test(commandLine)) throw new ZoomError(NOT_HEADLESS, 403);
    // Attaching to new tabs automatically would leave the tool that opened a popup waiting for it.
    void call('Target.setDiscoverTargets', { discover: true });
    await closed;
    throw new ZoomError('The shared browser closed.', 409);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    browser.terminate();
  }
}
