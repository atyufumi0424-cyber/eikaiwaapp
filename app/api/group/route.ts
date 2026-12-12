import { NextRequest, NextResponse } from "next/server";
export const runtime = "nodejs";
type Question={type?:"grammar"|"speaking";question:string;options:string[];answer:number;explanation?:string};
type StoredAnswer = { player_id: string; question_index: number; correct: boolean };
const headers=()=>({apikey:process.env.SUPABASE_SERVICE_ROLE_KEY||"",Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY||""}`,"Content-Type":"application/json",Prefer:"return=representation"});

export async function POST(req:NextRequest){
 try{
  if(!process.env.NEXT_PUBLIC_SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY)return fail("みんなでクイズ用のSupabase設定が必要です。",503);
  const b=await req.json(),action=String(b.action||"");
  if(action==="create")return await createRoom(b);
  if(action==="join")return await joinRoom(b);
  if(action==="state")return await roomState(b);
  if(action==="host")return await hostAction(b);
  if(action==="submit")return await submitAnswer(b);
  if(action==="stampAttack")return await stampAttack(b);
  if(action==="reaction")return await sendReaction(b);
  if(action==="appearance")return await setAppearance(b);
  return fail("不正な操作です。",400);
 }catch(e){return fail(e instanceof Error?e.message:"サーバーエラーです。",500)}
}
class DatabaseFailure extends Error {
 constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}
async function db(path:string,init:RequestInit={}){
 const r=await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${path}`,{...init,headers:{...headers(),...(init.headers||{})},cache:"no-store"});
 const text=await r.text();let data:any=null;try{data=text?JSON.parse(text):null}catch{}
 if(!r.ok)throw new DatabaseFailure(data?.message||"データベースとの通信に失敗しました。", data?.code || "", r.status);
 return data;
}
async function createRoom(b:any){
 const questions=safeQuestions(b.questions);if(questions.length<3)return fail("3問以上の問題が必要です。",400);
 const hostToken=crypto.randomUUID(),mode=gameMode(b.gameMode),marker=mode==="boss"?"[BOSS] ":mode==="risk"?"[RISK] ":"",title=marker+(clean(b.title,50)||"英語文法クイズ");
 for(let i=0;i<6;i++){const code=String(Math.floor(100000+Math.random()*900000));try{
  const rows=await db("quiz_rooms",{method:"POST",body:JSON.stringify({code,host_token:hostToken,title,questions})});
  return ok({roomId:rows[0].id,code,hostToken});
 }catch(e){if(!(e instanceof DatabaseFailure) || e.code !== "23505" || i===5)throw e}}
 return fail("ルームを作成できませんでした。",500);
}
async function joinRoom(b:any){
 const code=clean(b.code,6),name=clean(b.name,16);if(!/^\d{6}$/.test(code)||!name)return fail("6桁の参加コードとニックネームを入力してください。",400);
 const rooms=await db(`quiz_rooms?code=eq.${encodeURIComponent(code)}&status=eq.lobby&select=id,title`);
 if(!rooms.length)return fail("参加できるルームが見つかりません。",404);
 const players=await db(`quiz_players?room_id=eq.${rooms[0].id}&select=id`);if(players.length>=40)return fail("このルームは40人で満員です。",409);
 const created=await db("quiz_players",{method:"POST",body:JSON.stringify({room_id:rooms[0].id,name,character_id:characterId(b.character)})});
 return ok({roomId:rooms[0].id,playerId:created[0].id,title:rooms[0].title});
}
async function roomState(b:any){
 const roomId=id(b.roomId);if(!roomId)return fail("ルームが見つかりません。",400);
 const rooms=await db(`quiz_rooms?id=eq.${roomId}&select=*`);if(!rooms.length)return fail("ルームが終了したか、見つかりません。",404);
 const room=rooms[0],isHost=String(b.hostToken||"")===room.host_token,qs=safeQuestions(room.questions),index=Number(room.current_question),q=qs[index],mode=modeFromTitle(room.title),publicTitle=String(room.title||"").replace(/^\[(?:BLOCK|RUSH|FEVER|BOSS|RISK)\] /,"");
 const finished = room.status === "finished";
 const lastRevealedIndex = room.status === "question" ? index - 1 : index;
 const answerPath = `quiz_answers?room_id=eq.${roomId}`;
 const [players, currentAnswers, revealedAnswers, attacks] = await Promise.all([
  db(`quiz_players?room_id=eq.${roomId}&select=id,name,score,streak,character_id,reaction_id,reaction_at&order=score.desc,joined_at.asc`),
  index >= 0 && !finished
   ? db(`${answerPath}&question_index=eq.${index}&select=player_id`)
   : [],
  lastRevealedIndex >= 0 && (mode === "boss" || finished)
   ? db(`${answerPath}&question_index=lte.${lastRevealedIndex}&select=player_id,question_index,correct`)
   : [],
  mode === "boss" && lastRevealedIndex >= 0
   ? db(`quiz_stamp_attacks?room_id=eq.${roomId}&question_index=lte.${lastRevealedIndex}&select=player_id,question_index`)
   : [],
 ]);
 const answers: StoredAnswer[] = finished
  ? revealedAnswers.filter((answer: StoredAnswer) => answer.question_index === index)
  : currentAnswers;
 const correctCount = revealedAnswers.filter((answer: StoredAnswer) => answer.correct).length;
 const maxHp = Math.max(5, Math.ceil(qs.length * Math.max(players.length, 1) * .6));
 const stampDamage = attacks.length * 2;
 const damage = correctCount + stampDamage;
 const boss = mode === "boss"
  ? { maxHp, damage, hp: Math.max(0, maxHp - damage), revealedOnly: true, stampDamage }
  : undefined;
 const summary = finished ? {
  roundsPlayed: Math.max(0, Math.min(index + 1, qs.length)),
  answerCount: revealedAnswers.length,
  correctCount,
  teacherComment: room.teacher_comment ?? "",
 } : undefined;
 const publicQuestion=q?{type:q.type||"grammar",question:q.question,options:q.options,...((room.status==="reveal"||room.status==="finished"||isHost)?{answer:q.answer,explanation:q.explanation||""}:{})}:null;
 const correctPlayerIds = room.status === "reveal" ? revealedAnswers.filter((a: StoredAnswer) => a.question_index === index && a.correct).map((a: StoredAnswer) => a.player_id) : [];
 const stampAttackPlayerIds = attacks.filter((a: StoredAnswer) => a.question_index === index).map((a: StoredAnswer) => a.player_id);
 return ok({room:{id:room.id,code:room.code,title:publicTitle,gameMode:mode,status:room.status,currentQuestion:index,totalQuestions:qs.length,question:publicQuestion,questionStartedAt:room.question_started_at},players,answeredPlayerIds:answers.map(a=>a.player_id),answerCount:answers.length,boss,summary,stampAttacksEnabled:true,correctPlayerIds,stampAttackPlayerIds,...(isHost?{questions:qs}:{})});
}
const reactionIds = ["wave", "nice", "clap", "fire", "star", "heart", "cheer"];
function characterId(value: unknown) { return ["rio", "mocha", "jin", "luna"].includes(String(value)) ? String(value) : "rio"; }
async function setAppearance(b: any) {
 const roomId = id(b.roomId), playerId = id(b.playerId);
 if (!roomId || !playerId) return fail("参加者を確認できません。", 400);
 const updated = await db(`quiz_players?id=eq.${playerId}&room_id=eq.${roomId}`, {
  method: "PATCH", body: JSON.stringify({character_id: characterId(b.character)}),
 });
 return updated.length ? ok({success:true}) : fail("参加者を確認できません。", 403);
}
async function sendReaction(b: any) {
 const roomId = id(b.roomId), playerId = id(b.playerId), reaction = String(b.reaction || "");
 if (!roomId || !playerId || !reactionIds.includes(reaction)) return fail("リアクションを確認できません。", 400);
 const players = await db(`quiz_players?id=eq.${playerId}&room_id=eq.${roomId}&select=id,reaction_at`);
 if (!players.length) return fail("参加者を確認できません。", 403);
 const cutoff = new Date(Date.now() - 3000).toISOString();
 const updated = await db(`quiz_players?id=eq.${playerId}&room_id=eq.${roomId}&or=(reaction_at.is.null,reaction_at.lte.${cutoff})`, {
  method: "PATCH", body: JSON.stringify({reaction_id:reaction,reaction_at:new Date().toISOString()}),
 });
 return updated.length ? ok({success:true}) : fail("少し待ってから送れます。", 429);
}
async function stampAttack(b: any) {
 const roomId = id(b.roomId), playerId = id(b.playerId), requestId = id(b.requestId);
 if (!roomId || !playerId || !requestId || !Number.isInteger(b.questionIndex) || b.questionIndex < 0) {
  return fail("必殺アタックの情報が正しくありません。", 400);
 }
 const response = await db("rpc/use_quiz_stamp_attack", {
  method: "POST",
  body: JSON.stringify({ p_room_id: roomId, p_player_id: playerId, p_question_index: b.questionIndex, p_request_id: requestId }),
 });
 if (response.success) return ok({success:true});
 // A definitive rejection lets the app safely return the reserved ticket.
 return ok({success:false,error:response.error || "必殺アタックを使えませんでした。"});
}
async function hostAction(b:any){
 const roomId=id(b.roomId),token=clean(b.hostToken,80),command=String(b.command||"");
 const rooms=await db(`quiz_rooms?id=eq.${roomId}&host_token=eq.${encodeURIComponent(token)}&select=*`);if(!rooms.length)return fail("出題者の操作権限がありません。",403);
 const room=rooms[0],total=safeQuestions(room.questions).length;let patch: Record<string, unknown> = {};
 if (command === "comment") {
  if (room.status !== "finished") return fail("クイズ終了後にコメントを公開できます。", 409);
  if (typeof b.teacherComment !== "string" || b.teacherComment.length > 500) {
   return fail("出題者のコメントは500文字以内で入力してください。", 400);
  }
  const teacherComment = b.teacherComment.replace(/\r\n?/g, "\n").trim();
  patch = { teacher_comment: teacherComment || null };
 } else {
  const allowed: Record<string, string[]> = {
   start: ["lobby"], reveal: ["question"], next: ["reveal"], finish: ["lobby", "question", "reveal"],
  };
  if (!Object.prototype.hasOwnProperty.call(allowed, command)) return fail("操作が正しくありません。", 400);
  if (!allowed[command].includes(room.status)) return fail("クイズの進行状況が変わりました。", 409);
  if (command === "start") patch = { status: "question", current_question: 0, question_started_at: new Date().toISOString() };
  else if (command === "reveal") patch = { status: "reveal" };
  else if (command === "next") {
   const next = Number(room.current_question) + 1;
   patch = next >= total
    ? { status: "finished" }
    : { status: "question", current_question: next, question_started_at: new Date().toISOString() };
  } else if (command === "finish") patch = { status: "finished" };
 }
 const updated = await db(
  `quiz_rooms?id=eq.${roomId}&status=eq.${room.status}&current_question=eq.${room.current_question}`,
  { method: "PATCH", body: JSON.stringify(patch) },
 );
 return updated.length ? ok({success:true}) : fail("クイズの進行状況が変わりました。",409);
}
async function submitAnswer(b:any){
 const roomId=id(b.roomId),playerId=id(b.playerId),option=Number(b.optionIndex),questionIndex=Number(b.questionIndex),wager=[1,2,3].includes(Number(b.wager))?Number(b.wager):1;
 const rooms=await db(`quiz_rooms?id=eq.${roomId}&status=eq.question&select=questions,current_question,question_started_at,title`);if(!rooms.length||rooms[0].current_question!==questionIndex)return fail("この問題の回答時間は終了しました。",409);
 const players=await db(`quiz_players?id=eq.${playerId}&room_id=eq.${roomId}&select=score,streak`);if(!players.length)return fail("参加者を確認できません。",403);
 const q=safeQuestions(rooms[0].questions)[questionIndex];if(!q||option<0||option>3)return fail("回答が正しくありません。",400);
 const correct=option===q.answer,elapsed=Math.max(0,Date.now()-new Date(rooms[0].question_started_at).getTime()),mode=modeFromTitle(rooms[0].title),speedPoints=correct?Math.max(400,1000-Math.floor(elapsed/30)):0,streak=correct?Number(players[0].streak)+1:0,streakBonus=correct?Math.min(streak*25,150):0,boost=(questionIndex+1)%3===0,basePoints=Math.round((speedPoints+streakBonus)*(boost?1.5:1)),riskWager=mode==="risk"?wager:1,penalty=mode==="risk"&&!correct?(riskWager-1)*250:0,points=correct?basePoints*riskWager:-penalty,modeBonus=points-(correct?basePoints:0);
 try{await db("quiz_answers",{method:"POST",body:JSON.stringify({room_id:roomId,player_id:playerId,question_index:questionIndex,option_index:option,correct,points})});}
 catch{return fail("すでに回答しています。",409)}
 await db(`quiz_players?id=eq.${playerId}`,{method:"PATCH",body:JSON.stringify({score:Number(players[0].score)+points,streak})});
 return ok({correct,points,speedPoints,streakBonus,streak,boost,modeBonus});
}
function gameMode(v:any):"normal"|"boss"|"risk"{return v==="boss"||v==="risk"?v:"normal"}
function modeFromTitle(v:any):"normal"|"boss"|"risk"{const s=String(v||"");return s.startsWith("[BOSS] ")?"boss":s.startsWith("[RISK] ")?"risk":"normal"}
function safeQuestions(v:any):Question[]{return Array.isArray(v)?v.slice(0,20).filter(q=>q&&typeof q.question==="string"&&Array.isArray(q.options)&&q.options.length===4&&Number.isInteger(q.answer)&&q.answer>=0&&q.answer<4).map(q=>({type:q.type==="speaking"?"speaking":"grammar",question:clean(q.question,300),options:q.options.map((x:any)=>clean(x,120)),answer:q.type==="speaking"?0:q.answer,explanation:clean(q.explanation,300)})):[]}
function clean(v:any,max:number){return typeof v==="string"?v.replace(/[\u0000-\u001f]/g," ").trim().slice(0,max):""}
function id(v:any){const s=String(v||"");return /^[0-9a-f-]{36}$/i.test(s)?s:""}
function ok(data:any){return NextResponse.json(data,{headers:{"Cache-Control":"no-store"}})}
function fail(error:string,status:number){return NextResponse.json({error},{status})}
