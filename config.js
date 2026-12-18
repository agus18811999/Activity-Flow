/* ActivityFlow Operations Studio — retain your EXISTING firebase settings and appsScriptUrl.
 * For an existing deployment, add the six new entries to COLLECTIONS; do not replace your actual credentials with ISI_ placeholders.
 * Edit only the public project settings below.
 * Never add Admin SDK credentials, database secrets or OAuth client secrets here. */
export const CONFIG = Object.freeze({
  appName: 'ActivityFlow', version: '1.0.0',
  firebase: {
    apiKey: 'AIzaSyCFAtdb0MTQWYLSvb23Dn9CIscUjcxxLrw',
    authDomain: 'activityflow-4e25c.firebaseapp.com',
    databaseURL: 'https://activityflow-4e25c-default-rtdb.asia-southeast1.firebasedatabase.app/',
    projectId: 'activityflow-4e25c',
    storageBucket: 'activityflow-4e25c.firebasestorage.app',
    messagingSenderId: '251549070107',
    appId: '1:251549070107:web:f45d9fb93d1ac484fd59be'
  },
  appsScriptUrl: 'https://script.google.com/macros/s/AKfycbz8wpUPSczDUifvGHiA8D_75rCaSb25jYGX9kD_ov73iLC9aAGxFIRrrm-IoPodTrnSng/exec', // https://script.google.com/macros/s/.../exec
  language: 'id-ID', timezone: 'Asia/Jakarta',
  maxRows: 400, timeoutMs: 20000,
  firebaseVersion: '11.10.0'
});
export const COLLECTIONS = Object.freeze(['profile','settings','activities','activityCategories','activityTemplates','activityHistory','calendarEvents','projects','milestones','goals','objectives','keyResults','kpis','documents','folders','attachments','trackingSessions','focusSessions','activeTimer','habits','habitLogs','reminders','notifications','reports','workflowTemplates','followUps','decisions','blockers','resources','resourceGroups']);
export const configured = /^https:\/\//.test(CONFIG.firebase.databaseURL) && !JSON.stringify(CONFIG.firebase).includes('ISI_');
let sdkPromise;
export async function initFirebase(){
  if(!configured) throw new Error('Lengkapi konfigurasi Firebase dan databaseURL pada config.js terlebih dahulu.');
  if(!sdkPromise) sdkPromise=(async()=>{
    const url='https://www.gstatic.com/firebasejs/'+CONFIG.firebaseVersion+'/';
    const [app,auth,db] = await Promise.all([import(url+'firebase-app.js'),import(url+'firebase-auth.js'),import(url+'firebase-database.js')]);
    const instance=app.getApps().length?app.getApp():app.initializeApp(CONFIG.firebase);
    return {app:instance, auth:auth.getAuth(instance), db:db.getDatabase(instance), A:auth,D:db};
  })().catch(err=>{sdkPromise=null;throw err});
  return sdkPromise;
}
export function safePath(value){
  const str=String(value??'');
  if(!str || /[.#$\[\]/\u0000-\u001f\u007f]/.test(str) || str.length>128) throw new Error('ID tidak valid.');
  return str;
}
export function requireUser(f){
  const user=f.auth.currentUser;
  if(!user||!user.emailVerified) throw new Error('Silakan masuk dengan email yang telah terverifikasi.');
  return user;
}
export function userPath(f,collection,id){
  if(!COLLECTIONS.includes(collection)) throw new Error('Koleksi tidak diizinkan.');
  const uid=safePath(requireUser(f).uid);
  return 'users/'+uid+'/'+collection+(id===undefined?'':'/'+safePath(id));
}
export async function makeStore(f){
  const {D,db}=f;
  const listeners=new Set();
  const node=(col,id)=>D.ref(db,userPath(f,col,id));
  const stamp=()=>D.serverTimestamp();
  const data=(s)=>s.exists()?s.val():{};
  async function save(col,fields,id){
    const uid=requireUser(f).uid;
    id=id?safePath(id):D.push(node(col)).key;
    const target=node(col,id);
    const result=await D.runTransaction(target,old=>{
      const now=stamp();
      return {...(old||{}),...fields,id,owner:uid,createdAt:old?.createdAt||now,updatedAt:now,version:(old?.version||0)+1};
    },{applyLocally:true});
    if(!result.committed) throw new Error('Perubahan tidak tersimpan.');
    return id;
  }
  function observe(col,callback,onError,max=CONFIG.maxRows){
    const target=col==='activeTimer'||col==='settings'||col==='profile'?node(col):D.query(node(col),D.orderByChild('updatedAt'),D.limitToLast(max));
    const stop=D.onValue(target,s=>callback(data(s)),onError);listeners.add(stop);
    return ()=>{stop();listeners.delete(stop)};
  }
  async function all(col){
    const snap=await D.get(node(col));return data(snap);
  }
  async function remove(col,id){ await D.remove(node(col,id)); }
  async function page(col,before,limit=100){
    const constraints=[D.orderByChild('updatedAt')];
    if(before) constraints.push(D.endBefore(before.updatedAt,before.id));
    constraints.push(D.limitToLast(limit));
    return data(await D.get(D.query(node(col),...constraints)));
  }
  async function atomic(changes){
    const payload={};
    for(const entry of changes){
      const {col,id,value}=entry;payload[userPath(f,col,id)]=value;
    }
    await D.update(D.ref(db),payload);
  }
  function close(){for(const stop of listeners)stop();listeners.clear()}
  return {node,stamp,save,observe,all,remove,page,atomic,close};
}
export async function callBackend(action,payload={}){
  if(!CONFIG.appsScriptUrl) throw new Error('Apps Script belum dikonfigurasi.');
  const f=await initFirebase(), user=requireUser(f);
  const token=await user.getIdToken();
  const ctl=new AbortController(), timer=setTimeout(()=>ctl.abort(),CONFIG.timeoutMs);
  try{
    // Simple request (no custom headers) avoids unnecessary preflight.
    // GAS deployment must actually permit the response to be read by this origin.
    const res=await fetch(CONFIG.appsScriptUrl,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action,token,payload}),signal:ctl.signal,redirect:'follow'});
    if(!res.ok)throw new Error('HTTP '+res.status);
    const json=await res.json();
    if(!json.ok) throw new Error(json.message||'Operasi backend gagal.');
    return json.data;
  }finally{clearTimeout(timer);}
}
export const actionSettings=()=>({url:new URL('index.html',location.href).href,handleCodeInApp:false});
export function authMessage(e){
  const m={'auth/invalid-credential':'Email atau kata sandi tidak sesuai.','auth/email-already-in-use':'Email sudah terdaftar.','auth/weak-password':'Kata sandi harus lebih kuat.','auth/too-many-requests':'Terlalu banyak percobaan. Silakan coba lagi nanti.','auth/network-request-failed':'Koneksi jaringan bermasalah.','auth/unauthorized-domain':'Domain belum diizinkan pada Firebase Auth.','auth/popup-closed-by-user':'Login Google dibatalkan.','auth/requires-recent-login':'Demi keamanan, masuk kembali terlebih dahulu.','auth/expired-action-code':'Tautan telah kedaluwarsa.','auth/invalid-action-code':'Tautan tidak valid atau telah digunakan.'};
  return m[e?.code]||e?.message||'Terjadi kesalahan.';
}
export const todayKey=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:CONFIG.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
