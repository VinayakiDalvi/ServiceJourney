import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {openStore,init,seed,type Store} from '../server/db';
import {makeApp} from '../server/app';
import {predictIntent} from '../shared/live';
import {eventSchema,seedEvents} from '../shared/domain';
import type {Server} from 'node:http';
let db:Store,server:Server,base:string;
async function req(path:string,body?:unknown){
 const r=await fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
beforeAll(async()=>{db=await openStore('memory://');await init(db);await seed(db);server=makeApp(db).listen(0);await new Promise<void>(resolve=>server.once('listening',resolve));const a=server.address();if(!a||typeof a==='string')throw Error('No port');base='http://127.0.0.1:'+a.port},60_000);
afterAll(async()=>{if(server)await new Promise<void>(r=>server.close(()=>r()));if(db)await db.close()});
describe('interactive service flow',()=>{
 it('links actual browsing, routes chat/IVR, prevents double agent claims, persists messages and resolves the journey',async()=>{
  const s=(await req('/api/demo/sessions',{})).body.session;
  const act=(body:unknown)=>req('/api/demo/sessions/'+s.id+'/actions',body);
  expect((await act({action:'start',channel:'chatbot'})).status).toBe(409);
  await act({action:'web',type:'page_view',signal:'Insurance inquiry'});
  await act({action:'web',type:'search',signal:'Insurance inquiry'});
  expect((await req('/api/overview')).body.unlinkedCount).toBe(7);
  const signed=await act({action:'signin',participantId:'P-001',topic:'Insurance inquiry'});expect(signed.status).toBe(200);
  expect((await req('/api/overview')).body.unlinkedCount).toBe(5);
  expect((await act({action:'signin',participantId:'P-002',topic:'Account access'})).status).toBe(409);
  await act({action:'start',channel:'chatbot'});
  expect((await act({action:'ask',body:'Demo coverage question'})).body.session.selfMessages).toHaveLength(2);
  await act({action:'fail'});
  const ivr=await act({action:'start',channel:'ivr'});expect(ivr.body.session.recommendation.topic).toBe('Insurance inquiry');
  await act({action:'menu',topic:'Insurance inquiry'});await act({action:'fail'});
  const queued=await act({action:'handoff'});const x=queued.body.interaction;
  expect(x.status).toBe('queued');
  expect((await req('/api/demo/interactions')).body.some((i:{id:string})=>i.id===x.id)).toBe(true);
  const agent=(body:unknown)=>req('/api/demo/interactions/'+x.id+'/actions',body);
  const claims=await Promise.all([agent({action:'claim',agent:'Agent Taylor'}),agent({action:'claim',agent:'Agent Sam'})]);
  expect(claims.map(c=>c.status).sort()).toEqual([200,409]);
  const owner=claims.find(c=>c.status===200)!.body.interaction.agent,other=owner==='Agent Taylor'?'Agent Sam':'Agent Taylor';
  expect((await agent({action:'message',agent:other,body:'No'})).status).toBe(409);
  await act({action:'message',body:'Please explain my demo coverage'});
  await agent({action:'message',agent:owner,body:'Here is your fictional coverage summary'});
  const done=await agent({action:'resolve',agent:owner,outcome:'resolved'});
  expect(done.body.session.closed).toBe(true);
  expect((await act({action:'message',body:'no'})).status).toBe(409);
  const detail=(await req('/api/demo/interactions/'+x.id)).body;
  expect(detail.account.id).toBe('P-001');expect(detail.messages.some((m:{body:string})=>m.body==='Here is your fictional coverage summary')).toBe(true);
  const j=(await req('/api/journeys/'+x.participantId+'~'+x.journeyId)).body;
  expect(j.channels).toEqual(['website','chatbot','ivr','agent']);expect(j.linkedEvents).toBe(2);expect(j.status).toBe('resolved');
  expect(j.events.some((e:{type:string})=>e.type==='intent_suggested')).toBe(true);
  expect((await req('/api/replay',{})).body.duplicates).toBe(seedEvents().length);
 });
 it('ranks recent signal evidence, excludes old and future events',()=>{
  const now=Date.now(),e=(topic:string,days:number,type:string)=>eventSchema.parse({source:'website',type,eventId:'EV-'+topic.replaceAll(' ','-')+days,occurredAt:new Date(now-days*86400000).toISOString(),sessionId:'S-1234',signal:topic});
  expect(predictIntent([e('Insurance inquiry',0,'search'),e('Retirement income',31,'search'),e('Contribution status',-1,'search')],now)?.topic).toBe('Insurance inquiry');
 });
});
