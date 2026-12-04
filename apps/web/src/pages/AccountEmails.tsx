import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, Input, TextArea, cx } from '../components/ui';
import { api } from '../lib/api';

/*
 * Global settings → Email → Account emails (Step 7a): invite, reset password and password changed. Global, not
 * per OEM; not part of any booking thread. Versioned and audited like every setting.
 */

type Key = 'INVITE' | 'RESET' | 'PASSWORD_CHANGED';
type Tpl = { subject: string; body: string };
type Data = { templates: Record<Key, Tpl>; defaults: Record<Key, Tpl>; placeholders: string[]; appName: string };
const LABEL: Record<Key, { title: string; note: string }> = {
  INVITE: { title: 'Invite', note: 'Sent when an admin adds a user. Must contain {link}. The link expires in {expiry_hours} hours.' },
  RESET: { title: 'Reset password', note: 'Sent from "Forgot password?". Must contain {link}. The link expires in {expiry_minutes} minutes.' },
  PASSWORD_CHANGED: { title: 'Password changed', note: 'Sent after a reset. No link.' },
};
const KEYS = Object.keys(LABEL) as Key[];

export function AccountEmails() {
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Record<Key, Tpl> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Data>('/settings/account-emails')
      .then((d) => {
        setData(d);
        setDraft(d.templates);
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  if (!data || !draft) return msg ? <p className="text-error">{msg.text}</p> : null;

  const set = (k: Key, patch: Partial<Tpl>) => setDraft({ ...draft, [k]: { ...draft[k], ...patch } });
  const save = async () => {
    setBusy(true);
    setMsg(null);
    setErrors({});
    try {
      const r = await api<{ templates: Record<Key, Tpl> }>('/settings/account-emails', { method: 'PUT', body: JSON.stringify(draft) });
      setDraft(r.templates);
      setMsg({ ok: true, text: 'Account emails saved. The change is in the audit log.' });
    } catch (e) {
      const d = (e as { details?: Record<string, string[]> }).details;
      if (d) setErrors(d);
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Account emails"
        accent="cyan"
        subtitle={`GLOBAL • SENT FROM "BRIGHTBLU – ${data.appName.toUpperCase()}" • PLACEHOLDERS: ${data.placeholders.map((p) => `{${p}}`).join(' ')}`}
        aside={
          <Button variant="primary" icon="save" disabled={busy} onClick={save}>
            Save
          </Button>
        }
      />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <div className="p-space-lg grid grid-cols-1 lg:grid-cols-3 gap-space-lg">
        {KEYS.map((k) => (
          <div key={k} className="flex flex-col gap-space-sm min-w-0">
            <div className="flex items-center justify-between">
              <span className="font-label-ui text-label-ui text-on-surface">{LABEL[k].title}</span>
              <Button size="sm" variant="ghost" onClick={() => set(k, data.defaults[k])}>
                Reset to default
              </Button>
            </div>
            <p className="font-body-sm text-body-sm text-on-surface-variant">{LABEL[k].note}</p>
            <Input id={`acc-${k}-subject`} label="Subject" value={draft[k].subject} maxLength={150} onChange={(e) => set(k, { subject: e.target.value })} />
            <TextArea id={`acc-${k}-body`} label="Body" rows={9} value={draft[k].body} onChange={(e) => set(k, { body: e.target.value })} error={errors[k]?.[0]} />
          </div>
        ))}
      </div>
    </Card>
  );
}
