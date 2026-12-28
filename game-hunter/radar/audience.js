// First-session distribution. Never infer returns from marginal retention.
const fitTab='Audience fit', colors=['#bc9dff','#55dbc1','#f6af75','#72b6ff','#f593bc','#c5d97b']
columns[fitTab]=['title','signal','n','capped','average','s1','s5','s10','s20','s30','depth','return10','source','period']
Object.assign(labels,{signal:'S10 signal',n:'Sample',capped:'30m cap',average:'Avg min',s1:'S1',s5:'S5',s10:'S10',s20:'S20',s30:'S30',depth:'S30 / S10',return10:'D1 of S10'})
let avgGoal=Number(localStorage.getItem('ghAvgGoal'))||0
let returnGoal=Number(localStorage.getItem('ghD1Goal'))||0
let target=Number(localStorage.getItem('ghFitTarget'))||20
const hiddenLines=new Set()
function fitData(g){
 const complete=s=>s&&[1,5,10,20,30].every(m=>s.reached[m]!=null&&s.eligible[m]>0)
 const mode=view===fitTab?$('curveSource').value:'auto'
 const fallback=!complete(g.officialFit)&&complete(g.fit)?g.fit:(g.officialFit||g.fit)
 const best=complete(g.durationFit)?g.durationFit:complete(fallback)?fallback:g.browserFit||g.durationFit||fallback
 const f=mode==='browser'?g.browserFit:mode==='sessions'?g.durationFit:mode==='official'?g.officialFit:mode==='analytica'?g.fit:best
 if(!f||!f.reached.slice(1).some(v=>v!=null)){
  const status={queued:'Queued',reading:'Reading Chrome',unverified:'Access unverified',denied:'Permission required',editor:'Edit access only',empty:'No recent sessions',failed:'Import failed',window:'Sync interrupted',imported:'Awaiting 35m sample'}
  return {source:null,period:null,signal:['auto','browser'].includes(mode)?status[g.importState]||'No curve':'No curve'}
 }
 const rate=m=>f.eligible[m]>0&&f.reached[m]!=null?f.reached[m]/f.eligible[m]:null
 const n=f.eligible[0],d=f.d1S10,depth=f.from10??(rate(10)>0&&rate(30)!=null?rate(30)/rate(10):null)
 const out={curve:f,source:f.source,n,period:f.browser?'Chrome · '+date(f.stamp):f.first?f.first+' – '+f.last:f.days+'d to '+f.last,average:f.avg,depth,return10:d?.eligible?d.returned/d.eligible:null}
 for(const m of [1,5,10,20,30])out['s'+m]=rate(m)
 // Trapezoidal area under the minute survival curve, capped at 30m.
 const curve=Array.from({length:31},(_,i)=>rate(i))
 if(f.capped!=null)out.capped=f.capped
 else if(curve.every(v=>v!=null))out.capped=curve.reduce((acc,x,i)=>i?acc+(curve[i-1]+x)/2:0,0)
 const size=f.eligible[10],p=out.s10,z=1.96
 if(size&&p!=null){
  const c=p+z*z/(2*size),w=z*Math.sqrt(p*(1-p)/size+z*z/(4*size*size)),b=1+z*z/size
  out.lo=(c-w)/b
  out.hi=(c+w)/b
 }
 out.signal=out.s10==null?'No S10':Math.min(size,f.eligible[30]||0)<500?'Collecting':out.lo>target/100?'Above target':out.hi<target/100?'Below target':'Inconclusive'
 if(out.signal==='Above target'){
  if(returnGoal&&d?.eligible&&out.return10<returnGoal/100)out.signal='Test replay'
  else if(avgGoal&&out.capped!=null)out.signal=out.capped<avgGoal?'Test onboarding':'Prioritize'
 }
 return out
}
// Studio heuristics, independent of the adjustable S10 experiment target.
const audienceTypes={broad:'Broad appeal',niche:'Potential niche',shallow:'Shallow appeal',weak:'Weak fit',unknown:'Unproven'}
const tagRules='These are studio rules for first sessions and browser samples. Broad appeal requires 30% at 10 minutes, 12% at 20 and 5% at 30. Potential niche requires either 20%, 8% and 3%, or 5% at 20 minutes, 2% at 30 and a 30-to-10 minute ratio of 15% or more. Otherwise, reaching 20% at 10 minutes means shallow appeal. Lower results mean weak fit. First-session tags require 500 eligible new players. Browser tags are provisional from 100 eligible sessions because repeat visits count. Missing checkpoints remain unproven. The adjustable S10 goal controls only the separate S10 signal.'
function audienceTag(f){
 const {curve,s10,s20,s30,depth}=f
 let key='unknown',why='No first-session curve is available.'
 const minimum=curve?.browser?100:500
 if(curve){
  const n=Math.min(...[10,20,30].map(m=>curve.eligible[m]??0))
  if(n<minimum)why=fmt(n)+' eligible at the least observed checkpoint. Wait for '+minimum+' before classifying.'
  else if([s10,s20,s30].some(v=>v==null))why='Missing '+[10,20,30].filter(m=>f['s'+m]==null).map(m=>'S'+m).join(', ')+'. Missing data stays unclassified.'
  else{
   if(s10>=.30&&s20>=.12&&s30>=.05){
    key='broad';why='Strong reach and sustained play. Test whether this holds with more traffic.'
   }else if((s10>=.20&&s20>=.08&&s30>=.03)||(s20>=.05&&s30>=.02&&depth>=.15)){
    key='niche';why='A smaller audience stays for long sessions. Test targeting and how quickly new players find the core activity.'
   }else if(s10>=.20){
    key='shallow';why='Good initial reach, then a steep falloff. Test a new objective around minute 10.'
   }else{
    key='weak';why='Both reach and longer play fall short of the studio targets. Test the core mechanic and onboarding before scaling.'
   }
   why+=' S10 '+pct(s10)+' / S20 '+pct(s20)+' / S30 '+pct(s30)+' / S30 to S10 '+pct(depth)+'.'
  }
  if(f.source)why+=' '+f.source+' · '+f.period
  if(curve.browser){
   const sample='Chrome · '+fmt(n)+' sessions'
   const audience=audienceTypes[key]+(key==='unknown'?'':' · provisional')
   return {audience,tagKey:key,tagSample:sample,tagWhy:sample+'. Repeat visits count. '+why}
  }
 }
 return {audience:audienceTypes[key],tagKey:key,tagWhy:why}
}
function badge(g){
 return '<span class="aud-tag '+g.tagKey+'" title="'+esc(g.tagWhy)+'">'+esc(g.audience)+'</span>'+(g.tagSample?'<small>'+esc(g.tagSample)+'</small>':'')
}
labels.audience='Audience fit'
for(const [key,label] of Object.entries(audienceTypes))$('audFilter').add(new Option(label,key))
$('audFilter').onchange=render

