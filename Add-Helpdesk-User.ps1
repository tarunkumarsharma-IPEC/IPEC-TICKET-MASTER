# Creates a Helpdesk sign-in account. Run it in PowerShell:
#   powershell -ExecutionPolicy Bypass -File "C:\Users\Admin\Documents\Helpdesk\Add-Helpdesk-User.ps1"
# The temporary password is typed hidden; the person must set their own at first sign-in.

$node = 'C:\Program Files\nodejs\node.exe'
function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

Write-Host ''
Write-Host 'Helpdesk - add a user account' -ForegroundColor Cyan
do {
  $env:HD_USER_ID = Read-Host 'User ID (Employee ID)'
  $env:HD_NAME    = Read-Host 'Full name'
  $env:HD_EMAIL   = Read-Host 'Email (used for "Forgot password")'
  $env:HD_DEPT    = Read-Host 'Department (optional)'
  $role = Read-Host 'Role: user or admin (press Enter for user)'
  $env:HD_ROLE = if ($role -eq 'admin') { 'admin' } else { 'user' }
  while ($true) {
    $p1 = Read-Secret 'Temporary password (8+ characters, letters and numbers)'
    $p2 = Read-Secret 'Type the temporary password again'
    if ($p1 -ceq $p2) { break }
    Write-Host '  The two entries did not match, try again.' -ForegroundColor Yellow
  }
  $env:HD_TEMP_PASSWORD = $p1
  try { & $node (Join-Path $PSScriptRoot 'manage-users.js') add }
  finally { Remove-Item Env:HD_TEMP_PASSWORD -ErrorAction SilentlyContinue }
  $more = Read-Host 'Add another account? (y/n)'
} while ($more -eq 'y')
foreach ($v in 'HD_USER_ID','HD_NAME','HD_EMAIL','HD_DEPT','HD_ROLE') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
