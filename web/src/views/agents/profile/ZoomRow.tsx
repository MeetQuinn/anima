import { useCallback, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, MonitorUp, Square, Video, Volume2 } from 'lucide-react';
import { zoomVoices } from '@shared/zoom-voices';
import type { ScreenStatus, ZoomStatus, ZoomVoice } from '@shared/zoom';
import { MissingKeysForm, type KeyService } from '@/components/ApiKeySettings';
import { PublicAddressStep } from '@/components/PublicUrlSettings';
import { Button, Pressable } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { InlineError, LoadError, Notice } from '@/components/ui/notice';
import { Row, RowNote, Rows } from '@/components/ui/rows';
import { StepActions } from '@/components/ui/steps';
import { useNow } from '@/hooks/useNow';
import { refreshAgentData } from '@/api/agents';
import { fetchZoomStatus, leaveZoomMeeting, previewZoomVoice, saveZoomSettings, stopZoomSharing, zoomStatusKey } from '@/api/zoom';
import zoomLogo from '@/assets/connections/zoom.svg';
import { ConnectionDialog, ConnectionFooter, ConnectionHeader, ConnectionRow, type ConnectionNote } from './Connection';
import { errorText } from '@/lib/error-text';

const voicesByLanguage = [...new Set(zoomVoices.map((voice) => voice.language))].map((language) => ({
  language,
  voices: zoomVoices.filter((voice) => voice.language === language),
}));

function voiceLabel(voice: typeof zoomVoices[number]) {
  return [voice.name, voice.region, voice.presentation].filter(Boolean).join(' · ');
}

function meetingCopy(state: NonNullable<ZoomStatus['meeting']>['state']) {
  return {
    joining: 'Joining the meeting',
    waiting_room: 'Waiting in the lobby',
    waiting_permission: 'Waiting for host permission',
    connecting: 'Connecting voice',
    speaking: 'In the meeting',
    leaving: 'Leaving the meeting',
    leave_failed: 'Couldn’t confirm exit',
  }[state];
}

