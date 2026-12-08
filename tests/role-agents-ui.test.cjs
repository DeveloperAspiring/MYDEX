'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {childListingView}=require('../ui/role-agents.js');

test('child chat list renders only its linked job context and no parent delegator controls',()=>{
  const child={jobId:'job-1',parentThreadId:'parent-1',childThreadId:'child-1',role:'verification',status:'completed',task:'Check the fixture',result:'Verified the change.'};
  const view=childListingView({currentIsChild:true,parentThreadId:'parent-1',childThreadId:'child-1',jobId:'job-1',role:'verification',status:'completed',jobs:[child]},'child-1');
  assert.equal(view.isChild,true);assert.equal(view.showNewJobAction,false);assert.deepEqual(view.jobs,[]);
  assert.deepEqual(view.childContext,{...child});
});

test('parent chat list keeps its role jobs and new-task action',()=>{
  const job={jobId:'job-2',parentThreadId:'parent-1',childThreadId:'child-2',role:'implementation',status:'running',task:'Implement the fixture'};
  const view=childListingView({currentIsChild:false,jobs:[job]},'parent-1');
  assert.equal(view.isChild,false);assert.equal(view.showNewJobAction,true);assert.deepEqual(view.jobs,[job]);assert.equal(view.childContext,null);
});
