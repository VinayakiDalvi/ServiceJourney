import express,{type Request,type Response,type NextFunction} from 'express';
import z from 'zod';
import {join} from 'node:path';
import {channels,topics,scenarios,eventSchema,seedEvents,summarize,type Journey} from '../shared/domain.js';
import {demoRouter} from './live.js';
import {allJourneys,getUnlinked,ingest,simulate,type Store} from './db.js';

const listSchema=z.object({status:z.enum(['all','resolved','open','closed_unresolved']).default('all'),channel:z.enum(['all',...channels]).default('all'),topic:z.enum(['all',...topics]).default('all'),search:z.string().max(60).default(''),page:z.coerce.number().int().min(1).default(1),size:z.coerce.number().int().min(1).max(100).default(15)});
const ingestSchema=z.object({events:z.array(eventSchema).min(1).max(5000)}).strict();
const csv=(v:unknown)=>'"'+String(v??'').replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""')+'"';
export function makeApp(db:Store,onChange:()=>void=()=>{}){
 const app=express();app.disable('x-powered-by');app.use(express.json({limit:'3mb'}));app.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');next()});
 app.use('/api/demo',demoRouter(db,onChange));
 app.get('/api/health',(_,res)=>res.json({ok:true}));
 app.get('/api/overview',async(_,res)=>{
   const snapshot=await db.tx(async t=>{const js=await allJourneys(t),e=(await t.query<{n:number}>('SELECT count(*)::int as n FROM events')).rows[0].n,u=(await t.query<{n:number}>('SELECT count(*)::int as n FROM unlinked')).rows[0].n;return summarize(js,u,e)});
   res.json(snapshot);
 });
 app.get('/api/journeys',async(req,res)=>{
   const q=listSchema.parse(req.query),p:unknown[]=[];let where='TRUE';
   if(q.status!=='all'){p.push(q.status);where+=' AND status=$'+p.length}
   if(q.topic!=='all'){p.push(q.topic);where+=' AND topic=$'+p.length}
   if(q.channel!=='all'){p.push(q.channel);where+=" AND data->'channels' ? $"+p.length}
   if(q.search){p.push('%'+q.search.replace(/[\\%_]/g,m=>'\\'+m)+'%');where+=' AND (key ILIKE $'+p.length+' OR participant_id ILIKE $'+p.length+')'}
   const response=await db.tx(async t=>{
     const count=(await t.query<{count:number}>('SELECT count(*)::int AS count FROM journeys WHERE '+where,p)).rows[0].count;
     // Omit full event arrays from list results; details are fetched separately.
     const rows=(await t.query<{data:Omit<Journey,'events'>}>("SELECT data - 'events' AS data FROM journeys WHERE "+where+' ORDER BY last_at DESC,key LIMIT $'+(p.length+1)+' OFFSET $'+(p.length+2),[...p,q.size,(q.page-1)*q.size])).rows.map(r=>r.data);
     return {rows,count,page:q.page,size:q.size}
   });res.json(response);
 });
 app.get('/api/journeys/:key',async(req,res)=>{const j=(await db.query<{data:Journey}>('SELECT data FROM journeys WHERE key=$1',[req.params.key])).rows[0];if(!j){res.status(404).json({error:'Journey not found'});return;}res.json(j.data)});
 app.get('/api/unlinked',async(_,res)=>res.json(await getUnlinked(db)));
 app.get('/api/sample',(_,res)=>{res.attachment('servicejourney-synthetic-events.json').json({events:seedEvents()})});
 app.post('/api/events',async(req,res)=>{const input=ingestSchema.parse(req.body);const r=await ingest(db,input.events);if(r.inserted)onChange();res.status(r.inserted?201:200).json(r)});
 app.post('/api/replay',async(_,res)=>{const r=await ingest(db,seedEvents());if(r.inserted)onChange();res.json(r)});
 app.post('/api/simulate',async(req,res)=>{const {scenario}=z.object({scenario:z.enum(scenarios)}).parse(req.body);const r=await simulate(db,scenario);onChange();res.status(201).json(r)});
 app.get('/api/report',async(_,res)=>{
  const rows=(await allJourneys(db)).sort((a,b)=>a.key.localeCompare(b.key));
  res.type('text/csv').attachment('servicejourney-report.csv').send(['participantId,journeyId,topic,status,startedAt,lastAt,channels,switches,durationMinutes,escalated,linkedEvents',...rows.map(r=>[r.participantId,r.journeyId,r.topic,r.status,r.startedAt,r.lastAt,r.channels.join('|'),r.switches,r.durationMinutes,r.escalated,r.linkedEvents].map(csv).join(','))].join('\r\n'));
 });
 app.use('/api',(_req,res)=>{res.status(404).json({error:'API endpoint not found'})});
 app.use(express.static(join(process.cwd(),'dist')));
 app.get('/{*path}',(_req,res)=>res.sendFile(join(process.cwd(),'dist','index.html')));
 app.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  if(err instanceof z.ZodError){res.status(400).json({error:err.issues.map(i=>i.path.join('.')+': '+i.message).join('; ')});return;}
  if(err instanceof Error&&err.message.startsWith('EVENT_CONFLICT:')){res.status(409).json({error:err.message});return;}
  console.error(err);res.status(500).json({error:'Unexpected server error'});
 });
 return app;
}
