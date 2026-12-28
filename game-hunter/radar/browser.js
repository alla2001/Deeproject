let sessionTimer
const gamePicker=$('sessionGame'), importButton=$('readBrowser')
function sessionChoices(){
 syncChoices()
 const games=data.games.filter(owned).sort((a,b)=>(b.ccu||0)-(a.ccu||0))
 const previous=gamePicker.value, current=previous||new URLSearchParams(location.search).get('game')||localStorage.getItem('sessionGame')
 gamePicker.replaceChildren(...games.map(g=>new Option(g.title||g.name,g.id)))
 if(games.some(g=>String(g.id)===current))gamePicker.value=current
 if(previous!==gamePicker.value && $('browser').open)readReport()
}
function sessionRow(group){
 const vals=group.counts.map(([hits,n])=>n?hits/n:null)
 const [,,s10,s20,s30]=vals,depth=s10?s30/s10:null
 const eligible=Object.fromEntries([1,5,10,20,30].map((m,i)=>[m,group.counts[i][1]]))
 const tag=audienceTag({curve:{eligible,browser:true},s10,s20,s30,depth})
 return '<tr><td>'+esc(group.label)+'</td><td>'+group.n+'</td><td title="'+group.ended+' completed">'+min(group.avg)+'</td>'+
 vals.map((v,i)=>'<td title="'+group.counts[i].join(' / ')+'">'+pct(v)+'</td>').join('')+
 '<td>'+pct(depth)+'</td><td>'+badge(tag)+'</td></tr>'
}
function displayReport(r){
 if(!r.meta)return '<p>No browser import yet for this game.</p>'
 const [stamp,count,available,skipped,shown]=r.meta
 return '<p>Last import · '+date(stamp)+' · '+fmt(count)+' distinct sessions from '+fmt(shown)+' displayed / '+fmt(available)+' available · '+skipped+' unreadable</p>'+
 '<p>Rolling 24 hours at import · '+r.total+' unique sessions · '+r.recent+' started less than 35 minutes ago and are excluded · '+r.active+' active or unresolved in the older sample.</p>'+
 '<div class="scroll"><table><thead><tr>'+['Sample','Sessions','Ended avg','S1','S5','S10','S20','S30','S30 / S10','Indicative fit'].map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+r.groups.map(sessionRow).join('')+'</tbody></table></div>'+
 '<p>Hover over percentages for counts. Active sessions count only at milestones already reached. Averages cover completed sessions. Roblox rounds displayed durations.</p>'+
 '<p>Includes returning players and possibly separate place visits after teleports. Version numbers can overlap across places. Provisional tags start at 100 eligible sessions. Reimport to update active visits and extend coverage.</p>'
}
async function readReport(){
 clearTimeout(sessionTimer)
 const id=gamePicker.value
 if(!id)return
 try{
  const res=await fetch('/api/portfolio/browser?id='+id,{cache:'no-store'})
  if(!res.ok)throw Error()
  const r=await res.json()
  if(id!==gamePicker.value)return
  $('readStatus').textContent=r.job.id==id?r.job.message:r.job.running?'Another game is importing…':''
  importButton.disabled=!!r.job.running
  $('sessionReport').innerHTML=displayReport(r)
  if(r.job.running)sessionTimer=setTimeout(readReport,1200)
 }catch{
  $('readStatus').textContent='Could not reach the local session reader.'
  importButton.disabled=false
 }
}
gamePicker.onchange=()=>{
 localStorage.setItem('sessionGame',gamePicker.value)
 $('sessionReport').replaceChildren()
 readReport()
}
importButton.onclick=async()=>{
 const id=gamePicker.value
 if(!id)return
 importButton.disabled=true
 window.open('https://create.roblox.com/dashboard/creations/experiences/'+id+'/observability/client-sessions?breakdown=Platform','_blank','popup,noopener,width=1140,height=820')
 $('readStatus').textContent='Starting import…'
 try{
  const res=await fetch('/api/portfolio/browser?id='+id,{method:'POST'})
  if(!res.ok)throw Error()
  readReport()
 }catch{
  importButton.disabled=false
  $('readStatus').textContent='Unable to start the import.'
 }
}
$('browserLink').onclick=()=>{$('browser').open=true}
$('browser').ontoggle=()=>{if($('browser').open)readReport()}
if(location.hash==='#browser')$('browser').open=true
let scheduleTimer,choiceKey,autoRunning=false,autoEnabled=true,previousResults={}
function syncChoices(){
 const body={included:[...included],removed:[...removed]}
 const key=JSON.stringify(body)
 if(choiceKey===key)return
 if(choiceKey||included.size||removed.size)refreshSchedule(body)
 choiceKey=key
}
async function refreshSchedule(body){
 clearTimeout(scheduleTimer)
 try{
  const response=await fetch('/api/portfolio/schedule',body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'})
  if(!response.ok)throw Error()
  const s=await response.json()
  const results=Object.values(s.results||{})
  if($('browser').open && previousResults[gamePicker.value]!==s.results?.[gamePicker.value])readReport()
  previousResults=s.results||{}
  if(autoRunning&&!s.running&&$('browser').open)readReport()
  autoRunning=s.running
  autoEnabled=s.enabled
  $('pauseSync').textContent=s.enabled?'Pause sync':'Resume sync'
  $('runSync').disabled=s.running||!s.enabled
  $('syncInfo').textContent=(s.enabled?s.message:s.running?'Pausing after this game':'Paused')+(s.enabled&&s.next?(s.running&&s.next*1000<Date.now()?' · Next after this pass':' · Next '+date(s.next)):'')
  const count=k=>results.filter(x=>x===k).length
  $('syncResults').textContent=(s.groups==null?'Scanning groups':s.groups+' groups')+' · '+count('imported')+' imported · '+count('empty')+' empty · '+count('editor')+' edit access · '+count('unverified')+' unverified · '+(count('failed')+count('window'))+' interrupted'
  if(count('denied'))$('syncResults').textContent+=' · '+count('denied')+' permission required'
  const outcomes={imported:'Imported',empty:'No sessions today',editor:'Edit access only confirmed',unverified:'Access unverified',denied:'Overview permission required',failed:'Import failed',window:'Window unavailable'}
  const byId=new Map((data?.games||[]).map(g=>[String(g.id),g.title||g.name]))
  $('syncGames').innerHTML=Object.entries(previousResults).map(([id,result])=>'<div>'+esc(byId.get(id)||id)+' · '+esc(outcomes[result]||result)+'</div>').join('')
 }catch{$('syncInfo').textContent='Sync status unavailable'}
 clearTimeout(scheduleTimer)
 scheduleTimer=setTimeout(refreshSchedule,autoRunning?3500:15000)
}
$('pauseSync').onclick=()=>refreshSchedule({enabled:!autoEnabled})
$('runSync').onclick=()=>refreshSchedule({enabled:true})
refreshSchedule()

