' Runs a PowerShell script from this folder without a window: wscript run-hidden.vbs <script.ps1>
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -File """ & d & "\" & WScript.Arguments(0) & """", 0, False
