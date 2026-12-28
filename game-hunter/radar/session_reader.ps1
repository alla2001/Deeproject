param([long]$Universe)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$tree = [System.Windows.Automation.TreeScope]::Descendants
$any = [System.Windows.Automation.Condition]::TrueCondition
$documents = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
function Test-Page($doc) {
    $url = $doc.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
    return $url -match "^https://create\.roblox\.com/dashboard/creations/experiences/$Universe/observability/client-sessions/?([?#]|$)"
}
Add-Type 'using System; using System.Runtime.InteropServices; public static class ReaderFocus { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }'
function Test-ReaderFocus($window){
    if(!$window){return $false}
    $handle=[intptr]$window.Current.NativeWindowHandle
    return $handle -ne [intptr]::Zero -and [ReaderFocus]::GetForegroundWindow() -eq $handle
}
function Press($el){
    $action=$el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    if(!(Test-ReaderFocus $worker)){throw 'Switched away from the sync window'}
    $action.Invoke()
}
function Find-Page {
    foreach($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$any)){
        if($w.Current.ClassName -ne 'Chrome_WidgetWin_1' -or $w.Current.Name -notmatch 'Sessions|Creator Dashboard'){continue}
        try {
            if(!(Test-ReaderFocus $w)){continue}
            $d = $w.FindFirst($tree,$documents)
            if($d -and (Test-Page $d) -and $d.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value.EndsWith("?breakdown=Platform")){
                $labels = $d.FindAll($tree,$any) | ForEach-Object {$_.Current.Name}
                if($labels -match '^1[-\u2013]\d+ of [\d,]+$'){$script:manualWindow=$w; return $d}
            }
        } catch {continue}
    }
}
for($i=0;$i -lt 75;$i++){
    $doc = Find-Page
    if($doc){break}
    Start-Sleep -Milliseconds 400
}
$worker=$script:manualWindow
if(!$doc){throw 'Open the Sessions tab in Chrome'}
$expected = 1
$tries = 0
while($expected -le 500) {
    if(!(Test-ReaderFocus $worker)){throw 'Switched away from the sync window'}
    if(!(Test-Page $doc)){throw 'Page changed'}
    $els = $doc.FindAll($tree,$any)
    $names = @($els | ForEach-Object {$_.Current.Name} | Where-Object {$_})
    $range = $names -match '^\d+[-\u2013]\d+ of [\d,]+$' | Select-Object -First 1
    if($range -eq $prior -or !$range -or $range -notmatch '^(\d+)[-\u2013](\d+) of ([\d,]+)$' -or [int]$Matches[1] -lt $expected){
        if(++$tries -gt 35){throw 'No session table'}
        if($tries -eq 8 -and $range -eq $prior -and $next -and (Test-Page $doc)){
            Press $next
        }
        Start-Sleep -Milliseconds 300
        continue
    }
    $prior = $range; $first = [int]$Matches[1]
    $last = [int]$Matches[2]
    $total = [int]($Matches[3] -replace ',','')
    if($first -gt $expected){
        if($expected -ne 1){throw 'Unexpected pagination'}
        $button = 'Previous page'
    } else {
        if($names -notcontains 'Last 1 day'){throw 'Select Last 1 day'}
        $available = $total
        $hint = $names -match '^Table shows' | Select-Object -First 1
        if($hint -match 'out of ([\d,]+)(\+?) available'){
            $available = [int]($Matches[1] -replace ',','')
            if($Matches[2]){$available = "$available+"}
        }
        $rows = @()
        for($j=1;$j -lt $names.Count-5;$j++){
            if($names[$j] -match '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){
                $rows += ,@($names[$j-1],$names[$j],$names[$j+1],$names[$j+2],$names[$j+4],$names[$j+7])
            }
        }
        if(!(Test-Page $doc)){throw 'Page changed'}
        @{first=$first;last=$last;total=$total;available=$available;rows=$rows} | ConvertTo-Json -Depth 4 -Compress
        if($last -ge $total){break}
        $expected = $last+1
        $button = 'Next page'
    }
    $tries = 0
    $next = $els | Where-Object {$_.Current.Name -eq $button} | Select-Object -First 1
    if(!$next -or !(Test-Page $doc)){throw 'Missing navigation'}
    Press $next
    Start-Sleep -Milliseconds 180
}



