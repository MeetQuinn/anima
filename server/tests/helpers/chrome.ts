import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';

export type Request = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

/** As much of Chrome's debugging protocol as a share needs, with tab `a` open. `answer` can add to it. */
export async function fakeChrome(t: Pick<TestContext, 'after'>, commandLine = '/opt/chrome --headless=new --remote-debugging-port=0',
  answer: (request: Request, emit: (method: string, params: object, sessionId?: string) => void) => object | undefined = () => ({})) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  const requests: Request[] = [];
  let socket: WebSocket | undefined;
  const emit = (method: string, params: object, sessionId?: string) => socket!.send(JSON.stringify({ method, params, sessionId }));
  const openTab = (targetId: string, type = 'page') => emit('Target.targetCreated', { targetInfo: { targetId, type } });
  const front = (tab: string, visible: boolean) => emit('Page.screencastVisibilityChanged', { visible }, 'session-' + tab);
  server.on('connection', connected => {
    socket = connected;
    connected.on('message', data => {
      const request = JSON.parse(String(data)) as Request;
      requests.push(request);
      const result = request.method === 'SystemInfo.getInfo' ? { commandLine }
        : request.method === 'Target.attachToTarget' ? { sessionId: 'session-' + String(request.params.targetId) } : answer(request, emit);
      // Chrome is still waiting for something.
      if (!result) return;
      connected.send(JSON.stringify({ id: request.id, result }));
      if (request.method === 'Page.startScreencast') front(request.sessionId!.slice('session-'.length), true);
      if (request.method === 'Target.setDiscoverTargets') {
        openTab('a');
        openTab('worker', 'service_worker');
      }
    });
  });
  return {
    address: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/a1`,
    requests, openTab, front,
    closeTab: (tab: string) => emit('Target.detachedFromTarget', { sessionId: 'session-' + tab }),
    quit: () => socket!.close(),
    draw: (tab: string, picture: string) =>
      emit('Page.screencastFrame', { sessionId: 7, data: Buffer.from(picture).toString('base64') }, 'session-' + tab),
    watched: () => requests.filter(({ method }) => method === 'Page.startScreencast').map(({ sessionId }) => sessionId),
  };
}
