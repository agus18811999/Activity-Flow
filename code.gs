/**
 * ActivityFlow Google Apps Script gateway.
 * Script Properties: FIREBASE_API_KEY, FIREBASE_DATABASE_URL, FIREBASE_PROJECT_ID.
 * Private records use the signed-in user's ID token and RTDB rules, not admin credentials.
 */
const AF_COLLECTIONS = ['profile','settings','activities','activityCategories','activityTemplates','activityHistory','calendarEvents','projects','milestones','goals','objectives','keyResults','kpis','documents','folders','attachments','trackingSessions','focusSessions','activeTimer','habits','habitLogs','reminders','notifications','reports'];
function doGet(){return afResponse(true,{app:'ActivityFlow',status:'healthy',database:'Firebase Realtime Database',version:'1.0.0'});}
function doPost(e){
  let rid=Utilities.getUuid();
  try{
    const raw=e&&e.postData&&e.postData.contents;
    if(!raw||raw.length>1500000)throw new Error('Request tidak valid atau terlalu besar.');
    const req=JSON.parse(raw), action=String(req.action||'');
    const u=afAuthenticate(req.token);
    afRateLimit(u.uid);
    const p=req.payload||{};
    let data;
    switch(action){
      case 'health':data={uid:u.uid,status:'authenticated'};break;
      case 'list':data=afDb(u,'get',afPath(u,p.collection),null,afQuery(p));break;
      case 'get':data=afDb(u,'get',afPath(u,p.collection,p.id));break;
      case 'upsert':data=afUpsert(u,p);break;
      case 'delete':afDb(u,'delete',afPath(u,p.collection,p.id));data={deleted:true};break;
      case 'batchDelete':{
        if(!Array.isArray(p.ids)||p.ids.length>100)throw new Error('Maksimal 100 ID.');
        const patch={};p.ids.forEach(id=>patch[afKey(id)]=null);
        afDb(u,'patch',afPath(u,p.collection),patch);data={count:p.ids.length};break;
      }
      case 'export':data=afExport(u);break;
      case 'analytics':data=afAnalytics(u,p);break;
      case 'integrations':data={googleCalendar:{enabled:false,alternative:'ICS'},maps:{enabled:false,alternative:'Browser GPS'},storage:{optional:true}};break;
      default:throw new Error('Action tidak tersedia.');
    }
    return afResponse(true,data,null,rid);
  }catch(err){return afResponse(false,null,afSafeError(err),rid);}
}
function afConfig(){
  const p=PropertiesService.getScriptProperties();
  const apiKey=p.getProperty('FIREBASE_API_KEY'), db=p.getProperty('FIREBASE_DATABASE_URL'), project=p.getProperty('FIREBASE_PROJECT_ID');
  if(!apiKey||!db||!project)throw new Error('Konfigurasi backend belum lengkap.');
  if(!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.(?:firebaseio\.com|firebasedatabase\.app)\/?$/i.test(db))throw new Error('Database URL tidak valid.');
  return {apiKey:apiKey,db:db.replace(/\/$/,''),project:project};
}
function afAuthenticate(token){
  if(typeof token!=='string'||token.length<20||token.length>12000)throw new Error('Autentikasi diperlukan.');
  const c=afConfig();
  // Firebase Auth REST validates the supplied token against this project.
  const res=UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+encodeURIComponent(c.apiKey),{
    method:'post',contentType:'application/json',payload:JSON.stringify({idToken:token}),muteHttpExceptions:true});
  if(res.getResponseCode()!==200)throw new Error('Token tidak valid atau telah berakhir.');
  const user=JSON.parse(res.getContentText()).users?.[0];
  if(!user||!user.localId||user.disabled||!user.emailVerified)throw new Error('Email terverifikasi diperlukan.');
  return {uid:afKey(user.localId),token:token,config:c};
}
function afKey(v){
  if(typeof v!=='string'||!v||v.length>128||/[.#$\[\]/\x00-\x1f\x7f]/.test(v))throw new Error('ID tidak valid.');
  return v;
}
function afPath(u,col,id){
  if(AF_COLLECTIONS.indexOf(col)<0)throw new Error('Koleksi tidak diizinkan.');
  return 'users/'+encodeURIComponent(u.uid)+'/'+encodeURIComponent(col)+(id===undefined?'':'/'+encodeURIComponent(afKey(id)));
}
function afQuery(p){
  const limit=Math.max(1,Math.min(400,Number(p.limit)||100));
  const q={orderBy:JSON.stringify('updatedAt'),limitToLast:String(Math.floor(limit))};
  if(Number.isFinite(p.endAt))q.endAt=JSON.stringify(p.endAt);
  return q;
}
function afRequest(u,method,path,payload,params,headers){
  const qp=Object.assign({},params||{},{auth:u.token});
  const query=Object.keys(qp).map(k=>encodeURIComponent(k)+'='+encodeURIComponent(qp[k])).join('&');
  const opt={method:method,muteHttpExceptions:true,followRedirects:false,headers:headers||{}};
  if(payload!==undefined&&payload!==null){opt.contentType='application/json';opt.payload=JSON.stringify(payload);}
  const res=UrlFetchApp.fetch(u.config.db+'/'+path+'.json?'+query,opt);
  return res;
}
function afDb(u,method,path,payload,params){
  const r=afRequest(u,method,path,payload,params);
  if(r.getResponseCode()<200||r.getResponseCode()>=300)throw new Error('Database menolak permintaan ('+r.getResponseCode()+').');
  return JSON.parse(r.getContentText()||'null');
}
function afUpsert(u,p){
  const id=p.id?afKey(p.id):Utilities.getUuid(), path=afPath(u,p.collection,id);
  const fields=p.fields;
  if(!fields||Array.isArray(fields)||typeof fields!=='object'||JSON.stringify(fields).length>250000)throw new Error('Data tidak valid.');
  ['owner','id','createdAt','updatedAt','version','__proto__','constructor','prototype'].forEach(k=>delete fields[k]);
  const r=afRequest(u,'get',path,null,null,{'X-Firebase-ETag':'true'});
  if(r.getResponseCode()!==200)throw new Error('Data tidak dapat dibaca.');
  const old=JSON.parse(r.getContentText())||{};
  if(p.version!==undefined&&p.version!==(old.version||0))throw new Error('Data berubah di perangkat lain. Muat ulang dan coba lagi.');
  const h=r.getAllHeaders(), etag=h.ETag||h.Etag||h.etag;
  if(!etag)throw new Error('ETag tidak tersedia. Coba kembali.');
  const next=Object.assign({},old,fields,{id:id,owner:u.uid,createdAt:old.createdAt||{'.sv':'timestamp'},updatedAt:{'.sv':'timestamp'},version:(old.version||0)+1});
  const put=afRequest(u,'put',path,next,null,{'If-Match':etag});
  if(put.getResponseCode()===412)throw new Error('Data berubah di perangkat lain. Coba kembali.');
  if(put.getResponseCode()!==200)throw new Error('Penyimpanan ditolak.');
  return JSON.parse(put.getContentText());
}
function afExport(u){const out={};AF_COLLECTIONS.forEach(c=>out[c]=afDb(u,'get',afPath(u,c))||{});return out;}
function afAnalytics(u,p){
  const records=Object.values(afDb(u,'get',afPath(u,'activities'))||{}), sessions=Object.values(afDb(u,'get',afPath(u,'trackingSessions'))||{});
  const from=Number(p.from)||0,to=Number(p.to)||Date.now();
  const acts=records.filter(x=>x.createdAt>=from&&x.createdAt<=to&&!x.archived);
  const rows=sessions.filter(s=>s.startedAt>=from&&s.startedAt<=to);
  const completed=acts.filter(x=>x.status==='Completed').length;
  const ms=rows.reduce((sum,x)=>sum+Math.max(0,Number(x.durationMs)||0),0);
  return {total:acts.length,completed:completed,completionRate:acts.length?completed/acts.length:0,trackedHours:ms/3600000};
}
function afRateLimit(uid){
  const key='af:'+uid,cache=CacheService.getScriptCache(),lock=LockService.getScriptLock();
  if(!lock.tryLock(1500))throw new Error('Server sibuk. Coba kembali.');
  try{const now=Date.now(),slot=JSON.parse(cache.get(key)||'null')||{since:now,count:0};
    if(now-slot.since>=60000){slot.since=now;slot.count=0}
    if(slot.count>=90)throw new Error('Terlalu banyak permintaan. Coba dalam satu menit.');
    slot.count++;cache.put(key,JSON.stringify(slot),60);
  }finally{lock.releaseLock();}
}
function afSafeError(e){
  const msg=String(e&&e.message||'Operasi gagal.');
  // Never return URLs, credentials, internal stack traces or token-bearing errors.
  return /https?:|AIza|eyJ|Exception|ScriptError/i.test(msg)?'Layanan tidak dapat memproses permintaan. Periksa konfigurasi dan izin.':msg.slice(0,220);
}
function afResponse(ok,data,message,requestId){
  return ContentService.createTextOutput(JSON.stringify({ok:ok,data:data||null,error:ok?null:'REQUEST_FAILED',message:message||null,timestamp:Date.now(),requestId:requestId||Utilities.getUuid(),cached:false})).setMimeType(ContentService.MimeType.JSON);
}
