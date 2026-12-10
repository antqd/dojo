import test from "node:test";
import assert from "node:assert/strict";
import {createBusinessPortal} from "../api/business-portal.js";

const env={VERCEL:"1",VERCEL_ENV:"production",EXPOPAY_SHARED_BUSINESS_SECRET:"1".repeat(64),EXPOPAY_STRIPE_SECRET_KEY:"rk_live_fixtureNeverUsed"};
const origin="https://www.expopay.it";
const login={action:"login",token:"fixture-code",email:"owner@example.com"};
const authorized={ok:true,token:"header.payload.signature",business_id:42,email:login.email,business_email:"shop@example.com",owner_email:login.email};
const profile={ok:true,business:{id:42,name:"Attività Uno",contact_phone:"not forwarded"}};
const fixed=()=>1796900000000;
const json=(value,status=200)=>Response.json(value,{status});
async function call(handler,body,cookie="",from=origin){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},removeHeader(){},end(data){this.data=JSON.parse(data);}};
  await handler({method:body?"POST":"GET",headers:{origin:from,"content-type":"application/json",cookie},body},res);
  return {status:res.statusCode,data:res.data,cookie:res.headers["Set-Cookie"]?.split(";")[0],headers:res.headers};
}
test("su produzione accetta account DavverooPay e non espone token o dati non necessari",async()=>{
  const calls=[];
  const h=createBusinessPortal({env,now:fixed,request:async(url,options)=>{
    calls.push(url);assert.equal(options.redirect,"error");
    if(url.endsWith("/token/login")){
      assert.deepEqual(JSON.parse(options.body),{token:login.token,email:login.email});return json(authorized);
    }
    assert.equal(options.headers.Authorization,"Bearer "+authorized.token);return json(profile);
  }});
  assert.equal((await call(h)).status,401);
  const a=await call(h,login);assert.equal(a.status,200);
  assert.match(a.headers["Set-Cookie"],/Secure; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(JSON.stringify(a),/signature|fixture-code|contact_phone|rk_live/);
  assert.deepEqual(await call(h,null,a.cookie).then(x=>x.data),{name:"Attività Uno",mode:"shared",paymentsEnabled:false,checkoutReady:false});
  assert.deepEqual(calls,["https://api.davveroo.it/api/business/token/login","https://api.davveroo.it/api/portal/me"]);
});

test("l’email indicata dall’utente non fa da prova: serve corrispondenza con l’email registrata",async()=>{
  const h=createBusinessPortal({env,request:async url=>{
    assert.ok(url.endsWith("/token/login"));
    return json({...authorized,email:"extra@example.com"});
  }});
  const r=await call(h,{...login,email:"extra@example.com"});
  assert.equal(r.status,401);assert.equal(r.cookie,undefined);
});

test("un profilo di altra attività non crea sessione",async()=>{
  const h=createBusinessPortal({env,request:async url=>url.endsWith("/token/login")?json(authorized):json({...profile,business:{...profile.business,id:43}})});
  assert.equal((await call(h,login)).status,401);
});

test("origine errata, pagamenti e onboarding non invocano Davveroo o Stripe",async()=>{
  const h=createBusinessPortal({env,request:()=>assert.fail("no external request")});
  assert.equal((await call(h,login,"","https://other.example")).status,403);
  for(const action of ["create-payment","onboard","list"]) assert.equal((await call(h,{action})).status,503);
});

test("cookie manomesso o scaduto non apre la sessione pubblica",async()=>{
  let t=fixed();
  const h=createBusinessPortal({env,now:()=>t,request:async url=>json(url.endsWith("/token/login")?authorized:profile)});
  const a=await call(h,login);
  assert.equal((await call(h,null,a.cookie+"x")).status,401);
  t+=900000;
  assert.equal((await call(h,null,a.cookie)).status,401);
  assert.match((await call(h,{action:"logout"})).headers["Set-Cookie"],/Max-Age=0/);
});
