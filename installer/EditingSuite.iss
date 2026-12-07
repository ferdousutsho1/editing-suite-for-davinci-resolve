; Editing Suite installer (Inno Setup 6). Build it with scripts\build-installer.ps1, which passes
; the version: ISCC /DAppVersion=x.y.z installer\EditingSuite.iss
; The installer never closes Resolve and never touches user data (%APPDATA% / %LOCALAPPDATA%\EditingSuite).

#ifndef AppVersion
  #error Pass the version: ISCC /DAppVersion=x.y.z installer\EditingSuite.iss
#endif

[Setup]
; Fixed for the life of the product: scripts\install.ps1 looks up the same id in the Uninstall registry key.
AppId={{F1361532-46DD-49F3-BC16-C0DD3F5AA5CA}
AppName=Editing Suite
AppVersion={#AppVersion}
AppVerName=Editing Suite {#AppVersion}
AppPublisher=Ferdous Utsho
VersionInfoVersion={#AppVersion}
PrivilegesRequired=admin
CloseApplications=no
RestartApplications=no
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
DefaultDirName={commonappdata}\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve
; Keep unins000.exe/.dat out of the plugin folder Resolve scans.
UninstallFilesDir={autopf}\Editing Suite
UninstallDisplayName=Editing Suite for DaVinci Resolve
OutputDir=..\dist
OutputBaseFilename=EditingSuite-Setup-{#AppVersion}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Files]
; WorkflowIntegration.node is never shipped: [Code] copies it from Resolve's sample plugin after install.
Source: "..\plugin\*"; DestDir: "{app}"; Excludes: "\ui\dev,\ui\preview.html,\WorkflowIntegration.node"; Flags: recursesubdirs ignoreversion

[Run]
; Shown on the finish page only when ffmpeg.exe isn't on PATH. nowait = ewNoWait; the cmd window stays visible.
Filename: "{cmd}"; Parameters: "/c winget install --id Gyan.FFmpeg -e & pause"; Description: "Install ffmpeg (needed for previews and conversions)"; Flags: postinstall nowait runasoriginaluser skipifsilent; Check: FfmpegMissing

[Messages]
FinishedLabel=Setup has finished installing [name].%n%nRestart DaVinci Resolve, or close and reopen Workspace › Workflow Integrations › Editing Suite.
FinishedLabelNoIcons=Setup has finished installing [name].%n%nRestart DaVinci Resolve, or close and reopen Workspace › Workflow Integrations › Editing Suite.

[Code]
const
  ATTR_DIRECTORY = $10;
  ATTR_REPARSE_POINT = $400;
  ATTR_INVALID = $FFFFFFFF;
  NodeName = 'WorkflowIntegration.node';

function GetFileAttributes(lpFileName: String): DWORD;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function SampleNodePath: String;
begin
  Result := ExpandConstant('{commonappdata}\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\') + NodeName;
end;

// True for a junction or symbolic link (the entry itself, not its target).
function IsReparsePoint(const Path: String): Boolean;
var
  Attrs: DWORD;
begin
  Attrs := GetFileAttributes(Path);
  Result := (Attrs <> ATTR_INVALID) and ((Attrs and ATTR_REPARSE_POINT) <> 0);
end;

// True only for a real directory: not a link, not a file.
function IsRealDir(const Path: String): Boolean;
var
  Attrs: DWORD;
begin
  Attrs := GetFileAttributes(Path);
  Result := (Attrs <> ATTR_INVALID) and ((Attrs and ATTR_DIRECTORY) <> 0)
    and ((Attrs and ATTR_REPARSE_POINT) = 0);
end;

// Removes the link itself, never what it points to: RemoveDir for a directory link, DeleteFile for a file link.
procedure RemoveLink(const Path: String);
var
  Attrs: DWORD;
  Ok: Boolean;
begin
  Attrs := GetFileAttributes(Path);
  if Attrs = ATTR_INVALID then exit;
  if (Attrs and ATTR_DIRECTORY) <> 0 then
    Ok := RemoveDir(Path)
  else
    Ok := DeleteFile(Path);
  if not Ok then Log('Could not remove link ' + Path);
end;

// Deletes everything inside Dir except a top-level entry named Keep ('' keeps nothing).
// Links inside are removed as links; it never descends into one.
procedure DeleteContents(const Dir, Keep: String);
var
  FindRec: TFindRec;
  Path: String;
begin
  if FindFirst(AddBackslash(Dir) + '*', FindRec) then
  begin
    try
      repeat
        if (FindRec.Name <> '.') and (FindRec.Name <> '..') and ((Keep = '') or (CompareText(FindRec.Name, Keep) <> 0)) then
        begin
          Path := AddBackslash(Dir) + FindRec.Name;
          if (FindRec.Attributes and ATTR_REPARSE_POINT) <> 0 then
            RemoveLink(Path)
          else if (FindRec.Attributes and ATTR_DIRECTORY) <> 0 then
          begin
            DeleteContents(Path, '');
            if not RemoveDir(Path) then Log('Could not remove folder ' + Path);
          end
          else if not DeleteFile(Path) then
            Log('Could not delete ' + Path);
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

// Same size and same SHA-256. False when either file can't be read.
function SameContent(const A, B: String): Boolean;
var
  SizeA, SizeB: Integer;
begin
  Result := False;
  try
    if FileSize(A, SizeA) and FileSize(B, SizeB) and (SizeA = SizeB) then
      Result := GetSHA256OfFile(A) = GetSHA256OfFile(B);
  except
    Log('Could not compare ' + A + ' with ' + B + ': ' + GetExceptionMessage);
  end;
end;

// Copies Resolve's WorkflowIntegration.node into the plugin when it's missing or differs.
// A failed copy (Resolve holds it open) is ignored: the existing copy stays.
procedure CopyNodeIfNeeded(const App: String);
var
  Src, Dest: String;
begin
  Src := SampleNodePath;
  Dest := AddBackslash(App) + NodeName;
  if not FileExists(Src) or not IsRealDir(App) then exit;
  if FileExists(Dest) and SameContent(Src, Dest) then exit;
  if not CopyFile(Src, Dest, False) then
    Log('Could not copy ' + NodeName + ' (in use?); keeping the existing copy.');
end;

// Finish-page check for the ffmpeg checkbox: True when no PATH folder holds ffmpeg.exe.
function FfmpegMissing: Boolean;
var
  Rest, Dir: String;
  P: Integer;
begin
  Result := True;
  Rest := GetEnv('PATH');
  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P = 0 then
    begin
      Dir := Rest;
      Rest := '';
    end
    else
    begin
      Dir := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end;
    Dir := RemoveQuotes(Trim(Dir));
    if (Dir <> '') and FileExists(AddBackslash(Dir) + 'ffmpeg.exe') then
    begin
      Result := False;
      exit;
    end;
  end;
end;

function InitializeSetup: Boolean;
begin
  Result := FileExists(SampleNodePath);
  if not Result then
    SuppressibleMsgBox('DaVinci Resolve Studio must be installed first.', mbCriticalError, MB_OK, IDOK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  App: String;
begin
  App := ExpandConstant('{app}');
  if CurStep = ssInstall then
  begin
    // A dev junction: remove the link only (never DelTree through it). A real folder: clear out
    // files from the previous release, keeping the .node Resolve may have loaded.
    if IsReparsePoint(App) then
      RemoveLink(App)
    else if IsRealDir(App) then
      DeleteContents(App, NodeName);
  end
  else if CurStep = ssPostInstall then
    CopyNodeIfNeeded(App);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  App: String;
begin
  App := ExpandConstant('{app}');
  if CurUninstallStep = usUninstall then
  begin
    // If the folder became a link since install, remove the link only, so nothing is deleted through it.
    if IsReparsePoint(App) then RemoveLink(App);
  end
  else if CurUninstallStep = usPostUninstall then
  begin
    // The .node was copied by [Code], so the uninstaller didn't log it. Remove it and the then-empty folder.
    if IsRealDir(App) then
    begin
      if not DeleteFile(AddBackslash(App) + NodeName) then Log('Could not delete ' + NodeName + ' (in use?)');
      RemoveDir(App);
    end;
  end;
end;
