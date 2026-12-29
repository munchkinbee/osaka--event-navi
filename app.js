"use strict";
const $=id=>document.getElementById(id), storeKey="osaka-taxi-demand-v1", getV=id=>VENUES.find(v=>v.id===id);
const fmtDate=(d=new Date())=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const addDay=(date,n)=>fmtDate(new Date(Date.parse(date+"T12:00:00+09:00")+86400000*n));
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const url=s=>{try{const u=new URL(s);return u.protocol==="https:"||u.protocol==="http:"?u.href:"";}catch{return ""}};
const map=v=>"https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(v.name+" 大阪市");
const validTime=s=>typeof s==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const validDate=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!isNaN(Date.parse(s+"T12:00:00+09:00"))&&fmtDate(new Date(s+"T12:00:00+09:00"))===s;
const minute=s=>validTime(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):null;
const clock=n=>n===null||n===undefined?"未確認":(n>=1440?"翌":n<0?"前":"")+String(Math.floor((n%1440+1440)%1440/60)).padStart(2,"0")+":"+String((n%60+60)%60).padStart(2,"0");
const num=n=>Math.round(n).toLocaleString("ja-JP");
const uid=()=>crypto.randomUUID?crypto.randomUUID():String(Date.now())+"-"+Math.random().toString(36).slice(2);
let state={events:SEED.map(x=>({...x})),logs:[],status:{}};
try{let st=JSON.parse(localStorage.getItem(storeKey));if(st&&Array.isArray(st.events)&&Array.isArray(st.logs)&&st.status)state=st;}catch{}
let day=0,editId=null,weather={},weatherState="取得中…",forecastTime="",deferredInstall;
const sharedCacheKey="osaka-taxi-shared-v1";
let shared={events:[],checks:[],updatedAt:""},sharedStatus="取得中…",sharedBusy=false;
const sharedFresh=()=>{const age=Date.now()-Date.parse(shared.updatedAt);return Number.isFinite(age)&&age>=-300000&&age<=16*3600000&&fmtDate(new Date(shared.updatedAt))===fmtDate();};
const eventKey=e=>[e.date,e.venue,String(e.title).normalize("NFKC").toLowerCase().replace(/[\s　「」『』’']/g,""),e.start||""].join("|");
const sharedId=e=>"shared:"+eventKey(e);
function hidden(){return Array.isArray(state.hiddenShared)?state.hiddenShared:[];}
function hideShared(id){if(!hidden().includes(id))state.hiddenShared=[...hidden(),id];}
const excludedEvent=e=>/JSBC\s*SNOW\s*TOWN|期間限定店舗|常設店舗|通常営業|店舗営業|ショップ営業|営業時間要確認|^(?:営業|休館日|休業日|準備日|設営日|撤去日|搬入日|搬出日|会場準備|会場設営|会場撤去|設備点検|メンテナンス|リハーサル|非公開予約)(?:\s*[（(][^）)]*[）)])?$|(?:設営|撤去|搬入|搬出|準備)のみ$/iu.test(String(e.title??"").normalize("NFKC").trim());
function combinedEvents(){
 const map=new Map();const sharedKeys=new Set(shared.events.map(eventKey));
 for(const e of shared.events)if(!hidden().includes(e.id))map.set(eventKey(e),e);
 for(const e of state.events){const k=eventKey(e);if(hidden().includes(sharedId(e))&&e.origin!=="manual")continue;
 if(e.origin==="manual"||(!sharedKeys.has(k)&&!(e.start===""&&shared.events.some(x=>x.start&&eventKey({...x,start:""})===k))))map.set(k,e);}
 return [...map.values()].filter(e=>!excludedEvent(e));
}
function validateShared(d){
 if(!d||d.version!==1||!Array.isArray(d.events)||d.events.length>500||!Array.isArray(d.checks)||d.checks.length>100||typeof d.updatedAt!=="string"||!Number.isFinite(Date.parse(d.updatedAt)))throw Error("共有データの形式が違います");
 const events=[];const seen=new Set();
 for(const e of d.events){
   if(excludedEvent(e))continue;
   if(!e.source||!url(e.source)||!validDate(e.checkedAt))throw Error("出典または確認日がありません");
   const normalized=getEvent(e,"shared");normalized.id=sharedId(normalized);normalized.checkedAt=e.checkedAt;
   if(!seen.has(normalized.id)){events.push(normalized);seen.add(normalized.id);}
 }
 const checks=d.checks.filter(c=>c&&validDate(c.date)&&getV(c.venue)&&["not_listed","unconfirmed"].includes(c.status)&&validDate(c.checkedAt)&&url(c.source));
 return {events,checks,updatedAt:d.updatedAt,version:1};
}
const pendingShared=(date,venue)=>shared.checks.some(c=>c.date===date&&c.venue===venue&&c.status==="unconfirmed");
function getFreshCheck(date,venue){
 if(!sharedFresh())return null;
 return shared.checks.find(c=>c.date===date&&c.venue===venue&&c.status==="not_listed"&&c.checkedAt===fmtDate())||null;
}
function refreshSharedStatus(){
 const stamp=shared.updatedAt?new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(shared.updatedAt)):"未確認";
 const fresh=sharedFresh();
 const covered=new Set([...shared.events,...shared.checks].filter(c=>c.date===selected()&&c.checkedAt===fmtDate()&&c.status!=="unconfirmed"&&!pendingShared(c.date,c.venue)).map(c=>c.venue)).size;
 $("sharedState").textContent=sharedBusy?"取得中…":!fresh?"⚠ 最新データ未確認":sharedStatus==="取得済み"?(covered===8?"取得済み":"取得済み・未確認会場あり"):sharedStatus;
 $("sharedState").style.color=(!fresh||(!sharedBusy&&sharedStatus!=="取得済み"))?"#b45309":"";
 $("sharedNote").textContent="最終共有更新："+stamp+" JST／選択日 "+covered+"/8会場に当日確認情報"+(fresh?"":"／公式サイトで確認してください");
 $("refreshShared").disabled=sharedBusy;
}
async function fetchShared(){
 if(sharedBusy)return;
 sharedBusy=true;sharedStatus="取得中…";refreshSharedStatus();
 try{
   const response=await fetch("./events-shared.json?t="+Date.now(),{cache:"no-store",signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error("取得失敗");const payload=await response.json();const clean=validateShared(payload);
   if(shared.updatedAt&&Date.parse(clean.updatedAt)<Date.parse(shared.updatedAt))throw Error("旧版です");
   shared=clean;sharedStatus="取得済み";try{localStorage.setItem(sharedCacheKey,JSON.stringify(payload));}catch{}
 }catch{sharedStatus=shared.updatedAt?"最新取得失敗・保存分":"未取得";}finally{sharedBusy=false;refreshSharedStatus();render();}
}
try{const cached=JSON.parse(localStorage.getItem(sharedCacheKey));if(cached){shared=validateShared(cached);sharedStatus="保存済み情報";}}catch{}

function persist(){try{localStorage.setItem(storeKey,JSON.stringify(state));return true}catch{toast("保存できません。端末の空き容量や設定を確認してください。");return false}}
function toast(s){$("toast").textContent=s;$("toast").classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>$("toast").classList.remove("show"),4500)}
const selected=()=>addDay(fmtDate(),day);
function duration(start,end){const a=minute(start),b=minute(end);if(a===null||b===null)return null;return (b-a+1440)%1440;}
function predict(e){
 const v=getV(e.venue),start=minute(e.start),official=minute(e.end),t=TYPES[e.type]||TYPES.other;
 let lo=null,hi=null,mid=null,kind="未確認",history=0;
 if(official!==null){mid=official+(start!==null&&official<start?1440:0);lo=mid;hi=mid;kind="公式終了（予定）";}
 else if(start!==null&&t[1]!==null){let mins=state.logs.filter(l=>l.venue===e.venue&&l.type===e.type&&l.eventId!==e.id&&l.date<e.date).map(l=>duration(l.start,l.actualEnd)).filter(d=>d!==null&&d>=30&&d<=(e.type==="festival"?900:420)).sort((a,b)=>a-b);history=mins.length;
 let lower=t[1],upper=t[2];if(mins.length>=2){let m=(mins[Math.floor((mins.length-1)/2)]+mins[Math.floor(mins.length/2)])/2;let w=Math.min(.85,mins.length/(mins.length+2));let center=(1-w)*(lower+upper)/2+w*m;let spread=Math.max(30,(upper-lower)/2*(1-w),Math.abs(mins[Math.floor((mins.length-1)*.8)]-m),Math.abs(m-mins[Math.floor((mins.length-1)*.2)]));lower=Math.max(30,Math.floor((center-spread)/5)*5);upper=Math.ceil((center+spread)/5)*5;}lo=start+lower;hi=start+upper;mid=Math.round((lo+hi)/10)*5;kind=history>=2?"実績補正予測（"+history+"件）":"種類別予測";}
 let low=null,high=null,attKind="不明";
 if(Number.isFinite(e.attendance)&&e.attendance>0){low=high=e.attendance;attKind="入力された発表数・見込み";}
 else if(v.cap&&e.type!=="expo"&&e.type!=="other"&&e.type!=="festival"){let cap=e.type==="sports"&&v.id==="dome"?36220:v.cap;let ratio=v.id==="castle"?[.4,.85]:v.id==="dome"?[.4,.85]:[.5,.9];low=Math.round(cap*ratio[0]/100)*100;high=Math.min(cap,Math.round(cap*ratio[1]/100)*100);attKind="最大収容数を基にした仮推定";}
 let rainMode=$("rain").value, w=weather[e.date],dayRain=w?.text?.includes("雨")||w?.text?.includes("雪"), rain=rainMode==="yes"?true:rainMode==="no"?false:w?dayRain:null;
 let score=null,scoreRange=null,reason=[];
 if(low!==null&&mid!==null){let average=(low+high)/2;let scale=Math.min(75,Math.round(27*Math.log10(Math.max(1,average)/100)+5));let h=(mid%1440)/60;
 let late=h>=21||h<5?15:h>=18?7:0;
 let weekend=[0,6].includes(new Date(e.date+"T12:00:00+09:00").getUTCDay())?4:0;
 score=Math.min(100,Math.max(0,scale+late+weekend+v.access+(rain?12:0)));
 const scoreFor=(att,end,wet)=>{const hh=(end%1440)/60;return Math.min(100,Math.max(0,Math.min(75,Math.round(27*Math.log10(Math.max(1,att)/100)+5))+(hh>=21||hh<5?15:hh>=18?7:0)+weekend+v.access+(wet?12:0)));};
 const bounds=[];for(let m=lo;m<=hi;m+=5){bounds.push(scoreFor(low,m,rain===true),scoreFor(high,m,rain!==false));}bounds.push(scoreFor(low,hi,rain===true),scoreFor(high,hi,rain!==false));scoreRange=[Math.min(...bounds),Math.max(...bounds)];
 reason=["来場規模 "+scale,"終演時間 "+late,"土日 "+weekend,"会場補正 "+v.access,"雨雪 "+(rain===null?"不明／未加算":rain?12:0)];}
 const storeEvent=e.type==="other"&&e.title.includes("期間限定店舗");
 const windowStart=lo===null||storeEvent?null:lo-10,windowEnd=hi===null||storeEvent?null:hi+(e.type==="expo"?60:45);
 const confidence=mid===null||low===null?"算出不能":official!==null&&Number.isFinite(e.attendance)?"公式時刻・人数入力あり":official!==null||history>=2||Number.isFinite(e.attendance)?"一部確認／推定":"仮推定中心";
 return {e,v,lo,hi,mid,kind,history,low,high,attKind,score,reason,rain,windowStart,windowEnd,confidence,scoreRange};
}
function scoreClass(s){return s===null?"":s>=70?"high":s>=45?"medium":"low"}
function scoreLabel(s){return s===null?"不明":s>=70?"高":s>=45?"中":"低"}
function sourceLink(e){return url(e.source)||getV(e.venue).url}
function render(){
 const date=selected(), dateObj=new Date(date+"T12:00:00+09:00");
 $("dateTitle").textContent=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"long",day:"numeric",weekday:"short"}).format(dateObj);
 document.querySelectorAll("#days button").forEach(b=>{b.classList.toggle("active",Number(b.dataset.day)===day);b.setAttribute("aria-pressed",Number(b.dataset.day)===day)});
 const results=combinedEvents().filter(e=>e.date===date&&getV(e.venue)).map(predict);
 for(const r of results){r.overlaps=[...new Set(results.filter(x=>x!==r&&x.v.id!==r.v.id&&r.windowStart!==null&&x.windowStart!==null&&Math.max(r.windowStart,x.windowStart)<Math.min(r.windowEnd,x.windowEnd)).map(x=>x.v.name))];}
 const sort=$("sort").value;results.sort((a,b)=>sort==="score"?(b.score??-1)-(a.score??-1)|| (a.mid??9999)-(b.mid??9999):sort==="time"?(a.mid??9999)-(b.mid??9999):VENUES.indexOf(a.v)-VENUES.indexOf(b.v));
 const ranked=[...results].filter(r=>r.score!==null).sort((a,b)=>b.score-a.score);
 const best=ranked[0];$("count").textContent=results.length+" 件";$("highCount").textContent=results.filter(r=>r.score>=70).length+" 件";
 let unknown=VENUES.filter(v=>pendingShared(date,v.id)||(!results.some(r=>r.v.id===v.id)&&state.status[date+"|"+v.id]!==fmtDate()&&!getFreshCheck(date,v.id))).length;$("unchecked").textContent=unknown+" / 8";
 $("weatherText").textContent=weather[date]?.text|| (day===-1?"前日の天気は未取得":weatherState);
 $("weatherNote").textContent=weather[date]?"気象庁・大阪府予報 "+forecastTime:"気象庁の取得結果がない場合は補正なし";
 $("dataStatus").textContent="共有情報 "+results.filter(r=>r.e.origin==="shared").length+"件／端末登録 "+results.filter(r=>r.e.origin!=="shared").length+"件。掲載・未確認を区別します。";if($("sharedState"))refreshSharedStatus();
 $("hero").innerHTML=best?'<div><span>需要指数が最も高い会場（登録分）</span><strong>'+esc(best.v.name)+'</strong><span>帰宅客の集中予測</span></div><div class="time">'+esc(clock(best.windowStart)+"〜"+clock(best.windowEnd))+'</div>':"";
 $("eventList").innerHTML=results.length?results.map(r=>{const {e,v,lo,hi,mid,kind,score,low,high,attKind,windowStart,windowEnd}=r;
 return '<article class="event '+scoreClass(score)+'"><div class="eventtop"><div><div class="venue">'+esc(v.name)+' · '+esc(TYPES[e.type]?.[0]||"その他")+'</div><h3>'+esc(e.title)+'</h3><div class="fine">'+(e.type==="expo"||e.type==="other"?"開始 ":"開演 ")+esc(e.start||"未確認")+' ／ '+(e.origin==="shared"?"共有・公式掲載情報":e.origin==="initial"?"公式掲載を確認":"端末入力")+'</div></div><span class="score">'+(score===null?"—":score+'/100')+'</span></div><div class="eventmetrics"><div class="metric"><label>'+(e.type==="expo"||e.type==="other"?"終了・閉場":"終演予測")+'</label><b>'+esc(mid===null?"未確認":clock(mid))+'</b><small>'+esc(kind)+(lo!==null&&hi!==lo?" "+clock(lo)+"〜"+clock(hi):"")+'</small></div><div class="metric"><label>来場者数</label><b>'+esc(low===null?"不明":num(low)+(high!==low?"〜"+num(high):"")+" 人")+'</b><small>'+esc(attKind)+'</small></div><div class="metric"><label>帰宅客集中予測</label><b>'+esc(windowStart===null?"未確認":clock(windowStart)+"〜"+clock(windowEnd))+'</b><small>終演幅を含む目安</small></div><div class="metric"><label>タクシー需要</label><b>'+scoreLabel(score)+'</b><small>'+esc(r.rain===null?"雨天不明":r.rain?"雨天補正あり":"雨天補正なし")+'</small></div></div><div class="track"><div style="width:'+ (score??0)+'%"></div></div><div class="fine">'+esc(score===null?"時刻・来場者数が不足しているため採点しません。":r.reason.join(" / "))+'</div><div class="eventlinks"><a href="'+esc(sourceLink(e))+'" target="_blank" rel="noopener">公式情報</a><a href="'+esc(map(v))+'" target="_blank" rel="noopener">地図</a><button data-edit="'+esc(e.id)+'">編集</button><button data-del="'+esc(e.id)+'">削除</button></div><div class="fine">確認・登録日：'+esc(e.checkedAt||"不明")+(e.origin==="shared"&&(!sharedFresh()||e.checkedAt!==fmtDate()||pendingShared(e.date,e.venue))?' ／ ⚠ 最新確認なし':"")+'</div><div class="fine">予測根拠：'+esc(r.confidence)+(r.scoreRange?' ／ 需要指数の想定幅 '+r.scoreRange[0]+'〜'+r.scoreRange[1]+'点':"")+(r.overlaps.length?' ／ 終演帯重複：'+esc(r.overlaps.join("、")):"")+'</div></article>'}).join(""):'<div class="no-data">この日付には登録済みのイベントがありません。開催なしとは限りません。下の8会場の確認状況と公式情報を確認してください。</div>';
 $("venueList").innerHTML=VENUES.map(v=>{const n=results.filter(x=>x.v.id===v.id).length;const localChecked=state.status[date+"|"+v.id]===fmtDate(), sharedChecked=getFreshCheck(date,v.id), checked=localChecked||sharedChecked;return '<div class="venueRow"><div><strong>'+esc(v.name)+'</strong><span>'+esc(v.area)+'</span></div><div class="actions"><span class="status '+(n||checked?'ok':'')+'">'+(n?n+'件登録'+(results.some(r=>r.v.id===v.id&&r.e.origin==='shared'&&(!sharedFresh()||r.e.checkedAt!==fmtDate()||pendingShared(date,v.id)))?'（要再確認）':''):checked?'対象イベント掲載なし（確認済）':'未確認')+'</span><a href="'+esc(v.url)+'" target="_blank" rel="noopener">公式</a><a href="'+esc(map(v))+'" target="_blank" rel="noopener">地図</a>'+(!n&&!sharedChecked?'<button class="ghost" data-check="'+v.id+'">'+(localChecked?"確認取消":"掲載なしを記録")+'</button>':'')+'</div></div>'}).join("");
 const logSelected=$("logEvent").value;$("logEvent").innerHTML='<option value="">選択してください</option>'+results.map(r=>'<option value="'+esc(r.e.id)+'">'+esc(r.v.name+' '+r.e.title+' '+(r.e.start||""))+'</option>').join("");
 if([...$("logEvent").options].some(o=>o.value===logSelected))$("logEvent").value=logSelected;
 $("logList").innerHTML=state.logs.slice().reverse().map(l=>'<div class="log"><strong>'+esc(l.date+" "+getV(l.venue)?.name+" "+l.title)+'</strong><p class="fine">実終演 '+esc(l.actualEnd||"不明")+' ・乗車 '+esc(l.rides??"不明")+'件 '+esc(l.note||"")+'</p><button class="ghost" data-logdel="'+esc(l.id)+'">記録削除</button></div>').join("")||'<p class="fine">実績はまだありません。</p>';
}
function getEvent(d,origin="manual"){
 if(!d||!validDate(d.date)||!getV(d.venue)||typeof d.title!=="string"||!d.title.trim()||d.title.length>100||!TYPES[d.type])throw Error("日付・会場ID・イベント名・種類を確認してください。");
 if(d.start&&!validTime(d.start)||d.end&&!validTime(d.end))throw Error("時刻は HH:MM 形式で入力してください。");
 let att=d.attendance==null||d.attendance===""?null:Number(d.attendance);if(att!==null&&(!Number.isInteger(att)||att<1||att>200000))throw Error("来場者数を確認してください。");
 if(d.source&&!url(d.source))throw Error("出典URLを確認してください。");
 return {id:uid(),date:d.date,venue:d.venue,title:d.title.trim(),type:d.type,start:d.start||"",end:d.end||"",attendance:att,source:url(d.source)||"",checkedAt:fmtDate(),origin};
}
function upsert(e){const exists=state.events.find(x=>x.date===e.date&&x.venue===e.venue&&x.title===e.title&&x.start===e.start);if(exists)e.id=exists.id;state.events=state.events.filter(x=>x.id!==e.id);state.events.push(e);delete state.status[e.date+"|"+e.venue];}
const ef=$("eventForm");$("eventVenue").innerHTML=VENUES.map(v=>'<option value="'+v.id+'">'+esc(v.name)+'</option>').join("");ef.elements.date.value=selected();
function resetEdit(){editId=null;ef.reset();ef.elements.date.value=selected();$("saveEvent").textContent="イベントを保存";$("cancelEdit").hidden=true;}
$("days").addEventListener("click",e=>{if(e.target.dataset.day!==undefined){day=Number(e.target.dataset.day);resetEdit();render()}});
$("sort").onchange=render;$("rain").onchange=render;
ef.onsubmit=e=>{e.preventDefault();try{let item=getEvent(Object.fromEntries(new FormData(ef)));if(editId){item.id=editId;if(editId.startsWith("shared:"))hideShared(editId);state.events=state.events.filter(x=>x.id!==editId)}upsert(item);persist();resetEdit();render();toast("イベントを保存しました")}catch(err){toast(err.message)}};
$("cancelEdit").onclick=resetEdit;
document.addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;const d=b.dataset;
 if(d.edit){const ev=combinedEvents().find(x=>x.id===d.edit);if(!ev)return;editId=ev.id;for(const key of ["date","venue","title","type","start","end","attendance","source"])ef.elements[key].value=ev[key]??"";$("saveEvent").textContent="変更を保存";$("cancelEdit").hidden=false;ef.scrollIntoView({behavior:"smooth"});}
 if(d.del&&confirm("この端末上だけでイベントを非表示にしますか？")){const ev=combinedEvents().find(x=>x.id===d.del);if(ev){const key=eventKey(ev);hideShared(sharedId(ev));if(d.del.startsWith("shared:"))hideShared(d.del);state.events=state.events.filter(x=>x.id!==d.del&&eventKey(x)!==key);persist();render();}}
 if(d.check){const key=selected()+"|"+d.check;if(state.status[key])delete state.status[key];else if(confirm("公式サイトで対象日の掲載がないことを確認しましたか？ 未掲載の催しが存在する場合があります。"))state.status[key]=fmtDate();persist();render();}
 if(d.logdel&&confirm("実績を削除しますか？")){state.logs=state.logs.filter(x=>x.id!==d.logdel);persist();render();}
});
$("logForm").onsubmit=e=>{e.preventDefault();let d=Object.fromEntries(new FormData(e.target)),ev=combinedEvents().find(x=>x.id===d.eventId);if(!ev)return toast("イベントを選択してください");if(!d.actualEnd&&d.rides===""&&!d.note.trim())return toast("実績を1項目以上入力してください");state.logs.push({id:uid(),eventId:ev.id,date:ev.date,venue:ev.venue,type:ev.type,start:ev.start,title:ev.title,actualEnd:d.actualEnd||"",rides:d.rides===""?null:Number(d.rides),note:d.note});persist();e.target.reset();render();toast("実績を保存しました")};
$("importBtn").onclick=()=>{try{const parsed=JSON.parse($("jsonInput").value.trim().replace(/^\uFEFF/,""));const a=Array.isArray(parsed)?parsed:parsed?.events;if(!Array.isArray(a)||a.length>500)throw Error("イベント配列（最大500件）を指定してください");const items=a.map(d=>getEvent(d,"import"));items.forEach(upsert);persist();render();$("jsonInput").value="";toast(items.length+"件を登録しました")}catch(err){toast("取込失敗："+err.message)}};
$("jsonFile").onchange=async e=>{if(e.target.files[0])$("jsonInput").value=await e.target.files[0].text()};
$("copyPrompt").onclick=async()=>{const prompt="大阪タクシー需要ナビ用のイベントJSONを作成してください。日本時間 "+selected()+" の前日・当日・翌日を対象に、以下の公式サイトを調べ、確認できたイベントのみJSON配列にしてください。会場ID："+VENUES.map(v=>v.id+"="+v.name+" "+v.url).join("、")+"。各要素は date（YYYY-MM-DD）, venue（会場ID）, title, type（concert/classical/theater/sports/expo/other）, start（HH:MM）, end（公式終演のみHH:MM）, attendance（主催者発表人数のみ数値）, source（公式URL）。不明な時刻は空文字、人数はnull。架空のイベントは入れない。中止は除外。JSON以外は出力しない。";try{await navigator.clipboard.writeText(prompt);toast("調査依頼をコピーしました")}catch{$("jsonInput").value=prompt;toast("コピーできないため入力欄に表示しました")}};
$("exportBtn").onclick=()=>{const b=new Blob([JSON.stringify(state,null,2)],{type:"application/json"}),a=document.createElement("a");a.href=URL.createObjectURL(b);a.download="osaka-taxi-backup-"+fmtDate()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};
$("restoreBtn").onclick=async()=>{try{const f=$("restoreFile").files[0];if(!f)throw Error("バックアップを選んでください");const s=JSON.parse(await f.text());if(!Array.isArray(s.events)||!Array.isArray(s.logs)||!s.status||typeof s.status!=="object")throw Error("形式が違います");const events=s.events.map(d=>({...getEvent(d),id:typeof d.id==="string"?d.id:uid(),checkedAt:validDate(d.checkedAt)?d.checkedAt:fmtDate(),origin:d.origin==="initial"?"initial":"manual"}));const logs=s.logs.filter(l=>l&&getV(l.venue)&&validDate(l.date)&&TYPES[l.type]).map(l=>({id:uid(),eventId:String(l.eventId||""),date:l.date,venue:l.venue,type:l.type,start:validTime(l.start)?l.start:"",title:String(l.title||""),actualEnd:validTime(l.actualEnd)?l.actualEnd:"",rides:Number.isInteger(l.rides)&&l.rides>=0?l.rides:null,note:String(l.note||"").slice(0,200)}));if(!confirm("現在の記録とイベントをバックアップで置換しますか？"))return;state={events,logs,status:s.status,hiddenShared:Array.isArray(s.hiddenShared)?s.hiddenShared.filter(x=>typeof x==="string"):[]};persist();render();toast("復元しました")}catch(err){toast(err.message)}};
async function fetchWeather(){weatherState="取得中…";render();try{const r=await fetch("https://www.jma.go.jp/bosai/forecast/data/forecast/270000.json",{cache:"no-store",signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error();const data=await r.json(),series=data[0].timeSeries[0],area=series.areas.find(a=>a.area.code==="270000")||series.areas[0];if(!area||!Array.isArray(area.weathers))throw Error();weather={};series.timeDefines.forEach((t,i)=>{if(area.weathers[i])weather[t.slice(0,10)]={text:area.weathers[i].replace(/　/g," ")};});forecastTime=data[0].reportDatetime?.slice(0,16).replace("T"," ")||"";weatherState="予報対象外";}catch{weatherState="取得できません（未補正）";}render();}
$("refreshWeather").onclick=fetchWeather;
$("modelInfo").innerHTML='<p>終演：公式発表を最優先。なければライブ2〜3時間、終日音楽フェス8〜11時間（会場の閉場を示すものではない）、クラシック1.5〜2.5時間、演劇1.5〜3時間、スポーツ2〜4時間。展示会・その他は公式終了時刻がない場合は未確認。同じ会場と種類で過去の記録が2件以上あれば、標準時間と実績中央値を件数に応じて混合し、実績のばらつきも考慮します。終演帯が重なる別会場を表示しますが、重複だけで需要点を増やしません。</p><p>来場者：発表数・見込みが入力されていれば優先。なければ最大収容数の40〜85%（ドーム・大阪城）、50〜90%（その他の固定・可動客席会場）。展示会・終日フェス・種類不明は収容数による来場者推定をしません。会場構成、販売状況は未反映です。</p><p>需要指数：来場規模の対数スコア（上限75）＋夜間・土日・会場アクセス仮補正＋雨雪12点。最大100点。70以上は高、45以上は中。予測根拠（公式入力の有無・実績補正・仮推定）と、人数・終演・雨雪不明時の想定スコア幅を表示します。統計的な信頼区間ではありません。配車実績で校正されたモデルではなく、実際の客数・売上・乗車を保証しません。天気は日単位の雨雪判定。供給台数・終電・交通規制・完売情報は反映していません。</p><p>帰宅客集中：最早終演の10分前から最遅終演45分後（展示会60分後）。展示会は分散退場もあり、必ずしも閉場時に集中しません。</p>';
$("sourcesInfo").innerHTML='<p>共有データは公開されたイベント告知を確認し、催事名・開催日・時刻など最小限の事実と出典を登録しています。起動時、再表示時、イベント更新ボタンで共有データを取得します。利用者から自動取得の了承を得たとの報告がある8会場について、公式サイトの公開イベント名・日付・公表時刻のみを定期取得します。写真・宣伝文・非公開情報は取得対象外です。通常の店舗営業、期間限定店舗、明確な準備・撤去日は対象外として表示しません。情報を確認できなかった会場は未確認と表示します。共有データが取得できないときは端末に残った前回分を表示します。手入力・実績は個人端末のみに保存します。</p><ul>'+VENUES.map(v=>'<li>'+esc(v.name)+'：<a href="'+esc(v.url)+'">公式予定</a>'+(v.capacityURL?' ／ <a href="'+esc(v.capacityURL)+'">収容数 '+num(v.cap)+'人</a>':"")+(v.policy?' ／ <a href="'+esc(v.policy)+'">利用条件</a>':' ／ 自動取得了承（利用者申告）')+'</li>').join("")+'</ul><p>2026年12月29日、利用者より8施設に電話で自動取得の了承を得たとの報告。取得の了承が公開共有・商用利用まで含むかは必要に応じて施設へ確認してください。<a href="https://www.jma.go.jp/jma/kishou/info/coment.html">気象庁利用条件</a>。気象データ取得口は変更される可能性があり、失敗時は未取得表示。<a href="https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=270000">公式天気予報</a>。</p>';
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;$("install").hidden=false;});
$("install").onclick=async()=>{if(deferredInstall){await deferredInstall.prompt();deferredInstall=null;$("install").hidden=true;}};
if("serviceWorker" in navigator&&location.protocol!=="file:")navigator.serviceWorker.register("./sw.js").catch(()=>{});
$("refreshShared").onclick=async()=>{await fetchShared();toast(sharedStatus);};document.addEventListener("visibilitychange",()=>{if(!document.hidden)fetchShared();});setInterval(()=>{if(!document.hidden)fetchShared();},15*60*1000);render();fetchShared();fetchWeather();

