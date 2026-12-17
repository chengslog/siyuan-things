import test from 'node:test';
import assert from 'node:assert/strict';
import { auditLegacy } from '../src/storage/preflight.ts';
import { activeGoals, dayStart, skipReason, scopeTasks } from '../src/utils/goalSchedule.ts';
import { reviewGroups, reviewedGroups, type PlanDraft } from '../src/utils/planReview.ts';
import { KernelThingsStorage } from '../src/kernel/storageAdapter.ts';
import { ThingsAgentService } from '../src/kernel/thingsService.ts';
import { findThingsTool } from '../src/kernel/tools.ts';
import { createThingsHttpHandler } from '../src/kernel/httpRouter.ts';

const day=dayStart(new Date(2026,1,1).getTime());
const meta={notes:'',order:0,created:day,updated:day};
const project={...meta,id:'p1',name:'Community',status:'active' as const,
  headings:Array.from({length:8},(_,i)=>({id:'h'+i,title:'group'+i,order:i})),
  goal:{title:'Launch',stages:Array.from({length:8},(_,i)=>({id:'s'+i,name:'group'+i,condition:'Review '+i}))}};
const task={...meta,id:'t1',title:'Test',tags:[],projectId:'p1',headingId:'h0',goalStageId:'s0',status:'todo' as const,priority:'none' as const};
function env(tasks:any[]=[]) {
  const files:any={'tasks.json':tasks,'projects.json':[project,{...project,id:'p2',goal:undefined}]};
  let now=day;
  let fail=false;
  const storage=new KernelThingsStorage({
    async readJson(name) {return structuredClone(files[name])},
    async writeJson(name,value) {
      if (fail && name==='tasks.json') {fail=false;throw Error('fixture write failed')}
      files[name]=structuredClone(value);
    }
  },async()=>{throw Error('unexpected native request')});
  const service=new ThingsAgentService(storage,{now:()=>now});
  const router=createThingsHttpHandler(service,{name:'siyuan-things',platform:'test',version:'1'});
  return {service,files,router,expire(){now+=86400001},failNext(){fail=true},
    async post(path:string,body:any){return router({request:{method:'POST',body:{data:{text:async()=>JSON.stringify(body)}}},context:{path:'/api/v1/'+path}} as any)}};
}
test('goal validation keeps unrelated nested extension warnings and detects broken links',()=>{
  const data={projects:[project],tasks:[task],areas:[],tags:[],trash:[],archived:[]};
  assert.deepEqual(auditLegacy(data).warnings,[]);
  assert.deepEqual(auditLegacy(data).errors,[]);
  const dirty:any=structuredClone(data);
  dirty.projects[0].goal.stages[0].future=true;
  dirty.projects[0].goal.stages[1].id='s0';
  dirty.projects[0].goal.stages[2].condition=' ';
  dirty.tasks[0].goalStageId='missing';
  const report=auditLegacy(dirty);
  assert.equal(report.errors.length,2);
  assert.deepEqual(report.warnings.map(i=>i.code).sort(),['EXTRA_FIELD','MISSING_GOAL_STAGE']);
});
test('active goals and local midnight scheduling exclude paused, closed and completed projects',()=>{
  assert.deepEqual(activeGoals([project,...['completed','onhold','canceled'].map(status=>({...project,status} as any)),
    {...project,id:'done',goal:{title:'Done',stages:project.goal.stages.map(s=>({...s,result:'done'}))}}],[{...task,projectId:'done',status:'done'}]),[project]);
  assert.equal(skipReason({...task,startDate:day+86400000},day),'另有排期');
  assert.equal(skipReason({...task,startDate:day+86400000},day+86400000),'已在今天');
  assert.equal(skipReason({...task,deadline:day},day),'已在今天');
});
test('64 proposals are inert across MCP and HTTP, empty selection, wrong project, edit and expiry reject',async()=>{
  const e=env();
  const revision=(await e.service.getGoal('p1')).revision;
  const items=project.goal.stages.flatMap((s,i)=>Array.from({length:[7,8,8,8,8,8,8,9][i]},(_,j)=>({
    stageId:s.id,title:'Task '+j,headingId:'h'+i,deadline:'tomorrow'
  })));
  const args={projectId:'p1',items,requestId:'stable',revision};
  const d:PlanDraft=await findThingsTool('things_propose_plan')!.execute(e.service,args);
  const retry=await e.post('drafts',{revision,requestId:'stable',items,projectId:'p1'});
  assert.equal(retry.statusCode,202);
  assert.equal(retry.body!.data!.data.id,d.id);
  assert.equal(d.items.length,64);
  assert.equal(reviewGroups(d)[0].items.length,7);
  assert.equal((await e.post('drafts',{...args,projectId:'p2'})).statusCode,409);
  await assert.rejects(e.service.propose({...args,requestId:'wrong',items:[{...items[0],stageId:'foreign'}]}));
  for (const i of items.slice(0,4)) {
    const split={title:i.title,confirmed:true,direct:true,source:'user',approval:true};
    assert.equal((await e.post('tasks',split)).statusCode,202);
    assert.equal((await findThingsTool('things_create_task')!.execute(e.service,split)).status,'pending');
  }
  assert.equal((await e.post('drafts/confirm',{id:d.id,confirmed:true})).statusCode,404);
  const choices=[0,2,4].map(i=>({id:d.items[i].task.id,title:'edited '+i,date:day}));
  assert.throws(()=>reviewedGroups(d,d,project,'s0',[],day));
  assert.throws(()=>reviewedGroups(d,d,project,'s1',choices,day));
  assert.throws(()=>reviewedGroups(d,d,{...project,id:'other'},'s0',choices,day));
  assert.throws(()=>reviewedGroups(d,{...d,version:'new'},project,'s0',choices,day));
  assert.throws(()=>reviewedGroups(d,d,{...project,goal:{...project.goal,title:'new'}},'s0',choices,day));
  assert.throws(()=>reviewedGroups(d,d,project,'s0',choices,d.expires));
  const accepted=reviewedGroups(d,d,project,'s0',choices,day);
  assert.equal(accepted.length,3);
  assert.ok(accepted.every(([t])=>t.status==='todo' && t.startDate===day && t.deadline===day+86400000 && t.headingId==='h0'));
  assert.equal(reviewedGroups(d,{...d,savedIds:choices.map(c=>c.id)},project,'s0',choices,day).length,0);
  e.expire();
  await assert.rejects(e.service.propose(args),/过期/);
  assert.equal(e.files['tasks.json'].length,0);
});
test('stage preview and undo preserve tasks, surface individual failures and refuse stale batches',async()=>{
  const items=[task,{...task,id:'two'},{...task,id:'later',startDate:day+86400000},{...task,id:'someday',someday:true},
    {...task,id:'done',status:'done'},{...task,id:'cancel',status:'canceled'},{...task,id:'today',startDate:day},
    {...task,id:'child',parentId:'t1'},{...task,id:'other',projectId:'p2'}];
  const e=env(items);
  const scope={projectId:'p1',stageId:'s0'};
  const run=(action:string,a={})=>e.service.scheduleStage({...scope,action,...a});
  const before=await run('preview');
  assert.equal(before.eligible,2);
  assert.equal(before.skipped,5);
  await assert.rejects(run('apply',{preview:before.preview,override:true}));
  e.failNext();
  const result=await run('apply',{preview:before.preview});
  assert.equal(result.changed,1);
  assert.match(result.results[0].error,/failed/);
  await assert.rejects(run('apply',{preview:before.preview}));
  const full=await run('preview',{override:true});
  assert.equal(full.eligible,3);
  const applied=await run('apply',{override:true,preview:full.preview});
  assert.equal(applied.changed,3);
  assert.equal((await run('undo',{undoId:applied.undoId})).changed,3);
  assert.equal((await run('undo',{undoId:result.undoId})).changed,1);
  const strip=(rows:any[])=>JSON.stringify(rows.map(({updated,...r})=>r));
  assert.equal(strip(e.files['tasks.json']),strip(items));
});
test('goal linking enforces ownership, revision, grouping, result and duplicate checks',async()=>{
  const e=env([{...task,headingId:undefined,goalStageId:undefined},{...task,id:'other',projectId:'p2'}]);
  const projectId='p1';
  const a=await e.service.getGoal('p1');
  const link={projectId,revision:a.revision,action:'link',stageId:'s1',taskId:'t1'};
  await assert.rejects(e.service.updateGoal({...link,taskId:'other'}));
  const b=await e.service.updateGoal(link);
  assert.equal(b.stages[1].tasks[0].headingId,undefined);
  await assert.rejects(e.service.updateGoal(link));
  await assert.rejects(e.service.updateGoal({...link,revision:b.revision}));
  const c=await e.service.updateGoal({...link,revision:b.revision,action:'unlink'});
  assert.equal(c.stages[1].total,0);
  const finish={projectId,revision:c.revision,action:'finish',stageId:'s0',result:'approved'};
  await assert.rejects(e.service.updateGoal({...finish,result:' '}));
  await assert.rejects(e.service.updateGoal({...finish,stageId:'s1'}));
  await assert.rejects(e.service.updateGoal(finish));
});

