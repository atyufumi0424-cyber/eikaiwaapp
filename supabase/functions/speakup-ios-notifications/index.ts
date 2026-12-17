import { providerToken, deliverPush, type PushConfig } from './apns.ts';

type Dependencies = { env: (key: string) => string | undefined; fetch: typeof fetch; now: () => number };
const clean = (value: unknown, length: number) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, length) : '';
const uuid = (value: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || '')) ? String(value) : '';
const secretValue = (value: unknown) => /^[a-f0-9]{64}$/.test(String(value)) ? String(value) : '';
const destinations = ['home','conversation','summary','quiz','shop'];
const categories = ['notice','update','event'];
class Failure extends Error { constructor(message: string, readonly status = 500) { super(message); } }
export function createHandler(deps: Dependencies) {
  const { env, fetch: request, now } = deps;
  const url = env('SUPABASE_URL') || '';
  const key = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  const headers = { apikey: key, authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  const config: PushConfig = { keyId: env('APNS_KEY_ID') || '', teamId: env('APNS_TEAM_ID') || '', privateKey: env('APNS_PRIVATE_KEY') || '', topic: env('APNS_BUNDLE_ID') || 'app.atsufumi.ikapa.eikaiwaios' };
  const pushReady = Boolean(config.keyId && config.teamId && config.privateKey);
  async function db(path: string, init: RequestInit = {}) {
    const response = await request(`${url}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(15000) });
    const data = await response.json().catch(() => null);
    if (!response.ok) { console.error('ios-notifications database error', response.status, data?.code); throw new Failure('お知らせの保存先に接続できませんでした。', 502); }
    return data || [];
  }
  async function admin(req: Request) {
    const token = req.headers.get('authorization') || '';
    if (!/^Bearer \S+$/i.test(token)) throw new Failure('管理者としてログインしてください。', 401);
    const response = await request(`${url}/auth/v1/user`, { headers: { apikey: env('SUPABASE_ANON_KEY') || '', authorization: token }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Failure('ログインの有効期限が切れています。', 401);
    const user = await response.json();
    const email = clean(user.email, 200).toLowerCase();
    if (!email || !user.email_confirmed_at) throw new Failure('管理者権限がありません。', 403);
    const admins = await db(`speakup_admins?email=eq.${encodeURIComponent(email)}&select=email`);
    if (!admins.length) throw new Failure('管理者権限がありません。', 403);
    return email;
  }
  async function deviceCredentials(body: any, mustExist: boolean) {
    const id = uuid(body.deviceId), secret = secretValue(body.deviceSecret);
    if (!id || !secret) throw new Failure('端末の登録情報が正しくありません。', 400);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)))].map(v => v.toString(16).padStart(2, '0')).join('');
    const rows = await db(`speakup_ios_devices?id=eq.${id}&select=id,secret_hash`);
    if ((mustExist && !rows.length) || (rows.length && rows[0].secret_hash !== hash)) throw new Failure('この端末の登録を確認できません。', 403);
    return { id, hash, exists: rows.length > 0 };
  }
  const iso = () => new Date(now()).toISOString();
  return async function handle(req: Request): Promise<Response> {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,apikey,content-type', 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    try {
      if (Number(req.headers.get('content-length')) > 16000) throw new Failure('送信データが大きすぎます。', 413);
      const raw = await req.text();
      if (raw.length > 16000) throw new Failure('送信データが大きすぎます。', 413);
      let body: any;
      try { body = JSON.parse(raw); } catch { throw new Failure('送信データを確認してください。', 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Failure('送信データを確認してください。', 400);
      const action = clean(body.action, 40);
      if (action === 'feed') {
        const notices = await db('speakup_ios_notices?is_test=eq.false&published_at=not.is.null&select=id,title,body,category,destination,published_at&order=published_at.desc&limit=50');
        return json({ announcements: notices, pushReady });
      }
      if (action === 'register') {
        const device = await deviceCredentials(body, false);
        if (!/^[a-f0-9]{64,256}$/.test(String(body.token)) || !['sandbox','production'].includes(body.environment)) throw new Failure('プッシュ通知の登録情報が正しくありません。', 400);
        const row = { id: device.id, secret_hash: device.hash, token: body.token, environment: body.environment, name: clean(body.name, 40) || 'iPhone', enabled: body.enabled !== false, updated_at: iso() };
        if (device.exists) await db(`speakup_ios_devices?id=eq.${device.id}&secret_hash=eq.${device.hash}`, { method: 'PATCH', body: JSON.stringify(row) });
        else await db('speakup_ios_devices', { method: 'POST', body: JSON.stringify(row) });
        return json({ success: true, pushReady });
      }
      if (action === 'unregister') {
        const device = await deviceCredentials(body, true);
        await db(`speakup_ios_devices?id=eq.${device.id}&secret_hash=eq.${device.hash}`, { method: 'PATCH', body: JSON.stringify({ enabled: false, updated_at: iso() }) });
        return json({ success: true });
      }
      const email = await admin(req);
      if (action === 'dashboard') {
        // A terminated worker cannot leave an announcement permanently locked.
        const staleBefore = new Date(now() - 10 * 60 * 1000).toISOString();
        await db(`speakup_ios_notices?status=eq.sending&updated_at=lt.${staleBefore}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', last_error: '前回の処理が中断されました。未送信の端末だけ再試行できます。', updated_at: iso() }) });
        const [devices, notices] = await Promise.all([
          db('speakup_ios_devices?enabled=eq.true&select=id,name,environment,updated_at&order=updated_at.desc&limit=1000'),
          db('speakup_ios_notices?select=*&order=created_at.desc&limit=100'),
        ]);
        return json({ admin: email, devices, announcements: notices, pushReady, topic: config.topic });
      }
      if (action === 'save') {
        const title = clean(body.title, 80), message = clean(body.body, 500);
        if (!title || !message || String(body.title).trim().length > 80 || String(body.body).trim().length > 500) throw new Failure('タイトルは80文字、本文は500文字以内で入力してください。', 400);
        if (!categories.includes(body.category) || !destinations.includes(body.destination)) throw new Failure('お知らせの種類・移動先を確認してください。', 400);
        const testDeviceId = body.isTest ? uuid(body.testDeviceId) : null;
        if (body.isTest && !testDeviceId) throw new Failure('テストを受け取る端末を選んでください。', 400);
        const values = { title, body: message, category: body.category, destination: body.destination, is_test: Boolean(body.isTest), test_device_id: testDeviceId, updated_at: iso() };
        let rows;
        if (body.id) {
          const id = uuid(body.id);
          if (!id) throw new Failure('下書きを確認できません。', 400);
          rows = await db(`speakup_ios_notices?id=eq.${id}&status=eq.draft`, { method: 'PATCH', body: JSON.stringify(values) });
        } else { rows = await db('speakup_ios_notices', { method: 'POST', body: JSON.stringify({ ...values, created_by: email }) }); }
        if (!rows.length) throw new Failure('このお知らせは送信済みか、別の画面で更新されています。', 409);
        return json({ announcement: rows[0] });
      }
      if (action === 'publish') {
        const id = uuid(body.id);
        if (!id) throw new Failure('お知らせを確認できません。', 400);
        const rows = await db(`speakup_ios_notices?id=eq.${id}&status=eq.draft&is_test=eq.false`, { method: 'PATCH', body: JSON.stringify({ status: 'published', published_at: iso(), updated_at: iso() }) });
        if (!rows.length) throw new Failure('このお知らせはすでに公開されています。', 409);
        return json({ success: true, announcement: rows[0] });
      }
      if (action === 'send') {
        if (!pushReady) throw new Failure('Appleのプッシュ通知設定が未完了です。下書きの保存やアプリ内への公開は利用できます。', 503);
        const id = uuid(body.id);
        if (!id) throw new Failure('お知らせを確認できません。', 400);
        const found = await db(`speakup_ios_notices?id=eq.${id}&select=*`);
        const notice = found[0];
        if (!notice || !['draft','partial','failed'].includes(notice.status)) throw new Failure('送信済み、または送信中のお知らせです。', 409);
        const devices = await db(`speakup_ios_devices?enabled=eq.true${notice.is_test ? `&id=eq.${notice.test_device_id || '00000000-0000-0000-0000-000000000000'}` : ''}&select=id,token,environment&limit=1000`);
        if (!devices.length) throw new Failure('送信先のiPhoneが登録されていません。', 409);
        let jwt: string;
        try { jwt = await providerToken(config, now()); } catch { throw new Failure('Appleの認証キーを確認してください。送信は行っていません。', 503); }
        const claim = await db(`speakup_ios_notices?id=eq.${id}&status=eq.${notice.status}`, { method: 'PATCH', body: JSON.stringify({ status: 'sending', updated_at: iso(), last_error: null, published_at: notice.is_test ? null : notice.published_at || iso() }) });
        if (!claim.length) throw new Failure('別の画面で送信が開始されています。', 409);
        let sent = 0, failed = 0;
        try {
          const previous = await db(`speakup_ios_deliveries?notice_id=eq.${id}&select=*`);
          const delivered = new Set(previous.filter((v: any) => v.status === 'sent').map((v: any) => v.device_id));
          sent = delivered.size;
          const pending = devices.filter((device: any) => !delivered.has(device.id));
          let lastError: string | null = null;
          const startedAt = now();
          for (let offset = 0; offset < pending.length; offset += 8) {
            if (now() - startedAt > 80000) {
              failed += pending.length - offset;
              lastError = '未送信の端末があります。履歴から再試行できます。';
              break;
            }
            const outcomes = await Promise.allSettled(pending.slice(offset, offset + 8).map(async (device: any) => {
              const existing = previous.find((v: any) => v.device_id === device.id);
              const deliveryId = existing?.id || crypto.randomUUID();
              await db('speakup_ios_deliveries?on_conflict=notice_id,device_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify({ id: deliveryId, notice_id: id, device_id: device.id, status: 'pending', updated_at: iso() }) });
              const outcome = await deliverPush(config, jwt, device, notice, deliveryId, request);
              await db(`speakup_ios_deliveries?id=eq.${deliveryId}`, { method: 'PATCH', body: JSON.stringify({ status: outcome.success ? 'sent' : 'failed', reason: outcome.reason, updated_at: iso() }) });
              if (outcome.success) sent++; else { failed++; lastError = outcome.reason; }
              if (outcome.invalid) await db(`speakup_ios_devices?id=eq.${device.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: false, updated_at: iso() }) });
            }));
            const rejected = outcomes.find(item => item.status === 'rejected');
            if (rejected?.status === 'rejected') throw rejected.reason;
          }
          const status = failed ? sent ? 'partial' : 'failed' : 'sent';
          const rows = await db(`speakup_ios_notices?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status, sent_count: sent, failed_count: failed, last_error: lastError, updated_at: iso() }) });
          return json({ success: failed === 0, sent, failed, announcement: rows[0] });
        } catch (error) {
          await db(`speakup_ios_notices?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', sent_count: sent, failed_count: failed, last_error: '送信結果を確認できませんでした。履歴から再試行できます。', updated_at: iso() }) });
          throw error;
        }
      }
      if (action === 'deliveries') {
        const id = uuid(body.id);
        if (!id) throw new Failure('お知らせを確認できません。', 400);
        return json({ deliveries: await db(`speakup_ios_deliveries?notice_id=eq.${id}&select=device_id,status,reason,updated_at&order=updated_at.desc&limit=1000`) });
      }
      return json({ error: '不正な操作です。' }, 400);
    } catch (error) {
      return json({ error: error instanceof Failure ? error.message : '処理を完了できませんでした。もう一度お試しください。' }, error instanceof Failure ? error.status : 500);
    }
  };
}
Deno.serve(createHandler({ env: key => Deno.env.get(key), fetch, now: Date.now }));
