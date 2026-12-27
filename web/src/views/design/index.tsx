import { useRef, useState, type ReactNode } from 'react';
import type { ZoomVoice } from '@shared/zoom';
import { Copy, FileText, Folder, MoreHorizontal, Pencil, Plus, RefreshCw, Server, Trash2, X } from 'lucide-react';

import { Avatar } from '@/components/ui/avatar';
import { BackButton, Button, ButtonLink, IconButton, RowButton } from '@/components/ui/button';
import { CopyButton, useCopy } from '@/components/ui/copy';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Disclosure } from '@/components/ui/disclosure';
import { Checkbox, FormField, Input, NativeSelect, SearchField, Textarea } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { Menu, MenuItem, MenuNote, MenuSeparator } from '@/components/ui/menu';
import { Done, Empty, InlineError, Loading, LoadError, Notice, Strip, Working } from '@/components/ui/notice';
import { Editable, List, NoValue, Row, RowNote, Rows, Section, Stat, Stats } from '@/components/ui/rows';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SideRow } from '@/components/ui/side';
import { Step, StepActions } from '@/components/ui/steps';
import { Tag } from '@/components/ui/tag';
import { TreeGuide, TreeName, TreeRow } from '@/components/ui/tree';
import { agentColor } from '@/lib/avatars';
import { cn } from '@/lib/utils';
import { VoiceField } from '@/views/agents/profile/VoiceField';

// Every part of the app on one page, in every state it can be in. Development only
// (`pnpm dev`, then /design). DESIGN.md says when to use which.

const TEXT = [
  ['type-figure', '48 / 56', 'The one number a page is about', '12.4M'],
  ['type-page', '28 / 36', 'The title of a page', 'Token usage'],
  ['type-title', '20 / 28', 'A dialog, a column, a figure in a row', 'Connect to Slack'],
  ['type-name', '15 / 24', 'The name of a thing, the value of a fact', 'Weekly report'],
  ['type-body', '14 / 24', 'What is read: messages, navigation', 'I will check the release plan and write back.'],
  ['type-ui', '13 / 20', 'Everything else: labels, notes, buttons', 'Runs every weekday at 9:00'],
  ['type-meta', '11 / 16', 'Times, counts', '14:32'],
  ['type-label', '11 / 16', 'Tabs and tags', 'Profile'],
  ['type-section', '11 / 16', 'The heading of a section', 'Connections'],
  ['type-code', '12 / 20', 'What someone could copy', '~/projects/notes'],
] as const;

const COLOURS = [
  ['Paper', [
    ['surface', 'bg-surface', 'The page'],
    ['surface-raised', 'bg-surface-raised', 'Fields, menus, tags'],
    ['surface-sunken', 'bg-surface-sunken', 'Side columns, code'],
    ['surface-hover', 'bg-surface-hover', 'Under the pointer'],
    ['border-soft', 'bg-border-soft', 'Hairlines, frames'],
    ['border-strong', 'bg-border-strong', 'A frame to notice'],
  ]],
  ['Ink', [
    ['text', 'bg-text', 'What matters'],
    ['text-muted', 'bg-text-muted', 'Labels, notes'],
    ['text-subtle', 'bg-text-subtle', 'Times, placeholders'],
    ['accent', 'bg-accent', 'Selected, links in a text'],
  ]],
  ['How it is going', [
    ['health-ok', 'bg-health-ok', 'Fine'],
    ['health-warn', 'bg-health-warn', 'Needs a look: dots, bars'],
    ['health-warn-ink', 'bg-health-warn-ink', 'The same, as text'],
    ['health-error', 'bg-health-error', 'Broken'],
  ]],
  ['Behind a message', [
    ['accent-soft', 'bg-accent-soft', 'Something new'],
    ['health-ok-soft', 'bg-health-ok-soft', 'Fine'],
    ['health-warn-soft', 'bg-health-warn-soft', 'Needs a look'],
    ['health-error-soft', 'bg-health-error-soft', 'Broken'],
  ]],
] as const;

const SHAPES = [
  ['rounded-sm', '4px', 'Tags, code'],
  ['rounded-md', '6px', 'What you press or type in'],
  ['rounded-lg', '10px', 'Dialogs, menus, pictures'],
] as const;

