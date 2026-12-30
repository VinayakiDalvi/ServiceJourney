import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { correlate,eventKey,seedEvents,simulateScenario,type ServiceEvent,type Journey,type Unlinked,type Scenario } from '../shared/domain.js';
export interface DB {query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rows:T[]}>}
export type Store=DB&{tx<T>(fn:(db:DB)=>Promise<T>):Promise<T>;close():Promise<void>};
export async function openStore(location=process.env.DATABASE_URL??process.env.PGLITE_DIR??'data/servicejourney'):Promise<Store>{
  if(location.startsWith('postgres://')||location.startsWith('postgresql://')){
    const pool=new Pool({connectionString:location});
    const wrap=(client:{query:(s:string,p?:unknown[])=>Promise<{rows:unknown[]}>}):DB=>({query:async<T>(sql:string,p?:unknown[])=>({rows:(await client.query(sql,p)).rows as T[]})});
    return {...wrap(pool),tx:async<T>(fn:(db:DB)=>Promise<T>)=>{const c=await pool.connect();try{await c.query('BEGIN');const v=await fn(wrap(c));await c.query('COMMIT');return v;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}},close:()=>pool.end()};
  }
  if(location!=='memory://')await mkdir(location,{recursive:true});
  const db=new PGlite(location);
  const wrap=(client:{query:<T>(s:string,p?:unknown[])=>Promise<{rows:T[]}>}):DB=>({query:(sql,params)=>client.query(sql,params)});
  return {...wrap(db),tx:fn=>db.transaction(t=>fn(wrap(t))),close:()=>db.close()};
}
export async function init(db:Store){
 const ddl=[
   'CREATE TABLE IF NOT EXISTS events (source TEXT NOT NULL,event_id TEXT NOT NULL,occurred_at TIMESTAMPTZ NOT NULL,payload JSONB NOT NULL,hash TEXT NOT NULL,ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(source,event_id))',
   'CREATE INDEX IF NOT EXISTS events_occurred_idx ON events(occurred_at)',
   'CREATE TABLE IF NOT EXISTS journeys (key TEXT PRIMARY KEY,participant_id TEXT NOT NULL,status TEXT NOT NULL,topic TEXT NOT NULL,last_at TIMESTAMPTZ NOT NULL,data JSONB NOT NULL)',
   'CREATE INDEX IF NOT EXISTS journeys_status_last_idx ON journeys(status,last_at DESC)',
   'CREATE TABLE IF NOT EXISTS unlinked (key TEXT PRIMARY KEY,reason TEXT NOT NULL,data JSONB NOT NULL)',
   'CREATE TABLE IF NOT EXISTS counters (id TEXT PRIMARY KEY,value INTEGER NOT NULL)',
   'CREATE TABLE IF NOT EXISTS demo_sessions (id TEXT PRIMARY KEY,data JSONB NOT NULL)',
   'CREATE TABLE IF NOT EXISTS demo_interactions (id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES demo_sessions(id),status TEXT NOT NULL,data JSONB NOT NULL)',
   'CREATE INDEX IF NOT EXISTS demo_interactions_status ON demo_interactions(status)',
   'CREATE TABLE IF NOT EXISTS demo_messages (id BIGSERIAL PRIMARY KEY,interaction_id TEXT NOT NULL REFERENCES demo_interactions(id),speaker TEXT NOT NULL,body TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())'
 ];
 for(const q of ddl)await db.query(q);
 await db.query("INSERT INTO counters(id,value) VALUES('simulation',120),('live',70000000) ON CONFLICT DO NOTHING");
}
export async function ingestInner(db:DB,input:ServiceEvent[]){
 // Serialize projection updates (Postgres table lock also works with independent writers).
 await db.query('LOCK TABLE events IN SHARE ROW EXCLUSIVE MODE');
 const current=(await db.query<{source:string,event_id:string,hash:string,payload:ServiceEvent}>('SELECT source,event_id,hash,payload FROM events')).rows;
 const existing=new Map(current.map(x=>[x.source+':'+x.event_id,x.hash]));
 const knownTopics=new Map(current.filter(x=>x.payload.participantId).map(x=>[x.payload.participantId+'~'+x.payload.journeyId,x.payload.topic]));let duplicates=0;
 const additions:{source:string;event_id:string;occurred_at:string;payload:ServiceEvent;hash:string}[]=[];
 for(const e of input){
  // Zod fixes property order. Normalize timestamp instant for semantic replay across time zone offsets.
  const normalized={...e,occurredAt:new Date(e.occurredAt).toISOString()};
  const hash=createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),key=eventKey(normalized);
  if(existing.has(key)){if(existing.get(key)!==hash)throw new Error('EVENT_CONFLICT: '+key+' was already ingested with a different payload.');duplicates++;continue;}
  if(normalized.participantId){const issueKey=normalized.participantId+'~'+normalized.journeyId;const known=knownTopics.get(issueKey);if(known&&known!==normalized.topic)throw new Error('EVENT_CONFLICT: contradictory topic for '+issueKey);knownTopics.set(issueKey,normalized.topic);}
  existing.set(key,hash);additions.push({source:e.source,event_id:e.eventId,occurred_at:normalized.occurredAt,payload:normalized,hash});
 }
 if(additions.length){
   await db.query('INSERT INTO events(source,event_id,occurred_at,payload,hash) SELECT x.source,x.event_id,x.occurred_at::timestamptz,x.payload,x.hash FROM jsonb_to_recordset($1::jsonb) AS x(source text,event_id text,occurred_at text,payload jsonb,hash text)',[JSON.stringify(additions)]);
   const {journeys,unlinked}=correlate([...current.map(e=>e.payload),...additions.map(e=>e.payload)]);
   await db.query('DELETE FROM journeys');await db.query('DELETE FROM unlinked');
   await db.query('INSERT INTO journeys(key,participant_id,status,topic,last_at,data) SELECT x.key,x.participant_id,x.status,x.topic,x.last_at::timestamptz,x.data FROM jsonb_to_recordset($1::jsonb) AS x(key text,participant_id text,status text,topic text,last_at text,data jsonb)',[JSON.stringify(journeys.map(j=>({key:j.key,participant_id:j.participantId,status:j.status,topic:j.topic,last_at:j.lastAt,data:j})))]);
   await db.query('INSERT INTO unlinked(key,reason,data) SELECT x.key,x.reason,x.data FROM jsonb_to_recordset($1::jsonb) AS x(key text,reason text,data jsonb)',[JSON.stringify(unlinked.map(u=>({key:eventKey(u.event),reason:u.reason,data:u})))]);
 }
 return {inserted:additions.length,duplicates};
}
export async function ingest(db:Store,input:ServiceEvent[]){return db.tx(t=>ingestInner(t,input));}
export async function simulate(db:Store,scenario:Scenario){
 return db.tx(async t=>{
  const result=await t.query<{value:number}>("UPDATE counters SET value=value+1 WHERE id='simulation' RETURNING value");
  const n=result.rows[0].value;
  const events=simulateScenario(n,scenario,Date.now());
  const ingested=await ingestInner(t,[...events].reverse());
  return {...ingested,journeyKey:events.find(e=>e.participantId)!.participantId+'~'+events.find(e=>e.journeyId)!.journeyId};
 });
}
export async function seed(db:Store){if(!(await db.query('SELECT event_id FROM events LIMIT 1')).rows.length)await ingest(db,seedEvents());}
export async function allJourneys(db:DB){return (await db.query<{data:Journey}>('SELECT data FROM journeys')).rows.map(x=>x.data)}
export async function getUnlinked(db:DB){return (await db.query<{data:Unlinked}>('SELECT data FROM unlinked ORDER BY key LIMIT 100')).rows.map(x=>x.data)}
