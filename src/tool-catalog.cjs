'use strict';
const { ROLE_SERVER_ID } = require('./role-transport.cjs');
const roleNamespace = 'mcp__' + ROLE_SERVER_ID;
const HOSTED_TYPES = new Set(['web_search','web_search_preview','image_generation','file_search','computer_use_preview']);
function toolArrays(request) {
  const arrays = [];
  if (Array.isArray(request.tools)) arrays.push(request.tools);
  for (const item of request.input || []) if (item?.type === 'additional_tools' && Array.isArray(item.tools)) arrays.push(item.tools);
  return arrays;
}
function hideRoleTool(request) {
  function isRoleTool(tool) {
    return tool?.type === 'namespace' && tool.name === roleNamespace ||
      tool?.type === 'function' && (tool.name === roleNamespace + '__delegate' ||
        tool.namespace === roleNamespace && tool.name === 'delegate');
  }
  for (const tools of toolArrays(request)) {
    for (let index = tools.length - 1; index >= 0; index--) {
      if (isRoleTool(tools[index])) tools.splice(index, 1);
    }
  }
  if (isRoleTool(request.tool_choice)) request.tool_choice = 'auto';
}
function inspectTools(request) {
  const tools = [], seen = new Set(); let hosted = false;
  function visit(values, namespace = '', depth = 0) {
    if (depth > 8) throw Error('지원하지 않는 도구 중첩입니다.');
    for (const tool of values) {
      if (!tool || typeof tool !== 'object') continue;
      if (HOSTED_TYPES.has(tool.type)) hosted = true;
      if (tool.type === 'namespace' && Array.isArray(tool.tools)) { visit(tool.tools, [namespace,tool.name].filter(Boolean).join('.'), depth+1); continue; }
      if (typeof tool.name !== 'string' || tool.name.length > 200) continue;
      const name = [namespace,tool.name].filter(Boolean).join('.');
      if (!seen.has(name)) { seen.add(name); tools.push({name,type:String(tool.type || 'function').slice(0,40)}); }
    }
  }
  for (const array of toolArrays(request)) visit(array);
  return {tools,hosted};
}
module.exports={inspectTools,hideRoleTool};
