export interface MeetingPageOptions {
  displayName: string;
  avatarUrl?: string;
  receiveScreen?: boolean;
}

// Slack profiles cache a 72px thumbnail, but the camera shows it at about
// 547px. Try the larger rendition only for unsigned Slack CDN thumbnails.
function cameraAvatar(url: URL) {
  if (url.origin !== 'https://avatars.slack-edge.com' || url.search || url.hash) return url.href;
  return url.href.replace(/_(?:24|32|48|72|192)(\.(?:png|jpe?g|webp))$/i, '_512$1');
}

// The Recall camera page and its AudioWorklet ship with the server, independent of the dashboard bundle.
export function meetingPage({ displayName, avatarUrl, receiveScreen = false }: MeetingPageOptions) {
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const initial = escape(Array.from(displayName)[0] ?? 'A');
  const url = avatarUrl && URL.parse(avatarUrl);
  let avatar = '';
  if (url && url.protocol === 'https:' && !url.username && !url.password) {
    const src = cameraAvatar(url);
    avatar = ` data-src="${escape(src)}"`;
    if (src !== url.href) avatar += ` data-fallback="${escape(url.href)}"`;
  }
  return String.raw`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Anima AI</title>
<style>
  body { margin:0; height:100vh; display:grid; place-items:center; background:radial-gradient(ellipse at 50% 45%,#144650,#092126 74%); color:#faf5eb; text-align:center; font:3.8vh sans-serif }
  .avatar { display:grid; place-items:center; margin:auto; height:76vh; font:600 39vh Georgia; color:#103740; background:#bde8df; width:76vh; border-radius:50%; border:0.7vh solid transparent; background-clip:padding-box; transition:box-shadow .2s }
  .avatar img { width:76vh; height:76vh; border-radius:50%; object-fit:cover }
  main[data-speaking] .avatar { border-color:#ffaf72; box-shadow:0 0 0 1.6vh #ffaf72,0 0 0 5vh #ffaf7240 }
  main:has(small:not(:empty)) .avatar { filter:grayscale(1) brightness(.55) }
  small { position:fixed; inset:auto 0 7vh; margin:auto; width:fit-content; padding:1.4vh 3vh; border-radius:5vh; background:#092126e6; color:#9ad5cc; font-size:5vh }
  small:empty { display:none }
</style>
<main><div class="avatar"${avatar}>${initial}</div><small>Connecting…</small></main>
<audio autoplay></audio>
<script type="module">
const main = document.querySelector('main')
const avatar = document.querySelector('.avatar')
if (avatar.dataset.src) {
  const image = new Image()
  image.alt = ''
  image.onload = () => avatar.replaceChildren(image)
  if (avatar.dataset.fallback) image.onerror = () => {
    image.onerror = null
    image.src = avatar.dataset.fallback
  }
  image.src = avatar.dataset.src
}
// Zoom shows the name, and the ring who is talking. Words are for when something is missing.
// They are too small to read in a gallery, so the picture turns grey with them.
const label = document.querySelector('small')
const zh = navigator.language.toLowerCase().startsWith('zh')
if (zh) document.documentElement.lang = 'zh'
const player = document.querySelector('audio')
const send = (type, ms) => fetch('event', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ type, ms }), keepalive:true }).catch(() => {})
const pc = new RTCPeerConnection()
const events = pc.createDataChannel('oai-events')
let mic, ctx, meter, uplink, source, statsTimer, failed = false, playing = false, voiced = false
let incoming, direct, rawSocket, rawPath, screenSocket, screenPath, retry, screenRetry, screenTimeout, selected, nextFrame = 0
let screenCanvas, screenContext, screenTrack, screenSender
let screenFrame = 0
const seen = new Set()
function report(type) {
  if (failed || seen.has(type)) return
  seen.add(type)
  send(type)
}
function checkPlayback() {
  if (playing && voiced) report('voice-active')
}
function stop(type) {
  if (failed) return
  failed = true
  label.textContent = zh ? '语音已断开' : 'Voice disconnected'
  main.removeAttribute('data-speaking')
  if (type) send(type)
  clearTimeout(statsTimer)
  clearTimeout(retry)
  clearTimeout(screenRetry)
  clearTimeout(screenTimeout)
  rawSocket?.close()
  screenSocket?.close()
  if (screenSender) void screenSender.replaceTrack(null).catch(() => {})
  screenTrack?.stop()
  pc.close()
  mic?.getTracks().forEach(track => track.stop())
  uplink?.stream.getTracks().forEach(track => track.stop())
  ctx?.close()
}
window.addEventListener('pagehide', () => stop())
events.onmessage = ({data}) => {
  const event = JSON.parse(data)
  if (event.type === 'session.started') {
    label.textContent = ''
    report('peer-ready')
  }
  // The sideband reports the final reason to the controller.
  if (event.type === 'session.closed') stop()
}
pc.onconnectionstatechange = () => {
  if (pc.connectionState === 'failed') stop('peer-failed')
  if (pc.connectionState === 'connected') {
    report('peer-connected')
    statsTimer = setTimeout(async () => {
      if (failed) return
      try {
        const stats = [...(await pc.getStats()).values()]
        const sent = stats.some(s => s.type === 'outbound-rtp' && s.kind === 'audio' && s.packetsSent > 0)
        report(sent ? 'sending-audio' : 'rtp-missing')
      } catch { /* diagnostics must not interrupt playback */ }
    }, 3500)
  }
}
pc.ontrack = ({track}) => {
  if (track.kind !== 'audio') return
  player.srcObject = new MediaStream([track])
  player.play().then(() => { playing = true; checkPlayback() }).catch(() => stop('audio-failed'))
  if (meter) ctx.createMediaStreamSource(player.srcObject).connect(meter,0,1)
}
// The Zoom mix arrives in 16 kHz mono PCM chunks. Prefer the lower latency
// webpage track when it actually has sound. Never mix two copies of a turn.
function useInput(kind) {
  if (selected === kind) return
  selected = kind
  direct.gain.value = kind === 'mixed' ? 0 : 1
  if (kind === 'direct') rawSocket?.close()
  send(kind + '-input')
}
function receivePCM(data) {
  if (failed || selected === 'direct' || !data.byteLength || data.byteLength % 2) return
  const samples = new DataView(data)
  const audio = ctx.createBuffer(1, data.byteLength / 2, 16000)
  const output = audio.getChannelData(0)
  let peak = 0
  for (let i=0; i<output.length; i++) {
    output[i] = samples.getInt16(2*i,true) / 32768
    peak = Math.max(peak, Math.abs(output[i]))
  }
  if (!selected) {
    if (peak < 0.008) return
    useInput('mixed')
  }
  const now = ctx.currentTime
  if (nextFrame > now + .55) return
  const packet = ctx.createBufferSource()
  packet.buffer = audio
  packet.connect(incoming)
  const at = nextFrame > now ? nextFrame : now + .035
  packet.start(at)
  nextFrame = at + audio.duration
}
function listenForMix() {
  if (failed || selected === 'direct' || !rawPath || !incoming) return
  const socket = rawSocket = new WebSocket('wss://' + location.host + rawPath)
  socket.binaryType = 'arraybuffer'
  socket.onmessage = ({data}) => {
    if (data instanceof ArrayBuffer) receivePCM(data)
  }
  socket.onclose = () => {
    if (failed || selected === 'direct' || socket !== rawSocket) return
    report('fallback-offline')
    retry = setTimeout(listenForMix, 1000)
  }
}
function prepareScreen() {
  if (!${receiveScreen}) return
  screenCanvas = document.createElement('canvas')
  screenCanvas.width = 960
  screenCanvas.height = 540
  screenContext = screenCanvas.getContext('2d', { alpha:false })
  screenContext.fillStyle = '#000'
  screenContext.fillRect(0,0,screenCanvas.width,screenCanvas.height)
  screenTrack = screenCanvas.captureStream(2).getVideoTracks()[0]
  screenSender = pc.addTransceiver('video', { direction:'sendonly' }).sender
}
function clearScreen() {
  clearTimeout(screenTimeout)
  screenFrame += 1
  if (screenContext) {
    screenContext.fillStyle = '#000'
    screenContext.fillRect(0,0,screenCanvas.width,screenCanvas.height)
  }
  if (screenSender) void screenSender.replaceTrack(null).catch(() => {})
}
async function drawScreen(png) {
  if (failed || !screenContext || !(png instanceof ArrayBuffer)) return
  const frame = ++screenFrame
  try {
    const image = await createImageBitmap(new Blob([png], {type:'image/png'}))
    if (frame !== screenFrame || failed) { image.close(); return }
    const scale = Math.min(screenCanvas.width / image.width, screenCanvas.height / image.height)
    const width = Math.round(image.width * scale)
    const height = Math.round(image.height * scale)
    screenContext.fillStyle = '#000'
    screenContext.fillRect(0,0,screenCanvas.width,screenCanvas.height)
    screenContext.drawImage(image, Math.round((screenCanvas.width - width)/2), Math.round((screenCanvas.height - height)/2), width, height)
    image.close()
    if (screenSender && screenTrack && screenSender.track !== screenTrack) await screenSender.replaceTrack(screenTrack)
    clearTimeout(screenTimeout)
    screenTimeout = setTimeout(clearScreen, 2500)
  } catch { /* a malformed frame must never affect the voice session */ }
}
function listenForScreen() {
  if (failed || !screenPath || !screenContext) return
  const socket = screenSocket = new WebSocket('wss://' + location.host + screenPath)
  socket.binaryType = 'arraybuffer'
  socket.onmessage = ({data}) => {
    if (failed || socket !== screenSocket) return
    if (data === 'clear') clearScreen()
    else void drawScreen(data)
  }
  socket.onclose = () => {
    if (failed || socket !== screenSocket) return
    clearScreen()
    screenRetry = setTimeout(listenForScreen, 1000)
  }
}
async function prepareAudio() {
  ctx = new AudioContext({sampleRate:48000, latencyHint:'interactive'})
  await ctx.resume()
  incoming = ctx.createGain()
  direct = ctx.createGain()
  direct.connect(incoming)
  if (mic) {
    source = ctx.createMediaStreamSource(mic)
    source.connect(direct)
  }
  // Clock the WebRTC sender continuously even when the meeting source delivers
  // no frames between utterances. Never route this mix to the meeting speakers.
  const mix = ctx.createMediaStreamDestination()
  mix.channelCount = 1
  incoming.connect(mix)
  const silence = ctx.createConstantSource()
  silence.offset.value = 0
  silence.connect(mix)
  silence.start()
  uplink = mix
  await ctx.audioWorklet.addModule('meter.js')
  meter = new AudioWorkletNode(ctx,'turn-meter',{numberOfInputs:2, numberOfOutputs:1,processorOptions:{micThreshold:.005}})
  incoming.connect(meter,0,0)
  meter.connect(ctx.destination) // the worklet outputs silence
  meter.port.onmessage = ({data}) => {
    if (failed) return
    if (data.type === 'activity') {
      if (data.mic) {
        if (!selected) useInput('direct')
        report('mic-active')
      }
      if (data.voice) { voiced = true; checkPlayback() }
      main.toggleAttribute('data-speaking',data.voice)
    } else send(data.type,data.ms)
  }
}
async function start() {
  label.textContent = zh ? '等待主持人授权实时收音' : 'Waiting for host permission'
  while (!failed) {
    const result = await fetch('offer', {method:'HEAD', cache:'no-store', redirect:'error'})
    if (result.status === 204) break
    if (result.status !== 202) return stop()
    await new Promise(resolve => setTimeout(resolve, 550))
  }
  if (failed) return
  label.textContent = zh ? '正在连接语音…' : 'Connecting…'
  const request = navigator.mediaDevices.getUserMedia({audio:true, video:false}).catch(()=>null)
  mic = await Promise.race([request, new Promise(resolve => setTimeout(resolve, 2500, null))])
  const track = mic?.getAudioTracks()[0]
  if (!track || track.readyState === 'ended') {
    request.then(stream => stream?.getTracks().forEach(t => t.stop()))
    mic = null
    report('no-track')
  } else {
    report('mic-ready')
    if (track.muted) report('mic-muted')
    track.onmute = () => report('mic-muted')
    track.onended = () => {
      if (failed || selected === 'mixed') return
      report('no-track')
      if (selected === 'direct') { selected = null; listenForMix() }
    }
  }
  await prepareAudio().catch(() => report('meter-failed'))
  if (failed) return
  try { prepareScreen() } catch { /* video is optional and must never interrupt voice */ }
  const stream = uplink?.stream ?? mic
  if (!stream) return stop('mic-failed')
  pc.addTrack(stream.getAudioTracks()[0], stream)
  await pc.setLocalDescription(await pc.createOffer())
  if (pc.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000)
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve() }
      }
    })
  }
  const response = await fetch('offer', {method:'POST', body:pc.localDescription.sdp, signal:AbortSignal.timeout(30000)})
  if (!response.ok) throw Error()
  rawPath = response.headers.get('X-Audio-Path')
  screenPath = response.headers.get('X-Screen-Path')
  await pc.setRemoteDescription({ type:'answer', sdp:await response.text() })
  listenForMix()
  listenForScreen()
}
start().catch(() => stop(mic ? 'peer-failed' : 'mic-failed'))
</script>
</html>`;
}

