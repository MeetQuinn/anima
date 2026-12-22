#!/usr/bin/env node
import { registerLinearCommands } from '../tools/linear-cli.js';
import { Command } from 'commander';

import { registerAskCommands } from '../tools/ask.js';
import { registerEnvCommands } from '../tools/env-cli.js';
import { registerReminderCommands } from '../reminders/cli.js';
import { registerFileCommands } from '../tools/files-cli.js';
import { registerMeetingCommands } from '../tools/meeting-cli.js';
import { registerMessageHistoryCommands } from '../tools/message-history-cli.js';
import { registerMessageCommands } from '../tools/messages-cli.js';
import { registerOrientationCommands } from '../tools/orientation-cli.js';
import { registerReactionCommands } from '../tools/reactions-cli.js';
import { registerSubscriptionCommands } from '../tools/subscriptions-cli.js';
import { registerZoomCommands } from '../tools/zoom-cli.js';
import { renderCliError } from './cli-errors.js';

// Commander prints the usage of the command that rejected the input; keep it for the
// structured error instead of letting it reach stderr unformatted.
let commanderUsage = '';

async function main(): Promise<void> {
  await createCliProgram().parseAsync(process.argv);
}

export function createCliProgram(): Command {
  const program = new Command();
  program
    .name('anima')
    .description('Agent-facing Anima tools')
    .exitOverride()
    .showHelpAfterError()
    .configureHelp({ sortSubcommands: true })
    .configureOutput({
      outputError: () => undefined,
      writeErr: (text) => { commanderUsage += text; },
    });

  registerMessageCommands(program);
  registerLinearCommands(program);
  registerMessageHistoryCommands(program);
  registerOrientationCommands(program);
  registerEnvCommands(program);
  registerReactionCommands(program);
  registerSubscriptionCommands(program);
  registerReminderCommands(program);
  registerFileCommands(program);
  registerAskCommands(program);
  registerZoomCommands(program);
  registerMeetingCommands(program);

  return program;
}

main().catch((error) => {
  const rendered = renderCliError(error, { usage: commanderUsage });
  if (rendered) {
    console.error(rendered);
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
});
