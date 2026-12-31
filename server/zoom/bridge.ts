import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';

import { resolveAnimaHome, withAnimaHome } from '../anima-home.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { LiveQuery, MeetingId, MeetingRequestId, MeetingUpdate, LiveTranscript, TalkRequest, TalkResult } from '../../shared/meeting.js';
import { MeetingOptions, OwnVoice, ZoomVoice, ZoomVoiceId, type ZoomStatus } from '../../shared/zoom.js';
import { meetingLink, ZoomError } from './invite.js';
import { ChatCommand } from './chat-command.js';
import { ScreenCommand, ScreenResult } from './screen-command.js';

const SOCKET_NAME = 'zoom.sock';
const MAX_SOCKET_PATH_BYTES = 100;
// Includes the UTF-8 meeting background and JSON escaping.
const MAX_REQUEST_BYTES = 80 * 1024;
const TIMEOUT_MS = 40_000;
// The answer comes when the voice has said the whole part.
const SAY_TIMEOUT_MS = 180_000;

const agentId = z.string().regex(PATH_SAFE_ID);
const BridgeRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('join'), agentId, meetingUrl: z.string(), options: MeetingOptions }).strict(),
  z.object({ action: z.literal('status'), agentId }).strict(),
  z.object({ action: z.literal('set-voice'), agentId, voice: ZoomVoiceId }).strict(),
  z.object({ action: z.literal('leave'), agentId, meetingId: MeetingId }).strict(),
  z.object({ action: z.literal('context'), agentId, update: MeetingUpdate }).strict(),
  z.object({ action: z.literal('say'), agentId, part: TalkRequest }).strict(),
  z.object({ action: z.literal('transcript'), agentId, query: LiveQuery }).strict(),
  z.object({ action: z.literal('chat'), agentId, command: ChatCommand }).strict(),
  z.object({ action: z.literal('share-screen'), agentId, command: ScreenCommand }).strict(),
]);
type BridgeRequest = z.infer<typeof BridgeRequest>;
type ZoomBridgeStatus = Pick<ZoomStatus, 'enabled' | 'voice' | 'ownVoice' | 'meeting'>;
type BridgeResponse = { ok: true; status?: ZoomBridgeStatus; transcript?: LiveTranscript; talk?: TalkResult; screen?: ScreenResult } | { ok: false; error: string };
interface ZoomBridgeService {
  join(agentId: string, meetingUrl: string, options: MeetingOptions): Promise<unknown>;
  status(agentId: string): Promise<ZoomBridgeStatus>;
  setVoice(agentId: string, voice: ZoomVoiceId): Promise<void>;
  leave(agentId: string, meetingId: string): Promise<ZoomBridgeStatus>;
  context(agentId: string, update: MeetingUpdate): Promise<void>;
  say(agentId: string, part: TalkRequest): Promise<TalkResult>;
  transcript(agentId: string, query: LiveQuery): LiveTranscript;
  chat(agentId: string, command: ChatCommand): Promise<void>;
  shareScreen(agentId: string, command: ScreenCommand): Promise<ScreenResult>;
}

const SocketStatus = z.object({
  enabled: z.boolean(),
  voice: ZoomVoice,
  ownVoice: OwnVoice.optional(),
  meeting: z.object({
    state: z.enum(['joining', 'waiting_room', 'waiting_permission', 'connecting', 'speaking', 'leaving', 'leave_failed']),
    startedAt: z.string(),
    id: MeetingId.optional(),
    title: z.string().min(1).max(160).optional(),
    pendingRequests: z.array(MeetingRequestId).optional(),
  }).strict().nullable(),
}).strict();

export function zoomBridgeSocketPath(animaHome = resolveAnimaHome()): string {
  const path = join(animaHome, 'run', SOCKET_NAME);
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new ZoomError('Anima home is too long for the local Zoom bridge. Use a shorter ANIMA_HOME path.');
  }
  return path;
}

