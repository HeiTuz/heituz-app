import test from 'node:test';
import assert from 'node:assert/strict';
import {portableTemplateGraph} from '../lib/nodeTemplateFile.ts';
test('portable workflow draft retains editable fields while excluding runtime and unknown secrets',()=>{
 const draft={version:1,presetIds:['cinematic'],insertedPrompts:[{id:'tail',name:'Tail',text:'editable tail',placement:'after',token:'secret'}],
 requestOptions:{size:'1536x1024',quality:'high',format:'jpeg',moderation:'auto',webSearchEnabled:false,apiKey:'secret'},promptMode:'direct',token:'secret',workflowOutput:'derived'};
 const graph=portableTemplateGraph({nodes:[{id:'text',type:'textNode',position:{x:0,y:0},data:{prompt:'raw original',workflowDraft:draft}}],edges:[]},'strict');
 const saved=graph.nodes[0]!.data!.workflowDraft as Record<string,unknown>;
 assert.deepEqual(saved,{version:1,presetIds:['cinematic'],insertedPrompts:[{id:'tail',name:'Tail',text:'editable tail',placement:'after'}],requestOptions:{size:'1536x1024',quality:'high',format:'jpeg',moderation:'auto',webSearchEnabled:false},promptMode:'direct'});
 assert.ok(!JSON.stringify(graph).includes('secret'));assert.equal(graph.nodes[0]!.data!.prompt,'raw original');
 assert.deepEqual(portableTemplateGraph(JSON.parse(JSON.stringify(graph)),'strict'),graph);
});
