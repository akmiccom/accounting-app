/**
 * Safe Supabase environment diagnostic. No secrets printed; does not contact APIs.
 * node --env-file=.env.local scripts/check-supabase-env.mjs
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
const expected="ammkeymttjfmtembpcnt";
const file=parseEnv(readFileSync(".env.local","utf8"));
const vars=["SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_SECRET_KEY","DATABASE_URL"];
const selected=new Map();
let failed=false;
for(const key of vars){
 const running=process.env[key]||"",configured=file[key]||"";
 const hasRunning=Boolean(running),hasFile=Boolean(configured);
 const matches=hasRunning&&hasFile?running===configured:null;
 selected.set(key,running);
 console.log(key+": process="+(hasRunning?"present":"missing")+
             ", .env.local="+(hasFile?"present":"missing")+
             ", same="+(matches===null?"n/a":matches));
 if(matches===false){failed=true;console.log("  WARNING: Windows process environment takes precedence over .env.local");}
}
const url=selected.get("SUPABASE_URL")||"";
const projectRef=/^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(url)?.[1];
console.log("SUPABASE_URL expected project: "+(projectRef===expected?"YES":"NO"));
if(projectRef!==expected)failed=true;
for(const variable of ["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_SECRET_KEY"]){
 const raw=selected.get(variable)||"";
 let type=raw.startsWith("sb_secret_")?"opaque_secret":raw.split(".").length===3?"jwt":"other_or_missing";
 let role=null,ref=null;
 if(type==="jwt"){
  try{const payload=JSON.parse(Buffer.from(raw.split(".")[1],"base64url").toString("utf8"));role=payload.role||null;ref=payload.ref||null;}
  catch{type="invalid_jwt";}
 }
 console.log(variable+": key_type="+type+", role="+(role||"unknown")+
  ", project_ref="+(ref?(ref===expected?"matches_expected":"DIFFERENT_PROJECT"):"unavailable"));
 if(type==="jwt"&&role!=="service_role"&&variable==="SUPABASE_SERVICE_ROLE_KEY"){failed=true;console.log("  WARNING: Not a service_role JWT");}
 if(ref&&ref!==expected)failed=true;
}
// Database URL may contain a password; NEVER print it.
try{
 const db=new URL(selected.get("DATABASE_URL")||"");
 const h=db.hostname;
 const includes=h.includes(expected);
 console.log("DATABASE_URL hostname: "+(includes?"contains expected project ref":"does NOT contain expected project ref (might use custom host)"));
}catch{console.log("DATABASE_URL: missing or not parseable");}
if(failed){
 console.log("CHECK RESULT: CONFIG MISMATCH. Do not execute imports until resolved.");
 process.exitCode=1;
}else{
 console.log("CHECK RESULT: No obvious mismatch; remote JWT signature must still be validated by Supabase.");
}