function fitChart(list){
 const X=m=>47+28*m,Y=r=>214-196*r
 let svg='<svg class="fit-plot" viewBox="0 0 913 245" style="width:100%;min-width:530px" role="img" aria-label="Share of sample still playing by minute">'
 for(let t of [0,.25,.5,.75,1])svg+='<path stroke="#353544" d="M47 '+Y(t)+'h840"/><text fill="#9ca2b9" x="2" y="'+(Y(t)+4)+'">'+t*100+'%</text>'
 for(let m of [0,1,5,10,15,20,25,30])svg+='<text fill="#acb1c8" x="'+X(m)+'" y="237" text-anchor="middle">'+m+'m</text>'
 svg+='<path d="M327 18V214" stroke="#79718c" stroke-dasharray="4 4"/><circle cx="327" cy="'+Y(target/100)+'" r="6" fill="none" stroke="white"><title>S10 target '+target+'%</title></circle>'
 list.forEach((g,i)=>{
  if(hiddenLines.has(g.id)&&list.length>1)return
  const f=g.curve,col=colors[i%colors.length]
  let path='',pen='M',points=''
  for(let m=0;m<=30;m++){
   let h=f.reached[m],n=f.eligible[m]
   if(!n||h==null){pen='M';continue}
   let x=X(m),y=Y(h/n)
   path+=pen+x+' '+y;pen='L'
   if([1,5,10,20,30].includes(m))points+='<circle cx="'+x+'" cy="'+y+'" r="1.9" fill="'+col+'"/>'
  }
  const info={title:g.title,period:g.period,source:f.source,color:col,h:f.reached,n:f.eligible}
  svg+='<g class="fit-series" data-id="'+g.id+'" data-series="'+esc(JSON.stringify(info))+'"><path stroke="'+col+'" fill="none" vector-effect="non-scaling-stroke" stroke-width="1.5" d="'+path+'"/>'+points+'</g>'
 })
 return '<div class="fit-wrap"><div class="scroll">'+svg+'<g class="fit-guide"></g></svg></div><div class="fit-tip" role="tooltip" hidden></div></div>'
}
// Use chart coordinates so the pointer can land between samples.
function inspectFit(svg,event){
 const pt=new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse())
 if(pt.x<40||pt.x>895||pt.y<10||pt.y>222)return clearFit(svg)
 const minute=Math.max(0,Math.min(30,Math.round((pt.x-47)/28)))
 const series=svg.fitSeries??=Array.from(svg.querySelectorAll('.fit-series'),node=>({node,...JSON.parse(node.dataset.series)}))
 const available=[]
 for(const s of series){
  const rate=i=>s.n[i]&&s.h[i]!=null?s.h[i]/s.n[i]:null
  const value=rate(minute)
  if(value==null)continue
  const dx=(pt.x-47)/28-minute,next=rate(minute+Math.sign(dx))
  const near=value+Math.abs(dx)*((next??value)-value)
  available.push({...s,value,y:214-value*196,distance:Math.abs(pt.y-(214-near*196)),prev:rate(minute-1)})
 }
 available.sort((a,b)=>a.distance-b.distance)
 if(!available.length)return clearFit(svg)
 const best=available[0],x=47+minute*28
 const tip=svg.closest('.fit-wrap').querySelector('.fit-tip')
 const key=minute+'-'+best.node.dataset.id
 if(svg.dataset.focus!==key){
  svg.dataset.focus=key
  for(const s of series)s.node.style.opacity=s.node===best.node?1:.32
  svg.querySelector('.fit-guide').innerHTML='<path stroke="#d4d6ef" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" d="M'+x+' 18V214"/><circle cx="'+x+'" cy="'+best.y+'" r="4" fill="'+best.color+'" stroke="#11131e" stroke-width="1.5"/>'
  const change=best.prev==null?'': ' '+((best.value-best.prev)*100).toFixed(1)+' percentage points vs prior minute'
  tip.innerHTML='<small>MINUTE '+minute+' &nbsp; &middot; &nbsp; '+esc(best.source)+'</small><div class="fit-name"><strong style="color:'+best.color+'">'+esc(best.title)+'</strong><b>'+pct(best.value)+'</b></div><div>'+fmt(best.h[minute])+' of '+fmt(best.n[minute])+' players</div><small>'+esc(best.period)+'</small>'+
   (best.prev==null?'':'<small>'+change.trim()+'</small>')+
   (available.length>1?'<div class="fit-near">Nearby curves at '+minute+'m</div>'+available.filter(s=>s.node!==best.node).sort((a,b)=>Math.abs(a.value-best.value)-Math.abs(b.value-best.value)).slice(0,3).map(s=>'<div class="fit-name"><span style="color:'+s.color+'">'+esc(s.title)+'</span><b>'+pct(s.value)+'</b></div>').join(''):'')
  tip.hidden=false
 }
 const w=tip.offsetWidth,h=tip.offsetHeight
 const left=event.clientX+20+w<innerWidth-8?event.clientX+20:event.clientX-w-20
 tip.style.left=Math.max(8,Math.min(innerWidth-w-8,left))+'px'
 tip.style.top=Math.max(8,Math.min(innerHeight-h-8,event.clientY-h/2))+'px'
}
function clearFit(svg){
 if(!svg.dataset.focus)return
 delete svg.dataset.focus
 svg.querySelector('.fit-guide').replaceChildren()
 svg.closest('.fit-wrap').querySelector('.fit-tip').hidden=true
 for(const s of svg.fitSeries)s.node.style.opacity=''
}
document.addEventListener('pointermove',e=>{
 if(e.target.matches('svg.fit-plot'))inspectFit(e.target,e)
})
document.addEventListener('pointerout',e=>{
 if(e.target.matches('svg.fit-plot'))clearFit(e.target)
})
document.addEventListener('scroll',()=>document.querySelectorAll('.fit-plot[data-focus]').forEach(clearFit),true)

