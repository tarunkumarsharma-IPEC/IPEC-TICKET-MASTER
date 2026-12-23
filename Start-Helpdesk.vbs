' Starts the HelpDesk quietly (no black command window); a "ready" message shows for 2 seconds.
' Used by the daily 9:00 AM task ("Helpdesk Daily Start") and by Start-Helpdesk.bat.
Set sh = CreateObject("WScript.Shell")
d = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & d & "\Start-Helpdesk-Window.ps1""", 0, False
