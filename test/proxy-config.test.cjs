const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseProxy, proxyUrl, normalizeProxy } = require('../src/proxy-config.cjs');
const { cleanProfile } = require('../src/config.cjs');
test('proxy paste accepts common provider formats and encoded credentials', () => {
  assert.deepEqual(parseProxy('proxy.example:80:user:pass:more'), {protocol:'http',host:'proxy.example',port:80,username:'user',password:'pass:more'});
  assert.deepEqual(parseProxy('https://u%40x:p%3A%40%2F@proxy.example:443'), {protocol:'https',host:'proxy.example',port:443,username:'u@x',password:'p:@/'});
  assert.equal(parseProxy('name:pw@127.0.0.1:1080','socks5').protocol,'socks5');
  assert.equal(parseProxy('http://proxy.example:80').port,80);
  assert.equal(parseProxy('[2001:db8::1]:1080:user:pass','socks5').host,'2001:db8::1');
  assert.equal(parseProxy('socks5://user:pw@[::1]:1080').host,'::1');
});
test('IPv6 proxy URL round trips and saved password can be cleared explicitly', () => {
  const proxy = normalizeProxy({protocol:'socks5',host:'[::1]',port:1080,username:'user',password:'a:b@c'});
  const url = proxyUrl(proxy);
  assert.equal(new URL(url).hostname,'[::1]'); assert.deepEqual(parseProxy(url),proxy);
  assert.equal(normalizeProxy({...proxy,password:undefined},proxy).password,'a:b@c');
  assert.equal(normalizeProxy({...proxy,password:''},proxy).password,'');
});
test('saved proxy password is scoped to its endpoint and login', () => {
  const saved = parseProxy('https://user:example@proxy.example:8080');
  const edit = { ...saved, password: undefined };
  for (const change of [{host: 'other.example'}, {protocol: 'http'}, {port: 8081}, {username: 'other'}]) {
    assert.equal(normalizeProxy({...edit, ...change}, saved).password, '');
  }
  assert.equal(normalizeProxy({...edit, host: 'PROXY.EXAMPLE'}, saved).password, 'example');
  assert.equal(normalizeProxy({...edit, host: 'other.example', password: 'new'}, saved).password, 'new');
});
test('invalid proxy input cannot silently become a direct profile', () => {
  assert.throws(()=>cleanProfile({name:'x',proxy:{protocol:'http',host:'',port:80}}));
  for (const value of ['http://proxy.example','file://host:80','http://host:80/path','http://host:80?x=1','host:70000','host:80\nother:90','http://u%FF:pw@host:80','[:::1]:80']) assert.throws(()=>parseProxy(value),value);
  assert.equal(cleanProfile({name:'x',proxy:null}).proxy,null);
});

test('partial profile edits retain saved settings while explicit clearing takes effect', () => {
  const profile = cleanProfile({ name: 'Work', tags: 'QA', notes: 'Before',
    proxy: parseProxy('https://user:example@proxy.example:8080'), locale: 'de-DE', timezone: 'Europe/Berlin' });
  const edited = cleanProfile({ notes: 'After' }, profile);
  assert.deepEqual(edited, { ...profile, notes: 'After' });
  const cleared = cleanProfile({ proxy: null, tags: '', notes: '' }, edited);
  assert.deepEqual(cleared, { ...edited, proxy: null, tags: '', notes: '' });
});
