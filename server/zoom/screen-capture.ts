import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ZoomError } from './invite.js';

export interface ScreenSources {
  windows: Array<{ id: number; title: string; app: string; onScreen: boolean }>;
  displays: Array<{ id: number; width: number; height: number }>;
}

export type ScreenTarget =
  | { kind: 'window'; id: number }
  | { kind: 'display'; id: number };

const MAX_LINE_BYTES = 6 * 1024 * 1024;
const SWIFT = String.raw`
import AppKit
import CoreImage
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

func fail(_ code: String) -> Never {
  FileHandle.standardError.write(Data((code + "\n").utf8))
  exit(1)
}

func printJSON(_ value: Any) {
  guard let data = try? JSONSerialization.data(withJSONObject: value),
        let line = String(data: data, encoding: .utf8) else { fail("OUTPUT") }
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

final class FrameOutput: NSObject, SCStreamOutput {
  private let context = CIContext()
  private(set) var started = false
  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
    guard outputType == .screen,
          CMSampleBufferIsValid(sampleBuffer),
          let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    guard let image = context.createCGImage(ciImage, from: ciImage.extent),
          let data = NSMutableData() as CFMutableData?,
          let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.65] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return }
    FileHandle.standardOutput.write((data as Data).base64EncodedData())
    FileHandle.standardOutput.write(Data("\n".utf8))
    started = true
  }
}

final class StreamDelegate: NSObject, SCStreamDelegate {
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    fail("SOURCE_ENDED")
  }
}

@MainActor
func shareableContent() async throws -> SCShareableContent {
  try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
}

@MainActor
func run() async {
  let args = Array(CommandLine.arguments.dropFirst())
  guard let command = args.first else { fail("INPUT") }
  do {
    let content = try await shareableContent()
    if command == "list" {
      let windows = content.windows.compactMap { window -> [String: Any]? in
        guard let app = window.owningApplication?.applicationName,
              let title = window.title,
              !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return ["id": Int(window.windowID), "title": title, "app": app, "onScreen": window.isOnScreen]
      }
      let displays = content.displays.map { display in
        ["id": Int(display.displayID), "width": Int(display.width), "height": Int(display.height)]
      }
      printJSON(["windows": windows, "displays": displays])
      return
    }
    guard command == "capture", args.count == 3,
          let id = UInt32(args[2]) else { fail("INPUT") }
    let target = args[1]
    let filter: SCContentFilter
    let width: CGFloat
    let height: CGFloat
    if target == "window" {
      guard let window = content.windows.first(where: { $0.windowID == id }) else { fail("MISSING") }
      filter = SCContentFilter(desktopIndependentWindow: window)
      width = window.frame.width
      height = window.frame.height
    } else if target == "display" {
      guard let display = content.displays.first(where: { $0.displayID == id }) else { fail("MISSING") }
      filter = SCContentFilter(display: display, excludingWindows: [])
      width = CGFloat(display.width)
      height = CGFloat(display.height)
    } else {
      fail("INPUT")
    }
    guard width > 0, height > 0 else { fail("MISSING") }
    let scale = min(1, 1440 / max(width, height))
    let configuration = SCStreamConfiguration()
    configuration.width = max(2, Int(width * scale))
    configuration.height = max(2, Int(height * scale))
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 4)
    configuration.queueDepth = 3
    configuration.showsCursor = true
    let output = FrameOutput()
    let delegate = StreamDelegate()
    let stream = SCStream(filter: filter, configuration: configuration, delegate: delegate)
    try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: DispatchQueue(label: "me.anima.screen-capture"))
    try await stream.startCapture()
    // A minimised or hidden window is still listed, but macOS never sends a picture of it.
    try? await Task.sleep(nanoseconds: 5_000_000_000)
    if !output.started {
      let session = CGSessionCopyCurrentDictionary() as? [String: Any]
      fail(session?["CGSSessionScreenIsLocked"] as? Bool == true ? "LOCKED" : "NO_PICTURE")
    }
    while true {
      try? await Task.sleep(nanoseconds: 3_600_000_000_000)
      withExtendedLifetime((stream, delegate, output)) {}
    }
  } catch {
    // SCStreamError.userDeclined. The message itself is translated and says "declined".
    let cause = error as NSError
    fail(cause.domain.hasSuffix("SCStreamErrorDomain") && cause.code == -3801 ? "PERMISSION" : "UNAVAILABLE")
  }
}

// Capturing one window needs a connection to the window server, which a command-line
// tool doesn't open by itself. Without it, macOS stops the program.
_ = CGMainDisplayID()
Task { @MainActor in await run(); exit(0) }
dispatchMain()
`;

function unsupported(): never {
  throw new ZoomError('Screen sharing is available on macOS only.', 501);
}

