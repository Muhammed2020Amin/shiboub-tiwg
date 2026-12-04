import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import http from 'node:http';

// Only disposable state is touched. No SDK, real customer, or upstream requests.
const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name) => import(pathToFileURL(path.join(dir, 'server', name)).href);
  const config = await load('config.mjs');
  config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const sim = await load('store-api/simulation.mjs'), state = await load('store-api/simulation-state.mjs');
  function client(storeId = '111', initialCookies = []) {
    const cookies = new Map(initialCookies);
    const headers = () => ({ host: 'localhost:5180', cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') });
    const call = async (route, { method = 'GET', body, extraHeaders = {} } = {}) => {
      const req = { method, headers: { ...headers(), 'content-type': 'application/json', 's-theme-type': 'react', ...extraHeaders } };
      const out = await sim.handleSimulation({ req, url: new URL(route, 'http://localhost'), apiPath: route.split('?')[0],
        lang: 'ar', rawBody: body !== undefined ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0), storeId, origin: 'http://localhost:5180' });
      for (const value of out?.headers?.['set-cookie'] || []) {
        const [key, ...parts] = value.split(';')[0].split('=');
        if (/Max-Age=0(?:;|$)/.test(value)) cookies.delete(key); else cookies.set(key, parts.join('='));
      }
      return out;
    };
    const register = async (email = 'owner@example.test') => {
      const r = await call('/auth/register', { method: 'POST', body: { first_name: 'Local', last_name: 'Audit', email } });
      assert.equal(r.status, 200); return r.body.data.user;
    };
    const ident = () => sim.identityOf({ headers: headers() }, { create: false, storeId });
    return { call, cookies, register, ident, storeId };
  }
  async function placeOrder(c) {
    sim.rememberProducts('ar', '/products/77/details', { data: { id: 77, name: 'Local product', currency: 'USD',
      price: { amount: 10, currency: 'USD' }, quantity: 100, is_taxable: false, is_require_shipping: false } }, c.storeId);
    const cart = (await c.call('/cart/latest')).body.data.cart.id;
    const added = await c.call(`/cart/${cart}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
    assert.equal(added.status, 200);
    return sim.placeOrder(c.ident(), { address: { city: 'Test', street: 'Disposable' }, allowEstimate: true });
  }
  return { dir, load, config, sim, state, client, placeOrder, fx: await load('store-api/fixtures.mjs') };
}

const scope = (id = '111', currency = '') => JSON.stringify([id,currency,'','','','','engine']);
const request = (route, extra = {}) => { const u=new URL(route,'http://test'); return {method:'GET',path:u.pathname,query:u.searchParams.toString(),lang:'ar',scope:scope(),...extra}; };
const tag = {id:31,name:'Recorded tag',url:'https://shop.example.test/tag/31'};
const product = (id=77, sku='ABC123') => ({id,sku,name:`Recorded ${id}`,url:`https://shop.example.test/x/p${id}`,price:{amount:10,currency:'USD'},tags:[tag],skus:[{id:2,sku:'VARIANT99'}]});
const save = (fx,p,extra={}) => fx.saveFixture(request(`/products/${p.id}/details`,extra),200,{status:200,success:true,data:p});
const derive = async (load,r,options={}) => (await load('store-api/product-routing-fixtures.mjs')).findProductRouteFixture(r,options);

test('SKU derives full product details by exact own SKU, not variant/name, without mutation or disk writes',async t=>{
 const {load,fx,dir}=await setup(t);save(fx,product());const before=JSON.stringify(fx.allFixtures()),files=fs.readdirSync(path.join(dir,'data/fixtures'));
 const hit=await derive(load,request('/products/sku/ABC123/details?with%5B%5D=images'));assert.equal(hit.fixture.body.data.id,77);assert.equal(hit.kind,'derived');assert.equal(hit.approximate,true);
 hit.fixture.body.data.price.amount=999;assert.equal(JSON.stringify(fx.allFixtures()),before);assert.deepEqual(fs.readdirSync(path.join(dir,'data/fixtures')),files);
 for(const sku of ['VARIANT99','abc123','missing'])assert.equal(await derive(load,request(`/products/sku/${sku}/details`)),null);
});
test('SKU and tag inference require store, complete scope, language, valid recorded detail and non-strict mock context',async t=>{
 const {load,fx}=await setup(t);save(fx,product());
 for(const extra of [{scope:scope('222')},{scope:scope('111','SAR')},{lang:'en'},{scope:'broken'}])assert.equal(await derive(load,request('/products/sku/ABC123/details',extra)),null);
 assert.equal(await derive(load,request('/products/sku/ABC123/details'),{strictCatalog:true}),null);
 assert.equal(await derive(load,request('/products/sku/ABC123/details?unknown=1')),null);
 assert.equal(await derive(load,request('/products/sku/ABC123/details',{method:'POST'})),null);
});
test('ambiguous duplicate SKU is not resolved arbitrarily',async t=>{
 const {load,fx}=await setup(t);save(fx,product());save(fx,product(78));assert.equal(await derive(load,request('/products/sku/ABC123/details')),null);
});
test('tag metadata comes only from explicit recorded id/name/url and returns SDK top-level tag',async t=>{
 const {load,fx}=await setup(t);save(fx,product());const hit=await derive(load,request('/products/tags/31'));
 assert.deepEqual(hit.fixture.body.tag,tag);assert.equal(hit.fixture.body.data,undefined);hit.fixture.body.tag.name='changed';assert.equal(fx.allFixtures()[0].body.data.tags[0].name,tag.name);
 assert.equal(await derive(load,request('/products/tags/999')),null);
 save(fx,{...product(78,'OTHER'),tags:[{...tag,name:'Conflicting tag'}]});assert.equal(await derive(load,request('/products/tags/31')),null);
});
test('tag listings never reuse unrelated broad product fixtures and derive only matching recorded detail products with partial paging',async t=>{
 const {load,fx}=await setup(t);save(fx,product());save(fx,product(78,'OTHER'));save(fx,{...product(79,'NO'),tags:[]});
 fx.saveFixture(request('/products?source=latest'),200,{success:true,data:[product(79,'NO')]});
 assert.equal(fx.findFixture(request('/products?source=tags&source_value%5B%5D=31'),{allowLegacy:true}),null);
 const first=await derive(load,request('/products?source=tags&source_value%5B%5D=31&per_page=1'));
 assert.equal(first.fixture.body.data.length,1);assert.equal(first.fixture.body.simulation.partial,true);assert.match(first.fixture.body.cursor.next,/page=2/);
 const u=new URL(first.fixture.body.cursor.next,'http://test');const second=await derive(load,request(u.pathname.replace(/^\/store\/v1/,'')+u.search));assert.equal(second.fixture.body.data[0].id,78);assert.equal(second.fixture.body.cursor.next,null);
 assert.equal(await derive(load,request('/products?source=tags&source_value%5B%5D=999')),null);
 assert.equal(await derive(load,request('/products?source=tags&source_value%5B%5D=31&sort=price')),null);
 assert.equal(await derive(load,request('/products?source=tags&source_value%5B%5D=31&page=0')),null);
});
test('custom URLs require the same keyword, language, scope and query, preserving recorded error/redirect targets',async t=>{
 const {fx}=await setup(t);
 fx.saveFixture(request('/custom-urls?keyword=special'),200,{success:true,data:{type:'product',url:'https://shop.example.test/x/p77'}});
 assert.equal(fx.findFixture(request('/custom-urls?keyword=special')).fixture.body.data.type,'product');
 for(const r of [request('/custom-urls?keyword=other'),request('/custom-urls'),request('/custom-urls?keyword=special&keyword=other'),request('/custom-urls?keyword=special&extra=1'),request('/custom-urls?keyword=special',{lang:'en'}),request('/custom-urls?keyword=special',{scope:scope('222')})])assert.equal(fx.findFixture(r,{allowLegacy:true}),null);
 fx.saveFixture(request('/custom-urls?keyword=forbidden'),403,{success:false,error:{message:'plan'}});assert.equal(fx.findFixture(request('/custom-urls?keyword=forbidden')).fixture.status,403);
});
test('tag list approximate fixtures cannot cross tag ids or optional filter semantics',async t=>{
 const {fx}=await setup(t);fx.saveFixture(request('/products?source=tags&source_value%5B%5D=31'),200,{success:true,data:[product()]});
 for(const route of ['/products?source=tags&source_value%5B%5D=32','/products?source=tags&source_value%5B%5D=31&page=2','/products?source=latest'])assert.equal(fx.findFixture(request(route)),null);
});
test('owned shipments return persisted snapshots rather than another order fixture, guests/foreign/prototype IDs never fall through',async t=>{
 const {client,placeOrder,state}=await setup(t);const owner=client();await owner.register();const order=await placeOrder(owner),other=client();await other.register('other@example.test');
 assert.equal((await client().call(`/orders/${order.id}/shipments`)).status,400);
 for(const id of [order.id,'__proto__','constructor','missing'])assert.equal((await other.call(`/orders/${id}/shipments`)).status,404);
 assert.deepEqual((await owner.call(`/orders/${order.id}/shipments`)).body.data,[]);
 state.withSimulationStore('111',()=>{state.simulationDb().orders[order.id].shipments=[{id:10,type:'shipment',courier_name:'Explicit local carrier',tracking_number:'LOCAL-ONLY',status:'preparing',packages:[]}];state.persistSimulation();});
 const result=await owner.call(`/orders/${order.id}/shipments`);assert.equal(result.body.data[0].tracking_number,'LOCAL-ONLY');result.body.data[0].courier_name='mutated';assert.equal((await owner.call(`/orders/${order.id}/shipments`)).body.data[0].courier_name,'Explicit local carrier');
 assert.equal((await client('222',[...owner.cookies]).call(`/orders/${order.id}/shipments`)).status,400);
});
test('invalid stored shipment state fails closed',async t=>{
 const {client,placeOrder,state}=await setup(t);const c=client();await c.register();const order=await placeOrder(c);
 state.withSimulationStore('111',()=>{state.simulationDb().orders[order.id].shipments={invalid:true};});
 assert.equal((await c.call(`/orders/${order.id}/shipments`)).status,500);
});

async function apiServer(t, load) {
 const {handleStoreApi}=await load('store-api/index.mjs');
 const server=http.createServer((req,res)=>handleStoreApi(req,res,new URL(req.url,'http://localhost')).catch(e=>{res.writeHead(500);res.end(String(e));}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 return async (route,headers={})=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/store/v1${route}`,{headers:{'s-theme-type':'react','s-source':'twilight',lang:'ar',...headers}});return {status:r.status,source:r.headers.get('x-studio-source'),body:await r.json()};};
}
test('HTTP routing uses mock-only partial SKU/tag fallbacks, preserves recorded errors and never guesses custom redirects',async t=>{
 const {load,fx}=await setup(t),call=await apiServer(t,load);save(fx,product());
 for(const route of ['/products/sku/ABC123/details','/products/tags/31','/products?source=tags&source_value%5B%5D=31']){const r=await call(route);assert.equal(r.status,200);assert.equal(r.source,'mock~derived');assert.equal((await call(route,{'x-studio-catalog':'1'})).status,404);}
 const r=request('/products/sku/ABC123/details');fx.saveFixture(r,410,{success:false,error:{message:'Recorded deleted SKU'}});assert.equal((await call(r.path)).status,410);
 fx.saveFixture(request('/custom-urls?keyword=known'),200,{success:true,data:{type:'custom',url:'https://merchant.example.test/explicit'}});
 assert.equal((await call('/custom-urls?keyword=known')).body.data.url,'https://merchant.example.test/explicit');assert.equal((await call('/custom-urls?keyword=unknown')).status,404);
});
test('HTTP shipments cannot disclose an exact recorded private shipment and fresh process keeps only local snapshots',async t=>{
 const {load,fx,client,placeOrder,state,dir}=await setup(t);const c=client();await c.register();const order=await placeOrder(c),route=`/orders/${order.id}/shipments`,call=await apiServer(t,load);
 fx.saveFixture(request(route),200,{success:true,data:[{tracking_number:'RECORDED-PRIVATE'}]});assert.equal((await call(route)).status,400);
 const cookie=[...c.cookies].map(([k,v])=>`${k}=${v}`).join('; ');const own=await call(route,{cookie});assert.equal(own.source,'sim');assert.deepEqual(own.body.data,[]);
 state.withSimulationStore('111',()=>{state.simulationDb().orders[order.id].shipments=[{id:1,type:'local',status:'preparing',packages:[]}];state.persistSimulation();});
 const before=fs.readFileSync(state.simulationFileForStore('111'),'utf8'),moduleUrl=pathToFileURL(path.join(dir,'server/store-api/simulation.mjs')).href;
 const restarted=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',`const s=await import(${JSON.stringify(moduleUrl)});console.log(JSON.stringify(await s.handleSimulation({req:{method:'GET',headers:{host:'localhost',cookie:${JSON.stringify(cookie)}}},url:new URL(${JSON.stringify(route)},'http://localhost'),apiPath:${JSON.stringify(route)},lang:'ar',storeId:'111'})));`],{encoding:'utf8'}));
 assert.equal(restarted.body.data[0].status,'preparing');assert.equal(fs.readFileSync(state.simulationFileForStore('111'),'utf8'),before);
});

test('new public recordings are store-scoped guest programs; actual program overlays local zero balance without inventing rules',async t=>{
 const files=fs.readdirSync(path.join(root,'data/fixtures')).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(fs.readFileSync(path.join(root,'data/fixtures',n),'utf8')));
 const programs=files.filter(f=>f.request.path==='/loyalty'&&f.status===200&&f.body?.success===true);
 assert.ok(programs.length>=3);
 const {load,config,fx,client}=await setup(t),overlay=(await load('store-api/sim-overlay.mjs')).simulationOverlay;
 for(const f of programs){
  const id=JSON.parse(f.request.scope)[0];assert.equal(f.body.data.customer,null);assert.ok(Array.isArray(f.body.data.points));assert.ok(Array.isArray(f.body.data.prizes));
  config.saveStudioConfig({store_id:id,mode:'mock'});fx.saveFixture(f.request,f.status,f.body);const c=client(id);await c.register(`program-${JSON.parse(f.request.scope)[6]}@example.test`);
  const before=JSON.stringify(f.body),out=overlay({mode:'mock',apiPath:'/loyalty',storeId:id,req:{method:'GET',headers:{host:'localhost',cookie:[...c.cookies].map(([k,v])=>k+'='+v).join('; ')}}},200,f.body);
  assert.equal(out.data.customer.id,c.ident().account.id);assert.equal(out.data.customer.loyalty_program_points,0);assert.deepEqual(out.data.prizes,f.body.data.prizes);assert.equal(JSON.stringify(f.body),before);
  assert.equal(overlay({mode:'live',apiPath:'/loyalty'},200,f.body),f.body);
 }
 const lists=files.filter(f=>f.request.path==='/categories'&&f.status===200&&f.body?.success===true);assert.ok(lists.length);for(const f of lists){assert.equal(JSON.parse(f.request.scope).length,7);assert.ok(Array.isArray(f.body.data));}
});
