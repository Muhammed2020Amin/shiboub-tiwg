import test from 'node:test';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { QueryClient, isCancelledError } from '@tanstack/react-query';
import { removableQuery, waitForRefreshWindow, assertRenderedRoute } from '../client/refresh-safety.js';
import { retryStudioModule } from '../client/module-retry.js';
import { studioHydrationPlugin } from '../server/hydration-plugin.mjs';

const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
test('zero observers is not enough: fetching and paused loader queries cannot be removed',()=>{
 for(const fetchStatus of ['fetching','paused'])assert.equal(removableQuery({queryKey:['home'],getObserversCount:()=>0,state:{fetchStatus}}),false);
 assert.equal(removableQuery({queryKey:['home'],getObserversCount:()=>0,state:{fetchStatus:'idle'}}),true);
 assert.equal(removableQuery({queryKey:['home'],getObserversCount:()=>1,state:{fetchStatus:'idle'}}),false);
});
test('real in-flight loader completes without cancellation before refresh gets its window',async()=>{
 const qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}}),gate=deferred();
 const loader=qc.ensureQueryData({queryKey:['home','components'],queryFn:()=>gate.promise});
 const router={state:{status:'idle',matches:[]}};
 let settled=false;const wait=waitForRefreshWindow(router,qc,1000).then(()=>{settled=true});
 await Promise.resolve();assert.equal(settled,false);
 qc.removeQueries({predicate:removableQuery}); // racing removal is safe too
 gate.resolve(['new']);assert.deepEqual(await loader,['new']);await wait;
 assert.equal(settled,true);qc.clear();assert.equal(isCancelledError(new Error('x')),false);
});
test('navigation must settle too; subscriptions are released after resolution',async()=>{
 let listener;let removed=0;
 const router={state:{status:'pending',matches:[]},subscribe:(name,fn)=>{listener=fn;return ()=>removed++}};
 const wait=waitForRefreshWindow(router,{},1000);router.state.status='idle';listener();await wait;assert.equal(removed,1);
});
test('stalled navigation has a bounded deadline, no busy polling or leaked subscription',async()=>{
 let removed=0;const router={state:{status:'pending'},subscribe:()=>()=>removed++};
 await assert.rejects(waitForRefreshWindow(router,{},5),{name:'StudioRefreshBusy'});assert.equal(removed,1);
});
test('a resolved invalidate is not rendering success if a route still carries an error',()=>{
 const error=new Error('failed');assert.throws(()=>assertRenderedRoute({state:{matches:[{status:'error',error}]}}),/failed/);
 assert.doesNotThrow(()=>assertRenderedRoute({state:{matches:[{status:'notFound'}]}}));
});
function target(online){const t=new EventTarget();t.navigator={onLine:online};return t}
const failedModule=()=>new TypeError('Failed to fetch dynamically imported module: /page.js');
test('chunk succeeds on bounded second read without reloading a document',async()=>{
 let calls=0;assert.equal(await retryStudioModule(async()=>{if(++calls===1)throw failedModule();return 'module'},target(true)),'module');assert.equal(calls,2);
});
test('offline chunk waits for online then retries once',async()=>{
 let calls=0;const t=target(false),entered=deferred();
 const result=retryStudioModule(async()=>{if(++calls===1){entered.resolve();throw failedModule()}return 'module'},t,1000);
 await entered.promise;await Promise.resolve();assert.equal(calls,1);
 t.navigator.onLine=true;t.dispatchEvent(new Event('online'));assert.equal(await result,'module');assert.equal(calls,2);
});
test('persistent chunk failure is bounded and does not trigger library reload classification',async()=>{
 let calls=0;await assert.rejects(retryStudioModule(async()=>{calls++;throw failedModule()},target(true)),e=>e.name==='StudioChunkLoadError'&&!e.message.startsWith('Failed to fetch'));assert.equal(calls,2);
 await assert.rejects(retryStudioModule(async()=>{throw failedModule()},target(false),5),{name:'StudioChunkLoadError'});
});
test('non-network module exceptions and SSR pass through without retry or reclassification',async()=>{
 let calls=0;const error=new SyntaxError('bad code');await assert.rejects(retryStudioModule(async()=>{calls++;throw error},target(true)),e=>e===error);assert.equal(calls,1);
 await assert.rejects(retryStudioModule(async()=>{throw failedModule()},null),{name:'TypeError'});
});
test('Studio Vite adapter wraps route importers, not application modules or installed packages on disk',()=>{
 const plugin=studioHydrationPlugin();const code=`const Route=createFileRoute('/{-$locale}/brands')({component:lazyRouteComponent(()=>import('./brands?tsr-split=component'),'Brands')});`;
 const result=plugin.transform(code,process.cwd()+'/app/routes/brands.tsx');assert.match(result.code,/__studioImportRetry\(\(\)=>import/);
 assert.equal(plugin.transform(code,'/unrelated/module.tsx'),null);
});

test('nested lazy importer + hydration boundary produces valid code and is idempotent',()=>{
 const plugin=studioHydrationPlugin();
 for(const importer of ["$$splitComponentImporter", "()=>import('./brands?tsr-split=component')"]){
  const code=`const Route=createFileRoute('/{-$locale}')({component:lazyRouteComponent(${importer},'component')});`;
  const result=plugin.transform(code,process.cwd()+'/app/routes/index.tsx');
  const parsed=ts.createSourceFile('route.tsx',result.code,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  assert.deepEqual(parsed.parseDiagnostics,[]);
  assert.match(result.code,/__withStudioPageHydration\(lazyRouteComponent\(\(\) => __studioImportRetry/);
  assert.equal(plugin.transform(result.code,process.cwd()+'/app/routes/index.tsx'),null);
 }
});
