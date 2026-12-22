import { useCallback, useId, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronDown, Clock, Mic, Square, Video, Volume2 } from 'lucide-react';
import type { ZoomStatus } from '@shared/zoom';
import type { MeetingOptions } from '@shared/zoom';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/useNow';
import { refreshAgentData } from '@/api/agents';
import { fetchZoomStatus, joinZoomMeeting, leaveZoomMeeting, previewZoomVoice, saveZoomSettings, zoomStatusKey } from '@/api/zoom';
import { ConnectionDialog, ConnectionHeader, ConnectionRow, type ConnectionNote } from './Connection';

const regionNames = {
  'ap-northeast-1': 'Tokyo',
  'us-east-1': 'US East',
  'us-west-2': 'US West',
  'eu-central-1': 'Frankfurt',
} as const;

type Voice = 'bailin' | 'tanyang';
type Region = keyof typeof regionNames;

function meetingCopy(state: NonNullable<ZoomStatus['meeting']>['state']) {
  return {
    joining: 'Joining the meeting',
    waiting_room: 'Waiting in the lobby',
    waiting_permission: 'Waiting for host permission',
    connecting: 'Connecting voice',
    speaking: 'In the meeting',
    leaving: 'Leaving the meeting',
    leave_failed: 'Could not confirm exit',
  }[state];
}

export function ZoomRow({ agentId, agentName = agentId }: { agentId: string; agentName?: string }) {
  const { status, busy, error, setBusy, setError, refresh, leave } = useZoomMeeting(agentId);
  const [open, setOpen] = useState(false);
  const data = status.data;
  const active = Boolean(data?.meeting);
  const notes: ConnectionNote[] = [];
  if (data?.lastError) notes.push({ tone: 'error', text: data.lastError });
  if (data?.meeting?.state === 'leave_failed') notes.push({ tone: 'error', text: 'Needs a manual exit check' });

  const close = useCallback(() => {
    if (busy) return;
    setError('');
    setOpen(false);
  }, [busy, setError]);

  return (
    <>
      <ConnectionRow
        label="Zoom"
        connected={Boolean(data?.enabled)}
        workspace={active ? meetingCopy(data!.meeting!.state) : 'Enabled'}
        status={status.isPending ? 'Loading…' : status.isError && !data ? 'Unavailable' : 'Not enabled'}
        notes={notes}
        action={data?.enabled ? 'Manage' : 'Enable'}
        onAction={() => setOpen(true)}
      />
      {open && (
        <ConnectionDialog platform="Zoom" busy={busy} onClose={close}>
          {!data ? (
            <p className="font-serif text-[14px] text-text-muted">Couldn’t read Zoom settings. <button type="button" onClick={() => void status.refetch()} className="text-accent underline">Try again</button>.</p>
          ) : data.enabled ? (
            <ZoomManage
              agentId={agentId}
              agentName={agentName}
              data={data}
              busy={busy}
              error={error}
              onLeave={leave}
              onChanged={refresh}
              setBusy={setBusy}
              setError={setError}
            />
          ) : (
            <ZoomEnable
              agentId={agentId}
              agentName={agentName}
              data={data}
              busy={busy}
              error={error}
              onChanged={refresh}
              setBusy={setBusy}
              setError={setError}
            />
          )}
        </ConnectionDialog>
      )}
    </>
  );
}

function useZoomMeeting(agentId: string) {
  const status = useQuery({
    queryKey: zoomStatusKey(agentId),
    queryFn: () => fetchZoomStatus(agentId),
    refetchInterval: (query) => query.state.data?.meeting ? 1500 : query.state.data?.enabled ? 5000 : false,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    await status.refetch();
    refreshAgentData(agentId);
  }

  async function leave() {
    setBusy(true);
    setError('');
    try {
      await leaveZoomMeeting(agentId);
      await refresh();
    } catch {
      setError('Could not confirm that the agent left. Check the Zoom meeting, then try again.');
    } finally {
      setBusy(false);
    }
  }

  return { status, busy, error, setBusy, setError, refresh, leave };
}

/** A quiet presence control for the agent masthead. It deliberately only starts
 * polling once the profile already says Zoom is enabled. */
export function ZoomMeetingHeader({ agentId, agentName = agentId }: { agentId: string; agentName?: string }) {
  const { status, busy, error, setError, leave } = useZoomMeeting(agentId);
  const data = status.data;
  const meeting = data?.meeting;

  if (!meeting) return null;

  return <ZoomMeetingPresence key={meeting.id} agentName={agentName} data={data} busy={busy} error={error} setError={setError} onLeave={leave} />;
}

function ZoomMeetingPresence({ agentName, data, busy, error, setError, onLeave }: {
  agentName: string;
  data: ZoomStatus;
  busy: boolean;
  error: string;
  setError: (value: string) => void;
  onLeave: () => Promise<void>;
}) {
  const meeting = data.meeting!;
  const [open, setOpen] = useState(false);
  const now = useNow(1000);

  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(meeting.startedAt)) / 1000));
  const elapsed = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`${agentName} is On Zoom · ${elapsed}`}
        onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-health-ok-soft px-3 font-sans text-[12px] font-medium text-health-ok transition-colors hover:bg-health-ok-soft/70 focus-visible:outline focus-visible:outline-accent"
      >
        <Video className="size-3.5" aria-hidden="true" />
        <span>On Zoom</span>
        <span className="border-l border-health-ok/30 pl-1.5 font-mono text-[11px] tabular-nums">{elapsed}</span>
        <ChevronDown className="size-3.5" aria-hidden="true" />
      </button>
      {open && (
        <ConnectionDialog platform="Zoom" busy={busy} onClose={() => { if (!busy) { setError(''); setOpen(false); } }}>
          <MeetingCard data={data} busy={busy} onLeave={onLeave} error={error} />
        </ConnectionDialog>
      )}
    </>
  );
}

