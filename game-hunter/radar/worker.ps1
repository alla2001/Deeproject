param([long]$Universe,[int]$Port,[bool]$Launch)
$ErrorActionPreference='Stop'
# Your files live apart from the code; the signed-in Roblox name is in profile.json.
$home2 = if($env:GAME_HUNTER_HOME){$env:GAME_HUNTER_HOME}else{(Get-Location).Path}
$account = (Get-Content -Raw -LiteralPath (Join-Path $home2 'profile.json') | ConvertFrom-Json).username
if(!$account){'{"result":"unverified"}';return}
trap {
    $diagnostic = "{0:o} {1} line {2} {3}" -f (Get-Date),$Universe,$_.InvocationInfo.ScriptLineNumber,$_.Exception.GetType().Name
    Add-Content -LiteralPath (Join-Path $home2 'logs\session-worker.log') -Value $diagnostic
    break
}
$base="http://127.0.0.1:$Port/session-worker"
$source=Get-Content -Raw -LiteralPath .\radar\session_reader.ps1
. ([scriptblock]::Create($source.Substring(0,$source.IndexOf('function Find-Page')))) $Universe
function Address($d){
    if($d){return $d.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value}
}
function Find-Worker {
    foreach($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$any)){
        if($w.Current.Name -notlike 'Game Hunter sync*Chrome*'){continue}
        try {
            if(!(Test-ReaderFocus $w)){continue}
            if((Address ($w.FindFirst($tree,$documents))) -eq $base){return $w}
        } catch {continue}
    }
}
function Named($root,$name){
    if(!$root){return $null}
    $root.FindFirst($tree,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name))
}
$worker=Find-Worker
for($i=0;!$worker -and $i -lt 15;$i++){
    Start-Sleep -Milliseconds 300
    $worker=Find-Worker
}
if(!$worker){'{"result":"window"}';return}
$back=Named $worker 'Back'
if(!$back){throw 'No Back control'}
if((Address ($worker.FindFirst($tree,$documents))) -ne $base){throw 'Worker changed'}
if($Launch){
    Press (Named $worker 'Reload')
    Start-Sleep -Milliseconds 700
}
for($i=0;$i -lt 15;$i++){
    $doc=$worker.FindFirst($tree,$documents)
    if(!$doc){Start-Sleep -Milliseconds 300;continue}
    if((Address $doc) -ne $base){throw 'Worker changed'}
    $link=Named $doc "Read $Universe"
    if($link){break}
    Start-Sleep -Milliseconds 300
}
if(!$link){throw 'Missing link'}
Press $link
try {
    for($i=0;$i -lt 110;$i++){
        Start-Sleep -Milliseconds 400
        try {
            $doc=$worker.FindFirst($tree,$documents)
            if(!$doc){continue}
            if(!(Test-Page $doc)){
                if($i -gt 4){break}
                continue
            }
            $labels=@($doc.FindAll($tree,$any) | ForEach-Object {$_.Current.Name} | Where-Object {$_})
        } catch {continue}
        if($labels -match 'permission to|not authorized|do not have access|Access denied|not found|^Request failed$'){break}
        if($labels -notcontains $account){
            if($i -eq 16 -and (Test-Page $doc)){
                $reload=Named $worker 'Reload'
                if($reload){Press $reload; Start-Sleep -Milliseconds 700}
            }
            if($i -gt 40){break}
            continue
        }
        if($i -gt 24 -and $labels -notcontains 'Loading' -and $labels -notcontains 'Session browser'){break}
        if($labels -match '^1[-\u2013]\d+ of [\d,]+$' -and $labels -contains 'Session browser'){
            & ([scriptblock]::Create($source.Substring($source.IndexOf('$expected = 1'))))
            return
        }
        if($labels -contains '0-0 of 0' -and $labels -notcontains 'Loading' -and $labels -contains 'Session browser' -and $labels -contains 'Sort by session duration'){
            '{"result":"empty"}'
            return
        }
    }

} finally {
    $doc=$worker.FindFirst($tree,$documents)
    if($doc -and ((Test-Page $doc) -or (Address $doc) -match "^https://create\.roblox\.com/(dashboard/creations/experiences/$Universe(/|$)|[0-9]+-error|unauthorized|404|403)")){
        Press (Named $worker 'Back')
        for($i=0;$i -lt 12;$i++){
            Start-Sleep -Milliseconds 250
            if((Address ($worker.FindFirst($tree,$documents))) -eq $base){break}
        }
    }
}
# A collaborator can have Studio editing rights without access to diagnostics.
$doc=$worker.FindFirst($tree,$documents)
if((Address $doc) -ne $base){'{"result":"window"}';return}
$link=Named $doc "Check $Universe"
if(!$link){'{"result":"unverified"}';return}
Press $link
$result='unverified'
try {
    for($i=0;$i -lt 20;$i++){
        Start-Sleep -Milliseconds 400
        $doc=$worker.FindFirst($tree,$documents)
        if((Address $doc) -notmatch "^https://create\.roblox\.com/dashboard/creations/experiences/$Universe/overview"){continue}
        if(!$doc){continue}
        if((Named $doc 'noPermissions') -or (Named $doc 'You need permission to access this content')){
            $result='denied'
            break
        }
        $edit=Named $doc 'Edit in Studio'
        if($edit -and $edit.Current.IsEnabled -and (Named $doc $account) -and (Address $doc) -match "^https://create\.roblox\.com/dashboard/creations/experiences/$Universe/overview"){
            $result='editor'
            break
        }
        if($i -gt 7 -and (Named $doc $account)){break}
    }
} finally {
    $doc=$worker.FindFirst($tree,$documents)
    if((Address $doc) -match "^https://create\.roblox\.com/(dashboard/creations/experiences/$Universe(/|$)|[0-9]+-error|unauthorized|404|403)"){
        Press (Named $worker 'Back')
        Start-Sleep -Milliseconds 500
    }
}
@{result=$result} | ConvertTo-Json -Compress
