'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),html=fs.readFileSync(path.join(root,'ui/index.html'),'utf8'),terminal=fs.readFileSync(path.join(root,'ui/interactive-terminal.js'),'utf8'),workbench=fs.readFileSync(path.join(root,'ui/workbench.js'),'utf8'),flow=fs.readFileSync(path.join(root,'ui/conversation-flow.js'),'utf8');
test('terminal panel loads local xterm assets and exposes live attach, close and recent-output controls',()=>{
  for(const asset of ['xterm.css','xterm.js','interactive-terminal.js','product.css','conversation-flow.js','project-development.js','ide-panel.js'])assert.match(html,new RegExp(`(?:src|href)="${asset.replace('.','\\.')}"`),asset);
  for(const selector of ['pty-screen','pty-open','pty-close','pty-attach-output','pty-status','terminal-form','terminal-output'])assert.match(html,new RegExp(`id="${selector}"`),selector);
  for(const method of ['pty:open','pty:get','pty:write','pty:resize','pty:close'])assert.ok(terminal.includes(method),method);
  assert.match(terminal,/sequence/);assert.match(terminal,/mydex-context/);assert.match(terminal,/setPrompt/);assert.match(terminal,/output\.slice\(-32000\)/);
});
test('schedule editor exposes daily and weekly local time, weekdays and chat target, and keeps edits bound to saved targets',()=>{
  for(const selector of ['workflow-current-chat','workflow-schedule-kind','workflow-time','workflow-weekdays','workflow-day-0','workflow-day-1','workflow-day-6'])assert.match(html,new RegExp(`id="${selector}"`),selector);
  assert.match(html,/value="daily"/);assert.match(html,/value="weekly"/);assert.match(workbench,/workflow\.targetThreadId/);assert.match(workbench,/schedule\?\.time/);assert.match(workbench,/targetThreadId:ui\.workflowTarget\.value\|\|null/);assert.match(workbench,/workflowDayChecks\.filter/);
});
test('conversation flow offers implementation-plan, queue steering and explicit first-chat setup without blocking window prompts',()=>{
  assert.match(html,/id="conversation-flow-root"/);assert.match(flow,/ensureChat/);assert.match(flow,/conversation-flow:mode:set/);assert.match(flow,/chat:steer/);assert.match(flow,/conversation-flow:queue:retry/);assert.doesNotMatch(flow,/window\.prompt/);assert.match(flow,/data-flow-draft/);
});
