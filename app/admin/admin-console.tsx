'use client';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createClient, type Session } from '@supabase/supabase-js';
import { controlRequest, SPEAKUP_PUBLISHABLE_KEY, SPEAKUP_SUPABASE_URL } from '../speakup-control';
import { iosPushRequest, statusLabels, categoryLabels, destinationLabels, type Notice, type PushDashboard } from './ios-push';
import './admin.css';

const supabase = createClient(SPEAKUP_SUPABASE_URL, SPEAKUP_PUBLISHABLE_KEY);
const blank = () => ({ id:'',title:'',body:'',category:'notice' as Notice['category'],destination:'home' as Notice['destination'],isTest:false,testDeviceId:'' });
type Form = ReturnType<typeof blank>;
type Maintenance = { maintenance_enabled: boolean; maintenance_title: string; maintenance_message: string };
type Confirm = { action:'send'|'publish'; notice:Notice };
const dateLabel = (date: string) => new Date(date).toLocaleString('ja-JP', { timeZone:'Asia/Tokyo',dateStyle:'medium',timeStyle:'short' });
const errorText = (error: unknown) => error instanceof Error ? error.message : '処理を完了できませんでした。';
export default function AdminConsole({screen}:{screen:'dashboard'|'push'}) {
  const [session,setSession] = useState<Session|null>(null);
  const [authReady,setAuthReady] = useState(false);
  const [email,setEmail] = useState('');
  const [dashboard,setDashboard] = useState<PushDashboard|null>(null);
  const [maintenance,setMaintenance] = useState<Maintenance|null>(null);
  const [form,setForm] = useState<Form>(blank);
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(false);
  const [message,setMessage] = useState('');
  const [failure,setFailure] = useState(false);
  const [filter,setFilter] = useState('all');
  const [selected,setSelected] = useState<Notice|null>(null);
  const [confirmation,setConfirmation] = useState<Confirm|null>(null);
  const [deliveryDetail,setDeliveryDetail] = useState<Array<{device_id:string;status:string;reason:string|null}>>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const report = useCallback((text:string, bad=false) => { setMessage(text);setFailure(bad); },[]);
  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({data,error}) => { if(active){setSession(data.session);setAuthReady(true);if(error) report('ログイン状態を確認できませんでした。',true);} });
    const {data} = supabase.auth.onAuthStateChange((_event,next) => { if(active){setSession(next);setDashboard(null);setAuthReady(true);} });
    return () => {active=false;data.subscription.unsubscribe();};
  },[report]);
  const load = useCallback(async (current:Session, quiet=false) => {
    if(!quiet) setLoading(true);
    try {
      const next = await iosPushRequest<PushDashboard>({action:'dashboard'},current.access_token);
      setDashboard(next);
      const previous = await controlRequest({action:'admin-dashboard'},current.access_token).catch(() => null);
      if(previous?.settings) setMaintenance(previous.settings);
    } catch(error) {report(errorText(error),true);}
    finally {setLoading(false);}
  },[report]);
  useEffect(() => {if(session) void load(session);},[session,load]);
  useEffect(() => {
    const element=dialog.current;
    if(confirmation && element && !element.open) element.showModal();
    if(!confirmation && element?.open) element.close();
  },[confirmation]);
  async function login(event:FormEvent) {
    event.preventDefault();if(busy)return;setBusy(true);report('');
    try {
      const {error}=await supabase.auth.signInWithOtp({email:email.trim(),options:{emailRedirectTo:`${location.origin}/admin`,shouldCreateUser:true}});
      if(error) throw error;
      report('ログイン用メールを送りました。メール内のリンクを開いてください。');
    } catch(error){report(errorText(error),true);}finally{setBusy(false);}
  }
  async function save(event?:FormEvent):Promise<Notice|undefined> {
    event?.preventDefault();if(!session || busy)return;
    if(!form.title.trim() || !form.body.trim()){report('タイトルと本文を入力してください。',true);return;}
    setBusy(true);report('');
    try {
      const result=await iosPushRequest<{announcement:Notice}>({action:'save',...form,id:form.id||undefined},session.access_token);
      setForm(current=>({...current,id:result.announcement.id}));
      report('下書きを保存しました。まだ配信されていません。');
      await load(session,true);return result.announcement;
    }catch(error){report(errorText(error),true);}finally{setBusy(false);}
  }
  async function review(action:'send'|'publish') {
    if(action==='send' && !dashboard?.pushReady){report('Appleのプッシュ通知設定が未完了です。',true);return;}
    if(!editor.current?.reportValidity()) return;
    const notice=await save();if(notice)setConfirmation({action,notice});
  }
  async function deliver() {
    if(!session || !confirmation || busy)return;
    const current=confirmation;setConfirmation(null);setBusy(true);report('');
    try {
      const result=await iosPushRequest<{sent?:number;failed?:number}>({action:current.action,id:current.notice.id},session.access_token);
      report(current.action==='publish'?'アプリ内のお知らせ一覧に公開しました。プッシュ通知は送っていません。':`Appleへの送信受付：${result.sent||0}台、失敗：${result.failed||0}台。`,Boolean(result.failed));
      setForm(blank());setSelected(null);await load(session,true);
    }catch(error){report(errorText(error),true);await load(session,true);}finally{setBusy(false);}
  }
  async function details(notice:Notice) {
    setSelected(notice);setDeliveryDetail([]);
    if(!session || notice.status==='draft')return;
    try {const result=await iosPushRequest<{deliveries:typeof deliveryDetail}>({action:'deliveries',id:notice.id},session.access_token);setDeliveryDetail(result.deliveries);}catch(error){report(errorText(error),true);}
  }
  function edit(notice:Notice) {
    setForm({id:notice.id,title:notice.title,body:notice.body,category:notice.category,destination:notice.destination,isTest:notice.is_test,testDeviceId:notice.test_device_id||''});
    setSelected(null);report('');editor.current?.scrollIntoView({behavior:'smooth',block:'start'});
  }
  async function updateMaintenance() {
    if(!session || !maintenance || busy)return;setBusy(true);report('');
    try {
      await controlRequest({action:'maintenance',enabled:maintenance.maintenance_enabled,title:maintenance.maintenance_title,message:maintenance.maintenance_message,notify:false},session.access_token);
      report('メンテナンス表示を更新しました。通知は送っていません。');
    }catch(error){report(errorText(error),true);}finally{setBusy(false);}
  }
  const notices=dashboard?.announcements||[];
  const production=dashboard?.devices.filter(d=>d.environment==='production').length||0;
  const drafts=notices.filter(n=>n.status==='draft').length;
  const visible=notices.filter(n=>filter==='all'||n.status===filter);
  if(!authReady)return <main className="controlRoot controlLoading" aria-busy="true">ログイン状態を確認しています…</main>;
  if(!session)return <main className="controlRoot loginRoot"><section className="controlLogin"><img src="/speakup-icon-192.png" width="54" height="54" alt=""/><p className="eyebrow">SpeakUp! 管理</p><h1>管理者ログイン</h1><p>お知らせの作成・iPhoneへの通知配信を管理します。登録済み管理者だけが操作できます。</p><form onSubmit={login}><label>メールアドレス<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required maxLength={200} placeholder="管理者のメールアドレス"/></label><button className="primary" disabled={busy}>{busy?'送信しています…':'ログインリンクを送る'}</button></form>{message&&<p role={failure?'alert':'status'} className={`feedback ${failure?'error':''}`}>{message}</p>}<a href="/" className="textLink">SpeakUp! Web版へ戻る ↗</a></section></main>;
  return <main className="controlRoot"><aside className="controlSidebar"><a href="/admin" className="controlBrand"><img src="/speakup-icon-192.png" width="42" height="42" alt=""/><span>SpeakUp!<small>管理画面</small></span></a><nav aria-label="管理メニュー"><a href="/admin" aria-current={screen==='dashboard'?'page':undefined}>▦ <span>ダッシュボード</span></a><a href="/admin/push" aria-current={screen==='push'?'page':undefined}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg><span>プッシュ通知</span></a></nav><div className="sidebarBottom"><span className="targetPill">配信先：iPhoneアプリ</span><p>{dashboard?.admin||session.user.email}</p><button onClick={async()=>{await supabase.auth.signOut();setForm(blank());setSelected(null);report('');}}>ログアウト</button><a href="/">Web版を開く ↗</a></div></aside><div className="controlMain"><header className="controlHeader"><div><p className="eyebrow">SpeakUp! 管理</p><h1>{screen==='push'?'プッシュ通知':'ダッシュボード'}</h1><p>{screen==='push'?'お知らせを作成して、iPhoneアプリへ届けます。':'配信状況とアプリの公開状態を確認できます。'}</p></div><button className="secondary" disabled={loading||busy} onClick={()=>void load(session)}>{loading?'読み込み中…':'更新する ↻'}</button></header>{message&&<div role={failure?'alert':'status'} className={`feedback ${failure?'error':''}`}>{message}<button aria-label="メッセージを閉じる" onClick={()=>report('')}>×</button></div>}{!dashboard?<section className="controlCard emptyState"><h2>{loading?'管理データを読み込んでいます…':'管理データを読み込めませんでした'}</h2><p>管理者のメールでログインしているか確認して、再読み込みしてください。</p><button className="secondary" disabled={loading} onClick={()=>void load(session)}>再読み込み</button></section>:<>{!dashboard.pushReady&&<section className="setupBanner"><span className="setupIcon">!</span><div><strong>プッシュ通知はAppleの設定待ちです</strong><p>下書きの作成とアプリ内への公開は使えます。Apple Developer Programへの登録後、APNs認証キーを設定すると配信できます。</p><details><summary>必要な設定を見る</summary><ol><li><a href="https://developer.apple.com/programs/enroll/" target="_blank" rel="noreferrer">Apple Developer Programに登録</a></li><li>アプリの識別子でPush Notificationsを有効化</li><li>APNs認証キーを作成し、配信サーバーの秘密設定へ登録</li><li>通知に対応したアプリを実機に入れ、アプリ内で受信をオン</li></ol><p>認証キーはこの画面に入力しません。</p></details></div></section>}<div className="statGrid"><Stat label="登録済みiPhone" value={dashboard.devices.length} detail={`公開版 ${production}台・開発版 ${dashboard.devices.length-production}台`} color="violet"/><Stat label="下書き" value={drafts} detail="保存だけでは配信されません" color="yellow"/><Stat label="配信設定" value={dashboard.pushReady?'準備完了':'設定待ち'} detail="Webブラウザには配信しません" color="cyan"/></div>{screen==='dashboard'?<><section className="controlCard nextAction"><div><span className="cardIcon">↗</span><h2>アプリのお知らせを届ける</h2><p>タイトルと本文を作成して、通知の見え方を確認。テスト端末への配信も選べます。</p></div><a href="/admin/push" className="primary">お知らせを作る →</a></section><section className="controlCard"><div className="sectionHeading"><h2>最近のお知らせ</h2><a href="/admin/push">すべて見る →</a></div><NoticeList notices={notices.slice(0,5)} onSelect={details}/></section>{maintenance&&<section className="controlCard"><h2>メンテナンス表示</h2><p className="muted">Web版とiPhoneアプリに表示する案内です。保存しても通知は配信されません。</p><label className="checkRow"><input type="checkbox" checked={maintenance.maintenance_enabled} onChange={e=>setMaintenance({...maintenance,maintenance_enabled:e.target.checked})}/>メンテナンス画面を表示する</label><label>タイトル<input value={maintenance.maintenance_title} maxLength={80} onChange={e=>setMaintenance({...maintenance,maintenance_title:e.target.value})}/></label><label>案内文<textarea value={maintenance.maintenance_message} maxLength={300} onChange={e=>setMaintenance({...maintenance,maintenance_message:e.target.value})}/></label><button className="secondary" disabled={busy} onClick={updateMaintenance}>表示設定を保存</button></section>}</>:<><div className="composeGrid"><section className="controlCard"><div className="sectionHeading"><h2>{form.id?'下書きを編集':'お知らせを作る'}</h2><button className="textButton" disabled={busy} onClick={()=>{setForm(blank());report('');}}>新しく作る ＋</button></div><form ref={editor} onSubmit={save}><label>タイトル<span className="fieldCount">{form.title.length}/80</span><input value={form.title} onChange={e=>setForm({...form,title:e.target.value})} maxLength={80} required placeholder="例：新しいキャラが仲間入り！"/></label><label>本文<span className="fieldCount">{form.body.length}/500</span><textarea value={form.body} onChange={e=>setForm({...form,body:e.target.value})} maxLength={500} required rows={6} placeholder="アプリを使う人に伝えたい内容を入力"/></label><div className="fieldGrid"><label>種類<select value={form.category} onChange={e=>setForm({...form,category:e.target.value as Notice['category']})}>{Object.entries(categoryLabels).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label><label>お知らせからの移動先<select value={form.destination} onChange={e=>setForm({...form,destination:e.target.value as Notice['destination']})}>{Object.entries(destinationLabels).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label></div><fieldset><legend>配信先</legend><label className="radioRow"><input type="radio" name="audience" checked={!form.isTest} onChange={()=>setForm({...form,isTest:false})}/><span>すべての登録済みiPhone<small>受信をオンにしている端末へ配信</small></span></label><label className="radioRow"><input type="radio" name="audience" checked={form.isTest} onChange={()=>setForm({...form,isTest:true})}/><span>テスト端末1台<small>テストは通常のお知らせ一覧には出ません</small></span></label>{form.isTest&&<label>テスト端末<select required value={form.testDeviceId} onChange={e=>setForm({...form,testDeviceId:e.target.value})}><option value="">端末を選択</option>{dashboard.devices.map(device=><option key={device.id} value={device.id}>{device.name} · {device.environment==='sandbox'?'開発版':'公開版'} · {device.id.slice(-6)}</option>)}</select></label>}</fieldset><div className="editorActions"><button className="secondary" disabled={busy}>{busy?'処理中…':'下書き保存'}</button><button type="button" className="primary" onClick={()=>void review('send')} disabled={busy||!dashboard.pushReady||dashboard.devices.length===0}>送信内容を確認 →</button></div>{!form.isTest&&<button type="button" className="textButton publishLink" disabled={busy} onClick={()=>void review('publish')}>プッシュせず、アプリ内だけに公開する</button>}</form></section><aside className="previewPanel"><p className="eyebrow">表示プレビュー</p><div className="phonePreview"><div className="phoneIsland"/><p className="previewTime">9:41</p><div className="notificationPreview"><div className="notificationMeta"><img src="/speakup-icon-192.png" width="26" height="26" alt=""/><span>SpeakUp!</span><small>いま</small></div><strong>{form.title||'お知らせのタイトル'}</strong><p>{form.body||'ここにお知らせの本文が表示されます。'}</p></div></div><p className="muted">表示はイメージです。本文が長い場合、通知上では一部が省略されます。全文はアプリ内で読めます。</p><div className="previewDestination">お知らせ内のリンク先 <b>{destinationLabels[form.destination]}</b></div></aside></div><section className="controlCard"><div className="sectionHeading"><h2>下書き・配信履歴</h2><label className="compactLabel">絞り込み<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">すべて</option>{Object.entries(statusLabels).map(([id,title])=><option value={id} key={id}>{title}</option>)}</select></label></div><NoticeList notices={visible} onSelect={details}/><p className="muted small">「送信済み」はAppleがリクエストを受け付けた状態です。端末での表示・既読を保証するものではありません。</p></section></>}{selected&&<section className="controlCard selectedNotice"><div className="sectionHeading"><h2>{selected.title}</h2><button className="textButton" onClick={()=>setSelected(null)}>閉じる ×</button></div><span className={`statusBadge ${selected.status}`}>{statusLabels[selected.status]}</span><p className="noticeBody">{selected.body}</p><p className="muted">{dateLabel(selected.created_at)} · {selected.is_test?'テスト':'全端末'} · 移動先：{destinationLabels[selected.destination]}</p><p>受付 {selected.sent_count}台 ／ 失敗 {selected.failed_count}台</p>{selected.last_error&&<p className="feedback error">{selected.last_error}</p>}{deliveryDetail.filter(d=>d.status==='failed').map(d=><p key={d.device_id} className="deliveryError">端末 …{d.device_id.slice(-6)}：{d.reason||'送信失敗'}</p>)}{selected.status==='draft'&&<a href={screen==='dashboard'?'/admin/push':undefined} className="secondary" onClick={screen==='push'?()=>edit(selected):undefined}>下書きを編集</a>}{['partial','failed'].includes(selected.status)&&<button className="secondary" disabled={busy||!dashboard.pushReady} onClick={()=>setConfirmation({action:'send',notice:selected})}>未送信の端末だけ再試行</button>}</section>}</>}<footer className="controlFooter">SpeakUp! · iPhoneアプリのお知らせ管理</footer></div><dialog ref={dialog} className="sendDialog" onCancel={()=>setConfirmation(null)}>{confirmation&&<><span className="targetPill">{confirmation.action==='publish'?'アプリ内への公開':confirmation.notice.is_test?'テスト配信':'iPhoneへの配信'}</span><h2>{confirmation.action==='publish'?'この内容で公開しますか？':'この内容で送信しますか？'}</h2><strong>{confirmation.notice.title}</strong><p className="noticeBody">{confirmation.notice.body}</p><p className="muted">{confirmation.action==='publish'?'通知を送らず、アプリ内の一覧に公開します。':confirmation.notice.is_test?'選んだテスト端末1台へ送ります。':`登録済みiPhone ${dashboard?.devices.length||0}台が対象です。`}</p><div className="editorActions"><button autoFocus className="secondary" onClick={()=>setConfirmation(null)}>戻って確認する</button><button className="primary" disabled={busy} onClick={deliver}>{confirmation.action==='publish'?'公開する':'送信する'}</button></div></>}</dialog></main>;
}
function Stat({label,value,detail,color}:{label:string;value:number|string;detail:string;color:string}) {return <section className={`statCard ${color}`}><span>{label}</span><strong>{value}</strong><p>{detail}</p></section>;}
function NoticeList({notices,onSelect}:{notices:Notice[];onSelect:(notice:Notice)=>void}) {return notices.length===0?<div className="emptyState"><p>該当するお知らせはありません。</p></div>:<div className="noticeList">{notices.map(notice=><button className="noticeRow" key={notice.id} onClick={()=>onSelect(notice)}><span className={`statusBadge ${notice.status}`}>{statusLabels[notice.status]}</span><span className="noticeRowText"><b>{notice.title}</b><small>{dateLabel(notice.created_at)} · {notice.is_test?'テスト':categoryLabels[notice.category]}</small></span><span className="noticeCount">{notice.sent_count}台受付</span><span aria-hidden="true">↗</span></button>)}</div>;}
