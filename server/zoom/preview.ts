import WebSocket from 'ws';

import type { ZoomVoice } from '../../shared/zoom.js';

const RATE = 24_000;
const SILENCE = Buffer.alloc(RATE / 5).toString('base64');

function wav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Both voices are Live voices. Preview the same model without opening a mic or creating a bot.
export function previewVoice(apiKey: string, voice: ZoomVoice, Socket = WebSocket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = new Socket('wss://api.openai.com/v1/live/sessions', {
      headers: { Authorization: 'Bearer ' + apiKey }, handshakeTimeout: 6_000,
    });
    const chunks: Buffer[] = [];
    let input: NodeJS.Timeout | undefined;
    let done = false;
    let bytes = 0;
    let trailingSilence = 0;
    const limit = setTimeout(() => finish(), 10_000);
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearInterval(input);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'session.close', event_id: crypto.randomUUID() }));
        socket.close();
      } else socket.terminate();
      if (bytes) resolve(wav(Buffer.concat(chunks)));
      else reject(new Error('No preview audio'));
    }
    socket.on('error', finish);
    socket.once('close', finish);
    socket.once('open', () => {
      socket.send(JSON.stringify({
        type: 'session.start', event_id: crypto.randomUUID(),
        session: {
          model: 'gpt-live-1.2', audio: { format: { type: 'audio/pcm', rate: RATE }, output: { voice } },
          input: [{ type: 'message', role: 'developer', content: [
            { type: 'input_text', text: 'Immediately say in Mandarin: 你好，我来参加今天的会议。能听到我说话吗？ Then stop and listen.' },
          ] }],
        },
      }));
    });
    socket.on('message', (raw) => {
      if (done) return;
      let event;
      try { event = JSON.parse(raw.toString()); } catch { return finish(); }
      if (event?.type === 'session.started' && !input) {
        input = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'session.input_audio.append', audio: SILENCE }));
        }, 100);
      }
      if (event?.type === 'error' || event?.type === 'session.closed') return finish();
      if (event?.type !== 'session.output_audio.delta' || typeof event.delta !== 'string') return;
      const pcm = Buffer.from(event.delta, 'base64');
      if (pcm.length % 2 || pcm.length > RATE * 10) return finish();
      let loud = false;
      for (let i = 0; i < pcm.length; i += 2) {
        if (Math.abs(pcm.readInt16LE(i)) > 200) { loud = true; break; }
      }
      if (!loud && !bytes) return;
      trailingSilence = loud ? 0 : trailingSilence + pcm.length;
      chunks.push(pcm);
      bytes += pcm.length;
      if (bytes >= RATE * 10 || trailingSilence >= RATE * 1.4) finish();
    });
  });
}
