import type { ScreenStatus, ZoomStatus } from '../../shared/zoom.js';
import { captureBrowser } from './browser-capture.js';
import { ZoomError } from './invite.js';
import type { createRecall } from './recall.js';
import { captureScreen, listScreenSources } from './screen-capture.js';
import type { ScreenCommand, ScreenResult } from './screen-command.js';
import type { ScreenOutput } from './screen-output.js';

interface PresentationOptions {
  signal: AbortSignal;
  publicUrl: string;
  output: ScreenOutput;
  localPresentation: ZoomStatus['localPresentation'];
  recall: Pick<ReturnType<typeof createRecall>, 'present' | 'stopPresenting'>;
  botId: string;
  /** What the room is shown, until sharing ends. */
  onPicture?: (jpeg?: Buffer) => void;
  onSharing?: (sharing: boolean) => void;
}

type Source = Extract<ScreenCommand, { kind: 'window' | 'display' | 'browser' }>;
type Share = {
  source: Source;
  cancel: AbortController;
  /** The picture is on its way to Zoom, or sharing has ended. */
  settled: Promise<void>;
  settle: () => void;
  error?: string;
  post?: Promise<void>;
  stopping?: Promise<void>;
  timeout?: NodeJS.Timeout;
};

// With the wait for a first frame, this stays under the local bridge's 40 seconds.
const CONNECT_TIMEOUT_MS = 20_000;

const local = { captureScreen, listScreenSources, captureBrowser };

// Each instance owns exactly one meeting. Never look up a new bot during an async start or stop.
export class MeetingPresentation {
  private current?: Share;
  private status: ScreenStatus = { state: 'idle' };

  constructor(private readonly options: PresentationOptions, private readonly host = local) {}

  get snapshot() { return this.status; }

  async run(command: Exclude<ScreenCommand, { kind: 'ready' }>): Promise<ScreenResult> {
    const { signal, localPresentation: access } = this.options;
    if (signal.aborted) throw new ZoomError('This meeting has ended.', 409);
    if (command.kind === 'status') return this.status;
    if (command.kind === 'stop') {
      if (this.current) await this.stop(this.current);
      else this.status = { state: 'idle' };
      if (this.status.error) throw new ZoomError(this.status.error, 502);
      return this.status;
    }
    const showsThisMac = command.kind === 'list' || 'id' in command;
    if (showsThisMac && (!access || access === 'off')) {
      throw new ZoomError('Enable “Present from this Mac” in Zoom settings before the meeting to use local windows or displays.', 403);
    }
    if (command.kind === 'display' && access !== 'displays') {
      throw new ZoomError('Only individual windows are allowed. Choose a window or enable displays before the next meeting.', 403);
    }
    if (command.kind === 'list') {
      const sources = await this.host.listScreenSources(signal);
      if (signal.aborted) throw new ZoomError('This meeting has ended.', 409);
      return { ...this.status, windows: sources.windows, displays: access === 'displays' ? sources.displays : [] };
    }
    // A share that just failed may still be taking its page back from Zoom.
    await this.current?.stopping;
    if (command.kind === 'browser' && this.status.state === 'sharing' && this.current?.source.kind === 'browser'
      && this.current.source.address === command.address) return this.status;
    if (this.current) throw new ZoomError('Stop the current presentation before starting another.', 409);
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const share: Share = { source: command, cancel: new AbortController(), settled, settle };
    this.current = share;
    this.status = { state: 'starting', source: command.kind };
    if ('id' in command) this.status.id = command.id;
    const active = AbortSignal.any([signal, share.cancel.signal]);
    active.addEventListener('abort', share.settle, { once: true });
    const { botId, recall } = this.options;
    try {
      const url = await this.presentationPage(command, share, active);
      active.throwIfAborted();
      share.post = recall.present(botId, url);
      await share.post;
      // Recall takes the request before it opens the page. Whoever shares wants to know how it went.
      await share.settled;
      active.throwIfAborted();
      return this.status;
    } catch (error) {
      if (active.aborted) throw share.error ? new ZoomError(share.error, 502) : new ZoomError('Screen sharing was cancelled.', 409);
      const reason = error instanceof ZoomError ? error.message : 'Could not start screen sharing. Check Zoom host permissions.';
      await this.stop(share, reason);
      throw new ZoomError(this.status.error ?? reason, 502);
    }
  }

  private async presentationPage(target: Source, share: Share, active: AbortSignal) {
    const { output, publicUrl, onPicture, onSharing } = this.options;
    const fail = (reason: string) => {
      if (!active.aborted) void this.stop(share, reason);
    };
    const page = output.publish(publicUrl, active, () => {
      clearTimeout(share.timeout);
      this.status = { ...this.status, state: 'sharing' };
      share.settle();
      onSharing?.(true);
      active.addEventListener('abort', () => onSharing?.(false), { once: true });
    }, () => fail('The presentation page disconnected.'));

    active.addEventListener('abort', () => onPicture?.(), { once: true });
    await this.startCapture(target, active, picture => {
      page.send(picture);
      onPicture?.(picture);
    }, fail);
    active.throwIfAborted();
    share.timeout = setTimeout(() => fail('Recall did not open the shared screen in time. Try again.'), CONNECT_TIMEOUT_MS);
    active.addEventListener('abort', () => clearTimeout(share.timeout), { once: true });
    return page.url;
  }

  private async startCapture(target: Source, active: AbortSignal,
    send: (frame: Buffer) => void, fail: (reason: string) => void) {

    // Fail locally on missing permission or a stale window before changing Zoom output.
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new ZoomError('Timed out waiting for the first screen frame.')), 18_000);
      const cancelled = () => {
        clearTimeout(timeout);
        reject(new ZoomError('Screen sharing was cancelled.', 409));
      };
      active.addEventListener('abort', cancelled, { once: true });
      let started = false;
      const show = (frame: Buffer) => {
        if (active.aborted) return;
        if (!started) {
          started = true;
          clearTimeout(timeout);
          active.removeEventListener('abort', cancelled);
          resolve();
        }
        send(frame);
      };
      const capture = target.kind === 'browser' ? this.host.captureBrowser(target.address, active, show)
        : this.host.captureScreen(target, active, show);
      void capture.then(() => { if (!active.aborted) throw new ZoomError('Screen capture ended.'); }).catch(error => {
        const message = error instanceof ZoomError ? error.message : 'Screen capture failed.';
        if (started) fail(message);
        else reject(new ZoomError(message));
      });
    });
  }

  private stop(share: Share, error?: string): Promise<void> {
    if (share.stopping) return share.stopping;
    this.status = { ...this.status, state: 'stopping' };
    // Revoke local media immediately. Serialize DELETE after an in-flight POST so
    // a late start cannot override the user's stop.
    share.error = error;
    share.cancel.abort();
    const { recall, botId } = this.options;
    share.stopping = (async () => {
      if (share.post) {
        await share.post.catch(() => undefined);
        try {
          await recall.stopPresenting(botId);
        } catch {
          share.stopping = undefined;
          this.status = { ...this.status, state: 'failed', error: 'Could not confirm that sharing stopped. Retry stop or check Zoom.' };
          return;
        }
      }
      this.current = undefined;
      this.status = error ? { state: 'failed', error } : { state: 'idle' };
    })();
    return share.stopping;
  }
}
