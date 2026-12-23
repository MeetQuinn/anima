import assert from 'node:assert/strict';
import test from 'node:test';

import { captureScreen } from '../zoom/screen-capture.js';
import { ZoomError } from '../zoom/invite.js';

test('screen capture rejects an invalid source before opening a macOS capture session', async () => {
  await assert.rejects(
    () => captureScreen({ kind: 'window', id: 0 }, new AbortController().signal, () => {}),
    (error: unknown) => error instanceof ZoomError && error.message === 'Choose a window or display from anima zoom share-screen list.',
  );
});
