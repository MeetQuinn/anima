import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiKeysRequest } from '@shared/api-keys';
import { ZoomRegion } from '@shared/zoom';
import { apiKeysKey, fetchApiKeys, saveApiKeys } from '@/api/api-keys';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { InlineError, Loading, LoadError } from '@/components/ui/notice';
import { Editable, Row, RowNote, Rows, Section } from '@/components/ui/rows';
import { StepActions } from '@/components/ui/steps';
import { errorText } from '@/lib/error-text';

const regionNames: Record<ZoomRegion, string> = {
  'ap-northeast-1': 'Tokyo',
  'us-east-1': 'US East',
  'us-west-2': 'US West',
  'eu-central-1': 'Frankfurt',
};

/** A key is named after the company it comes from; what it does here is said beside it. */
export type KeyService = 'recall' | 'openAI';
const services = {
  recall: { name: 'Recall', does: 'Joins Zoom calls' },
  openAI: { name: 'OpenAI', does: 'Speaks in Zoom calls' },
} satisfies Record<KeyService, { name: string; does: string }>;

interface Draft {
  recall: string;
  openAI: string;
  region: ZoomRegion;
}

function useKeyForm(ask: KeyService[], initialRegion: ZoomRegion, onSaved: () => void | Promise<void>) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>({ recall: '', openAI: '', region: initialRegion });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const complete = ask.every((service) => draft[service].trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!complete || busy) return;
    const keys: ApiKeysRequest = {};
    if (ask.includes('recall')) keys.recall = { key: draft.recall.trim(), region: draft.region };
    if (ask.includes('openAI')) keys.openAI = { key: draft.openAI.trim() };
    setBusy(true);
    setError('');
    try {
      client.setQueryData(apiKeysKey, await saveApiKeys(keys));
      await onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  function change(next: Partial<Draft>) {
    setError('');
    setDraft((current) => ({ ...current, ...next }));
  }
  return { draft, change, busy, error, complete, save };
}

/** Where to paste one key. A Recall key belongs to a region, so the two go together. */
function KeyField({
  id,
  service,
  draft,
  onChange,
  busy,
  autoFocus,
  children,
}: {
  id: string;
  service: KeyService;
  draft: Draft;
  onChange: (next: Partial<Draft>) => void;
  busy: boolean;
  autoFocus?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 md:flex-row">
      <Input
        id={id}
        type="password"
        autoComplete="off"
        autoFocus={autoFocus}
        value={draft[service]}
        disabled={busy}
        placeholder={`Paste the ${services[service].name} key`}
        onChange={(event) => onChange({ [service]: event.target.value })}
        className="md:flex-1"
      />
      {service === 'recall' && (
        <NativeSelect
          aria-label="Recall region"
          value={draft.region}
          disabled={busy}
          onChange={(event) => onChange({ region: event.target.value as ZoomRegion })}
          className="md:w-32"
        >
          {ZoomRegion.options.map((region) => (
            <option key={region} value={region}>
              {regionNames[region]}
            </option>
          ))}
        </NativeSelect>
      )}
      {children}
    </div>
  );
}

/** The page at the other company where the key is made. Recall has one for each region. */
function KeySource({ service, region }: { service: KeyService; region: ZoomRegion }) {
  return (
    <TextLink
      href={service === 'recall' ? `https://${region}.recall.ai/dashboard/developers/api-keys` : 'https://platform.openai.com/api-keys'}
    >
      Get a key
    </TextLink>
  );
}

