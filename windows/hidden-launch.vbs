' Starts a command without a console window.
' Usage: wscript.exe //nologo hidden-launch.vbs [--wait] EXECUTABLE [ARGUMENTS...]
Option Explicit

Dim shell, waitForExit, startIndex, commandLine, index, exitCode

waitForExit = False
startIndex = 0
If WScript.Arguments.Count > 0 Then
    If LCase(WScript.Arguments(0)) = "--wait" Then
        waitForExit = True
        startIndex = 1
    End If
End If
If WScript.Arguments.Count - startIndex < 1 Then
    WScript.Echo "Usage: hidden-launch.vbs [--wait] EXECUTABLE [ARGUMENTS...]"
    WScript.Quit 2
End If

Set shell = CreateObject("WScript.Shell")
commandLine = Quote(WScript.Arguments(startIndex))
For index = startIndex + 1 To WScript.Arguments.Count - 1
    commandLine = commandLine & " " & Quote(WScript.Arguments(index))
Next

exitCode = 0
On Error Resume Next
If waitForExit Then
    exitCode = shell.Run(commandLine, 0, True)
Else
    shell.Run commandLine, 0, False
End If
If Err.Number <> 0 Then
    WScript.Quit 1
End If
WScript.Quit exitCode

Function Quote(value)
    ' Always quote per Windows C-runtime rules (same algorithm as
    ' ConvertTo-McpKitCommandLineArgument in service-registration.ps1):
    ' backslashes before a quote are doubled, an embedded quote is \" and
    ' trailing backslashes are doubled so the closing quote stays a delimiter.
    ' Doubling quotes ("") would merge following arguments into one.
    Dim out, i, ch, slashes
    out = """"
    slashes = 0
    For i = 1 To Len(value)
        ch = Mid(value, i, 1)
        If ch = "\" Then
            slashes = slashes + 1
        ElseIf ch = """" Then
            out = out & String(2 * slashes + 1, "\") & """"
            slashes = 0
        Else
            If slashes > 0 Then out = out & String(slashes, "\")
            slashes = 0
            out = out & ch
        End If
    Next
    If slashes > 0 Then out = out & String(2 * slashes, "\")
    Quote = out & """"
End Function
