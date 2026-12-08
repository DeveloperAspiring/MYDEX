'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {AppFeatures}=require('../src/app-features.cjs');
const {createProductRoot,productGit,writeGitReviewFixture}=require('./product-integration-fixture.cjs');

test('review commit target must resolve to a real local commit and abbreviations are normalized',t=>{
  const product=createProductRoot();t.after(()=>product.cleanup());
  writeGitReviewFixture(product.workspace);
  const sha=productGit(product.workspace,['rev-parse','HEAD']).trim();
  const features=new AppFeatures({dataRoot:product.dataRoot,settings:()=>({workspace:product.workspace})});
  assert.equal(features.verifyReviewCommit(product.workspace,sha.slice(0,10)),sha);
  assert.throws(()=>features.verifyReviewCommit(product.workspace,'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),/커밋이 현재 프로젝트 Git 기록에 없거나 SHA가 모호/);
});