function ZoomEnable({ agentId, agentName, data, busy, error, onChanged, setBusy, setError }: ZoomPanelProps) {
  const [voice, setVoice] = useState<Voice>(data.voice);
  const [region, setRegion] = useState<Region>((data.region in regionNames ? data.region : 'ap-northeast-1') as Region);
  const [recallKey, setRecallKey] = useState('');
  const [openAIKey, setOpenAIKey] = useState('');
  const canEnable = Boolean(data.publicUrl && (data.hasRecallKey || recallKey.trim()) && (data.hasOpenAIKey || openAIKey.trim()));

  async function enable(event: FormEvent) {
    event.preventDefault();
    if (!canEnable) return;
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, {
        enabled: true,
        voice,
        region,
        ...(recallKey.trim() ? { recallKey: recallKey.trim() } : {}),
        ...(openAIKey.trim() ? { openAIKey: openAIKey.trim() } : {}),
      });
      setRecallKey('');
      setOpenAIKey('');
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Zoom could not be enabled. Check the public address and keys.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-6" onSubmit={(event) => void enable(event)}>
      <header className="space-y-1.5">
        <p className="font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-text-subtle">One-time setup</p>
        <h3 className="font-serif text-[20px] font-semibold leading-tight text-text">Enable Zoom for {agentName}</h3>
        <p className="font-serif text-[14px] leading-relaxed text-text-muted">
          {agentName} can join one Zoom meeting at a time, for up to 60 minutes, and speak as an AI teammate. The host approves real-time capture in Zoom before voice starts.
        </p>
      </header>
      {!data.publicUrl && <PublicAddressNeeded />}
      <fieldset className="space-y-3" disabled={busy}>
        <legend className="font-sans text-[12px] font-medium text-text">Voice</legend>
        <VoicePicker agentId={agentId} voice={voice} openAIKey={openAIKey} onVoice={setVoice} />
      </fieldset>
      <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">
        Recall API key {data.hasRecallKey && <span className="font-normal text-health-ok">Already saved for this Anima home</span>}
        <input value={recallKey} onChange={(event) => setRecallKey(event.target.value)} type="password" autoComplete="off" placeholder={data.hasRecallKey ? 'Keep the saved key' : 'Paste the shared key'} className={inputClass} />
      </label>
      <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">
        OpenAI project API key {data.hasOpenAIKey && <span className="font-normal text-health-ok">Already saved for this Anima home</span>}
        <input value={openAIKey} onChange={(event) => setOpenAIKey(event.target.value)} type="password" autoComplete="off" placeholder={data.hasOpenAIKey ? 'Keep the saved key' : 'Paste the shared key'} className={inputClass} />
      </label>
      <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">
        Recall region
        <select value={region} onChange={(event) => setRegion(event.target.value as Region)} className={inputClass}>
          {Object.entries(regionNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <p className="font-sans text-[12px] text-text-muted">The API keys and region are shared by all agents in this Anima home. Entering a new key replaces the saved one for everyone.</p>
      <ConsentCopy />
      {error && <ErrorNotice text={error} />}
      <Button type="submit" disabled={!canEnable || busy}>{busy ? 'Enabling…' : 'Enable Zoom'}</Button>
    </form>
  );
}

function ZoomManage({ agentId, agentName, data, busy, error, onLeave, onChanged, setBusy, setError }: ZoomPanelProps & { onLeave: () => Promise<void> }) {
  const [voice, setVoice] = useState<Voice>(data.voice);
  const [meetingUrl, setMeetingUrl] = useState('');
  const [meetingTitle, setMeetingTitle] = useState('');
  const [meetingContext, setMeetingContext] = useState('');
  const [saveTranscript, setSaveTranscript] = useState(false);

  async function saveVoice(next: Voice) {
    setVoice(next);
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, { enabled: true, voice: next });
      await onChanged();
    } catch {
      setVoice(data.voice);
      setError('Voice could not be updated. Try again.');
    } finally {
      setBusy(false);
    }
  }
  async function invite(event: FormEvent) {
    event.preventDefault();
    if (!meetingUrl.trim()) return;
    setBusy(true);
    setError('');
    try {
      const options: MeetingOptions = {};
      if (meetingTitle.trim()) options.title = meetingTitle.trim();
      if (meetingContext.trim()) options.context = meetingContext.trim();
      if (saveTranscript) options.saveTranscript = true;
      if (Object.keys(options).length) await joinZoomMeeting(agentId, meetingUrl.trim(), options);
      else await joinZoomMeeting(agentId, meetingUrl.trim());
      setMeetingUrl('');
      setMeetingTitle('');
      setMeetingContext('');
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not invite the agent.');
    } finally {
      setSaveTranscript(false);
      setBusy(false);
    }
  }
  async function disable() {
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, { enabled: false, voice });
      await onChanged();
    } catch {
      setError('Zoom could not be disabled.');
    } finally {
      setBusy(false);
    }
  }

  if (data.meeting) return <MeetingCard data={data} busy={busy} onLeave={onLeave} error={error} />;

  return (
    <div className="space-y-6">
      {data.lastError && data.lastError !== error && <ErrorNotice text={data.lastError} />}
      <ConnectionHeader title={`Zoom is ready for ${agentName}`}>
        Ask {agentName} to join a meeting. Share a link or say “Find today’s design review and join it.”
      </ConnectionHeader>
      <fieldset disabled={busy} className="space-y-3">
        <legend className="font-sans text-[12px] font-medium text-text">Voice</legend>
        <VoicePicker agentId={agentId} voice={voice} onVoice={(next) => void saveVoice(next)} />
      </fieldset>
      <form onSubmit={(event) => void invite(event)} className="space-y-3 border-t border-border-soft pt-5">
          <div>
            <h4 className="font-serif text-[16px] text-text">Test a meeting</h4>
            <p className="mt-1 font-serif text-[13px] leading-relaxed text-text-muted">Paste a meeting you host. You will admit {agentName} and approve the Zoom recording prompt for real-time voice.</p>
          </div>
          <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">Zoom meeting link
            <input value={meetingUrl} onChange={(event) => { setMeetingUrl(event.target.value); setSaveTranscript(false); }} type="url" required placeholder="https://zoom.us/j/…" className={inputClass} />
          </label>
          <details className="group rounded-sm border border-border-soft px-3.5 py-3">
            <summary className="cursor-pointer font-sans text-[12px] font-medium text-text marker:text-text-subtle">Optional meeting details{saveTranscript && ' · Save transcript'}</summary>
            <div className="mt-4 space-y-3">
              <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">Meeting title
                <input value={meetingTitle} onChange={(event) => setMeetingTitle(event.target.value)} maxLength={160} placeholder="e.g. Design review" className={inputClass} />
              </label>
              <label className="grid gap-1.5 font-sans text-[12px] font-medium text-text">Context for {agentName}
                <textarea value={meetingContext} onChange={(event) => setMeetingContext(event.target.value)} maxLength={8000} rows={4} placeholder="Include only background safe to share with everyone." className={`${inputClass} h-auto py-2`} />
              </label>
              <label className="flex items-start gap-2.5 font-sans text-[12px] leading-relaxed text-text-muted">
                <input checked={saveTranscript} onChange={(event) => setSaveTranscript(event.target.checked)} type="checkbox" className="mt-0.5 size-4 accent-accent" />
                <span>All participants have consented to save this meeting’s full text transcript locally. This agent can search it. Anima saves no audio or video.</span>
              </label>
            </div>
          </details>
          <ConsentCopy compact />
          <Button type="submit" disabled={busy}>{busy ? 'Inviting…' : `Invite ${agentName}`}</Button>
      </form>
      {error && <ErrorNotice text={error} />}
      <button type="button" disabled={busy} onClick={() => void disable()} className="min-h-[44px] font-sans text-[12px] text-text-subtle underline decoration-text-subtle/40 underline-offset-2 hover:text-health-error disabled:opacity-50 md:min-h-0">Disable Zoom</button>
    </div>
  );
}

