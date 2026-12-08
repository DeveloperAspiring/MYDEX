'use strict';
chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || !/^https?:\/\//.test(tab.url || '')) return;
  const params = new URLSearchParams({tab:String(tab.id), origin:new URL(tab.url).origin});
  await chrome.windows.create({url:chrome.runtime.getURL('share.html') + '#' + params,
    type:'popup', width:480, height:480});
});
