// Export the simple vector logo to a Windows ICO, with embedded PNG sizes.
const fs = require('node:fs');
const zlib = require('node:zlib');
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) { crc ^= byte; for (let bit=0;bit<8;bit++) crc = (crc>>>1)^((crc&1)?0xedb88320:0); }
  return (crc^0xffffffff)>>>0;
}
function chunk(type,data) {
  const name=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4); len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));
  return Buffer.concat([len,name,data,crc]);
}
function png(size) {
  const rows=Buffer.alloc(size*(size*4+1));
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    let color=[0,0,0,0];
    for(let sy=0;sy<4;sy++) for(let sx=0;sx<4;sx++) {
      const px=(x+(sx+.5)/4)*256/size,py=(y+(sy+.5)/4)*256/size;
      const dx=Math.max(54-px,0,px-202),dy=Math.max(54-py,0,py-202);
      let c=[21,23,29,255]; if(dx*dx+dy*dy>54*54)c=[0,0,0,0];
      const r=Math.hypot(px-128,py-128);
      if(r<=47||(r>=66&&r<=80)) c=[255,121,77,255];
      if(Math.hypot(px-186,py-78)<=15)c=[255,191,158,255];
      for(let i=0;i<4;i++)color[i]+=c[i]/16;
    }
    const offset=y*(size*4+1)+1+x*4;for(let i=0;i<4;i++)rows[offset+i]=Math.round(color[i]);
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(size,0);header.writeUInt32BE(size,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
const sizes=[16,24,32,48,64,128,256],images=sizes.map(png);
const header=Buffer.alloc(6+16*sizes.length);header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
let offset=header.length;
images.forEach((image,i)=>{const at=6+16*i;header[at]=header[at+1]=sizes[i]===256?0:sizes[i];header.writeUInt16LE(1,at+4);header.writeUInt16LE(32,at+6);header.writeUInt32LE(image.length,at+8);header.writeUInt32LE(offset,at+12);offset+=image.length;});
fs.mkdirSync('assets',{recursive:true});fs.writeFileSync('assets/orbit.ico',Buffer.concat([header,...images]));fs.writeFileSync('assets/orbit.png',png(256));
console.log('Created Orbit ICO and PNG from vector geometry.');
