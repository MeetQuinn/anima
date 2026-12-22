import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ZoomAudience, ZoomMediaOptions } from './media.js';
import { randomBytes } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

const MAX_MESSAGE_BYTES = 20_000
const MAX_PCM_BYTES = 8_192
const MAX_BUFFERED_BYTES = 12_800
const AUDIBLE_RMS = 250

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

function participantId(payload: unknown) {
  const participant = (payload as { data?: { data?: { participant?: { id?: unknown } } } })?.data?.data?.participant
  if (typeof participant?.id === 'string' || typeof participant?.id === 'number') return String(participant.id)
}

/**
 * Bridges Recall's private mixed-audio callback to one page in this meeting.
 * It accepts 16 kHz S16LE PCM only, retains no audio, and never queues it.
 */
export function mixedBridge({ signal, onEvent, onAudience, mixedPath, getBotId, canSend, origin }: Pick<ZoomMediaOptions,
  'signal' | 'onEvent' | 'onAudience' | 'getBotId' | 'canSend'> & { origin: string; mixedPath: string }) {
  const listenerPath = randomListenerPath()
  const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: MAX_MESSAGE_BYTES })
  let source: WebSocket | undefined
  let receiver: WebSocket | undefined
  let seenFrames = false
  let seenAudio = false
  // Recall emits join events for everybody already in the call after the bot joins.
  // Until those arrive, use the more restrictive group-meeting policy.
  const participants = new Set<string>()
  let audience: ZoomAudience = 'team'

  function updateAudience() {
    const next: ZoomAudience = participants.size === 1 ? 'one-on-one' : 'team'
    if (next === audience) return
    audience = next
    onAudience?.(audience)
  }
  onAudience?.(audience)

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
          const id = participantId(payload)
          // Recall's meeting_participants list excludes the Recall bot. Still ignore a
          // matching ID defensively if a platform ever reports it in participant events.
          if (payload?.event === 'participant_events.join' && id && id !== botId) {
            participants.add(id)
            updateAudience()
            return
          }
          if (payload?.event === 'participant_events.leave' && id && id !== botId) {
            participants.delete(id)
            updateAudience()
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
            participants.clear()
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