export async function startZoomBridge(
  zoom: ZoomBridgeService,
): Promise<() => Promise<void>> {
  const animaHome = resolveAnimaHome();
  const socketPath = zoomBridgeSocketPath(animaHome);
  await mkdir(join(animaHome, 'run'), { recursive: true, mode: 0o700 });
  await clearStaleSocket(socketPath);

  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    handleClient(socket, animaHome, zoom);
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

export async function requestZoomVoice(agentId: string, voice: ZoomVoiceId): Promise<void> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const response = await request(zoomBridgeSocketPath(), { action: 'set-voice', agentId, voice });
  if (!response.ok) throw new ZoomError(response.error);
}

export async function requestZoomLeave(agentId: string, meetingId: string): Promise<ZoomBridgeStatus> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsedMeetingId = MeetingId.safeParse(meetingId);
  if (!parsedMeetingId.success) throw new ZoomError('Use a meeting ID from anima zoom status.');
  const response = await request(zoomBridgeSocketPath(), { action: 'leave', agentId, meetingId: parsedMeetingId.data });
  if (!response.ok) throw new ZoomError(response.error);
  if (!response.status) throw new ZoomError('The local Zoom bridge returned an invalid response.');
  return response.status;
}

export async function requestMeetingContext(agentId: string, update: MeetingUpdate): Promise<void> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsed = MeetingUpdate.safeParse(update);
  if (!parsed.success) throw new ZoomError(parsed.error.issues[0]!.message);
  const response = await request(zoomBridgeSocketPath(), { action: 'context', agentId, update: parsed.data });
  if (!response.ok) throw new ZoomError(response.error);
}

export async function requestMeetingSay(agentId: string, part: TalkRequest): Promise<TalkResult> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsed = TalkRequest.safeParse(part);
  if (!parsed.success) throw new ZoomError(parsed.error.issues[0]!.message);
  const response = await request(zoomBridgeSocketPath(), { action: 'say', agentId, part: parsed.data }, SAY_TIMEOUT_MS);
  if (!response.ok) throw new ZoomError(response.error);
  if (!response.talk) throw new ZoomError('The local Zoom bridge returned an invalid response.');
  return response.talk;
}

export async function requestMeetingTranscript(agentId: string, query: LiveQuery): Promise<LiveTranscript> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsed = LiveQuery.safeParse(query);
  if (!parsed.success) throw new ZoomError('The live transcript query was invalid.');
  const response = await request(zoomBridgeSocketPath(), { action: 'transcript', agentId, query: parsed.data });
  if (!response.ok) throw new ZoomError(response.error);
  if (!response.transcript) throw new ZoomError('The local Zoom bridge returned an invalid response.');
  return response.transcript;
}

export async function requestZoomChat(agentId: string, command: ChatCommand): Promise<void> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsed = ChatCommand.safeParse(command);
  if (!parsed.success) throw new ZoomError(parsed.error.issues[0]!.message);
  const response = await request(zoomBridgeSocketPath(), { action: 'chat', agentId, command: parsed.data });
  if (!response.ok) throw new ZoomError(response.error);
}

