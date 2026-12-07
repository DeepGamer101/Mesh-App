Option Explicit

Const appUrl = "http://127.0.0.1:8000"
Dim shell, files, folder, server, launchError, attempt
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
server = files.BuildPath(folder, "mqtt_server.py")

If Not BridgeReady() Then
    On Error Resume Next
    shell.Run "pythonw.exe """ & server & """", 0, False
    launchError = Err.Number
    On Error GoTo 0
    If launchError <> 0 Then
        MsgBox "Could not start pythonw.exe. Make sure Python is available on PATH.", vbExclamation, "Mesh Link"
        WScript.Quit 1
    End If

    For attempt = 1 To 20
        WScript.Sleep 250
        If BridgeReady() Then Exit For
    Next
    If attempt > 20 Then
        MsgBox "The MQTT bridge did not start. Close any existing server on port 8000 and make sure paho-mqtt is installed.", vbExclamation, "Mesh Link"
        WScript.Quit 1
    End If
End If

CreateObject("Shell.Application").ShellExecute appUrl

Function BridgeReady()
    Dim request
    BridgeReady = False
    On Error Resume Next
    Set request = CreateObject("WinHttp.WinHttpRequest.5.1")
    request.SetTimeouts 250, 250, 250, 250
    request.SetProxy 1
    request.Open "GET", appUrl & "/api/mqtt/health", False
    request.Send
    If Err.Number = 0 Then
        If request.Status = 200 Then
            BridgeReady = InStr(request.ResponseText, """mesh-link-mqtt""") > 0
        End If
    End If
    On Error GoTo 0
End Function
