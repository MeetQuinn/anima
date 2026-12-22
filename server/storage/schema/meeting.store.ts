import { join } from 'node:path';
import { z } from 'zod';

import { MeetingActivitySummary, MeetingId, TranscriptFragment } from '../../../shared/meeting.js';
import { cacheDelete } from '../json-file.js';
import { JsonStore } from '../json-store.js';
import { JsonlAppendLog } from '../jsonl-log.js';
import { agentsDir } from './agent.store.js';

const Index = z.array(MeetingActivitySummary);
const Batch = z.array(TranscriptFragment);

export class MeetingStore {
  private readonly directory: string;
  private readonly index: JsonStore<MeetingActivitySummary[]>;

  constructor(agentId: string) {
    this.directory = join(agentsDir(), agentId, 'meetings');
    this.index = new JsonStore<MeetingActivitySummary[]>({
      path: () => join(this.directory, 'index.json'),
      empty: () => [],
      mode: 0o600,
      parse: (value) => Index.parse(value),
    });
  }

  list() {
    return this.index.read();
  }

  async insert(summary: MeetingActivitySummary): Promise<MeetingActivitySummary> {
    const meetings = await this.index.update((current) =>
      current.some((row) => row.id === summary.id) ? current : [summary, ...current]);
    return meetings.find((row) => row.id === summary.id)!;
  }

  private transcript(id: string) {
    return new JsonlAppendLog<TranscriptFragment[]>(
      join(this.directory, MeetingId.parse(id) + '.jsonl'), { mode: 0o600 },
    );
  }

  append(id: string, batch: TranscriptFragment[]) {
    return this.transcript(id).append(batch);
  }

  async hasTranscript(id: string): Promise<boolean> {
    const [lastBatch] = await this.transcript(id).readTail(1);
    return lastBatch !== undefined && Batch.parse(lastBatch).length > 0;
  }

  async read(id: string): Promise<TranscriptFragment[]> {
    const log = this.transcript(id);
    const batches = await log.readAll();
    // History searches can span hundreds of calls. Keep only the current one in memory.
    cacheDelete(log.path);
    return batches.flatMap((batch) => Batch.parse(batch));
  }
}