export function ZoomRow({ agentId, agentName = agentId }: { agentId: string; agentName?: string }) {
  const { status, busy, error, setBusy, setError, refresh, leave } = useZoomMeeting(agentId);
  const [open, setOpen] = useState(false);
  const data = status.data;
  const active = Boolean(data?.meeting);
  // What the server needs before any agent can take a call. Asked here, saved for all of them.
  const missing: KeyService[] = [];
  if (data && !data.hasRecallKey) missing.push('recall');
  if (data && !data.hasOpenAIKey) missing.push('openAI');
  const notes: ConnectionNote[] = [];
  if (status.isError && !data) notes.push({ tone: 'error', text: 'Couldn’t check status' });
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
        logo={zoomLogo}
        logoFills
        connected={Boolean(data?.enabled)}
        workspace={active ? meetingCopy(data!.meeting!.state) : undefined}
        loading={status.isPending}
        notes={notes}
        action={!data ? 'Review' : data.enabled ? 'Manage' : 'Enable'}
        onAction={() => setOpen(true)}
      />
      {open && (
        <ConnectionDialog platform="Zoom" busy={busy} onClose={close}>
          {!data ? (
            <ConnectionHeader logo={zoomLogo} logoFills title="Zoom">
              <LoadError onRetry={() => void status.refetch()}>Couldn’t read Zoom settings.</LoadError>
            </ConnectionHeader>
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
          ) : !data.publicUrl ? (
            <PublicAddressStep platform="Zoom" logo={zoomLogo} logoFills onSaved={() => void refresh()} />
          ) : missing.length ? (
            <div className="space-y-5">
              <ConnectionHeader
                logo={zoomLogo}
                logoFills
                title={missing.length > 1 ? 'Give Anima two keys for Zoom' : 'Give Anima one more key for Zoom'}
              >
                You do this once. Every agent uses the same {missing.length > 1 ? 'ones' : 'one'}.
              </ConnectionHeader>
              <MissingKeysForm ask={missing} onSaved={refresh} />
            </div>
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
      setError('Couldn’t confirm that the agent left. Check the Zoom meeting, then try again.');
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

  return <ZoomMeetingPresence key={meeting.id} agentId={agentId} agentName={agentName} data={data} busy={busy} error={error} setError={setError} onLeave={leave} />;
}

function ZoomMeetingPresence({ agentId, agentName, data, busy, error, setError, onLeave }: {
  agentId: string;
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
      <Pressable
        aria-haspopup="dialog"
        aria-label={`${agentName} is On Zoom · ${elapsed}`}
        onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-health-ok-soft px-3 type-ui font-medium text-health-ok transition-colors hover:bg-health-ok-soft/70"
      >
        <Video className="size-3.5" aria-hidden="true" />
        <span>On Zoom</span>
        {meeting.presentation?.source && <MonitorUp className="size-3.5" aria-label="Screen sharing" />}
        <span className="border-l border-health-ok/30 pl-1.5 type-code tabular-nums">{elapsed}</span>
        <ChevronDown className="size-3.5" aria-hidden="true" />
      </Pressable>
      {open && (
        <ConnectionDialog platform="Zoom" busy={busy} onClose={() => { if (!busy) { setError(''); setOpen(false); } }}>
          <MeetingCard agentId={agentId} data={data} busy={busy} onLeave={onLeave} error={error} />
        </ConnectionDialog>
      )}
    </>
  );
}

function ZoomEnable({ agentId, agentName, data, busy, error, onChanged, setBusy, setError }: ZoomPanelProps) {
  const [voice, setVoice] = useState<ZoomVoice>(data.voice);

  async function enable(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, {
        enabled: true,
        voice,
        receiveScreen: true,
        receiveCamera: true,
      });
      await onChanged();
    } catch (reason) {
      setError(errorText(reason, 'Couldn’t enable Zoom. Check the public address and keys.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={(event) => void enable(event)}>
      <ConnectionHeader logo={zoomLogo} logoFills title={`Enable Zoom for ${agentName}`} />
      <Settings disabled={busy}>
        <VoiceSetting agentId={agentId} voice={voice} onVoice={setVoice} />
      </Settings>
      {/* The one thing the people in the meeting need to hear from whoever enables this. */}
      <p className="type-ui text-text-muted">
        Before it joins a call, get everyone’s OK: Anima saves a transcript, and sound and video go to Recall and OpenAI.
      </p>
      {error && <Notice>{error}</Notice>}
      <StepActions>
        <Button type="submit" disabled={busy}>{busy ? 'Enabling…' : 'Enable Zoom'}</Button>
      </StepActions>
    </form>
  );
}

function ZoomManage({ agentId, agentName, data, busy, error, onLeave, onChanged, setBusy, setError }: ZoomPanelProps & { onLeave: () => Promise<void> }) {
  const [pendingVoice, setPendingVoice] = useState<ZoomVoice>();
  const id = useId();

  async function savePreferences(changes: Pick<ZoomStatus, 'receiveScreen' | 'receiveCamera' | 'localPresentation'> & { voice?: ZoomVoice }) {
    setPendingVoice(changes.voice);
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, { enabled: true, ...changes });
      await onChanged();
    } catch {
      setError('Couldn’t save. Try again.');
    } finally {
      setPendingVoice(undefined);
      setBusy(false);
    }
  }
  async function disable() {
    setBusy(true);
    setError('');
    try {
      await saveZoomSettings(agentId, { enabled: false });
      await onChanged();
    } catch {
      setError('Couldn’t disable Zoom.');
    } finally {
      setBusy(false);
    }
  }

  if (data.meeting) return <MeetingCard agentId={agentId} data={data} busy={busy} onLeave={onLeave} error={error} />;

  const presenting = presentHint(data.localPresentation, agentName);
  return (
    <div className="space-y-5">
      <ConnectionHeader logo={zoomLogo} logoFills title={`Zoom is ready for ${agentName}`} />
      {data.lastError && data.lastError !== error && <Notice>{data.lastError}</Notice>}
      <Settings disabled={busy}>
        <VoiceSetting agentId={agentId} voice={pendingVoice ?? data.voice} onVoice={(next) => void savePreferences({ voice: next })} />
        <Row label="Meeting video" labelFor={`${id}-video`} field>
          <NativeSelect
            id={`${id}-video`}
            value={meetingVideoValue(data)}
            onChange={(event) => void savePreferences(videoSettings(event.target.value as MeetingVideo))}
          >
            <option value="off">Off</option>
            <option value="screens">Shared screens only</option>
            <option value="screens-and-cameras">Shared screens and cameras</option>
          </NativeSelect>
        </Row>
        <Row label="Present from this Mac" labelFor={`${id}-present`} field>
          <NativeSelect
            id={`${id}-present`}
            value={data.localPresentation ?? 'off'}
            onChange={(event) => void savePreferences({ localPresentation: event.target.value as ZoomStatus['localPresentation'] })}
          >
            <option value="off">Off</option>
            <option value="windows">Windows only</option>
            <option value="displays">Windows and displays</option>
          </NativeSelect>
          {presenting && <RowNote className="mt-1.5">{presenting}</RowNote>}
        </Row>
      </Settings>
      {error && <Notice>{error}</Notice>}
      <ConnectionFooter>
        <Button variant="outline" disabled={busy} onClick={() => void disable()}>
          Disable Zoom
        </Button>
      </ConnectionFooter>
    </div>
  );
}

function Settings({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <Rows labels="over" ruled>
        {children}
      </Rows>
    </fieldset>
  );
}

function VoiceSetting({ agentId, voice, onVoice }: { agentId: string; voice: ZoomVoice; onVoice: (voice: ZoomVoice) => void }) {
  const [previewing, setPreviewing] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const id = useId();
  async function preview() {
    setPreviewing(true);
    setPreviewFailed(false);
    let url: string | undefined;
    try {
      const blob = await previewZoomVoice(agentId, voice);
      url = URL.createObjectURL(blob);
      const player = new Audio(url);
      player.onended = player.onerror = () => { if (url) URL.revokeObjectURL(url); };
      await player.play();
    } catch {
      if (url) URL.revokeObjectURL(url);
      setPreviewFailed(true);
    } finally {
      setPreviewing(false);
    }
  }
  return (
    <Row label="Voice" labelFor={id} field>
      <div className="flex gap-2">
        <NativeSelect id={id} value={voice} onChange={(event) => onVoice(event.target.value as ZoomVoice)} className="flex-1">
          {voicesByLanguage.map(({ language, voices }) => (
            <optgroup key={language} label={language}>
              {voices.map((candidate) => <option key={candidate.id} value={candidate.id}>{voiceLabel(candidate)}</option>)}
            </optgroup>
          ))}
        </NativeSelect>
        <Button variant="outline" title="Costs a little OpenAI usage" onClick={() => void preview()} disabled={previewing}>
          <Volume2 aria-hidden="true" /> {previewing ? 'Previewing…' : 'Preview'}
        </Button>
      </div>
      {previewFailed && (
        <InlineError className="mt-1.5">
          Voice preview could not play. Check the OpenAI key in{' '}
          <TextLink href="/settings/server#api-keys">Settings → Server</TextLink>.
        </InlineError>
      )}
    </Row>
  );
}

function MeetingCard({ agentId, data, busy, error, onLeave }: { agentId: string; data: ZoomStatus; busy: boolean; error: string; onLeave: () => Promise<void> }) {
  const meeting = data.meeting!;
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(meeting.startedAt)) / 1000));
  const elapsed = [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
  const live = meeting.state === 'speaking';
  // Said only where somebody has something to do, or is being written down.
  const hint = {
    joining: undefined,
    waiting_room: 'Ask the host to let it in.',
    waiting_permission: 'Ask the host to approve Zoom’s recording prompt.',
    connecting: undefined,
    speaking: 'Anima is saving a transcript.',
    leaving: undefined,
    leave_failed: 'Try again, or remove it in Zoom.',
  }[meeting.state];

  return (
    <div className="space-y-5">
      <div role="status">
        <ConnectionHeader logo={zoomLogo} logoFills problem={meeting.state === 'leave_failed'} title={meetingCopy(meeting.state)}>
          {hint}
        </ConnectionHeader>
      </div>
      {live && meeting.id && meeting.presentation && meeting.presentation.state !== 'idle' &&
        <PresentationControl agentId={agentId} meetingId={meeting.id} presentation={meeting.presentation} />}
      <div className="flex items-center justify-between border-t border-border-soft/60 pt-4">
        <span className="type-ui tabular-nums text-text-muted">{elapsed} of 60 min</span>
        <Button variant="destructive" disabled={busy || meeting.state === 'leaving'} onClick={onLeave}>
          <Square className="size-3" aria-hidden="true" /> {meeting.state === 'leave_failed' ? 'Retry leave' : 'Leave'}
        </Button>
      </div>
      {(error || data.lastError) && <Notice>{error || data.lastError}</Notice>}
    </div>
  );
}

function PresentationControl({ agentId, meetingId, presentation }: {
  agentId: string;
  meetingId: string;
  presentation: ScreenStatus;
}) {
  const client = useQueryClient();
  const stop = useMutation({
    mutationFn: () => stopZoomSharing(agentId, meetingId),
    onSettled: () => client.invalidateQueries({ queryKey: zoomStatusKey(agentId) }),
  });
  const stopping = presentation.state === 'stopping' || stop.isPending;
  const target = presentation.source === 'url' ? 'webpage' : `${presentation.source} ${presentation.id}`;
  const label = stopping ? 'Stopping…' : presentation.state === 'starting' ? 'Starting…'
    : presentation.state === 'failed' ? 'Screen sharing' : 'Sharing';
  return (
    <div className="space-y-2 type-ui text-text">
      {presentation.source && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-sunken py-2 pl-3.5 pr-2">
        <span className="flex items-center gap-2" role="status">
          <MonitorUp className="size-4" aria-hidden="true" /> {label} · {target}
        </span>
        <Button variant="outline" disabled={stopping} onClick={() => stop.mutate()}>
          Stop sharing
        </Button>
      </div>}
      {(presentation.error || stop.isError) && <Notice>{presentation.error || 'Check Zoom and try stopping again.'}</Notice>}
    </div>
  );
}

/** What sharing from this Mac gives away, once it is on. */
function presentHint(value: ZoomStatus['localPresentation'], agentName: string) {
  if (value === 'windows') return `${agentName} sees the names of all open windows.`;
  if (value === 'displays') return 'A whole display can show your notifications.';
  return undefined;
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

type MeetingVideo = 'off' | 'screens' | 'screens-and-cameras';

function meetingVideoValue(data: Pick<ZoomStatus, 'receiveScreen' | 'receiveCamera'>): MeetingVideo {
  if (!data.receiveScreen) return 'off';
  return data.receiveCamera ? 'screens-and-cameras' : 'screens';
}

function videoSettings(value: MeetingVideo): Pick<ZoomStatus, 'receiveScreen' | 'receiveCamera'> {
  if (value === 'off') return { receiveScreen: false, receiveCamera: false };
  return { receiveScreen: true, receiveCamera: value === 'screens-and-cameras' };
}