const SHADOWS = [
  ['shadow-lift', 'The selected row'],
  ['shadow-deep', 'Menus'],
  ['shadow-dialog', 'Dialogs'],
] as const;

const PARTS = [
  'Text', 'Colour', 'Shape', 'Buttons', 'Fields', 'Messages', 'Facts', 'Lists', 'Menus', 'Dialogs', 'Steps',
] as const;
type Part = (typeof PARTS)[number];

export default function DesignPage() {
  const [current, setCurrent] = useState<Part>('Text');

  function show(part: Part) {
    document.getElementById(part)?.scrollIntoView();
    setCurrent(part);
  }

  /** The part being read is the last one whose heading has come up to the top. */
  function follow() {
    const reached = PARTS.filter((part) => (document.getElementById(part)?.getBoundingClientRect().top ?? Infinity) < 80);
    setCurrent(reached.at(-1) ?? 'Text');
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-surface text-text">
      <nav aria-label="Parts" className="hidden w-60 shrink-0 flex-col border-r border-border-soft bg-surface-sunken md:flex">
        <h1 className="flex h-13 shrink-0 items-center border-b border-border-soft px-4 type-title">Design</h1>
        <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
          {PARTS.map((part) => (
            <li key={part}>
              <SideRow active={part === current} onClick={() => show(part)} className="type-body">
                {part}
              </SideRow>
            </li>
          ))}
        </ul>
      </nav>
      <main onScroll={follow} className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-240 px-5 pb-24 pt-10 md:px-10 md:pb-[70dvh]">
          <Part name="Text">
            <List>
              {TEXT.map(([role, size, use, sample]) => (
                <li key={role} className="grid items-baseline gap-x-6 gap-y-1 py-4 md:grid-cols-[minmax(0,1fr)_17rem]">
                  <span className={cn('truncate', role)}>{sample}</span>
                  <span className="text-text-muted">
                    <Code>{role}</Code> {size}
                    <span className="block text-text-subtle">{use}</span>
                  </span>
                </li>
              ))}
            </List>
          </Part>

          <Part name="Colour">
            {COLOURS.map(([group, colours]) => (
              <Group key={group} name={group}>
                <ul className="grid w-full grid-cols-2 gap-x-4 gap-y-5 md:grid-cols-6">
                  {colours.map(([name, fill, use]) => (
                    <li key={name}>
                      <span className={cn('block h-14 rounded-md border border-text/10', fill)} />
                      <span className="mt-1.5 block type-code">{name}</span>
                      <span className="block type-meta text-text-subtle">{use}</span>
                    </li>
                  ))}
                </ul>
              </Group>
            ))}
          </Part>

          <Part name="Shape">
            <Group name="Corners">
              {SHAPES.map(([name, size, use]) => (
                <Named key={name} name={name} use={`${size}. ${use}`}>
                  <span className={cn('block h-14 w-40 border border-border-strong bg-surface-raised', name)} />
                </Named>
              ))}
            </Group>
            <Group name="Shadows">
              {SHADOWS.map(([name, use]) => (
                <Named key={name} name={name} use={use}>
                  <span className={cn('block h-14 w-40 rounded-lg bg-surface', name)} />
                </Named>
              ))}
            </Group>
            <Group name="Icons">
              <Named name="size-3" use="Beside small text"><Server className="size-3" /></Named>
              <Named name="size-3.5" use="In a button or a row"><Server className="size-3.5" /></Named>
              <Named name="size-4" use="On its own"><Server className="size-4" /></Named>
              <Named name="size-5" use="On its own, on a phone"><Server className="size-5" /></Named>
            </Group>
          </Part>

          <Part name="Buttons">
            <Group name="What it does decides its weight">
              <Named name="default" use="Moves on. One per screen."><Button>Continue</Button></Named>
              <Named name="outline" use="Another way, or on the spot."><Button variant="outline">Upload</Button></Named>
              <Named name="quiet" use="Leaves."><Button variant="quiet">Skip for now</Button></Named>
              <Named name="destructive" use="Can’t be taken back."><Button variant="destructive">Remove</Button></Named>
              <Named name="offer" use="New, and can wait. In a list."><Button variant="offer" size="row">Update</Button></Named>
            </Group>
            <Group name="Not now">
              <Button disabled>Continue</Button>
              <Button variant="outline" disabled>Upload</Button>
              <Button variant="quiet" disabled>Skip for now</Button>
              <Button variant="destructive" disabled>Remove</Button>
            </Group>
            <Group name="Where it stands decides its size">
              <Named name="default" use="Dialogs and forms"><Button variant="outline">Save</Button></Named>
              <Named name="row" use="At the end of a row"><Button variant="outline" size="row">Restart</Button></Named>
              <Named name="xs" use="In a header"><Button variant="outline" size="xs">Edit</Button></Named>
              <Named name="inline" use="In a line of text"><Button variant="quiet" size="inline">Try again</Button></Named>
            </Group>
            <Group name="With an icon">
              <Button variant="outline"><Plus />New agent</Button>
              <CopyExample />
              <ButtonLink variant="outline" href="https://example.com">Open Slack</ButtonLink>
              <BackButton>Back</BackButton>
            </Group>
            <Group name="Only an icon">
              <Named name="default" use="On its own"><IconButton icon={X} label="Close" /></Named>
              <Named name="sm" use="In a header or a row"><IconButton icon={RefreshCw} label="Refresh" size="sm" /></Named>
              <Named name="inline" use="In a field"><IconButton icon={X} label="Clear" size="inline" /></Named>
              <Named name="disabled"><IconButton icon={X} label="Close" disabled /></Named>
            </Group>
            <Group name="Opens the row it ends">
              <ul className="w-full divide-y divide-border-soft/60">
                <li className="group relative flex items-center justify-between py-3 type-body">
                  Slack
                  <RowButton verb="Manage" of="Slack" variant="quiet" />
                </li>
                <li className="group relative flex items-center justify-between py-3 type-body">
                  Linear
                  <RowButton verb="Review" of="Linear" variant="outline" />
                </li>
                <li className="group relative flex items-center justify-between py-3 type-body text-text-muted">
                  Zoom
                  <RowButton verb="Enable" of="Zoom" variant="add" />
                </li>
              </ul>
            </Group>
            <Group name="Links open another page">
              <TextLink href="#Buttons">Learn more</TextLink>
              <TextLink href="#Buttons" tone="accent">release-plan.md</TextLink>
            </Group>
          </Part>

          <Part name="Fields"><Fields /></Part>

          <Part name="Messages">
            <Group name="Before the rest" stacked>
              <Notice title="Slack didn’t accept this token">Copy it again from the app’s page, then save.</Notice>
              <Notice tone="warn" title="Restart to finish the update">Running agents finish their step first.</Notice>
            </Group>
            <Group name="Across a page" stacked>
              <Strip tone="accent" onDismiss={() => {}}>The connection works. Say hello in Slack.</Strip>
              <Strip tone="warn">Slack needs new permissions.</Strip>
              <Strip tone="error">The agent stopped answering.</Strip>
            </Group>
            <Group name="In a line">
              <InlineError>Couldn’t save the name.</InlineError>
              <LoadError onRetry={() => {}}>Couldn’t load reminders.</LoadError>
              <Working>Checking with Slack…</Working>
              <Done>Saved.</Done>
            </Group>
            <Group name="Nothing there, or not yet">
              <Empty>No reminders yet.</Empty>
              <Loading className="py-0" />
            </Group>
          </Part>

          <Part name="Facts"><Facts /></Part>
          <Part name="Lists"><Lists /></Part>
          <Part name="Menus"><Menus /></Part>
          <Part name="Dialogs"><Dialogs /></Part>

          <Part name="Steps">
            <ol className="max-w-136">
              <Step n={1} state="done" title="Create the app in Slack" />
              <Step n={2} state="active" title="Paste its two tokens">
                <Input mono aria-label="Bot token" placeholder="xoxb-…" />
              </Step>
              <Step n={3} state="upcoming" title="Say hello" last />
            </ol>
            <div className="max-w-136 px-5 md:px-7">
              <StepActions
                back={{ label: 'Back', onClick: () => {} }}
                skip={{ label: 'Skip for now', onClick: () => {} }}
              >
                <Button>Connect</Button>
              </StepActions>
            </div>
          </Part>
        </div>
      </main>
    </div>
  );
}

