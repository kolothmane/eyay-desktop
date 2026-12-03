#define MyAppName "EyAy"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "EyAy"
#define MyAppExeName "eyay.exe"

[Setup]
AppId={{AAB2FDE8-834E-4AC8-B086-AB4C8EB01A31}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\EyAy
DefaultGroupName=EyAy
DisableProgramGroupPage=yes
OutputDir=..\dist
OutputBaseFilename=EyAy-Setup
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no
UninstallDisplayName=EyAy

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le &Bureau"; GroupDescription: "Raccourcis :"; Flags: checkedonce
Name: "taskbaricon"; Description: "Ajouter EyAy à la &barre des tâches"; GroupDescription: "Raccourcis :"; Flags: checkedonce

[Files]
Source: "..\target\release\eyay.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\EyAy"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{autodesktop}\EyAy"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userappdata}\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\EyAy"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: taskbaricon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Lancer EyAy"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{userappdata}\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\EyAy.lnk"
