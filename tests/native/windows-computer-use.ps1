param(
 [string]$Node=(Get-Command node.exe -ErrorAction Stop).Source,
 [string]$Entry='',
 [switch]$DirectExecutable
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$sourceRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if(!$Entry){$Entry=Join-Path $sourceRoot 'native/windows-computer-use/entry.mjs'}
$Entry=[IO.Path]::GetFullPath($Entry)
$scratch=Join-Path $env:TEMP ('CodexDeckCU-'+[Guid]::NewGuid().ToString('N'))
New-Item -Type Directory $scratch|Out-Null
$appId='CodexDeck.NativeFixture.'+[Guid]::NewGuid().ToString('N')
$shortcutPath=Join-Path ([Environment]::GetFolderPath('Programs')) ($appId+'.lnk')
$fixturePath=Join-Path $scratch 'DeckFixtureNext.exe'
$fixtureSource=Join-Path $scratch 'Fixture.cs'
$fixture=(Get-Content (Join-Path $PSScriptRoot 'windows-computer-use-fixture.cs') -Raw).Replace('CodexDeck.NativeFixture.Test',$appId)
[IO.File]::WriteAllText($fixtureSource,$fixture)
Add-Type -Path (Join-Path $PSScriptRoot 'windows-computer-use-tools.cs')
$runner=$null
try {
 & "$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /t:winexe /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:$fixturePath $fixtureSource
 if($LASTEXITCODE){throw 'Fixture compilation failed'}
 if(!$DirectExecutable){
  $shell=New-Object -ComObject WScript.Shell
  $shortcut=$shell.CreateShortcut($shortcutPath)
  $shortcut.TargetPath=$fixturePath
  $shortcut.Description='Temporary Codex Deck computer-use test fixture'
  $shortcut.Save()
  [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut)|Out-Null
  [Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)|Out-Null
  [DeckNativeTest]::SetShortcutAppId($shortcutPath,$appId)
  Start-Sleep -Seconds 4
 }
 $selector=if($DirectExecutable){$fixturePath}else{$appId}
 $arguments=@(('"'+(Join-Path $PSScriptRoot 'windows-computer-use.cjs')+'"'),('"'+$Entry+'"'),('"'+$fixturePath+'"'),('"'+$selector+'"'))
 $runner=Start-Process $Node -ArgumentList $arguments -WindowStyle Hidden -RedirectStandardOutput "$scratch/result.log" -RedirectStandardError "$scratch/result.err" -PassThru
 $deadline=[DateTime]::UtcNow.AddMinutes(3)
 $approved=0;$denied=0
 while(!$runner.HasExited -and [DateTime]::UtcNow -lt $deadline){
  Start-Sleep -Milliseconds 100
  foreach($native in (Get-Process 'codex-deck-cu' -ErrorAction SilentlyContinue)){
   # The exact random fixture path must be displayed in this local native dialog.
   # No other app's consent can be approved by this test.
   $button=if(Test-Path "$scratch/cu-deny-phase"){'Deny'}elseif(Test-Path "$scratch/cu-once-phase"){'Allow once'}else{'Always allow'}
   if([DeckNativeTest]::Confirm($native.Id,$fixturePath,$button)){
    if($button -eq 'Deny'){$denied++}else{$approved++}
   }
  }
 }
 if(!$runner.WaitForExit(2000)){throw 'Native test timed out'}
 Get-Content "$scratch/result.log","$scratch/result.err" -Encoding UTF8
 if($runner.ExitCode -or $approved -ne 3 -or $denied -ne 1){throw 'Native test failed'}
 Write-Host 'Native Windows tests passed. Artifacts' $scratch
} finally {
 if($runner -and !$runner.HasExited){taskkill.exe /PID $runner.Id /T /F|Out-Null}
 Get-CimInstance Win32_Process -Filter "Name='DeckFixtureNext.exe'" |Where-Object {$_.ExecutablePath -eq $fixturePath}|ForEach-Object {Stop-Process -Id $_.ProcessId -Force}
 if(Test-Path $shortcutPath){Remove-Item -LiteralPath $shortcutPath}
 # Revoke only the decisions made for this randomly located fixture.
 $saved=& $Node $Entry permissions |ConvertFrom-Json
 foreach($permission in $saved){if($permission.path -eq $fixturePath){& $Node $Entry revoke $permission.id|Out-Null}}
}
