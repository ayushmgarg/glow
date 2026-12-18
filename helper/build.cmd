@echo off
rem Builds GlowHelper.exe next to this file, using the C# compiler included in Windows.
setlocal
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
"%CSC%" /nologo /target:winexe /optimize+ /out:"%~dp0GlowHelper.exe" ^
  /win32icon:"%~dp0glow.ico" /win32manifest:"%~dp0app.manifest" ^
  /r:System.Management.dll /r:System.Web.Extensions.dll "%~dp0GlowHelper.cs"
if errorlevel 1 (
  echo Build failed.
  exit /b 1
)
echo Built "%~dp0GlowHelper.exe"
