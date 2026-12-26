import {describe,it,expect} from 'vitest';
import {correlate,simulateScenario,seedEvents,summarize,eventSchema} from '../shared/domain';

describe('event correlation and metrics',()=>{
 it('links a late identity event, sorts by event time and counts three handoffs',()=>{
  const input=simulateScenario(3,'escalated');
  const result=correlate([...input].reverse());
  expect(result.unlinked).toHaveLength(0);expect(result.journeys).toHaveLength(1);
  const j=result.journeys[0];expect(j.channels).toEqual(['website','chatbot','ivr','agent']);
  expect(j.switches).toBe(3);expect(j.linkedEvents).toBe(1);expect(j.selfServiceFailures).toBe(2);
  expect(j.status).toBe('resolved');expect(j.escalated).toBe(true);expect(j.events[0].type).toBe('search');
 });
 it('keeps anonymous activity unlinked until explicit identity arrives',()=>{
  const input=simulateScenario(2,'chat-success');
  expect(correlate(input.filter(e=>e.type!=='identity_linked')).unlinked).toHaveLength(1);
  expect(correlate(input).unlinked).toHaveLength(0);
 });
 it('does not guess when a session maps to two different issue references',()=>{
  const a=simulateScenario(1,'web-success'),b=simulateScenario(61,'web-success');
  const link=b.find(e=>e.type==='identity_linked')!;
  const r=correlate([...a,{...link,sessionId:a[0].sessionId}]);
  expect(r.unlinked[0].reason).toBe('ambiguous_identity');
 });
 it('keeps two issues for one participant separate',()=>{
  const r=correlate([...simulateScenario(1,'web-success'),...simulateScenario(61,'chat-success')]);
  expect(r.journeys).toHaveLength(2);expect(new Set(r.journeys.map(j=>j.participantId)).size).toBe(1);
 });
 it('counts synthetic outcomes without counting unlinked activity as a journey',()=>{
  const r=correlate(seedEvents());const m=summarize(r.journeys,r.unlinked.length,seedEvents().length);
  expect(m.total).toBe(120);expect(m.resolved).toBe(90);expect(m.open).toBe(20);expect(m.closedUnresolved).toBe(10);
  expect(m.unlinkedCount).toBe(5);expect(m.escalated).toBe(40);expect(m.resolutionRate).toBe(75);
 });
 it('rejects partial participant identities and non-website anonymous events',()=>{
  const e=simulateScenario(1)[0];
  expect(eventSchema.safeParse({...e,participantId:'P-999'}).success).toBe(false);
  expect(eventSchema.safeParse({...e,source:'ivr',type:'session_started'}).success).toBe(false);
 });
});
