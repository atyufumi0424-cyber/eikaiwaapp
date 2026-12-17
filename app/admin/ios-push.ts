import { SPEAKUP_PUBLISHABLE_KEY, SPEAKUP_SUPABASE_URL } from '../speakup-control';
export type Notice = {
  id: string; title: string; body: string; category: 'notice'|'update'|'event';
  destination: 'home'|'conversation'|'summary'|'quiz'|'shop';
  status: 'draft'|'sending'|'sent'|'partial'|'failed'|'published';
  is_test: boolean; test_device_id: string|null; created_at: string; published_at: string|null;
  sent_count: number; failed_count: number; last_error: string|null;
};
export type Device = { id: string; name: string; environment: 'sandbox'|'production'; updated_at: string };
export type PushDashboard = { admin: string; devices: Device[]; announcements: Notice[]; pushReady: boolean; topic: string };
export const statusLabels: Record<Notice['status'], string> = { draft:'下書き',sending:'送信中',sent:'送信済み',partial:'一部失敗',failed:'送信失敗',published:'アプリ内公開' };
export const destinationLabels = { home:'ホーム',conversation:'英会話',summary:'まとめクイズ',quiz:'みんなでクイズ',shop:'ショップ' };
export const categoryLabels = { notice:'お知らせ',update:'アップデート',event:'イベント' };
export async function iosPushRequest<T>(payload: Record<string, unknown>, token: string): Promise<T> {
  const response = await fetch(`${SPEAKUP_SUPABASE_URL}/functions/v1/speakup-ios-notifications`, {
    method:'POST',headers:{'Content-Type':'application/json',apikey:SPEAKUP_PUBLISHABLE_KEY,Authorization:`Bearer ${token}`},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(140000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || '管理データに接続できませんでした。');
  return result as T;
}
