import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { MeetingSpeakerSignal, ZoomAudience, ZoomChatMessage, ZoomMediaOptions } from './media.js';
import { randomBytes } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

const MAX_MESSAGE_BYTES = 20_000
const MAX_PCM_BYTES = 8_192
const MAX_BUFFERED_BYTES = 12_800
const AUDIBLE_RMS = 250
const MAX_EVENT_DELAY_MS = 10_000

function reject(socket: Duplex, status: string) {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

function decodePcm(value: unknown) {
  if (typeof value !== 'string' || value.length > 12_000) return null
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null
  const pcm = Buffer.from(value, 'base64')
  if (pcm.length > MAX_PCM_BYTES || pcm.length % 2 !== 0 || pcm.toString('base64') !== value) return null
  return pcm
}

function hasAudibleEnergy(pcm: Buffer) {
  if (pcm.length === 0) return false
  let sum = 0
  for (let index = 0; index < pcm.length; index += 2) {
    const sample = pcm.readInt16LE(index)
    sum += sample * sample
  }
  return Math.sqrt(sum / (pcm.length / 2)) >= AUDIBLE_RMS
}

function randomListenerPath() {
  return `/webhooks/zoom/${randomBytes(32).toString('base64url')}/listen`
}

function participantName(value: unknown) {
  return typeof value === 'string' && value.trim() && value.length <= 160 && !/[\u0000-\u001f]/.test(value)
    ? value.trim() : undefined
}

function speakerSignal(data: { timestamp?: { relative?: unknown; absolute?: unknown } },
  id: string, active: boolean, name?: string): MeetingSpeakerSignal | undefined {
  const seconds = data.timestamp?.relative
  if (id.length > 160 || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return
  const receivedAtMs = performance.now()
  // Events arrive late. The wall-clock stamp says by how much, unless one of the two clocks is off.
  const { absolute } = data.timestamp!
  const delayMs = typeof absolute === 'string' ? Date.now() - Date.parse(absolute) : NaN
  return {
    id, ...(name ? { name } : {}), active, atMs: Math.round(seconds * 1000), receivedAtMs,
    ...(delayMs >= 0 && delayMs <= MAX_EVENT_DELAY_MS ? { occurredAtMs: receivedAtMs - delayMs } : {}),
  };
}

function inactive(previous: MeetingSpeakerSignal): MeetingSpeakerSignal {
  const receivedAtMs = performance.now()
  return { ...previous, active: false, receivedAtMs, occurredAtMs: receivedAtMs,
    atMs: previous.atMs + receivedAtMs - (previous.occurredAtMs ?? previous.receivedAtMs ?? receivedAtMs) }
}

/**
 * Bridges Recall's private mixed-audio callback to one page in this meeting.
 * It accepts 16 kHz S16LE PCM only, retains no audio, and never queues it.
 */
export function mixedBridge({ signal, onEvent, onAudience, onPeople, onSpeaker, onChat, onParticipantLeave, onCameraFocus, onScreenShare, mixedPath, getBotId, canSend, origin }: Pick<ZoomMediaOptions,
  'signal' | 'onEvent' | 'onAudience' | 'onPeople' | 'onSpeaker' | 'onChat' | 'onParticipantLeave' | 'getBotId' | 'canSend'> & {
    origin: string; mixedPath: string;
    onCameraFocus?: (id?: string) => void;
    onScreenShare?: (id: string, active: boolean) => void;
  }) {
  const listenerPath = randomListenerPath()
  const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: MAX_MESSAGE_BYTES })
  let source: WebSocket | undefined
  let receiver: WebSocket | undefined
  let seenFrames = false
  let seenAudio = false
  // Recall emits join events for everybody already in the call after the bot joins.
  // Until those arrive, use the more restrictive group-meeting policy.
  const participants = new Map<string, string | undefined>()
  const activeSpeakers = new Map<string, MeetingSpeakerSignal>()
  const cameraOff = new Set<string>()
  const seenChats = new Set<string>()
  // After a dropped connection somebody may have come unseen.
  let certain = true
  let audience: ZoomAudience = 'team'
  let soleParticipant: { id: string; name: string } | undefined

  function updateCamera() {
    if (!onCameraFocus) return
    const id = activeSpeakers.size === 1 ? activeSpeakers.keys().next().value
      : !activeSpeakers.size && participants.size === 1 ? participants.keys().next().value : undefined
    onCameraFocus(id && participants.has(id) && !cameraOff.has(id) ? id : undefined)
  }

  function updateAudience() {
    const alone = certain && participants.size === 1
    const next: ZoomAudience = alone ? 'one-on-one' : 'team'
    const id = alone ? participants.keys().next().value : undefined
    const name = id && participants.get(id)
    // Speaker events can precede the corresponding join. Never assign another
    // participant's audio to the one person currently visible in the roster.
    const sole = id && name && id.length <= 160 &&
      (!activeSpeakers.size || (activeSpeakers.size === 1 && activeSpeakers.has(id)))
      ? { id, name } : undefined
    if (next === audience && sole?.id === soleParticipant?.id && sole?.name === soleParticipant?.name) return
    audience = next
    soleParticipant = sole
    onAudience?.(audience, sole)
  }
  onAudience?.(audience)

  function tellPeople() {
    onPeople?.([...participants.values()].map(name => name ?? 'Unnamed'))
  }

  const cleanup = () => {
    source?.terminate()
    receiver?.terminate()
    source = undefined
    receiver = undefined
    server.close()
  }
  signal?.addEventListener('abort', cleanup, { once: true })

  function accept(req: IncomingMessage, socket: Duplex, head: Buffer, kind: 'source' | 'receiver') {
    server.handleUpgrade(req, socket, head, ws => {
      ws.on('error', () => {})
      if (kind === 'source') {
        source = ws
        let sourceHadFrames = false
        ws.on('message', (message, isBinary) => {
          if (isBinary) return
          let payload
          try { payload = JSON.parse(message.toString()) } catch { return }
          const botId = getBotId()
          if (typeof botId !== 'string' || botId === '' || payload?.data?.bot?.id !== botId) return
          const data = payload.data.data
          const rawId = data?.participant?.id
          const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : undefined
          if (payload.event === 'participant_events.chat_message') {
            // Zoom participant IDs are numbers. Never accept a broadcast recipient like
            // "everyone" in place of the private address for a reply.
            if (!canSend() || !id || !/^[1-9]\d{0,19}$/.test(id)) return
            const { text, to } = data.data ?? {}
            if (typeof text !== 'string' || !text.trim() || (to !== 'everyone' && to !== 'only_bot')) return
            const stamp = data.id ?? data.timestamp?.absolute ?? data.timestamp?.relative
            const key = JSON.stringify([id, to, stamp, text])
            if (seenChats.has(key)) return
            seenChats.add(key)
            if (seenChats.size > 512) seenChats.delete(seenChats.values().next().value!)
            const message: ZoomChatMessage = { participantId: id, text, to }
            const name = participantName(data.participant.name) ?? participants.get(id)
            if (name) message.name = name
            onChat?.(message)
            return
          }
          // Recall's meeting_participants list excludes the Recall bot. Still ignore a
          // matching ID defensively if a platform ever reports it in participant events.
          if (id && id !== botId && (payload.event === 'participant_events.join' ||
              (payload.event === 'participant_events.update' && participants.has(id)))) {
            const name = participantName(data.participant.name) ?? participants.get(id)
            participants.set(id, name)
            if (payload.event === 'participant_events.join') certain = true
            tellPeople()
            const active = activeSpeakers.get(id)
            if (active && active.name !== name && canSend()) {
              const signal = speakerSignal(data, id, true, name)
              if (signal) {
                activeSpeakers.set(id, signal)
                onSpeaker?.(signal)
              }
            }
            updateAudience()
            updateCamera()
            return
          }
          if (id && participants.has(id) && (payload.event === 'participant_events.webcam_on' || payload.event === 'participant_events.webcam_off')) {
            if (payload.event === 'participant_events.webcam_off') cameraOff.add(id)
            else cameraOff.delete(id)
            updateCamera()
            return
          }
          if (id && participants.has(id) && (payload.event === 'participant_events.screenshare_on' || payload.event === 'participant_events.screenshare_off')) {
            onScreenShare?.(id, payload.event === 'participant_events.screenshare_on')
            return
          }
          if (payload?.event === 'participant_events.leave' && id && id !== botId) {
            onParticipantLeave?.(id)
            participants.delete(id)
            tellPeople()
            cameraOff.delete(id)
            onScreenShare?.(id, false)
            const active = activeSpeakers.get(id)
            if (active) {
              activeSpeakers.delete(id)
              const signal = speakerSignal(data, id, false)
              onSpeaker?.(signal ?? inactive(active))
            }
            updateAudience()
            updateCamera()
            return
          }
          if (payload?.event === 'participant_events.speech_on' || payload?.event === 'participant_events.speech_off') {
            if (!id || !canSend()) return
            const name = participantName(data.participant.name) ?? participants.get(id)
            const signal = speakerSignal(data, id, payload.event === 'participant_events.speech_on', name)
            if (signal && signal.id !== botId) {
              if (name && participants.has(id) && participants.get(id) !== name) {
                participants.set(id, name)
                tellPeople()
              }
              if (signal.active) activeSpeakers.set(signal.id, signal)
              else activeSpeakers.delete(signal.id)
              onSpeaker?.(signal)
              updateAudience()
              updateCamera()
            }
            return
          }
          if (payload?.event !== 'audio_mixed_raw.data' || !canSend()) return
          const pcm = decodePcm(payload?.data?.data?.buffer)
          if (pcm === null || pcm.length === 0) return
          sourceHadFrames = true
          if (!seenFrames) { seenFrames = true; onEvent?.('raw-frames') }
          if (!seenAudio && hasAudibleEnergy(pcm)) { seenAudio = true; onEvent?.('raw-audio') }
          if (receiver?.readyState === WebSocket.OPEN && receiver.bufferedAmount <= MAX_BUFFERED_BYTES) {
            receiver.send(pcm, { binary: true })
          }
        })
        ws.on('close', () => {
          if (source === ws) {
            source = undefined
            // Recall reconnects by itself. Nobody has left, so private replies stay open and
            // everyone stays on the list: we don't know that Recall names them all again.
            for (const id of participants.keys()) onScreenShare?.(id, false)
            certain = false
            for (const signal of activeSpeakers.values()) onSpeaker?.(inactive(signal))
            activeSpeakers.clear()
            // A camera that is really off just sends no pictures.
            cameraOff.clear()
            updateCamera()
            updateAudience()
          }
          if (sourceHadFrames) onEvent?.('raw-closed')
        })
      } else {
        receiver = ws
        ws.on('close', () => { if (receiver === ws) receiver = undefined })
      }
    })
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (signal?.aborted) return reject(socket, '403 Forbidden')
    if (req.url === mixedPath) {
      if (source) return reject(socket, '409 Conflict')
      return accept(req, socket, head, 'source')
    }
    if (req.url === listenerPath) {
      if (!canSend() || receiver || req.headers.origin !== origin) return reject(socket, '403 Forbidden')
      return accept(req, socket, head, 'receiver')
    }
    return reject(socket, '404 Not Found')
  }

  return { upgrade, listenerPath }
}
