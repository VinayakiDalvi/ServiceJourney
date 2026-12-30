import {randomUUID} from 'node:crypto';
import {Router} from 'express';
import {z} from 'zod';
import {eventSchema,topics,webActivity,type ServiceEvent,type Topic} from '../shared/domain.js';
import {accounts,canned,predictIntent,type DemoSession,type Interaction,type LiveSnapshot,type Message} from '../shared/live.js';
import {ingestInner,type DB,type Store} from './db.js';

const actionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('web'),type:z.enum(webActivity),signal:z.enum(topics)}),
 z.object({action:z.literal('signin'),participantId:z.enum(['P-001','P-002','P-003']),topic:z.enum(topics)}),
 z.object({action:z.literal('start'),channel:z.enum(['chatbot','ivr'])}),
 z.object({action:z.literal('menu'),topic:z.enum(topics)}),
 z.object({action:z.literal('ask'),body:z.string().trim().min(1).max(300)}),
 z.object({action:z.literal('fail')}),
 z.object({action:z.literal('handoff')}),
 z.object({action:z.literal('self_resolve')}),
 z.object({action:z.literal('message'),body:z.string().trim().min(1).max(300)})
]);
const agentSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('claim'),agent:z.enum(['Agent Taylor','Agent Sam'])}),
 z.object({action:z.literal('message'),agent:z.enum(['Agent Taylor','Agent Sam']),body:z.string().trim().min(1).max(300)}),
 z.object({action:z.literal('resolve'),agent:z.enum(['Agent Taylor','Agent Sam']),outcome:z.enum(['resolved','closed_unresolved'])})
]);
class DemoError extends Error {constructor(message:string,public status=409){super(message)}}
const demand=(condition:unknown,msg:string)=>{if(!condition)throw new DemoError(msg)};
const sessionId=()=> 'S-'+randomUUID().replaceAll('-','').slice(0,30);
async function readSession(t:DB,id:string,lock=false):Promise<DemoSession>{
 const s=(await t.query<{data:DemoSession}>('SELECT data FROM demo_sessions WHERE id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0]?.data;
 if(!s)throw new DemoError('Demo session not found',404);return s;
}
async function readInteraction(t:DB,id:string):Promise<Interaction>{
 const x=(await t.query<{data:Interaction}>('SELECT data FROM demo_interactions WHERE id=$1',[id])).rows[0]?.data;
 if(!x)throw new DemoError('Interaction not found',404);return x;
}
async function snapshot(t:DB,s:DemoSession):Promise<LiveSnapshot>{
 const interaction=s.interactionId?await readInteraction(t,s.interactionId):undefined;
 const messages=interaction?(await t.query<Message>('SELECT id::int AS id,speaker,body,created_at FROM demo_messages WHERE interaction_id=$1 ORDER BY id',[interaction.id])).rows:[];
 return {session:s,interaction,messages};
}
async function save(t:DB,s:DemoSession){await t.query('UPDATE demo_sessions SET data=$2::jsonb WHERE id=$1',[s.id,JSON.stringify(s)])}
async function saveInteraction(t:DB,x:Interaction){await t.query('UPDATE demo_interactions SET status=$2,data=$3::jsonb WHERE id=$1',[x.id,x.status,JSON.stringify(x)])}
async function addMessage(t:DB,x:Interaction,speaker:Message['speaker'],body:string){await t.query('INSERT INTO demo_messages(interaction_id,speaker,body) VALUES($1,$2,$3)',[x.id,speaker,body])}
function event(s:DemoSession,source:ServiceEvent['source'],type:ServiceEvent['type'],signal?:Topic){
 const at=Math.max(Date.now(),(s.lastAt??0)+1);s.lastAt=at;
 return eventSchema.parse({source,type,eventId:'EV-'+randomUUID(),occurredAt:new Date(at).toISOString(),sessionId:s.id,...(s.participantId?{participantId:s.participantId,journeyId:s.journeyId,topic:s.topic}:{}),...(signal?{signal}:{})});
}
async function recentEvents(t:DB,participantId:string):Promise<ServiceEvent[]>{
 const rows=(await t.query<{data:{events:ServiceEvent[]}}>("SELECT data FROM journeys WHERE participant_id=$1 AND last_at>=now()-interval '30 days'",[participantId])).rows;
 return rows.flatMap(r=>r.data.events);
}
export function demoRouter(db:Store,onChange:()=>void){
 const router=Router();
 router.get('/accounts',(_,res)=>res.json(accounts));
 router.post('/sessions',async(_,res)=>{
  const s:DemoSession={id:sessionId(),failed:false,closed:false};
  await db.query('INSERT INTO demo_sessions(id,data) VALUES($1,$2::jsonb)',[s.id,JSON.stringify(s)]);res.status(201).json({session:s,messages:[]});
 });
 router.get('/sessions/:id',async(req,res)=>res.json(await db.tx(async t=>snapshot(t,await readSession(t,String(req.params.id))))));
 router.post('/sessions/:id/actions',async(req,res)=>{
  const a=actionSchema.parse(req.body),r=await db.tx(async t=>{
   const s=await readSession(t,String(req.params.id),true),events:ServiceEvent[]=[];
   demand(!s.closed,'This journey is closed. Start a new one.');
   switch(a.action){
    case 'web':
     // Do not silently attach later browsing to an accepted case.
     demand(!s.interactionId,'Start a new journey to browse after escalation.');
     events.push(event(s,'website',a.type,a.signal));break;
    case 'signin':{
     demand(!s.participantId,'This session already has an explicitly linked issue.');
     const n=(await t.query<{value:number}>("UPDATE counters SET value=value+1 WHERE id='live' RETURNING value")).rows[0].value;
     s.participantId=a.participantId;s.journeyId='J-'+n;s.topic=a.topic;
     events.push(event(s,'website','identity_linked'));break;
    }
    case 'start':
     demand(s.participantId,'Choose a fictional account first.');demand(!s.interactionId,'A support request is already open.');
     demand(s.mode!==a.channel,'This channel is already open.');
     s.mode=a.channel;s.failed=false;s.selectedMenu=undefined;
     events.push(event(s,a.channel,'session_started'));
     if(a.channel==='ivr'){
      s.recommendation=predictIntent(await recentEvents(t,s.participantId!));
      if(s.recommendation)events.push(event(s,'ivr','intent_suggested',s.recommendation.topic));
     }break;
    case 'menu':
     demand(s.mode==='ivr'&&!s.interactionId,'Start IVR before selecting its menu.');
     s.selectedMenu=a.topic;events.push(event(s,'ivr','menu_selected',a.topic));break;
    case 'ask':
     demand(s.mode==='chatbot'&&!s.interactionId,'Start chatbot self-service first.');
     s.selfMessages=[...(s.selfMessages??[]),{speaker:'customer',body:a.body},{speaker:'assistant',body:canned[s.topic!]}];
     events.push(event(s,'chatbot','message_sent'));break;
    case 'fail':
     demand(s.mode&&!s.interactionId&&!s.failed,'Only an open self-service session can fail.');
     s.failed=true;events.push(event(s,s.mode!,'self_service_failed'));break;
    case 'handoff':{
     demand(s.mode&&!s.interactionId,'Start a support channel before requesting an agent.');
     const x:Interaction={id:'I-'+randomUUID(),sessionId:s.id,participantId:s.participantId!,journeyId:s.journeyId!,topic:s.topic!,channel:s.mode!,status:'queued',createdAt:new Date().toISOString()};
     await t.query('INSERT INTO demo_interactions(id,session_id,status,data) VALUES($1,$2,$3,$4::jsonb)',[x.id,s.id,x.status,JSON.stringify(x)]);
     s.interactionId=x.id;events.push(event(s,s.mode!,'handoff_requested'));
     for(const m of s.selfMessages??[])await addMessage(t,x,m.speaker,m.body);
     await addMessage(t,x,'assistant','Your fictional support request is waiting for an available agent.');break;
    }
    case 'self_resolve':
     demand(s.mode&&!s.interactionId,'An agent must close an escalated request.');
     s.closed=true;events.push(event(s,s.mode!,'resolved'));break;
    case 'message':{
     demand(s.interactionId,'Request an agent to start live messaging.');
     const x=await readInteraction(t,s.interactionId!);demand(x.status==='queued'||x.status==='active','This interaction is closed.');
     await addMessage(t,x,'customer',a.body);events.push(event(s,x.channel,'message_sent'));break;
    }
   }
   await save(t,s);if(events.length)await ingestInner(t,events);
   return snapshot(t,s);
  });onChange();res.json(r);
 });
 router.get('/interactions',async(_,res)=>res.json((await db.query<{data:Interaction}>( "SELECT data FROM demo_interactions ORDER BY (status='queued') DESC,(status='active') DESC,data->>'createdAt' DESC LIMIT 100")).rows.map(x=>x.data)));
 router.get('/interactions/:id',async(req,res)=>{
  const r=await db.tx(async t=>{
   const x=await readInteraction(t,String(req.params.id)),s=await readSession(t,x.sessionId),history=await recentEvents(t,x.participantId);
   return {...await snapshot(t,s),account:accounts.find(a=>a.id===x.participantId),history:history.sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt)).slice(0,40),recommendation:predictIntent(history)};
  });res.json(r);
 });
 router.post('/interactions/:id/actions',async(req,res)=>{
  const a=agentSchema.parse(req.body),r=await db.tx(async t=>{
   // Every customer/agent mutation locks the same session before reading interaction state.
   const first=await readInteraction(t,String(req.params.id)),s=await readSession(t,first.sessionId,true),x=await readInteraction(t,first.id);
   let e:ServiceEvent;
   if(a.action==='claim'){
    demand(x.status==='queued','This interaction has already been accepted or closed.');
    x.status='active';x.agent=a.agent;e=event(s,'agent','agent_connected');
    await addMessage(t,x,'agent','Hello! I am '+a.agent+'. How can I help with your fictional account?');
   }else{
    demand(x.status==='active'&&x.agent===a.agent,'Only the assigned demo agent can respond or close.');
    if(a.action==='message'){await addMessage(t,x,'agent',a.body);e=event(s,'agent','message_sent')}
    else{x.status=a.outcome;s.closed=true;e=event(s,'agent',a.outcome);await addMessage(t,x,'assistant','The agent closed this interaction: '+a.outcome.replaceAll('_',' ')+'.')}
   }
   await saveInteraction(t,x);await save(t,s);await ingestInner(t,[e]);return snapshot(t,s);
  });onChange();res.json(r);
 });
 router.use((err:unknown,_req:unknown,res:import('express').Response,next:import('express').NextFunction)=>{
  if(err instanceof DemoError){res.status(err.status).json({error:err.message});return}next(err)
 });
 return router;
}
