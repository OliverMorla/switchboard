; Closing Switchboard before an install, update or uninstall.
;
; electron-builder's own check kills the processes in the install folder twice and then asks you to
; close the app yourself. That fails for Switchboard: the app starts its hub again the moment the
; hub goes away, so a new Switchboard.exe keeps appearing. Here the app's main process goes first
; (it can't restart anything once it's gone), then everything else running from the install folder,
; each with its child processes (the agents in your lines). Lines come back after the update, ready
; to resume. Up to 20 rounds, half a second apart, before asking.

!macro customCheckAppRunning
  System::Call 'kernel32::GetCurrentProcessId() i .r9'
  sb_close_again:
  DetailPrint "Closing Switchboard…"
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; $$me = $9; for ($$i = 0; $$i -lt 20; $$i++) { $$ps = @(Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ProcessId -ne $$me -and $$_.ExecutablePath.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) }); if ($$ps.Count -eq 0) { exit 0 }; $$ids = @($$ps | ForEach-Object { $$_.ProcessId }); $$first = @($$ps | Where-Object { $$ids -notcontains $$_.ParentProcessId }); foreach ($$p in ($$first + $$ps)) { & taskkill.exe /PID $$p.ProcessId /T /F 2>&1 | Out-Null }; Start-Sleep -Milliseconds 500 }; exit 1"`
  Pop $0
  ${if} $0 != 0
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY sb_close_again
    Quit
  ${endIf}
!macroend