test('project and stage totals follow headings, not history, filters or completion order',async()=>{
  const tasks=Array.from({length:64},(_,i)=>({...task,id:'x'+i,order:i,headingId:'h'+Math.floor(i/8),
    goalStageId:i%2?'s0':undefined,status:i>=56?'done':'todo'}));
  const e=env([...tasks,{...task,id:'loose',headingId:'missing',goalStageId:'unknown'},
    {...task,id:'cancel',status:'canceled'},{...task,id:'child',parentId:'x0'}]);
  e.files['projects.json']=structuredClone(e.files['projects.json']);
  e.files['projects.json'][0].goal.stages[0].result='legacy';
  e.files['projects.json'][0].goal.stages[3].name='old category';
  const read=()=>e.service.getGoal('p1');
  const a=await read();
  assert.equal(a.stages.length,8);
  assert.deepEqual(a.stages.map(s=>s.total),Array(8).fill(8));
  assert.deepEqual([a.total,a.done,a.achieved,a.currentStageId,a.percent],[65,8,1,'s0',12]);
  assert.equal(a.ungrouped[0].id,'loose');
  assert.equal(a.history[0].result,'legacy');
  assert.equal(a.stages[7].complete,true);
  assert.equal(a.stages[0].complete,false);
  e.files['tasks.json'][61].status='todo';
  const b=await findThingsTool('things_get_project_goal')!.execute(e.service,{projectId:'p1'});
  const response = await e.router({request:{method:'GET'},url:{query:{projectId:['p1']}},context:{path:'/api/v1/goal'}} as any);
  assert.equal(response.statusCode,200);
  assert.deepEqual(response.body!.data!.data,b);
  assert.equal(b.achieved,0);
  assert.equal(b.done,7);
  assert.deepEqual(b.stages[7].tasks.map((t:{id:string})=>t.id),a.stages[7].tasks.map(t=>t.id));
  const args={projectId:'p1',revision:b.revision,requestId:'implicit',items:[{title:'next',stageId:'h3'}]};
  const draft=await e.service.propose(args);
  assert.equal(draft.items[0].task.headingId,'h3');
  assert.equal(draft.savedIds.length,0);
  await assert.rejects(e.service.propose({...args,requestId:'mismatch',items:[{...args.items[0],headingId:'h2'}]}));
});

