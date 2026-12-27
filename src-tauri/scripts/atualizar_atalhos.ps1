# Troca o ícone dos atalhos (.lnk) do Planejador de Contas para o .ico do tema.
# Recebe tudo por variável de ambiente (nada é interpolado no texto do script):
#   PLAN_EXE   caminho do executável; só atalhos que apontam para ele são tocados
#   PLAN_ICO   caminho do .ico do tema
#   PLAN_DIRS  (opcional, separado por "|") pastas a varrer; sem ele, Área de
#              Trabalho, Menu Iniciar do usuário e atalhos fixados na barra de tarefas
$ErrorActionPreference = 'Stop'

$exe = $env:PLAN_EXE
$ico = $env:PLAN_ICO
if (-not $exe -or -not $ico) { throw 'PLAN_EXE e PLAN_ICO sao obrigatorios' }
$exe = [IO.Path]::GetFullPath($exe)
$alvoIcone = "$ico,0"

if ($env:PLAN_DIRS) {
    $pastas = $env:PLAN_DIRS -split '\|'
} else {
    $pastas = @(
        [Environment]::GetFolderPath('Desktop'),
        (Join-Path $env:USERPROFILE 'Desktop'),
        (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
        (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
    )
}
$pastas = $pastas | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique

$wsh = New-Object -ComObject WScript.Shell
$alterados = 0
foreach ($pasta in $pastas) {
    $atalhos = Get-ChildItem -LiteralPath $pasta -Filter '*.lnk' -Recurse -Depth 2 -File -ErrorAction SilentlyContinue
    foreach ($arquivo in $atalhos) {
        try {
            $sc = $wsh.CreateShortcut($arquivo.FullName)
            if (-not $sc.TargetPath) { continue }
            if ([IO.Path]::GetFullPath($sc.TargetPath) -ne $exe) { continue }
            if ($sc.IconLocation -eq $alvoIcone) { continue }
            $sc.IconLocation = $alvoIcone
            $sc.Save()
            $alterados++
        } catch {
            Write-Output "aviso: $($arquivo.FullName): $($_.Exception.Message)"
        }
    }
}

if ($alterados -gt 0) {
    # Pede ao Explorer para reler os ícones sem reiniciá-lo.
    Add-Type -Namespace Plan -Name Shell -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, System.IntPtr item1, System.IntPtr item2);'
    [Plan.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
}
Write-Output "alterados=$alterados"
