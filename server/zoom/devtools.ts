import { WebSocket } from 'ws';

import { ZoomError } from './invite.js';

const ANSWER_TIMEOUT_MS = 5_000;
const NOT_HEADLESS = 'That browser has a window on this computer. Start one with --headless, or share the window.';

export interface BrowserMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message?: string };
  params?: Record<string, unknown>;
}

/**
 * Connect to a headless browser on this computer by its debugging address. The connection
 * lasts until the signal aborts or the browser closes. A call that loses it is never answered,
 * so wait for `closed` too.
 */
export async function connectBrowser(address: string, signal: AbortSignal, onEvent: (event: BrowserMessage) => void = () => undefined) {
  signal.throwIfAborted();
  const socket = new WebSocket(address, { handshakeTimeout: ANSWER_TIMEOUT_MS, followRedirects: false, perMessageDeflate: false });
  const waiting = new Map<number, (message: BrowserMessage) => void>();
  let calls = 0;
  const call = (method: string, params: object = {}, sessionId?: string) => new Promise<BrowserMessage>(resolve => {
    waiting.set(++calls, resolve);
    socket.send(JSON.stringify({ id: calls, method, params, sessionId }), () => undefined);
  });
  socket.on('message', data => {
    try {
      const message = JSON.parse(String(data)) as BrowserMessage;
      if (message.id === undefined) return onEvent(message);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    } catch { /* Whatever this is, it isn't a browser's message. */ }
  });
  // Every failure also closes the connection.
  socket.on('error', () => undefined);
  const close = () => socket.terminate();
  signal.addEventListener('abort', close, { once: true });
  const closed = new Promise<void>(resolve => { socket.once('close', () => { signal.removeEventListener('abort', close); resolve(); }); });
  const opened = new Promise<boolean>(resolve => { socket.once('open', () => resolve(true)); });
  try {
    if (!await Promise.race([opened, closed])) {
      throw new ZoomError('No browser answers at that address. Check that it is still running, and get its address again.', 409);
    }
    // A browser with a window can be somebody's own. Showing windows is a choice its owner makes in the settings.
    const commandLine = (await Promise.race([call('SystemInfo.getInfo'), closed]))?.result?.commandLine;
    if (typeof commandLine !== 'string' || !/\s--headless\b/.test(commandLine)) throw new ZoomError(NOT_HEADLESS, 403);
  } catch (error) {
    close();
    throw error;
  }
  return { call, close, closed };
}

export async function closeBrowser(address: string): Promise<void> {
  try {
    const { call, close, closed } = await connectBrowser(address, AbortSignal.timeout(ANSWER_TIMEOUT_MS));
    await Promise.race([call('Browser.close'), closed]);
    close();
  } catch { /* It is gone already. */ }
}