test('legacy project bodies resolve without writes, then clear without resurrecting stages or titles', async () => {
  const e = env([task]);
  const original = structuredClone(project);
  e.files['projects.json'][0] = original;
  for (const [notes, expected] of [['Launch','Launch'],['Details','Launch\n\nDetails'],['Launch\n\nDetails','Launch\n\nDetails']]) {
    original.notes = notes;
    const before = structuredClone(original);
    const view = await e.service.getGoal('p1');
    assert.equal(view.title, expected);
    assert.equal(view.notes, expected);
    assert.deepEqual(original,before);
  }
  const {revision} = await e.service.getGoal('p1');
  const updated = await findThingsTool('things_update_project_goal')!.execute(e.service,
    {projectId:'p1', revision, action:'notes', notes:'Edited'});
  assert.equal(updated.title,'Edited');
  await assert.rejects(e.service.updateGoal({projectId:'p1', revision, action:'title', title:'stale'}));
  const cleared = await e.service.updateGoal({projectId:'p1', revision:updated.revision, action:'title', title:''});
  assert.equal(cleared.notes,'');
  assert.equal((await e.service.getGoal('p1')).title,'');
  assert.deepEqual(cleared.history,project.goal.stages);
  assert.equal(cleared.stages[0].tasks[0].id,task.id);
  assert.deepEqual(auditLegacy({projects:e.files['projects.json'],tasks:[task],areas:[],tags:[],trash:[],archived:[]}).errors,[]);
  const added = await e.service.updateGoal({projectId:'p1', revision:cleared.revision, action:'stage', name:'New'});
  assert.equal(added.title,'');
});

test('manual and ungrouped scopes include each top-level row once without needing a goal', async () => {
  const manual = {...project, goal:undefined};
  const loose = {...task, id:'loose', headingId:undefined, goalStageId:undefined};
  assert.deepEqual(scopeTasks([task,task,loose,{...task,id:'child',parentId:'t1'}],manual,'h0'),[task]);
  const e = env([loose,task]);
  e.files['projects.json']=[manual];
  const scope = {projectId:'p1',stageId:'none'};
  const preview = await e.service.scheduleStage({...scope,action:'preview'});
  assert.equal(preview.eligible,1);
  const applied = await e.service.scheduleStage({...scope,action:'apply',preview:preview.preview});
  assert.equal(applied.changed,1);
  assert.equal(e.files['tasks.json'][0].startDate,day);
  assert.deepEqual(e.files['tasks.json'][1],task);
});