/** The keys an agent's dialog still needs, asked where they are missed. They are saved for every agent. */
export function MissingKeysForm({ ask, onSaved }: { ask: KeyService[]; onSaved: () => void | Promise<void> }) {
  const form = useKeyForm(ask, 'ap-northeast-1', onSaved);
  const id = useId();
  return (
    <form onSubmit={(event) => void form.save(event)} className="space-y-5">
      <Rows labels="over" ruled>
        {ask.map((service, index) => (
          <Row key={service} label={`${services[service].name} API key`} labelFor={id + service} field>
            <KeyField
              id={id + service}
              service={service}
              draft={form.draft}
              onChange={form.change}
              busy={form.busy}
              autoFocus={index === 0}
            />
            <RowNote className="mt-1.5">
              {services[service].does}. <KeySource service={service} region={form.draft.region} />
            </RowNote>
          </Row>
        ))}
      </Rows>
      {form.error && <InlineError>{form.error}</InlineError>}
      <StepActions>
        <Button type="submit" disabled={!form.complete || form.busy}>
          {form.busy ? 'Saving…' : 'Save and continue'}
        </Button>
      </StepActions>
    </form>
  );
}

function KeyRow({ service, saved, region }: { service: KeyService; saved: boolean; region?: ZoomRegion }) {
  const { name, does } = services[service];
  const [editing, setEditing] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  // The keyboard comes back to what opened the field.
  const opener = useRef<HTMLElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) opener.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const opens = (element: HTMLElement | null) => {
    opener.current = element;
  };
  function edit() {
    setJustSaved(false);
    setEditing(true);
  }
  return (
    <Row
      label={name}
      action={
        !saved &&
        !editing && (
          <Button ref={opens} variant="outline" size="row" onClick={edit}>
            Add key
          </Button>
        )
      }
    >
      <div>{does}</div>
      {editing ? (
        <KeyEditor
          service={service}
          region={region}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setJustSaved(true);
          }}
        />
      ) : (
        saved && (
          <RowNote>
            <Editable ref={opens} label={`Change the ${name} key`} onEdit={edit}>
              <span className="mr-2.5" aria-hidden="true">
                ••••••••••
              </span>
              {justSaved ? (
                <span role="status" className="text-health-ok">
                  Saved for all agents
                </span>
              ) : (
                region && regionNames[region]
              )}
            </Editable>
          </RowNote>
        )
      )}
    </Row>
  );
}

function KeyEditor({
  service,
  region = 'ap-northeast-1',
  onSaved,
  onCancel,
}: {
  service: KeyService;
  region?: ZoomRegion;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const form = useKeyForm([service], region, onSaved);
  const id = useId();
  return (
    <form
      onSubmit={(event) => void form.save(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !form.busy) onCancel();
      }}
      className="space-y-2 pb-1 pt-1.5"
    >
      <label htmlFor={id} className="sr-only">
        {services[service].name} API key
      </label>
      <KeyField id={id} service={service} draft={form.draft} onChange={form.change} busy={form.busy} autoFocus>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="submit" disabled={!form.complete || form.busy} className="flex-1 md:flex-none">
            {form.busy ? 'Saving…' : 'Save'}
          </Button>
          <Button type="button" variant="quiet" disabled={form.busy} onClick={onCancel} className="flex-1 md:flex-none">
            Cancel
          </Button>
        </div>
      </KeyField>
      {form.error && <InlineError>{form.error}</InlineError>}
      <RowNote>
        <KeySource service={service} region={form.draft.region} />
      </RowNote>
    </form>
  );
}

/** The keys this Anima uses at other companies, one row each. */
export default function ApiKeySettings() {
  const query = useQuery({ queryKey: apiKeysKey, queryFn: fetchApiKeys, retry: false });
  const keys = query.data;
  return (
    <div id="api-keys">
      <Section title="API keys">
        {query.isPending && <Loading />}
        {query.isError && !keys && (
          <LoadError className="py-2" onRetry={() => void query.refetch()}>Couldn’t load the API keys.</LoadError>
        )}
        {keys && (
          <Rows labels="over">
            <KeyRow service="recall" saved={Boolean(keys.recall)} region={keys.recall?.region} />
            <KeyRow service="openAI" saved={keys.openAI} />
          </Rows>
        )}
      </Section>
    </div>
  );
}
