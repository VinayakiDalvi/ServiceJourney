import {topics,type Topic,type ServiceEvent} from './domain.js';
export const accounts=[
 {id:'P-001',name:'Alex Morgan',plan:'Demo retirement plan',balance:'$84,200',coverage:'Term life · demo policy',status:'Active'},
 {id:'P-002',name:'Jordan Lee',plan:'Demo retirement plan',balance:'$51,000',coverage:'Annuity · demo policy',status:'Active'},
 {id:'P-003',name:'Casey Rivera',plan:'Demo rollover account',balance:'$112,500',coverage:'Life coverage · demo policy',status:'Active'}
] as const;
export type Account=typeof accounts[number];
export type ChannelMode='chatbot'|'ivr';
export type DemoSession={id:string;participantId?:string;journeyId?:string;topic?:Topic;lastAt?:number;mode?:ChannelMode;failed:boolean;interactionId?:string;closed:boolean;recommendation?:Recommendation;selfMessages?:{speaker:"customer"|"assistant";body:string}[];selectedMenu?:Topic};
export type Interaction={id:string;sessionId:string;participantId:string;journeyId:string;topic:Topic;channel:ChannelMode;status:'queued'|'active'|'resolved'|'closed_unresolved';agent?:string;createdAt:string};
export type Message={id:number; speaker:'customer'|'assistant'|'agent';body:string;created_at:string};
export type Recommendation={topic:Topic;score:number;signals:number;explanation:string};
export type LiveSnapshot={session:DemoSession;interaction?:Interaction;messages:Message[]};
export const productTopics=['Insurance inquiry','Retirement income','Contribution status','Withdrawal inquiry','Beneficiary update','Account access','Plan enrollment'] as const;
export const canned:Record<Topic,string>={
 'Insurance inquiry':'You can review your fictional coverage and request a policy explanation.',
 'Retirement income':'Your demo account includes retirement income options. An agent can explain the available options.',
 'Contribution status':'The fictional contribution statement is available under your account.',
 'Withdrawal inquiry':'The demo withdrawal guide explains the request process; no actual withdrawal is possible.',
 'Beneficiary update':'You can learn about beneficiary changes in the fictional account guide.',
 'Account access':'This is a demo account. No personal credentials are needed.',
 'Plan enrollment':'The fictional enrollment guide explains the available steps.'
};
const weights:Partial<Record<ServiceEvent['type'],number>>={search:3,page_view:2,faq_opened:2,statement_opened:2,contact_opened:1,self_service_failed:4,handoff_requested:4};
export function predictIntent(events:ServiceEvent[],now=Date.now()):Recommendation|undefined{
 const scores=new Map<Topic,{score:number;signals:number}>();
 for(const e of events){
  const t=e.signal??e.topic,weight=weights[e.type],age=(now-Date.parse(e.occurredAt))/86400000;
  if(!t||!weight||age<0||age>30)continue;
  const row=scores.get(t)??{score:0,signals:0};row.score+=weight*Math.pow(.5,age/7);row.signals++;scores.set(t,row);
 }
 const sorted=[...scores].sort((a,b)=>b[1].score-a[1].score||topics.indexOf(a[0])-topics.indexOf(b[0]));
 if(!sorted.length)return undefined;
 const [topic,{score,signals}]=sorted[0];return {topic,score:Math.round(score*100)/100,signals,explanation:signals+' recent activity signal(s); newer actions carry more weight. Suggestion only, not a verified intent.'};
}
