import {z} from 'zod';

export const channels=['website','chatbot','ivr','agent'] as const;
export const topics=['Withdrawal inquiry','Contribution status','Beneficiary update','Retirement income','Account access','Plan enrollment','Insurance inquiry'] as const;
export const webActivity=['page_view','faq_opened','statement_opened','contact_opened','search'] as const;
export const eventTypes=['page_view','faq_opened','statement_opened','contact_opened','intent_suggested','menu_selected','message_sent','search','identity_linked','session_started','self_service_failed','handoff_requested','agent_connected','resolved','closed_unresolved'] as const;
const participant=z.string().regex(/^P-[0-9]{3,8}$/),journey=z.string().regex(/^J-[0-9]{4,8}$/),session=z.string().regex(/^S-[A-Za-z0-9-]{3,32}$/);
export const eventSchema=z.object({
 source:z.enum(channels),eventId:z.string().regex(/^EV-[A-Za-z0-9-]{4,64}$/),occurredAt:z.string().datetime({offset:true}),type:z.enum(eventTypes),
 participantId:participant.optional(),journeyId:journey.optional(),sessionId:session.optional(),topic:z.enum(topics).optional(),signal:z.enum(topics).optional()
}).strict().superRefine((e,ctx)=>{
 const identified=!!e.participantId&&!!e.journeyId&&!!e.topic;
 const partial=!!e.participantId||!!e.journeyId||!!e.topic;
 if(partial&&!identified)ctx.addIssue({code:'custom',message:'Participant, journey and topic are required together.'});
 if(!identified&&!e.sessionId)ctx.addIssue({code:'custom',message:'An event needs a verified issue identity or an anonymous session.'});
 if(e.type==='identity_linked'&&(!identified||!e.sessionId||e.source!=='website'))ctx.addIssue({code:'custom',message:'Identity link must be a website event with a session and identified issue.'});
 if(!identified&&(e.source!=='website'||!webActivity.some(t=>t===e.type)))ctx.addIssue({code:'custom',message:'In this demo only website activity is anonymous.'});
 if((webActivity.some(t=>t===e.type)&&e.source!=='website')||(e.type==='intent_suggested'&&e.source!=='ivr')||(e.type==='menu_selected'&&e.source!=='ivr')||(e.type==='message_sent'&&!['chatbot','agent','ivr'].includes(e.source))||(e.type==='agent_connected'&&e.source!=='agent')||(e.type==='handoff_requested'&&!['chatbot','ivr'].includes(e.source)))ctx.addIssue({code:'custom',message:'Event type does not belong to this channel.'});
});
export type ServiceEvent=z.infer<typeof eventSchema>;
export type Channel=typeof channels[number];
export type Topic=typeof topics[number];
export type JourneyStatus='resolved'|'open'|'closed_unresolved';
export type Journey={key:string;participantId:string;journeyId:string;topic:Topic;status:JourneyStatus;firstChannel:Channel;channels:Channel[];events:ServiceEvent[];startedAt:string;lastAt:string;durationMinutes:number;switches:number;selfServiceFailures:number;escalated:boolean;linkedEvents:number;resolutionChannel:Channel|null;};
export type Unlinked={event:ServiceEvent;reason:'missing_identity'|'ambiguous_identity'};
const keyFor=(e:ServiceEvent)=>e.participantId+'~'+e.journeyId;
export const eventKey=(e:ServiceEvent)=>e.source+':'+e.eventId;
const byTime=(a:ServiceEvent,b:ServiceEvent)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)||eventKey(a).localeCompare(eventKey(b));
export function correlate(input:ServiceEvent[]):{journeys:Journey[];unlinked:Unlinked[]}{
 const sorted=[...input].sort(byTime), evidence=new Map<string,Map<string,ServiceEvent>>();
 for(const e of sorted)if(e.type==='identity_linked'&&e.sessionId&&e.participantId){
   const pairs=evidence.get(e.sessionId)??new Map();pairs.set(keyFor(e),e);evidence.set(e.sessionId,pairs);
 }
 const grouped=new Map<string,{sample:ServiceEvent,events:ServiceEvent[],linked:number}>();
 const unlinked:Unlinked[]=[];
 for(const e of sorted){
   let identity=e,linked=false;
   if(!e.participantId){
     const pairs=evidence.get(e.sessionId??'');
     if(!pairs||pairs.size!==1){unlinked.push({event:e,reason:pairs&&pairs.size>1?'ambiguous_identity':'missing_identity'});continue;}
     identity=[...pairs.values()][0];linked=true;
   }
   const key=keyFor(identity);
   const group=grouped.get(key)??{sample:identity,events:[],linked:0};group.events.push(e);group.linked+=linked?1:0;grouped.set(key,group);
 }
 const journeys:Journey[]=[];
 for(const [key,g] of grouped){
   const meaningful=g.events.filter(e=>e.type!=='identity_linked');
   const timeline=meaningful.length?meaningful:g.events;
   const terminal=[...timeline].reverse().find(e=>e.type==='resolved'||e.type==='closed_unresolved');
   const status=terminal?(terminal.type==='resolved'?'resolved':'closed_unresolved'):'open';
   const sequence=timeline.map(e=>e.source),first=sequence[0];
   let switches=0;for(let i=1;i<sequence.length;i++)if(sequence[i]!==sequence[i-1])switches++;
   const last=timeline[timeline.length-1];
   // Terminal event gives outcome; use first-to-terminal duration for a resolved case.
   const end=terminal??last;
   journeys.push({key,participantId:g.sample.participantId!,journeyId:g.sample.journeyId!,topic:g.sample.topic!,status,
     firstChannel:first,channels:[...new Set(sequence)],events:g.events,startedAt:timeline[0].occurredAt,lastAt:last.occurredAt,
     durationMinutes:Math.max(0,Math.round((Date.parse(end.occurredAt)-Date.parse(timeline[0].occurredAt))/60_000)),
     switches,selfServiceFailures:timeline.filter(e=>e.type==='self_service_failed').length,escalated:timeline.some(e=>e.type==='handoff_requested'),
     linkedEvents:g.linked,resolutionChannel:terminal?.type==='resolved'?terminal.source:null});
 }
 return {journeys:journeys.sort((a,b)=>Date.parse(b.lastAt)-Date.parse(a.lastAt)||a.key.localeCompare(b.key)),unlinked};
}
export function summarize(journeys:Journey[],unlinkedCount:number,eventCount:number){
 const resolved=journeys.filter(x=>x.status==='resolved');
 const durations=resolved.map(x=>x.durationMinutes).sort((a,b)=>a-b);
 const median=durations.length?(durations[Math.floor((durations.length-1)/2)]+durations[Math.ceil((durations.length-1)/2)])/2:null;
 const total=journeys.length,escalated=journeys.filter(x=>x.escalated).length;
 return {total,resolved:resolved.length,open:journeys.filter(x=>x.status==='open').length,closedUnresolved:journeys.filter(x=>x.status==='closed_unresolved').length,escalated,medianMinutes:median,unlinkedCount,eventCount,
   resolutionRate:total?Math.round(resolved.length/total*100):0,
   visits:channels.map(channel=>({channel,count:journeys.filter(x=>x.channels.includes(channel)).length,resolutions:resolved.filter(x=>x.resolutionChannel===channel).length})),
   topicStats:topics.map(topic=>({topic,count:journeys.filter(x=>x.topic===topic).length,open:journeys.filter(x=>x.topic===topic&&x.status==='open').length})),
   failures:channels.map(channel=>({channel,count:journeys.reduce((n,j)=>n+j.events.filter(e=>e.source===channel&&e.type==='self_service_failed').length,0)}))};
}
export const scenarios=['web-success','chat-success','escalated','ivr-success','stalled','agent-direct'] as const;
export type Scenario=typeof scenarios[number];
export function simulateScenario(n:number,scenario:Scenario=scenarios[(n-1)%scenarios.length],startMs=Date.UTC(2026,11,20,9,0)+n*3_600_000):ServiceEvent[]{
 const p='P-'+String((n-1)%60+1).padStart(3,'0'),j='J-'+String(n).padStart(4,'0'),s='S-'+String(n).padStart(4,'0'),topic=topics[Math.floor((n-1)/scenarios.length)%6];
 const r:ServiceEvent[]=[];
 function add(source:Channel,type:ServiceEvent['type'],min:number,anon=false){
  r.push(eventSchema.parse({source,eventId:'EV-'+String(n).padStart(4,'0')+'-'+String(r.length+1).padStart(2,'0'),occurredAt:new Date(startMs+min*60_000).toISOString(),type,sessionId:s,...(!anon?{participantId:p,journeyId:j,topic}:{})}));
 }
 if(scenario==='web-success'||scenario==='chat-success'||scenario==='escalated'||scenario==='stalled'){
  add('website','search',0,true);add('website','identity_linked',1);
 }
 if(scenario==='web-success'){add('website','resolved',4);return r;}
 if(scenario==='chat-success'){add('chatbot','session_started',3);add('chatbot','resolved',7);return r;}
 if(scenario==='escalated'){
  add('chatbot','session_started',5);add('chatbot','self_service_failed',8);add('ivr','session_started',15);add('ivr','self_service_failed',18);add('ivr','handoff_requested',20);add('agent','agent_connected',25);add('agent','resolved',32+n%12);return r;
 }
 if(scenario==='ivr-success'){add('ivr','session_started',0);add('ivr','resolved',6+n%4);return r;}
 if(scenario==='stalled'){add('chatbot','session_started',5);add('chatbot','self_service_failed',8);add('chatbot','handoff_requested',9);return r;}
 add('agent','agent_connected',0);add('agent',n%12===0?'closed_unresolved':'resolved',12+n%5);return r;
}
export function seedEvents(){
 const r=Array.from({length:120},(_,i)=>simulateScenario(i+1)).flatMap(a=>[...a].reverse());
 for(let i=1;i<=5;i++)r.push(eventSchema.parse({source:'website',eventId:'EV-ORPHAN-'+i,occurredAt:new Date(Date.UTC(2026,11,22,10,i)).toISOString(),type:'search',sessionId:'S-ORPHAN-'+i}));
 return r;
}
export const channelLabel:Record<Channel,string>={website:'Website',chatbot:'Chatbot',ivr:'Voice / IVR',agent:'Human agent'};
export const eventLabel:Record<ServiceEvent['type'],string>={page_view:'Product page viewed',faq_opened:'FAQ opened',statement_opened:'Statement opened',contact_opened:'Contact page opened',intent_suggested:'Personalized menu suggested',menu_selected:'IVR option selected',message_sent:'Conversation message',search:'Website search',identity_linked:'Session identity linked',session_started:'Service session started',self_service_failed:'Self-service did not resolve',handoff_requested:'Human support requested',agent_connected:'Agent connected',resolved:'Issue resolved',closed_unresolved:'Closed without resolution'};
