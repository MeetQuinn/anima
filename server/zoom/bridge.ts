import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { join } from 'node:path';

import { resolveAnimaHome, withAnimaHome } from '../anima-home.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { MeetingOptions, type ZoomStatus } from '../../shared/zoom.js';
import { meetingLink, ZoomError } from './invite.js';

const SOCKET_NAME = 'zoom.sock';
const MAX_SOCKET_PATH_BYTES = 100;
// Includes a UTF-8 meeting brief and JSON escaping.
const MAX_REQUEST_BYTES = 80 * 1024;

type JoinRequest = { action: 'join'; agentId: string; meetingUrl: string; options: MeetingOptions };
type JoinMeeting = (agentId: string, meetingUrl: string, options: MeetingOptions) => Promise<unknown>;
type StatusRequest = { action: 'status'; agentId: string };
type BridgeRequest = JoinRequest | StatusRequest;
type ZoomBridgeStatus = Pick<ZoomStatus, 'enabled' | 'meeting'>;
type BridgeResponse = { ok: true; status?: ZoomBridgeStatus } | { ok: false; error: string };

export function zoomBridgeSocketPath(animaHome = resolveAnimaHome()): string {
  const path = join(animaHome, 'run', SOCKET_NAME);
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new ZoomError('Anima home is too long for the local Zoom bridge. Use a shorter ANIMA_HOME path.');
  }
  return path;
}

export async function startZoomBridge(
  joinMeeting: JoinMeeting,
  getStatus: (agentId: string) => Promise<ZoomBridgeStatus>,
): Promise<() => Promise<void>> {
  const animaHome = resolveAnimaHome();
  const socketPath = zoomBridgeSocketPath(animaHome);
  await mkdir(join(animaHome, 'run'), { recursive: true, mode: 0o700 });
  await clearStaleSocket(socketPath);

  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    handleClient(socket, animaHome, joinMeeting, getStatus);
  });
  try {
    await listen(server, socketPath);
    await chmod(socketPath, 0o600);
  } catch (error) {
    await close(server, sockets);
    throw error;
  }

  return async () => {
    await close(server, sockets);
    await unlink(socketPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  };
}

export async function requestZoomJoin(agentId: string, meetingUrl: string, options: MeetingOptions = {}): Promise<void> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const socketPath = zoomBridgeSocketPath();
  const response = await request(socketPath, { action: 'join', agentId, meetingUrl: meetingLink(meetingUrl), options });
  if (!response.ok) throw new ZoomError(response.error);
}

export async function requestZoomStatus(agentId: string): Promise<ZoomBridgeStatus> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const response = await request(zoomBridgeSocketPath(), { action: 'status', agentId });
  if (!response.ok) throw new ZoomError(response.error);
  if (!response.status) throw new ZoomError('The local Zoom bridge returned an invalid response.');
  return response.status;
}

async function clearStaleSocket(socketPath: string): Promise<void> {
  let entry: Awaited<ReturnType<typeof lstat>>;
  try {
    entry = await lstat(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!entry.isSocket()) throw new ZoomError('The local Zoom bridge path is unavailable.');
  if (await socketIsListening(socketPath)) throw new ZoomError('The local Zoom bridge is already running.');
  await unlink(socketPath);
}

function socketIsListening(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const done = (listening: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(listening);
    };
    socket.once('connect', () => done(true));
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code !== 'ECONNREFUSED'));
    socket.setTimeout(250, () => done(true));
  });
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

function close(server: Server, sockets: Set<Socket> = new Set()): Promise<void> {
  for (const socket of sockets) socket.destroy();
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function handleClient(
  socket: Socket,
  animaHome: string,
  joinMeeting: JoinMeeting,
  getStatus: (agentId: string) => Promise<ZoomBridgeStatus>,
): void {
  let body = '';
  socket.setTimeout(40_000, () => socket.destroy());
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) socket.destroy();
  });
  // Socket event callbacks can run outside the async scope that bound the listener.
  socket.on('end', () => void withAnimaHome(animaHome, respond));
  socket.on('error', () => undefined);

  async function respond(): Promise<void> {
    try {
      const input = parseRequest(body);
      if (input.action === 'join') {
        await joinMeeting(input.agentId, input.meetingUrl, input.options);
        writeResponse(socket, { ok: true });
      } else {
        const { enabled, meeting } = await getStatus(input.agentId);
        writeResponse(socket, { ok: true, status: { enabled, meeting } });
      }
    } catch (error) {
      writeResponse(socket, { ok: false, error: error instanceof ZoomError ? error.message : 'Zoom could not join the meeting.' });
    }
  }
}

function parseRequest(body: string): BridgeRequest {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new ZoomError('The local Zoom request was invalid.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ZoomError('The local Zoom request was invalid.');
  const { action, agentId, meetingUrl } = value as Record<string, unknown>;
  if (typeof agentId !== 'string' || !PATH_SAFE_ID.test(agentId)) {
    throw new ZoomError('The local Zoom request was invalid.');
  }
  if (action === 'status') return { action, agentId };
  if (action === 'join' && typeof meetingUrl === 'string') {
    const options = MeetingOptions.safeParse((value as Record<string, unknown>).options);
    if (options.success) return { action, agentId, meetingUrl: meetingLink(meetingUrl), options: options.data };
  }
  throw new ZoomError('The local Zoom request was invalid.');
}

function writeResponse(socket: Socket, response: BridgeResponse): void {
  socket.end(JSON.stringify(response));
}

function request(socketPath: string, payload: BridgeRequest): Promise<BridgeResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let body = '';
    const finish = () => {
      try {
        const parsed: unknown = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        const result = parsed as Record<string, unknown>;
        if (result.ok === true) {
          const status = parseStatus(result.status);
          resolve(status ? { ok: true, status } : { ok: true });
        }
        else if (result.ok === false && typeof result.error === 'string') resolve({ ok: false, error: result.error });
        else throw new Error();
      } catch {
        reject(new ZoomError('The local Zoom bridge returned an invalid response.'));
      }
    };
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.end(JSON.stringify(payload)));
    socket.on('data', (chunk: string) => { body += chunk; });
    socket.once('end', finish);
    socket.once('error', () => reject(new ZoomError('The local Zoom bridge is unavailable. Start the Anima dashboard and try again.')));
    socket.setTimeout(40_000, () => {
      socket.destroy();
      reject(new ZoomError('The local Zoom bridge did not respond. Try again.'));
    });
  });
}

function parseStatus(value: unknown): ZoomBridgeStatus | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
  const status = value as Record<string, unknown>;
  if (typeof status.enabled !== 'boolean' || (status.meeting !== null && (!status.meeting || typeof status.meeting !== 'object'))) throw new Error();
  return { enabled: status.enabled, meeting: status.meeting as ZoomStatus['meeting'] };
}
