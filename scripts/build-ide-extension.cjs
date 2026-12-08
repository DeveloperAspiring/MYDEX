'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
function buildIdeExtension(app,out,work){
  const source=path.join(app,'ide-extension'),stage=path.join(work,'ide-vsix'),dest=path.join(out,'Mydex-IDE.vsix');
  const pkg=JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8'));
  if(!/^\d+\.\d+\.\d+$/.test(pkg.version)||pkg.name!=='mydex-local-chat'||pkg.publisher!=='mydex-local')throw Error('Invalid IDE extension manifest');
  fs.mkdirSync(path.join(stage,'extension'),{recursive:true});
  for(const name of ['package.json','extension.js'])fs.copyFileSync(path.join(source,name),path.join(stage,'extension',name));
  fs.copyFileSync(path.join(app,'LICENSE-Mydex.txt'),path.join(stage,'extension','LICENSE.txt'));
  const xml='<?xml version="1.0" encoding="utf-8"?>';
  fs.writeFileSync(path.join(stage,'[Content_Types].xml'),xml+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="vsixmanifest" ContentType="text/xml"/><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="txt" ContentType="text/plain"/></Types>');
  fs.writeFileSync(path.join(stage,'extension.vsixmanifest'),xml+'<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="mydex-local-chat" Version="'+pkg.version+'" Publisher="mydex-local"/><DisplayName>Mydex Local Chat</DisplayName><Description xml:space="preserve">Local editor context and shared Mydex conversations</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.85.0"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>');
  const script="Add-Type -AssemblyName System.IO.Compression.FileSystem\n[IO.Compression.ZipFile]::CreateFromDirectory($env:MYDEX_IDE_STAGE,$env:MYDEX_IDE_VSIX)";
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,env:{...process.env,MYDEX_IDE_STAGE:stage,MYDEX_IDE_VSIX:dest}});
  return dest;
}
module.exports={buildIdeExtension};
