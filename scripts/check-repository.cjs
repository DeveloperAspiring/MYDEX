#!/usr/bin/env node
'use strict';
const path=require('node:path'),fs=require('node:fs'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const git=args=>execFileSync('git',args,{cwd:root,windowsHide:true,maxBuffer:16*1024*1024});
const names=git(['ls-files','-z']).toString('utf8').split('\0').filter(Boolean);
if(!names.length)throw Error('No indexed files. Run git add after reviewing .gitignore.');
const forbidden=/(^|\/)(?:\.build|node_modules|data|private-attachments|chromium-native|chromium|\.codex|outputs|work)(\/|$)|(^|\/)(?:\.env(?:\..*)?|settings\.json|conversations\.json|auth\.json|Cookies|Login Data|Local State|Mydex\.default-data-dir)$|\.(?:exe|dll|node|so|dylib|asar|pak|bin|zip|gguf|safetensors|onnx|pt|pth|key|pem|pfx|p12|log)$/i;
const secrets=[/gh[pousr]_[A-Za-z0-9]{30,}/,/AKIA[A-Z0-9]{16}/,/sk-(?:proj-)?[A-Za-z0-9_-]{40,}/,/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/];
const issues=[];let totalBytes=0,largestBytes=0;
for(const name of names){
 if(forbidden.test(name))issues.push({file:name,reason:'Excluded artifact or private-data filename is indexed.'});
 const mode=git(['ls-files','--stage','--',name]).toString('utf8').split(' ')[0];
 if(!['100644','100755'].includes(mode))issues.push({file:name,reason:'Only regular source files are allowed.'});
 const bytes=git(['show',':'+name]);totalBytes+=bytes.length;largestBytes=Math.max(largestBytes,bytes.length);
 if(bytes.length>1024*1024)issues.push({file:name,reason:'Indexed file exceeds the 1 MiB source limit.'});
 if(bytes.includes(0))issues.push({file:name,reason:'Indexed binary content is not allowed.'});
 const text=bytes.toString('utf8');
 if(secrets.some(pattern=>pattern.test(text)))issues.push({file:name,reason:'Potential credential pattern; review locally. Values are not printed.'});
 if(/[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9_.-]+[\\/]/i.test(text))issues.push({file:name,reason:'A user-specific absolute Windows path remains.'});
}
const result={passed:!issues.length,indexedFiles:names.length,totalBytes,largestBytes,issues,scope:'Git index content and filenames; heuristic checks cannot prove absence of all secrets.'};
console.log(JSON.stringify(result,null,2));if(issues.length)process.exitCode=1;
