const fs = require('node:fs');
const path = require('node:path');
const icons = ['squares-four','play','stop','plus','magnifying-glass','arrows-clockwise','globe','fingerprint','fingerprint-simple','gear-six','folder-open','arrow-right','arrow-up-right','caret-right','check','check-circle','x','dots-three','pencil-simple','trash-simple','plugs-connected','shield-check','lock-key','desktop','lightning','command','circle','keyboard','arrow-square-out','copy','youtube-logo','info','monitor','sliders-horizontal','moon','sun','circle-half','check-square','arrow-down'];
fs.mkdirSync('assets/fonts',{recursive:true});
let css='';
const ranges={latin:'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',cyrillic:'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'};
for(const weight of [400,500,600,700]) for(const subset of ['latin','cyrillic']) {
  const name=`manrope-${subset}-${weight}-normal.woff2`;
  fs.copyFileSync(path.join('node_modules/@fontsource/manrope/files',name),path.join('assets/fonts',name));
  css+=`@font-face{font-family:Manrope;font-style:normal;font-display:swap;font-weight:${weight};src:url('./fonts/${name}') format('woff2');unicode-range:${ranges[subset]};}\n`;
}
fs.writeFileSync('assets/fonts.css',css);
const symbols=icons.map(name=>{
  const source=fs.readFileSync(`node_modules/@phosphor-icons/core/assets/regular/${name}.svg`,'utf8');
  const content=source.replace(/^<svg[^>]*>/,'').replace(/<\/svg>\s*$/,'');
  return `<symbol id="${name}" viewBox="0 0 256 256">${content}</symbol>`;
});
fs.writeFileSync('assets/icons.svg',`<svg xmlns="http://www.w3.org/2000/svg">${symbols.join('')}</svg>`);
fs.copyFileSync('node_modules/@phosphor-icons/core/LICENSE','assets/PHOSPHOR-LICENSE');
fs.copyFileSync('node_modules/@fontsource/manrope/LICENSE','assets/MANROPE-LICENSE');
console.log('Bundled Manrope Latin/Cyrillic and Phosphor symbols.');
