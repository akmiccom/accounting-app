/**
 * One-time Gmail OAuth authorization for corporate Gmail (not Google Drive).
 * npm run gmo:email:authorize
 * Existing .env.local provides GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET
 * or set GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET for a separate Desktop client.
 * Desktop OAuth clients support loopback IP callback. For Web clients register the callback.
 */
import http from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
const val=(key)=>process.env[key]?.trim()||"";
const clientId=val("GMAIL_OAUTH_CLIENT_ID")||val("GOOGLE_OAUTH_CLIENT_ID");
const clientSecret=val("GMAIL_OAUTH_CLIENT_SECRET")||val("GOOGLE_OAUTH_CLIENT_SECRET");
if(!clientId||!clientSecret)throw Error("Set GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET in .env.local (or Gmail-specific equivalents)");
const expectedEmail="akmiccom@gmail.com";
const state=randomBytes(20).toString("hex");
const verifier=randomBytes(32).toString("base64url");
const challenge=createHash("sha256").update(verifier).digest("base64url");
const server=http.createServer();
const callback=new Promise((resolve,reject)=>{
  server.on("request", (req,res)=>{
    const url=new URL(req.url||"/","http://127.0.0.1");
    if(url.pathname!=="/oauth2callback"){res.writeHead(404).end();return;}
    if(url.searchParams.get("state")!==state){
      res.writeHead(400,{"content-type":"text/plain; charset=utf-8"}).end("Invalid state");reject(Error("Invalid OAuth state"));return;
    }
    const error=url.searchParams.get("error");
    if(error){
      res.writeHead(400,{"content-type":"text/plain; charset=utf-8"}).end("Authorization denied");
      reject(Error("OAuth access denied: "+error));return;
    }
    const code=url.searchParams.get("code");
    if(!code){res.writeHead(400).end("Missing code");reject(Error("Missing authorization code"));return;}
    res.writeHead(200,{"content-type":"text/plain; charset=utf-8"}).end("Gmail authorization received. You may close this browser tab.");
    resolve(code);
  });
  server.on("error",reject);
});
const callbackPort = Number(process.env.GMAIL_OAUTH_CALLBACK_PORT || 8765);
if (!Number.isInteger(callbackPort) || callbackPort < 1024 || callbackPort > 65535) throw Error("Invalid GMAIL_OAUTH_CALLBACK_PORT");
server.listen(callbackPort,"127.0.0.1");
await new Promise(r=>server.once("listening",r));
const redirectUri="http://127.0.0.1:"+server.address().port+"/oauth2callback";
const params=new URLSearchParams({
  client_id:clientId,redirect_uri:redirectUri,response_type:"code",
  scope:"https://www.googleapis.com/auth/gmail.readonly",
  access_type:"offline",prompt:"consent",state,code_challenge:challenge,
  code_challenge_method:"S256",login_hint:expectedEmail
});
console.log("Open this URL in a browser and authorize "+expectedEmail+":\n");
console.log("https://accounts.google.com/o/oauth2/v2/auth?"+params.toString());
let code;
try{code=await callback;}finally{server.close();}
const response=await fetch("https://oauth2.googleapis.com/token",{
 method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
 body:new URLSearchParams({code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri,grant_type:"authorization_code",code_verifier:verifier}),
 signal:AbortSignal.timeout(20000)
});
if(!response.ok)throw Error("OAuth token exchange HTTP "+response.status);
const tokens=await response.json();
if(!tokens.refresh_token)throw Error("No refresh_token returned; consent must be granted with offline access");
const profile=await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile",{
 headers:{Authorization:"Bearer "+tokens.access_token},signal:AbortSignal.timeout(20000)
});
if(!profile.ok)throw Error("Gmail API profile HTTP "+profile.status+"; check Gmail API enabled");
const data=await profile.json();
if(String(data.emailAddress).toLowerCase()!==expectedEmail)throw Error("Wrong Gmail account; expected "+expectedEmail);
const path=".env.local";
let env=await readFile(path,"utf8");
const put=(name,value)=>{
  const re=new RegExp("^"+name+"=.*$","m");
  const line=name+"="+value;
  env=re.test(env)?env.replace(re,line):env.trimEnd()+"\n"+line+"\n";
};
put("GMAIL_OAUTH_CLIENT_ID",clientId);
put("GMAIL_OAUTH_CLIENT_SECRET",clientSecret);
put("GMAIL_OAUTH_REFRESH_TOKEN",tokens.refresh_token);
await writeFile(path,env,{encoding:"utf8",mode:0o600});
console.log("Gmail authorization completed for "+expectedEmail+". Updated .env.local with Gmail-only OAuth credentials.");
console.log("Do not share .env.local or the token. Next: npm run gmo:email:preview -- --from=2026-11-01 --to=2026-11-30");
