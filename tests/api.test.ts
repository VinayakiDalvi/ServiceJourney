import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {openStore,init,seed,type Store} from '../server/db';
import {makeApp} from '../server/app';
import {seedEvents,simulateScenario} from '../shared/domain';
import type {Server} from 'node:http';
let db:Store,server:Server,base:string,updates=0;
async function req(path:string,body?:unknown){
 const r=await fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
beforeAll(async()=>{
 db=await openStore('memory://');await init(db);await seed(db);server=makeApp(db,()=>updates++).listen(0);
 await new Promise<void>(resolve=>server.once('listening',resolve));const a=server.address();if(!a||typeof a==='string')throw Error('No port');base='http://127.0.0.1:'+a.port;
},60_000);
afterAll(async()=>{if(server)await new Promise<void>(r=>server.close(()=>r()));if(db)await db.close()});
describe('real PostgreSQL-WASM API',()=>{
 it('returns correct synthetic overview and paginates channel-filtered rows',async()=>{
  const o=(await req('/api/overview')).body;expect(o.total).toBe(120);expect(o.unlinkedCount).toBe(5);
  const l=(await req('/api/journeys?channel=agent&size=5')).body;expect(l.rows).toHaveLength(5);expect(l.rows.every((x:{channels:string[]})=>x.channels.includes('agent'))).toBe(true);
  expect(l.rows[0].events).toBeUndefined();
 });
 it('replays the seed without duplicates or change notifications',async()=>{
  const b=(await req('/api/replay',{})).body;expect(b.inserted).toBe(0);expect(b.duplicates).toBe(seedEvents().length);expect(updates).toBe(0);
 });
 it('detects conflicting payload and rolls back new events in the same batch',async()=>{
  const old=seedEvents()[0];const extra=simulateScenario(999,'web-success');
  const r=await req('/api/events',{events:[extra[0],{...old,occurredAt:new Date(Date.parse(old.occurredAt)+1000).toISOString()}]});
  expect(r.status).toBe(409);expect((await req('/api/overview')).body.eventCount).toBe(seedEvents().length);
 });
 it('rejects contradictory identified issue topics and non-model fields',async()=>{
  const events=simulateScenario(997,'chat-success');const changed=events.map((e,i)=>i===events.length-1?{...e,topic:'Retirement income'}:e);
  expect((await req('/api/events',{events:changed})).status).toBe(409);
  expect((await req('/api/events',{events:[{...events[0],name:'Not allowed'}]})).status).toBe(400);
 });
 it('links earlier anonymous activity when identity evidence arrives later',async()=>{
  const events=simulateScenario(998,'escalated');
  expect((await req('/api/events',{events:events.filter(e=>e.type!=='identity_linked')})).status).toBe(201);
  expect((await req('/api/overview')).body.unlinkedCount).toBe(6);
  await req('/api/events',{events:events.filter(e=>e.type==='identity_linked')});
  expect((await req('/api/overview')).body.unlinkedCount).toBe(5);
  const j=(await req('/api/journeys/P-038~J-0998')).body;
  expect(j.linkedEvents).toBe(1);expect(j.channels).toEqual(['website','chatbot','ivr','agent']);
 });
 it('simulates a journey with out-of-order events and emits update; report downloads',async()=>{
  const before=(await req('/api/overview')).body.total;
  const d=await req('/api/simulate',{scenario:'escalated'});expect(d.status).toBe(201);
  const j=(await req('/api/journeys/'+d.body.journeyKey)).body;expect(j.switches).toBe(3);
  expect((await req('/api/overview')).body.total).toBe(before+1);expect(updates).toBe(3);
  const report=await fetch(base+'/api/report');expect(report.status).toBe(200);expect(await report.text()).toContain('participantId,journeyId');
 });
});
