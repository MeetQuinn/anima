import { connectBrowser, type BrowserMessage } from './devtools.js';
import { ZoomError } from './invite.js';

// Chrome sends up to 60 pictures a second while something moves. The upload is the agent's own line.
const FRAME_INTERVAL_MS = 100;

/** Send what a headless browser shows, for as long as somebody else drives it. This never clicks, types or opens anything. */
export async function captureBrowser(address: string, signal: AbortSignal, onFrame: (jpeg: Buffer) => void): Promise<void> {
  // The tabs that draw, by session, with the newest picture of each. A popup or a second window
  // draws beside the one it came from, so only the last to come to the front is shown.
  const drawing = new Map<string, string | undefined>();
  let shown: string | undefined;
  let timer: NodeJS.Timeout | undefined;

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
  const receive = ({ method, params, sessionId }: BrowserMessage) => {
    if (method === 'Target.targetCreated') {
      const { targetId, type } = params?.targetInfo as { targetId: string; type: string };
      if (type === 'page') void watch(targetId);
    } else if (method === 'Target.detachedFromTarget') {
      leave(String(params?.sessionId));
    } else if (method === 'Page.screencastVisibilityChanged' && sessionId) {
      if (!params?.visible) leave(sessionId);
      else if (!drawing.has(sessionId)) drawing.set(sessionId, undefined);
    } else if (method === 'Page.screencastFrame' && sessionId) {
      void call('Page.screencastFrameAck', { sessionId: params?.sessionId }, sessionId);
      // A last picture can still come from a tab that has just gone to the back.
      if (!drawing.has(sessionId)) return;
      drawing.set(sessionId, params?.data as string);
      show();
    }
  };
  const { call, close, closed } = await connectBrowser(address, signal, receive);
  try {
    // Attaching to new tabs automatically would leave the tool that opened a popup waiting for it.
    void call('Target.setDiscoverTargets', { discover: true });
    await closed;
    throw new ZoomError('The shared browser closed.', 409);
  } finally {
    clearTimeout(timer);
    close();
  }
}
