export type PushConfig = { keyId: string; teamId: string; privateKey: string; topic: string };
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const text64 = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
export async function providerToken(config: PushConfig, now = Date.now()) {
  const pem = config.privateKey.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const message = `${text64({ alg: 'ES256', kid: config.keyId })}.${text64({ iss: config.teamId, iat: Math.floor(now / 1000) })}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(message));
  return `${message}.${base64url(new Uint8Array(signature))}`;
}
export async function deliverPush(config: PushConfig, jwt: string, device: any, notice: any, deliveryId: string, request: typeof fetch = fetch) {
  const host = device.environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const payload = { aps: { alert: { title: notice.title, body: notice.body }, sound: 'default', 'thread-id': 'speakup-announcements' }, announcementId: notice.id, destination: notice.destination };
  try {
    const response = await request(`${host}/3/device/${device.token}`, {
      method: 'POST', headers: { authorization: `bearer ${jwt}`, 'apns-topic': config.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 86400), 'apns-id': deliveryId, 'apns-collapse-id': notice.id, 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(12000),
    });
    if (response.ok) return { success: true, reason: null, invalid: false };
    const data = await response.json().catch(() => ({}));
    const reason = typeof data.reason === 'string' ? data.reason.slice(0, 100) : `APNs HTTP ${response.status}`;
    return { success: false, reason, invalid: response.status === 410 || ['Unregistered', 'DeviceTokenNotForTopic'].includes(reason) };
  } catch { return { success: false, reason: 'Appleへの接続を確認できませんでした。', invalid: false }; }
}
