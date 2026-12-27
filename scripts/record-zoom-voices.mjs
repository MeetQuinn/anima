// Records the clip each Zoom voice plays in the dashboard (web/src/assets/voices). Run it after adding a voice, or
// for all of them when GPT-Live's model changes. It needs ffmpeg, and Node 24 to read the TypeScript list.
//   OPENAI_API_KEY=… node scripts/record-zoom-voices.mjs [voice id …]     without ids: the voices that have no clip
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { zoomVoices } from '../shared/zoom-voices.ts';

const MODEL = 'gpt-live-1.2';
const RATE = 24_000;
const SILENCE = Buffer.alloc(RATE / 5).toString('base64');
const TRAILING_SILENCE_BYTES = RATE * 2 * 1.6;

const english = 'Hi, I’m here for today’s meeting. Can you hear me?';
const lines = {
  'Mandarin Chinese': '你好，我来参加今天的会议。能听到我说话吗？',
  English: english,
  General: english,
  Arabic: 'أهلاً، أنا معاكم في اجتماع النهارده. سامعيني؟',
  French: 'Bonjour, je suis là pour la réunion. Vous m’entendez ?',
  German: 'Hallo, ich bin beim heutigen Meeting dabei. Könnt ihr mich hören?',
  Hindi: 'नमस्ते, मैं आज की मीटिंग में हूँ। क्या आप मुझे सुन पा रहे हैं?',
  Japanese: 'こんにちは。今日の会議に参加しています。声は聞こえますか？',
  Korean: '안녕하세요. 오늘 회의에 참석했습니다. 제 목소리 잘 들리시나요?',
  Portuguese: 'Olá, estou aqui para a reunião de hoje. Vocês me ouvem bem?',
  Spanish: 'Hola, estoy aquí para la reunión de hoy. ¿Se me oye bien?',
  Turkish: 'Merhaba, bugünkü toplantıya katıldım. Sesimi duyabiliyor musunuz?',
};

const clipPath = (id) => fileURLToPath(new URL(`../web/src/assets/voices/${id}.mp3`, import.meta.url));

/** Has the voice say its line, and returns the sound (16-bit mono) and what it said. */
function record({ id, language }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('wss://api.openai.com/v1/live/sessions', {
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      handshakeTimeout: 8_000,
    });
    const chunks = [];
    let said = '';
    let quietBytes = 0;
    let input;
    const timeout = setTimeout(() => finish(new Error('It took longer than 40 seconds.')), 40_000);
    function finish(error) {
      clearTimeout(timeout);
      clearInterval(input);
      socket.removeAllListeners('message');
      socket.close();
      if (error) reject(error);
      else resolve({ pcm: Buffer.concat(chunks), said: said.trim() });
    }
    socket.on('error', finish);
    socket.once('open', () => {
      socket.send(JSON.stringify({
        type: 'session.start',
        event_id: crypto.randomUUID(),
        session: {
          model: MODEL,
          audio: { format: { type: 'audio/pcm', rate: RATE }, output: { voice: id } },
          input: [{
            type: 'message',
            role: 'developer',
            content: [{ type: 'input_text', text: `Immediately say exactly this, word for word, then stop and listen: ${lines[language]}` }],
          }],
        },
      }));
    });
    socket.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      if (event.type === 'error') return finish(new Error(event.error?.message ?? 'GPT-Live refused the session.'));
      if (event.type === 'session.started') {
        input ??= setInterval(() => socket.send(JSON.stringify({ type: 'session.input_audio.append', audio: SILENCE })), 100);
      }
      if (/transcript.*delta/.test(event.type) && typeof event.delta === 'string') said += event.delta;
      if (event.type !== 'session.output_audio.delta') return;
      const pcm = Buffer.from(event.delta, 'base64');
      let loud = false;
      for (let at = 0; at + 1 < pcm.length && !loud; at += 2) loud = Math.abs(pcm.readInt16LE(at)) > 200;
      if (!loud && chunks.length === 0) return;
      quietBytes = loud ? 0 : quietBytes + pcm.length;
      chunks.push(pcm);
      if (quietBytes >= TRAILING_SILENCE_BYTES) finish();
    });
  });
}

/** Cuts the silence at the end and brings every voice to the same loudness, so they compare fairly. */
function encode(pcm, path) {
  const filters = 'areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-18:TP=-2,apad=pad_dur=0.15';
  const result = spawnSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
    '-af', filters, '-ar', String(RATE), '-ac', '1', '-b:a', '40k', path,
  ], { input: pcm });
  if (result.error || result.status !== 0) throw result.error ?? new Error(String(result.stderr));
}

const asked = process.argv.slice(2);
const voices = zoomVoices.filter(({ id }) => (asked.length > 0 ? asked.includes(id) : !existsSync(clipPath(id))));
for (const voice of voices) {
  const { pcm, said } = await record(voice);
  encode(pcm, clipPath(voice.id));
  // Read it: a voice sometimes says something else than its line.
  console.log(`${voice.id}: ${said}`);
}
