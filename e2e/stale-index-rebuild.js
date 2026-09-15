// E2E: an index written by an older extractor is rebuilt, not served.
//
// This failed silently twice. The startup sweep reports cached files complete
// without calling indexFile, and the pending queue re-checks status and drops
// anything already marked indexed — so a staleness check that lived only in
// indexFile never ran, and books kept being served text from the extractor
// that ran paragraphs together.
const fs=require('fs'),os=require('os'),path=require('path')
const { _electron: electron } = require('playwright')
function findEpub(d,n=0){ if(n>4) return null; let e=[]; try{e=fs.readdirSync(d,{withFileTypes:true})}catch{return null}
  for(const x of e){const p=path.join(d,x.name)
    if(x.isDirectory()){const r=findEpub(p,n+1); if(r)return r}
    else if(/\.epub$/i.test(x.name)&&!x.name.startsWith('.')) return p} return null }
async function main(){
  const src=findEpub(process.env.EPUB_CORPUS || path.join(os.homedir(),'Documents/Books'))
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'stale-'))
  fs.copyFileSync(src, path.join(root,'b.epub'))
  const launch=()=>electron.launch({cwd:path.resolve(__dirname,'..'),args:['.'],
    env:{...process.env,LOCAL_READER_E2E:'1',LOCAL_READER_E2E_ROOT_DIR:root}})
  const waitIndex=async()=>{const dl=Date.now()+180000
    while(Date.now()<dl){ const i=path.join(root,'.proread','indexes')
      if(fs.existsSync(i)&&fs.readdirSync(i).some(h=>fs.existsSync(path.join(i,h,'blocks.json')))) return
      await new Promise(r=>setTimeout(r,500))}}
  let app=await launch(); let page=await app.firstWindow(); await page.waitForLoadState('domcontentloaded')
  await waitIndex(); await new Promise(r=>setTimeout(r,2000))
  await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,5000))])

  // Rewrite it to look like an index from the old extractor.
  const i=path.join(root,'.proread','indexes'); const h=fs.readdirSync(i)[0]
  const mp=path.join(i,h,'metadata.json'); const bp=path.join(i,h,'blocks.json')
  const meta=JSON.parse(fs.readFileSync(mp,'utf8')); delete meta.indexerVersion
  fs.writeFileSync(mp, JSON.stringify(meta,null,2))
  const blocks=JSON.parse(fs.readFileSync(bp,'utf8'))
  fs.writeFileSync(bp, JSON.stringify(blocks.map(b=>({...b,text:b.text.replace(/\n/g,'')})),null,2))
  const st=path.join(root,'.proread','index_state.json')
  if(fs.existsSync(st)){ const s=JSON.parse(fs.readFileSync(st,'utf8'))
    for(const k of Object.keys(s.files||{})) delete s.files[k].extractor
    fs.writeFileSync(st, JSON.stringify(s)) }
  console.log('downgraded index — newlines:', JSON.parse(fs.readFileSync(bp,'utf8')).filter(b=>b.text.includes('\n')).length)

  app=await launch(); page=await app.firstWindow(); await page.waitForLoadState('domcontentloaded')
  const dl=Date.now()+180000
  let rebuilt=false
  while(Date.now()<dl){
    const m=JSON.parse(fs.readFileSync(mp,'utf8'))
    if(m.indexerVersion){ rebuilt=true; break }
    await new Promise(r=>setTimeout(r,500))
  }
  const after=JSON.parse(fs.readFileSync(bp,'utf8'))
  const assert = require('node:assert/strict')
  assert.ok(rebuilt, 'a stale index was served instead of rebuilt')
  const epubVersion = Number(fs.readFileSync(require('node:path').resolve(__dirname,'..','src','main','epub-indexer.ts'),'utf8').match(/export const INDEXER_VERSION = (\d+)/)[1])
  assert.equal(JSON.parse(fs.readFileSync(mp,'utf8')).indexerVersion, epubVersion, 'rebuilt index carries no version')
  const paragraphs = after.filter(b=>b.text.includes('\n')).length
  assert.ok(paragraphs > 0, 'rebuilt index still runs paragraphs together')
  console.log(`Step 1: stale index rebuilt (${paragraphs} blocks regained paragraph breaks)`)
  console.log('\n✓ Stale index rebuild passed!')
  await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,5000))])
  fs.rmSync(root,{recursive:true,force:true}); process.exit(rebuilt?0:1)
}
main().catch(e=>{console.error(e);process.exit(1)})