function VoicePicker({ agentId, voice, openAIKey, onVoice }: { agentId: string; voice: Voice; openAIKey?: string; onVoice: (voice: Voice) => void }) {
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const id = useId();
  async function preview() {
    setPreviewing(true);
    setPreviewError('');
    let url: string | undefined;
    try {
      const blob = await previewZoomVoice(agentId, voice, openAIKey);
      url = URL.createObjectURL(blob);
      const player = new Audio(url);
      player.onended = player.onerror = () => { if (url) URL.revokeObjectURL(url); };
      await player.play();
    } catch {
      if (url) URL.revokeObjectURL(url);
      setPreviewError('Voice preview could not play. Check the OpenAI project key.');
    } finally {
      setPreviewing(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="sr-only">Voice</label>
        <select id={id} value={voice} onChange={(event) => onVoice(event.target.value as Voice)} className={`${inputClass} w-auto`}>
          <option value="bailin">Bailin · feminine</option>
          <option value="tanyang">Tanyang · masculine</option>
        </select>
        <button type="button" onClick={() => void preview()} disabled={previewing} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-sm px-2 font-sans text-[12px] text-text-muted hover:bg-surface-elevated hover:text-text disabled:opacity-50">
          <Volume2 className="size-3.5" aria-hidden="true" /> {previewing ? 'Previewing…' : 'Preview'}
        </button>
      </div>
      <p className="font-sans text-[11px] leading-relaxed text-text-subtle">Preview sends one short line to OpenAI and may incur a small usage charge.</p>
      {previewError && <p role="alert" className="font-sans text-[12px] text-health-error">{previewError}</p>}
    </div>
  );
}

function MeetingCard({ data, busy, error, onLeave }: { data: ZoomStatus; busy: boolean; error: string; onLeave: () => Promise<void> }) {
  const meeting = data.meeting!;
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(meeting.startedAt)) / 1000));
  const elapsed = [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
  const live = meeting.state === 'speaking';
  const Icon = live ? Mic : Clock;
  const hint = {
    joining: 'Zoom is processing the invitation.',
    waiting_room: 'Ask the host to admit the agent from the waiting room.',
    waiting_permission: 'Ask the host to approve the Zoom recording prompt to start live audio.',
    connecting: 'The host approved live audio. Voice is connecting.',
    speaking: 'Voice is connected. Everyone in this meeting can hear the agent.',
    leaving: 'Closing the voice connection and leaving Zoom.',
    leave_failed: 'Retry leaving or remove the agent from Zoom.',
  }[meeting.state];

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full ${live ? 'bg-health-ok-soft text-health-ok' : 'bg-surface-elevated text-text-muted'}`}>
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0" role="status">
          <h3 className="font-serif text-[20px] font-semibold leading-tight text-text">{meetingCopy(meeting.state)}</h3>
          <p className="mt-2 font-serif text-[14px] leading-relaxed text-text-muted">{hint}</p>
        </div>
      </div>
      <div className="flex items-center justify-between border-y border-border-soft py-3">
        <span className="font-sans text-[13px] tabular-nums text-text-muted">{elapsed} elapsed</span>
        <Button variant="destructive" size="sm" disabled={busy || meeting.state === 'leaving'} onClick={onLeave}>
          <Square className="size-3" aria-hidden="true" /> {meeting.state === 'leave_failed' ? 'Retry leave' : 'Leave'}
        </Button>
      </div>
      <p className="font-sans text-[12px] text-text-muted">Meetings last up to 60 minutes. This agent cannot join another until it leaves.</p>
      {(error || data.lastError) && <ErrorNotice text={error || data.lastError!} />}
    </div>
  );
}

function PublicAddressNeeded() {
  return <div role="alert" className="rounded-sm border border-health-warn/30 bg-health-warn-soft px-3.5 py-3 font-serif text-[13px] leading-relaxed text-text-muted">Set Anima’s public HTTPS address in <a href="/settings/server#public-url" className="text-accent underline">Settings → Server</a> before enabling Zoom.</div>;
}

function ConsentCopy({ compact = false }: { compact?: boolean }) {
  return <p className={`font-sans leading-relaxed text-text-subtle ${compact ? 'text-[11px]' : 'text-[12px]'}`}>Use only with everyone’s consent. The Zoom host approves recording permission for real-time voice. Recall processes meeting media in memory with zero media retention. Audio goes to OpenAI. Short excerpts for questions that need more work can enter this agent’s Anima history, even without a saved transcript. Meeting usage may incur charges.</p>;
}

function ErrorNotice({ text }: { text: string }) {
  return <p role="alert" className="flex gap-2 rounded-sm border border-health-error/25 bg-health-error-soft/50 px-3.5 py-3 font-sans text-[12px] leading-relaxed text-health-error"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{text}</p>;
}

type ZoomPanelProps = {
  agentId: string;
  agentName: string;
  data: ZoomStatus;
  busy: boolean;
  error: string;
  onChanged: () => Promise<void>;
  setBusy: (value: boolean) => void;
  setError: (value: string) => void;
};

const inputClass = 'h-10 w-full rounded-sm border border-border bg-surface px-3 font-sans text-[13px] text-text outline-none transition-colors placeholder:text-text-subtle focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:opacity-50';
