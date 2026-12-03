import React, { useEffect, useRef, useState } from 'react';

const endpoint = '/api/onlymonster/config?section=campaigns';
const unavailable = 'Настройка ключа рассылок временно недоступна.';

export default function CampaignKeySetting() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const saving = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    void (async () => {
      try {
        const response = await fetch(endpoint, {signal});
        const result = await response.json();
        if (!response.ok || result.editable !== true || typeof result.configured !== 'boolean') throw Error(unavailable);
        if (!signal.aborted) setConfigured(result.configured);
      } catch {
        if (!request.signal.aborted) setError(unavailable);
      }
    })();
    return () => {
      request.abort();
      saving.current?.abort();
    };
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const form = event.currentTarget;
    const token = String(new FormData(form).get('campaignKey') ?? '').trim();
    if (!token) return;
    const request = new AbortController();
    saving.current = request;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({token}),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(32000)]),
      });
      const result = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok || result.configured !== true) {
        setError(typeof result.error === 'string' ? result.error : unavailable);
        return;
      }
      form.reset();
      setConfigured(true);
      setSaved(true);
    } catch {
      if (!request.signal.aborted) setError(unavailable);
    } finally {
      if (!request.signal.aborted) setBusy(false);
      saving.current = null;
    }
  }

  return <section className="ct-card ct-settings-period ct-campaign-setting" aria-labelledby="campaign-key-title">
    <div>
      <h2 id="campaign-key-title">Ключ OnlyMonster для рассылок</h2>
      <p className="ct-muted" id="campaign-key-permissions">Права ключа — <code>mass_messages.view</code> и <code>priority_mass_messages.view</code>. Выбери в OnlyMonster те же аккаунты моделей.</p>
    </div>
    <p className="ct-campaign-status" data-connected={configured === true} role="status">
      {saved ? 'Ключ проверен и сохранён' : configured ? 'Подключён' : configured === false ? 'Не подключён' : error ? 'Недоступно' : 'Проверяем подключение…'}
    </p>
    {configured !== null && <form onSubmit={save} aria-busy={busy}>
      <label htmlFor="campaign-key-input">API-ключ рассылок</label>
      <div>
        <input id="campaign-key-input" name="campaignKey" type="password" autoComplete="new-password" spellCheck={false}
          autoCapitalize="none" maxLength={512} required disabled={busy} aria-describedby="campaign-key-permissions"/>
        <button type="submit" className="ct-button ct-button-primary" disabled={busy}>{busy ? 'Проверяем…' : 'Проверить и сохранить'}</button>
      </div>
    </form>}
    {error && <p className="ct-campaign-error" role="alert">{error}</p>}
  </section>;
}