export const meter = String.raw`/* global AudioWorkletProcessor, registerProcessor, sampleRate */

const DEFAULTS = {
  micThreshold: 0.015,
  voiceThreshold: 0.012,
  startBlocks: 3,
  stopBlocks: 32,
};

function level(channels) {
  let sum = 0;
  let count = 0;
  for (const channel of channels ?? []) {
    for (const sample of channel) {
      sum += sample * sample;
      count += 1;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function settings(options) {
  const given = options ?? {};
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => {
    const value = given[key];
    return [key, Number.isFinite(value) && value > 0 ? value : fallback];
  }));
}

export class TurnMeter extends AudioWorkletProcessor {
  constructor(options = {}) {
    super();
    this.config = settings(options.processorOptions);
    this.samples = 0;
    this.mic = this.state();
    this.voice = this.state();
    this.replyFromMs = null;
    this.interruptFromMs = null;
  }

  state() {
    return { active: false, loud: 0, quiet: 0, candidateMs: null, lastLoudMs: null };
  }

  post(type, ms) {
    this.port.postMessage({ type, ms: Math.max(0, Math.round(ms)) });
  }

  activity() {
    this.port.postMessage({ type: "activity", mic: this.mic.active, voice: this.voice.active });
  }

  update(state, loud, nowMs) {
    if (loud) {
      state.quiet = 0;
      state.lastLoudMs = nowMs;
      if (!state.active) {
        state.loud += 1;
        state.candidateMs ??= nowMs;
        if (state.loud >= this.config.startBlocks) {
          state.active = true;
          return "start";
        }
      }
      return null;
    }
    state.loud = 0;
    state.candidateMs = null;
    if (state.active) {
      state.quiet += 1;
      if (state.quiet >= this.config.stopBlocks) {
        state.active = false;
        state.quiet = 0;
        return "stop";
      }
    }
    return null;
  }

  process(inputs, outputs) {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    const frames = outputs[0]?.[0]?.length ?? inputs[0]?.[0]?.length ?? 128;
    this.samples += frames;
    const nowMs = this.samples * 1000 / sampleRate;
    const micChange = this.update(this.mic, level(inputs[0]) >= this.config.micThreshold, nowMs);
    const voiceChange = this.update(this.voice, level(inputs[1]) >= this.config.voiceThreshold, nowMs);

    if (micChange === "start") {
      this.replyFromMs = null;
      if (this.voice.active) this.interruptFromMs = this.mic.candidateMs;
    }
    if (micChange === "stop") {
      if (this.interruptFromMs !== null && this.voice.active) this.interruptFromMs = null;
      if (!this.voice.active) this.replyFromMs = this.mic.lastLoudMs;
    }
    if (voiceChange === "start") {
      if (this.replyFromMs !== null && !this.mic.active) {
        this.post("reply", this.voice.candidateMs - this.replyFromMs);
      }
      this.replyFromMs = null;
    }
    if (voiceChange === "stop") {
      if (this.interruptFromMs !== null && this.mic.active) {
        this.post("interrupt", this.voice.lastLoudMs - this.interruptFromMs);
      }
      this.interruptFromMs = null;
    }
    if (micChange || voiceChange) this.activity();
    return true;
  }
}

registerProcessor("turn-meter", TurnMeter);`;
