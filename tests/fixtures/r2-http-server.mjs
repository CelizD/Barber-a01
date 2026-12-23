import {createServer} from 'node:http';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const hmac=(k,v)=>createHmac('sha256',k).update(v).digest();
const creds={'fixture-write':'fixture-secret-write','fixture-read':'fixture-secret-read'};
const bucket='barbertheus-qa-http-fixture';
export const fixtureEnv={R2_ACCOUNT_ID:'fixture',R2_BUCKET:bucket,R2_ACCESS_KEY_ID:'fixture-write',
 R2_SECRET_ACCESS_KEY:creds['fixture-write'],R2_DOWNLOAD_ACCESS_KEY_ID:'fixture-read',R2_DOWNLOAD_SECRET_ACCESS_KEY:creds['fixture-read']};
export async function startR2Fixture(){
 const objects=new Map(); let serial=0;
 const stats={requests:0,verified:0,rejected:0};
 const server=createServer(async(req,res)=>{
  stats.requests++;
  try{
   const url=new URL(req.url,'http://127.0.0.1');
   const auth=/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8}\/auto\/s3\/aws4_request), SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=([a-f0-9]{64})$/.exec(req.headers.authorization??'');
   if(!auth||!Object.hasOwn(creds,auth[1])||req.headers['x-fixture-original-host']!=='fixture.r2.cloudflarestorage.com')throw Error('auth');
   const [,id,scope,signature]=auth;
   if(id==='fixture-read'&&!['GET','HEAD'].includes(req.method))throw Error('permission');
   let chunks=[];let received=0;
   for await(const chunk of req){received+=chunk.length;if(received>20*1024*1024)throw Error('fixture size');chunks.push(chunk);}
   const body=Buffer.concat(chunks), payloadHash=hash(body), date=req.headers['x-amz-date'];
   if(req.headers['x-amz-content-sha256']!==payloadHash||typeof date!=='string'||scope.split('/')[0]!==date.slice(0,8))throw Error('hash');
   const headers='host:fixture.r2.cloudflarestorage.com\nx-amz-content-sha256:'+payloadHash+'\nx-amz-date:'+date+'\n';
   const canonical=[req.method,url.pathname,url.search.slice(1),headers,'host;x-amz-content-sha256;x-amz-date',payloadHash].join('\n');
   const toSign=['AWS4-HMAC-SHA256',date,scope,hash(canonical)].join('\n');
   const secret=hmac(hmac(hmac(hmac('AWS4'+creds[id],scope.split('/')[0]),'auto'),'s3'),'aws4_request');
   const expected=hmac(secret,toSign).toString('hex');
   if(!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))throw Error('signature');
   stats.verified++;
   const prefix='/'+bucket;
   if(!url.pathname.startsWith(prefix))throw Error('bucket');
   const key=decodeURIComponent(url.pathname.slice(prefix.length+1));
   if(req.method==='PUT'){
    objects.set(key,{body,modified:new Date(Date.now()+serial++).toISOString()});res.writeHead(200).end();
   }else if(req.method==='DELETE'){
    objects.delete(key);res.writeHead(204).end();
   }else if(req.method==='GET'&&url.searchParams.has('list-type')){
    const list=[...objects.entries()].filter(([k])=>k.startsWith(url.searchParams.get('prefix')??'')).map(([k,v])=>'<Contents><Key>'+k+'</Key><LastModified>'+v.modified+'</LastModified><Size>'+v.body.length+'</Size></Contents>').join('');
    res.writeHead(200,{'content-type':'application/xml'}).end('<ListBucketResult><IsTruncated>false</IsTruncated>'+list+'</ListBucketResult>');
   }else if(['GET','HEAD'].includes(req.method)){
    const obj=objects.get(key);if(!obj){res.writeHead(404).end();return;}
    res.writeHead(200,{'content-length':String(obj.body.length)}).end(req.method==='HEAD'?undefined:obj.body);
   }else res.writeHead(405).end();
  }catch{stats.rejected++;res.writeHead(403).end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const addr=server.address();
 return {endpoint:'http://127.0.0.1:'+addr.port,stats,close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
