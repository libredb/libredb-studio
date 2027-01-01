; NSIS hooks for the LibreDB Studio desktop installer.
;
; Two processes make up a running Studio: libredb-studio-desktop.exe, the
; window, and libredb-studio-node.exe, the server it starts. The template's own
; CheckIfAppIsRunning knows only the first. The second can outlive it - the
; shell stops the server from its exit handler, but a crash or an "End task"
; never runs that handler, and Windows has no parent-death signal to fall back
; on (the Linux build uses PR_SET_PDEATHSIG for exactly this).
;
; A server left behind holds files in the install directory open, so an upgrade
; cannot overwrite them and an uninstall leaves them on disk, and it keeps the
; storage database locked against the next start.
;
; ORDER MATTERS. The template inserts this hook BEFORE CheckIfAppIsRunning, so
; closing the server first would be worse than doing nothing: the window is
; still alive, its supervisor notices within a second and starts a REPLACEMENT
; server, and the template then force-closes the window - leaving exactly the
; orphan this hook exists to prevent. So the window goes first, with /T to take
; the server it owns, and only then is any stray server closed. By the time
; CheckIfAppIsRunning runs there is nothing left for it to find.
;
; Force-closing loses nothing: on Windows the shell's own shutdown path kills
; the server too, because there is no SIGTERM to ask with. It does mean an
; interactive install over a running Studio closes it without the template's
; OK/Cancel prompt, which is the trade for never leaving a locked file.
;
; $SYSDIR\taskkill.exe, never a bare name: nsExec starts a process through
; CreateProcess, whose search order reaches the INSTALLER'S OWN DIRECTORY
; before System32 - so a taskkill.exe sitting in the user's Downloads folder
; beside the setup file would be the one that runs.
;
; Failure is ignored - the ordinary case is that no such process exists, which
; taskkill reports as an error.

!macro LibreDBCloseRunningProcesses
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "libredb-studio-desktop.exe"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "libredb-studio-node.exe"'
  Pop $0
  ; taskkill returns once termination is REQUESTED. Windows releases the image
  ; file a moment later, and the next thing the template does is overwrite
  ; exactly those files - without this pause an upgrade over a running Studio
  ; can fail with "error opening file for writing". The template's own check
  ; sleeps for the same reason, but it will find nothing to wait for now.
  Sleep 1000
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro LibreDBCloseRunningProcesses
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro LibreDBCloseRunningProcesses
!macroend
