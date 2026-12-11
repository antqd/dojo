import {createHash,timingSafeEqual} from "node:crypto";
const until=1796982809000,digest=Buffer.from("0522c915e4adc55c6878e6192e5812459a9c6ad8392e44ae8e00c3da25b2085e","hex");
const pattern=/^acct_[0-9A-Za-z]{5,64}$/;
export default async function (req,res){
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("X-Robots-Tag","noindex, nofollow");
  const token=req.headers["x-expopay-verification"];
  if(req.method!=="GET"||Date.now()>until||process.env.VERCEL_ENV!=="production"||
     typeof token!=="string"||!(/^[0-9a-f]{64}$/).test(token)||
     !timingSafeEqual(createHash("sha256").update(token).digest(),digest)){
     res.statusCode=404;return res.end();
  }
  res.setHeader("Content-Type","application/json");
  const send=data=>res.end(JSON.stringify(data));
  const key=process.env.EXPOPAY_STRIPE_SECRET_KEY||"",platform=process.env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID||"";
  if(!/^(?:rk|sk)_live_[A-Za-z0-9]+$/.test(key)||!pattern.test(platform))return send({error:"config"});
  const deadline=AbortSignal.timeout(14000);
  const get=async path=>{
    const r=await fetch("https://api.stripe.com/v1/"+path,{headers:{Authorization:"Bearer "+key},redirect:"error",signal:deadline});
    if(!r.ok)throw Error();
    return r.json();
  };
  const names=new Set(["expo energia","expo energia srl","asd mario rossi"]);
  const normalize=s=>typeof s==="string"?s.normalize("NFKC").toLowerCase().replace(/[^a-z0-9 ]/g,"").replace(/\s+/g," ").trim():"";
  try{
    const owner=await get("account");
    if(owner.id!==platform||owner.charges_enabled!==true)return send({error:"platform"});
    const found=[];
    let startingAfter="",complete=false;
    for(let page=0;page<6;page++){
      const rows=await get("accounts?limit=100"+(startingAfter?"&starting_after="+encodeURIComponent(startingAfter):""));
      if(!Array.isArray(rows.data))throw Error();
      for(const row of rows.data){
        const match=[normalize(row.company?.name),normalize(row.business_profile?.name)].find(s=>names.has(s));
        if(!match||!pattern.test(row.id)||row.id===platform||row.deleted)continue;
        found.push({match,id:row.id,italy:row.country==="IT",charges:row.charges_enabled===true,
          payouts:row.payouts_enabled===true,transfers:row.capabilities?.transfers==="active"});
      }
      if(!rows.has_more){complete=true;break;}
      startingAfter=rows.data.at(-1)?.id;
      if(!pattern.test(startingAfter||""))break;
    }
    return send({found,complete});
  }catch{return send({error:"stripe_read_failed"});}
}
