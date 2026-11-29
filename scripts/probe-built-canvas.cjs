const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { NETWORK_PREFS } = require('../src/native-engine.cjs');

// Decode only the small noninterlaced RGBA8 PNG fixture emitted by this probe.
// Decoding outside the browser avoids applying the readback transform twice.
function pngAlpha(encoded) {
  const png = Buffer.from(encoded, 'base64');
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  const compressed = []; let width, height;
  for (let offset=8; offset<png.length;) {
    const length=png.readUInt32BE(offset), type=png.toString('ascii',offset+4,offset+8);
    const data=png.subarray(offset+8,offset+8+length);
    assert.equal(data.length,length);
    if(type==='IHDR') {
      width=data.readUInt32BE(0); height=data.readUInt32BE(4);
      assert.deepEqual([...data.subarray(8)], [8,6,0,0,0]);
      assert.equal(width,4); assert.equal(height,3);
    }
    if(type==='IDAT') compressed.push(data);
    offset+=length+12;
    if(type==='IEND') break;
  }
  const stride=width*4, raw=zlib.inflateSync(Buffer.concat(compressed),{maxOutputLength:1024});
  assert.equal(raw.length,height*(stride+1));
  const pixels=Buffer.alloc(height*stride);
  const paeth=(a,b,c)=> {const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<height;y++) {
    const filter=raw[y*(stride+1)]; assert.ok(filter<=4);
    for(let x=0;x<stride;x++) {
      const i=y*stride+x,a=x>=4?pixels[i-4]:0,b=y?pixels[i-stride]:0,c=y&&x>=4?pixels[i-stride-4]:0;
      const predictor=[0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][filter];
      pixels[i]=(raw[y*(stride+1)+1+x]+predictor)&255;
    }
  }
  return Array.from({length:width*height},(_,i)=>pixels[i*4+3]);
}

async function run() {
  const executable=path.resolve(process.argv[2] || '');
  assert.ok(fs.existsSync(executable));
  const api=await import('camoufox');
  const utils=await import(pathToFileURL(path.join(path.dirname(require.resolve('camoufox')),'utils.js')).href);
  const { unpackConfig }=require('../src/native-engine.cjs');
  const base=await api.launchOptions({executable_path:executable,headless:true,os:'windows',
    canvas_noise:false,block_webrtc:true,exclude_addons:['UBO'],locale:'en-US',main_world_eval:true,
    firefox_user_prefs:NETWORK_PREFS});
  assert.equal(path.resolve(base.executablePath),executable);
  if(process.argv.includes('--disable-fp')) {
    base.firefoxUserPrefs={...base.firefoxUserPrefs,'privacy.fingerprintingProtection':false,
      'privacy.fingerprintingProtection.pbmode':false,'privacy.resistFingerprinting':false,
      'privacy.baselineFingerprintingProtection':false};
    base.env={...base.env,...utils.getPrefEnvVars(base.firefoxUserPrefs)};
  }
  const identity=unpackConfig(base.env), results=[];
  for(const enabled of [false,true]) {
    const config={...identity,'orbit.canvas.enabled':enabled,'orbit.canvas.startRow':1,
      'orbit.canvas.startColumn':1,'orbit.canvas.maxCandidates':2,'orbit.canvas.delta':3,
      'AudioContext:sampleRate':12345};
    assert.equal(unpackConfig(utils.getEnvVars(config,'win',executable))['orbit.canvas.enabled'],enabled);
    const browser=await api.Camoufox({from_options:{...base,
      env:{...base.env,...utils.getEnvVars(config,'win',executable)}}});
    try {
      const page=await browser.newPage();
      results.push(await page.evaluate('mw:(' + (async()=>{
        const alpha=[0,20,255,40,50,0,255,80,90,100,110,120];
        const canvas=document.createElement('canvas');canvas.width=4;canvas.height=3;
        const context=canvas.getContext('2d');const image=context.createImageData(4,3);
        alpha.forEach((v,i)=>image.data[i*4+3]=v);context.putImageData(image,0,0);
        const read=()=>Array.from(context.getImageData(0,0,4,3).data).filter((_,i)=>i%4===3);
        const first=read(),second=read();
        const clipped=Array.from(context.getImageData(1,1,3,2).data).filter((_,i)=>i%4===3);
        const url=canvas.toDataURL('image/png').split(',')[1];
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        if(!blob)throw new Error('Blob export returned null');
        const blob64=btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
        const audio=new AudioContext();const sampleRate=audio.sampleRate;await audio.close();
        return {first,second,clipped,url,blob64,sampleRate};
      }).toString() + ')()'));
    } finally {await browser.close();}
  }
  const original=[0,20,255,40,50,0,255,80,90,100,110,120];
  const transformed=[0,20,255,40,50,0,255,83,90,103,110,120];
  for(const result of results) {
    result.exportUrlAlpha=pngAlpha(result.url);
    result.exportBlobAlpha=pngAlpha(result.blob64);
  }
  fs.writeFileSync(path.join(path.dirname(executable),'..','canvas-probe-observed.json'),
    JSON.stringify({executable,launchExecutable:base.executablePath,results,
      prefs:base.firefoxUserPrefs,scope:'Raw diagnostic observations before assertions'},null,2));
  for(let i=0;i<results.length;i++) {
    const expected=i?transformed:original,r=results[i];
    assert.deepEqual(r.first,expected);assert.deepEqual(r.second,expected);
    assert.deepEqual(r.clipped,[expected[5],expected[6],expected[7],expected[9],expected[10],expected[11]]);
    assert.deepEqual(pngAlpha(r.url),expected);assert.deepEqual(pngAlpha(r.blob64),expected);
  }
  const output=path.join(path.dirname(executable),'..','canvas-probe.json');
  fs.writeFileSync(output,JSON.stringify({passed:true,executable,results,
    baselineDisabled:process.argv.includes('--disable-fp'),
    scope:'Built native 2D engine: full/clipped readback, repeatability, decoded PNG toDataURL/toBlob'},null,2));
  console.log(JSON.stringify({passed:true,report:output}));
}
run().catch(error=>{console.error(error);process.exitCode=1;});