function Fields() {
  const [query, setQuery] = useState('release');
  const [plan, setPlan] = useState('daily');
  const [voice, setVoice] = useState<ZoomVoice>('marin');
  return (
    <>
      <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
        <FormField label="Name" hint="Teammates see this in Slack.">
          {(field) => <Input {...field} defaultValue="Kai" />}
        </FormField>
        <FormField label="Name" error="Another agent already has this name.">
          {(field) => <Input {...field} defaultValue="Kai" />}
        </FormField>
        <FormField label="App token">
          {(field) => <Input {...field} mono placeholder="xapp-…" />}
        </FormField>
        <FormField label="Handle">
          {(field) => <Input {...field} disabled defaultValue="kai" />}
        </FormField>
        <FormField label="How often">
          {(field) => (
            <Select value={plan} onValueChange={(value) => setPlan(value ?? 'daily')}>
              <SelectTrigger {...field}>
                <SelectValue>{(value: string) => (value === 'daily' ? 'Every day' : 'Every week')}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">Every day</SelectItem>
                <SelectItem value="weekly">Every week</SelectItem>
              </SelectContent>
            </Select>
          )}
        </FormField>
        <FormField label="Region">
          {(field) => (
            <NativeSelect {...field}>
              <option>United States</option>
              <option>Europe</option>
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Voice">
          {(field) => <VoiceField id={field.id} voice={voice} onVoice={setVoice} />}
        </FormField>
        <FormField label="Role" className="md:col-span-2">
          {(field) => <Textarea {...field} defaultValue="Looks after the weekly report." />}
        </FormField>
      </div>
      <Group name="Search">
        <SearchField value={query} onChange={setQuery} label="Search documents" className="w-full md:w-72" />
      </Group>
      <Group name="Tick">
        <Checkbox defaultChecked note="Teammates can turn it off for one meeting.">Record meetings</Checkbox>
      </Group>
    </>
  );
}

function Facts() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Rows ruled>
        <Row label="Owner" action={<Button variant="outline" size="row">Change</Button>}>
          <span className="flex items-center gap-2"><Avatar name="Robin" size={24} />Robin</span>
        </Row>
        <Row label="Role"><Editable onEdit={() => {}}>Looks after the weekly report</Editable></Row>
        <Row label="Folder">
          ~/projects/notes
          <RowNote>Shared with two other agents.</RowNote>
        </Row>
        <Row label="Voice"><NoValue>Not set</NoValue></Row>
      </Rows>
      <Group name="Figures" stacked>
        <Stats>
          <Stat label="Today" value="1.2M">18% more than yesterday</Stat>
          <Stat label="This week" value="8.4M" />
          <Stat label="Context" value="62%" aside="of 200k" />
          <Stat label="Sessions" value="14" />
        </Stats>
      </Group>
      <Group name="More of it" stacked>
        <Disclosure open={open} onClick={() => setOpen(!open)}>Advanced</Disclosure>
        {open && <p className="pl-5 text-text-muted">What few people need, one press away.</p>}
      </Group>
      <Group name="Tags">
        <Tag>Draft</Tag>
        <Tag tone="ok">Connected</Tag>
        <Tag tone="warn">Paused</Tag>
        <Tag tone="error">Failed</Tag>
      </Group>
      <Group name="Pictures">
        {([20, 24, 28, 32, 36, 96] as const).map((size, i) => (
          <Avatar key={size} name="Kai" color={agentColor(i)} size={size} />
        ))}
        <Avatar name="Robin" size={36} />
      </Group>
    </>
  );
}