function swiftError(stderr: string): ZoomError {
  const code = stderr.trim().split(/\s+/)[0];
  if (code === 'MISSING') return new ZoomError('That window or display is no longer available.', 409);
  if (code === 'LOCKED') return new ZoomError('This Mac is locked, so macOS sent no picture. Ask someone to unlock it, then try again.', 409);
  if (code === 'NO_PICTURE') return new ZoomError('macOS sent no picture of it. A window that is minimised or hidden cannot be shared. Open it on this Mac and try again.', 409);
  if (code === 'SOURCE_ENDED') return new ZoomError('The shared window or display closed.', 409);
  if (code === 'PERMISSION') {
    return new ZoomError('This Mac has not allowed Anima to record the screen. Turn it on in System Settings → Privacy & Security → Screen & System Audio Recording, where it may be listed as node or as the terminal that runs it. Then try again, and restart Anima if it still fails.', 403);
  }
  if (code === 'UNAVAILABLE') return new ZoomError('macOS could not open the screen capture. Try again, or choose another window.', 502);
  // It never got to say why: Swift is missing, or the program crashed.
  return new ZoomError("The screen capture program stopped unexpectedly. It needs Apple's command line developer tools (xcode-select --install). If they are installed, this is a fault in Anima.", 502);
}

async function helperPath(): Promise<{ path: string; dispose: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'anima-screen-capture-'));
  await chmod(directory, 0o700);
  const path = join(directory, 'screen-capture.swift');
  await writeFile(path, SWIFT, { mode: 0o600 });
  return { path, dispose: () => rm(directory, { force: true, recursive: true }) };
}

async function swift(command: string[], signal: AbortSignal, onData?: (line: Buffer) => void, timeoutMs?: number): Promise<void> {
  if (process.platform !== 'darwin') return unsupported();
  let helper: Awaited<ReturnType<typeof helperPath>>;
  try { helper = await helperPath(); } catch { throw new ZoomError('Could not prepare screen sharing.', 500); }
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const { path } = helper;
      const child = spawn('/usr/bin/swift', [path, ...command], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let buffered = Buffer.alloc(0);
      let failed: ZoomError | undefined;
      let aborted = false;
      let forceStop: NodeJS.Timeout | undefined;
      const terminate = () => {
        child.kill('SIGTERM');
        forceStop ??= setTimeout(() => child.kill('SIGKILL'), 1_000);
      };
      const stop = () => { aborted = true; terminate(); };
      const timeout = timeoutMs === undefined ? undefined : setTimeout(() => {
        failed = new ZoomError('Timed out reading available screens. Check Screen Recording permission and try again.', 504);
        terminate();
      }, timeoutMs);
      let settled = false;
      const finish = (result: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(forceStop);
        signal.removeEventListener('abort', stop);
        process.removeListener('exit', stop);
        result();
      };
      signal.addEventListener('abort', stop, { once: true });
      process.once('exit', stop);
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-512); });
      child.stdout.on('data', (chunk: Buffer) => {
        if (failed) return;
        buffered = Buffer.concat([buffered, chunk]);
        if (buffered.length > MAX_LINE_BYTES) {
          failed = new ZoomError('A screen frame was too large to share.', 502);
          terminate();
          return;
        }
        let newline = buffered.indexOf(0x0a);
        while (newline >= 0) {
          const line = buffered.subarray(0, newline);
          buffered = buffered.subarray(newline + 1);
          try { onData?.(line); } catch (error) {
            failed = error instanceof ZoomError ? error : new ZoomError('Could not read available screens.', 502);
            terminate();
          }
          newline = buffered.indexOf(0x0a);
        }
      });
      child.once('error', () => finish(() => reject(new ZoomError('Screen capture helper is unavailable.', 501))));
      child.once('close', (code) => {
        finish(() => {
          if (aborted || signal.aborted) return resolve();
          if (failed) return reject(failed);
          if (code === 0) return resolve();
          reject(swiftError(stderr));
        });
      });
    });
  } finally {
    await helper.dispose();
  }
}

export async function listScreenSources(signal: AbortSignal): Promise<ScreenSources> {
  signal.throwIfAborted();
  let result: ScreenSources | undefined;
  await swift(['list'], signal, (line) => {
    const value: unknown = JSON.parse(line.toString('utf8'));
    if (!value || typeof value !== 'object') throw new Error('invalid screen sources');
    const sources = value as ScreenSources;
    if (!Array.isArray(sources.windows) || !Array.isArray(sources.displays)) throw new Error('invalid screen sources');
    result = sources;
  }, 8_000);
  signal.throwIfAborted();
  if (!result) throw new ZoomError('No screens are available to share.', 409);
  return result;
}

export async function captureScreen(target: ScreenTarget, signal: AbortSignal, onFrame: (jpeg: Buffer) => void): Promise<void> {
  if (!Number.isSafeInteger(target.id) || target.id < 1) throw new ZoomError('Choose a window or display from anima zoom share-screen list.');
  await swift(['capture', target.kind, String(target.id)], signal, (line) => {
    if (line.length) onFrame(Buffer.from(line.toString('ascii'), 'base64'));
  });
}