$('curveSource').onchange=render
function fitPanel(){
 $('sourceBar').style.display=view===fitTab?'flex':'none'
 $('durationStatus').textContent=data.durations||''
 const el=$('fitpanel')
 el.hidden=view!==fitTab
 if(el.hidden)return
 const games=rows.filter(g=>g.curve)
 el.innerHTML='<div class="flex"><div><h2>Session survival</h2><p>'+games.length+' of '+rows.length+' games have curves. S10 is the share reaching 10 minutes. Chrome rows include repeat visits and use completed-session averages. Other curves measure new players.</p></div><label>S10 target <input type="number" style="width:78px;padding:5px" id="goal" min="1" max="99" value="'+target+'"> %</label></div>'+
 (games.length?'<div class="tools" style="margin:14px 0">'+games.map((g,i)=>'<button data-line="'+g.id+'" aria-pressed="'+!hiddenLines.has(g.id)+'" style="font-size:13px;color:'+colors[i%colors.length]+';opacity:'+(hiddenLines.has(g.id)&&games.length>1 ? .5 : 1)+'">'+esc(g.title)+' · '+pct(g.s10)+'</button>').join('')+'</div>'+fitChart(games):'<p>No curves available for this selection yet.</p>')+
 '<details><summary>Evaluation settings & definitions</summary><p>'+esc(tagRules)+'</p><div class="tools"><label>30-minute capped mean goal <input id="avgGoal" type="number" min="0" max="30" step="0.1" style="width:85px" value="'+avgGoal+'"> min</label><label>D1 of S10 goal <input type="number" id="returnGoal" min="0" max="100" style="width:85px" value="'+returnGoal+'"> %</label></div><p>Zero turns off a goal. The 30m cap uses observed session durations capped at 30 minutes when available. Checkpoint reports estimate it from the area under the curve. Avg first uses reported first-session lengths where available. Above-target games below your capped mean suggest testing onboarding or audience fit. If both targets clear, prioritize further testing. Low measured D1 among S10 suggests testing replay incentives. Missing D1 stays unknown.</p></details>'+
 '<p>Provisional Chrome tags start at 100 sessions. The separate S10 signal needs 500 eligible observations. Above or below requires the 95% interval to clear your target. The default 20% is a hypothesis. Compare similar traffic sources and dates.</p>'
 for(const [key,store,max] of [['avgGoal','ghAvgGoal',30],['returnGoal','ghD1Goal',100]]){
  $(key).onchange=e=>{
   const v=Math.min(max,Math.max(0,Number(e.target.value)||0))
   localStorage.setItem(store,v)
   if(key==='avgGoal')avgGoal=v;else returnGoal=v
   render()
   $('fitpanel').querySelector('details').open=true
  }
 }
 $('goal').onchange=e=>{target=Math.round(Math.max(1,Math.min(99,+e.target.value||20)));localStorage.setItem('ghFitTarget',target);render()}
}
function fitDetail(g){
 const row={...g,...fitData(g)},f=row.curve
 if(!f)return '<p>'+esc(row.signal)+'</p>'
 const more=f.d1S10?.eligible?fmt(f.d1S10.returned)+' of '+fmt(f.d1S10.eligible)+' returned on the next UTC day':'Requires a linked next-day session for each 10-minute player. Overall D1 cannot substitute.'
 const action={'Test onboarding':'Test a better first minute or a better matching audience.','Test replay':'Test new reasons to return. Check the size of the returning cohort first.',Prioritize:'The S10 signal and capped mean clear your goals. Check replay and traffic mix before scaling.','Below target':'Test the first satisfying action and where players leave before minute 10.','Above target':'Test whether reaching the core action sooner increases the size of this audience. Check later survival and returns before scaling.','Collecting':'Wait for 500 eligible observations before judging the tail.','Inconclusive':'The interval includes your target. Collect more comparable traffic.'}[row.signal]||'Missing 10-minute data.'
 return '<h3>Audience fit · '+esc(row.signal)+'</h3><p>'+esc(row.source)+' · '+esc(row.period)+' · '+fmt(row.n)+(f.browser?' sessions':' new players')+'</p>'+fitChart([row])+
 table(['Checkpoint','Reached','Eligible','Share'],[1,5,10,20,30].map(m=>['S'+m,fmt(f.reached[m]),fmt(f.eligible[m]),pct(row['s'+m])]))+
 '<p>S10 interval '+pct(row.lo)+' – '+pct(row.hi)+' · '+esc(action)+'</p><p><b>30 min / 10 min</b> '+pct(row.depth)+(f.eligible[30]!==f.eligible[10]?' · Ratio of shares with different observation windows.':'')+'</p><p><b>D1 among S10</b> '+pct(row.return10)+' · '+more+'</p>'
}