function Lists() {
  const [active, setActive] = useState('Weekly report');
  const [page, setPage] = useState('Server');
  const [open, setOpen] = useState(true);
  return (
    <div className="grid items-start gap-6 md:grid-cols-2">
      <div className="rounded-lg bg-surface-sunken p-2">
        {['Weekly report', 'Release plan', 'Team lunch'].map((name) => (
          <SideRow key={name} active={active === name} onClick={() => setActive(name)}>
            <span className="min-w-0 flex-1 truncate type-body">{name}</span>
            <span className="type-meta text-text-subtle">14:32</span>
          </SideRow>
        ))}
      </div>
      <div className="space-y-1 rounded-lg bg-surface-sunken p-2">
        {(['Server', 'Providers'] as const).map((name) => (
          <SideRow key={name} size="menu" active={page === name} onClick={() => setPage(name)}>
            <span className="type-body">{name}</span>
          </SideRow>
        ))}
      </div>
      <div className="rounded-lg bg-surface-sunken p-2">
        <TreeRow depth={0} name="notes" open={open} onToggle={() => setOpen(!open)} icon={<Folder className="size-3.5 text-text-muted" />} className="hover:bg-surface-hover">
          <TreeName onClick={() => setOpen(!open)}>notes</TreeName>
        </TreeRow>
        {open && (
          <div className="relative">
            <TreeGuide depth={0} />
            {['release-plan.md', 'weekly-report.md'].map((name, i) => (
              <TreeRow key={name} depth={1} name={name} icon={<FileText className="size-3.5 text-text-muted" />} className={i === 0 ? 'bg-surface shadow-lift' : 'hover:bg-surface-hover'}>
                <TreeName>{name}</TreeName>
              </TreeRow>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Menus() {
  return (
    <Group name="Press to open">
      <Menu align="start" trigger={<IconButton icon={MoreHorizontal} label="More actions" />}>
        <MenuNote>release-plan.md, 4 KB</MenuNote>
        <MenuItem icon={Pencil}>Rename</MenuItem>
        <MenuItem icon={Copy} note="Opens in any browser">Copy link</MenuItem>
        <MenuItem icon={RefreshCw} disabled>Refresh</MenuItem>
        <MenuSeparator />
        <MenuItem icon={Trash2} tone="danger">Remove</MenuItem>
      </Menu>
    </Group>
  );
}

function Dialogs() {
  const [open, setOpen] = useState<'form' | 'remove' | 'skip' | 'read'>();
  const close = () => setOpen(undefined);
  const name = useRef<HTMLInputElement>(null);
  return (
    <Group name="Press to open">
      <Button variant="outline" onClick={() => setOpen('form')}>A form</Button>
      <Button variant="outline" onClick={() => setOpen('remove')}>A question</Button>
      <Button variant="outline" onClick={() => setOpen('skip')}>Advice against</Button>
      <Button variant="outline" onClick={() => setOpen('read')}>Something to know</Button>
      {open === 'form' && (
        <Dialog
          title="Rename knowledge base"
          size="sm"
          initialFocus={name}
          onClose={close}
          footer={
            <>
              <Button variant="quiet" onClick={close}>Cancel</Button>
              <Button onClick={close}>Save</Button>
            </>
          }
        >
          <div className="pt-4"><Input ref={name} aria-label="Name" defaultValue="Notes" /></div>
        </Dialog>
      )}
      <ConfirmDialog
        open={open === 'remove'}
        title="Remove Kai?"
        description="Its conversations and files are deleted. This can’t be undone."
        confirmLabel="Remove"
        confirmVariant="destructive"
        onConfirm={close}
        onCancel={close}
      />
      <ConfirmDialog
        open={open === 'skip'}
        title="Skip the permissions?"
        description="Kai won’t see teammates’ names until you add them."
        confirmLabel="Skip anyway"
        confirmVariant="quiet"
        cancelLabel="Continue setup"
        onConfirm={close}
        onCancel={close}
      />
      <ConfirmDialog
        open={open === 'read'}
        title="Kai is working"
        description="Stop it first, or wait until it is done."
        confirmLabel="OK"
        hideCancel
        onConfirm={close}
        onCancel={close}
      />
    </Group>
  );
}

function CopyExample() {
  const copy = useCopy('~/projects/notes');
  return <CopyButton copy={copy} />;
}

function Part({ name, children }: { name: Part; children: ReactNode }) {
  return (
    <div id={name} className="mb-16 scroll-mt-10">
      <Section title={name}><div className="pt-3">{children}</div></Section>
    </div>
  );
}

function Group({ name, stacked = false, children }: { name: string; stacked?: boolean; children: ReactNode }) {
  return (
    <div className="mt-8 first:mt-0">
      <p className="mb-3 text-text-subtle">{name}</p>
      <div className={stacked ? 'space-y-3' : 'flex flex-wrap items-center gap-x-4 gap-y-5 md:gap-x-8'}>{children}</div>
    </div>
  );
}

function Named({ name, use, children }: { name: string; use?: string; children: ReactNode }) {
  return (
    <div className="w-40 self-start md:w-44">
      <div className="mb-1 flex min-h-9 items-center">{children}</div>
      <Code>{name}</Code>
      {use && <span className="block type-meta text-text-subtle">{use}</span>}
    </div>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <span className="type-code text-text-muted">{children}</span>;
}
