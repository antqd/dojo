import {createHash,timingSafeEqual} from "node:crypto";
const until=1796947484000, expected=Buffer.from("4893dd19d52ba9c29cbc2a3d362aa68c15e6b8256b815737e18142f5ab14d97e","hex");
export default async function(req,res){
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("X-Robots-Tag","noindex, nofollow");
  const token=req.headers["x-expopay-verification"];
  if(req.method!=="GET"||Date.now()>until||process.env.VERCEL_ENV!=="production"||
     typeof token!=="string"||!(/^[0-9a-f]{64}$/).test(token)||
     !timingSafeEqual(createHash("sha256").update(token).digest(),expected)){
    res.statusCode=404;return res.end();
  }
  const key=process.env.EXPOPAY_STRIPE_SECRET_KEY||"";
  res.setHeader("Content-Type","application/json");
  const send=value=>res.end(JSON.stringify(value));
  if(!key)return send({error:"live_key_missing"});
  if(!/^(?:rk|sk)_live_[A-Za-z0-9]+$/.test(key))return send({error:/^(?:rk|sk)_test_/.test(key)?"test_key":"not_live_secret_format"});
  async function get(path){
    try{
      const r=await fetch("https://api.stripe.com/v1/"+path,{headers:{Authorization:"Bearer "+key},redirect:"error",signal:AbortSignal.timeout(6000)});
      return {status:r.status,data:r.ok?await r.json():null};
    }catch{return {status:0,data:null};}
  }
  const owner=await get("account");
  if(owner.status!==200||!/^acct_[a-zA-Z0-9]+$/.test(owner.data?.id||""))return send({error:"account_unverified",status:owner.status});
  const [methods,connect]=await Promise.all([get("payment_method_configurations?limit=10"),get("accounts?limit=10")]);
  return send({account:owner.data.id,charges:owner.data.charges_enabled===true,
    klarnaStatus:methods.status,klarnaAvailable:Array.isArray(methods.data?.data)?methods.data.data.some(m=>m.active===true&&m.livemode===true&&m.klarna?.available===true):null,
    connectStatus:connect.status,anyVisible:Array.isArray(connect.data?.data)?connect.data.data.length>0:null,
    anyEligible:Array.isArray(connect.data?.data)?connect.data.data.some(a=>a.country==="IT"&&a.charges_enabled===true&&a.payouts_enabled===true&&a.capabilities?.transfers==="active"):null,
    moreVisible:connect.data?.has_more===true});
}