export async function requestZoomShareScreen(agentId: string, command: ScreenCommand): Promise<ScreenResult> {
  if (!PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom is unavailable for this agent identity.');
  const parsed = ScreenCommand.safeParse(command);
  if (!parsed.success) throw new ZoomError('The screen sharing request was invalid.');
  const response = await request(zoomBridgeSocketPath(), { action: 'share-screen', agentId, command: parsed.data });
  if (!response.ok) throw new ZoomError(response.error);
  if (!response.screen) throw new ZoomError('The local Zoom bridge returned an invalid response.');
  return response.screen;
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
  zoom: ZoomBridgeService,
): void {
  let body = '';
  socket.setTimeout(TIMEOUT_MS, () => socket.destroy());
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) socket.destroy();
  });
  // Socket event callbacks can run outside the async scope that bound the listener.
  socket.on('end', () => void withAnimaHome(animaHome, respond));
  socket.on('error', () => undefined);

  async function respond(): Promise<void> {
    let failed = 'Zoom could not complete this request.';
    try {
      const input = parseRequest(body);
      if (input.action === 'join') failed = 'Zoom could not join the meeting.';
      if (input.action === 'set-voice') failed = 'Zoom could not change the voice.';
      if (input.action === 'context') failed = 'Voice did not confirm the update. Check the meeting status.';
      if (input.action === 'say') failed = 'Voice did not confirm this part. Check the meeting status.';
      if (input.action === 'chat') failed = 'Zoom could not send the chat message.';
      if (input.action === 'share-screen') failed = 'Zoom could not update screen sharing.';
      switch (input.action) {
        case 'join':
          await zoom.join(input.agentId, input.meetingUrl, input.options);
          writeResponse(socket, { ok: true });
          break;
        case 'status':
          writeResponse(socket, { ok: true, status: redactStatus(await zoom.status(input.agentId)) });
          break;
        case 'set-voice':
          await zoom.setVoice(input.agentId, input.voice);
          writeResponse(socket, { ok: true });
          break;
        case 'leave':
          writeResponse(socket, { ok: true, status: redactStatus(await zoom.leave(input.agentId, input.meetingId)) });
          break;
        case 'context':
          await zoom.context(input.agentId, input.update);
          writeResponse(socket, { ok: true });
          break;
        case 'say':
          socket.setTimeout(SAY_TIMEOUT_MS);
          writeResponse(socket, { ok: true, talk: await zoom.say(input.agentId, input.part) });
          break;
        case 'transcript':
          writeResponse(socket, { ok: true, transcript: zoom.transcript(input.agentId, input.query) });
          break;
        case 'chat':
          await zoom.chat(input.agentId, input.command);
          writeResponse(socket, { ok: true });
          break;
        case 'share-screen':
          writeResponse(socket, { ok: true, screen: await zoom.shareScreen(input.agentId, input.command) });
          break;
      }
    } catch (error) {
      writeResponse(socket, { ok: false, error: error instanceof ZoomError ? error.message : failed });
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
  const request = BridgeRequest.safeParse(value);
  if (!request.success) throw new ZoomError('The local Zoom request was invalid.');
  if (request.data.action === 'join') request.data.meetingUrl = meetingLink(request.data.meetingUrl);
  return request.data;
}

function writeResponse(socket: Socket, response: BridgeResponse): void {
  socket.end(JSON.stringify(response));
}

function request(socketPath: string, payload: BridgeRequest, timeoutMs = TIMEOUT_MS): Promise<BridgeResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let body = '';
    const finish = () => {
      try {
        const parsed: unknown = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        const result = parsed as Record<string, unknown>;
        if (result.ok === true) {
          const status = SocketStatus.optional().parse(result.status);
          const transcript = LiveTranscript.optional().parse(result.transcript);
          const talk = TalkResult.optional().parse(result.talk);
          const screen = ScreenResult.optional().parse(result.screen);
          resolve({ ok: true, ...(status ? { status } : {}), ...(transcript ? { transcript } : {}), ...(talk ? { talk } : {}), ...(screen ? { screen } : {}) });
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
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new ZoomError('The local Zoom bridge did not respond. Try again.'));
    });
  });
}

function redactStatus(status: ZoomBridgeStatus): ZoomBridgeStatus {
  const { enabled, voice, ownVoice } = status;
  if (!status.meeting) return { enabled, voice, ownVoice, meeting: null };
  const { state, startedAt, id, title, pendingRequests } = status.meeting;
  return {
    enabled, voice, ownVoice,
    meeting: {
      state, startedAt,
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
      ...(pendingRequests ? { pendingRequests: [...pendingRequests] } : {}),
    },
  };
}
