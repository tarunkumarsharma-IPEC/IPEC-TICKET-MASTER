# Starts the HelpDesk quietly in the background (no black command window, no "please wait" window).
# Run by Start-Helpdesk.vbs (the daily 9:00 AM task and Start-Helpdesk.bat).
#   - When the HelpDesk answers, it opens in the browser and a small "The HelpDesk is ready" message
#     (no button) shows for 2 seconds and closes by itself.
#   - If it has not answered after 2 minutes, nothing is shown: a note is written to data\server.log
#     (keep-running.js goes on trying to start the server by itself).

Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http
[Windows.Forms.Application]::EnableVisualStyles()

$Dir     = $PSScriptRoot
$Url     = 'http://localhost:3000'
$Blue    = [Drawing.Color]::FromArgb(1, 69, 142)
$Green   = [Drawing.Color]::FromArgb(21, 128, 61)
$Grey    = [Drawing.Color]::FromArgb(95, 107, 118)
$MaxWait = 120   # seconds

# ---------- The message window (hidden until it is needed) ----------
$form = New-Object Windows.Forms.Form
$form.Text = 'IPEC HelpDesk'
$form.ClientSize = New-Object Drawing.Size(480, 258)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.BackColor = [Drawing.Color]::White
$form.Font = New-Object Drawing.Font('Segoe UI', 10)
$iconFile = Join-Path $Dir 'public\icon-192.png'
if (Test-Path $iconFile) { try { $form.Icon = [Drawing.Icon]::FromHandle((New-Object Drawing.Bitmap $iconFile).GetHicon()) } catch {} }

$band = New-Object Windows.Forms.Panel                       # thin college-blue strip at the top
$band.SetBounds(0, 0, 480, 6); $band.BackColor = $Blue
$form.Controls.Add($band)

$mark = New-Object Windows.Forms.PictureBox                  # green tick (drawn below)
$mark.SetBounds(204, 30, 72, 72)
$form.Controls.Add($mark)

$title = New-Object Windows.Forms.Label
$title.SetBounds(20, 114, 440, 32)
$title.TextAlign = 'MiddleCenter'
$title.Font = New-Object Drawing.Font('Segoe UI', 14, [Drawing.FontStyle]::Bold)
$title.ForeColor = [Drawing.Color]::FromArgb(29, 35, 33)
$form.Controls.Add($title)

$body = New-Object Windows.Forms.Label
$body.SetBounds(30, 150, 420, 104)
$body.TextAlign = 'TopCenter'
$body.ForeColor = $Grey
$form.Controls.Add($body)


$mark.Add_Paint({
  $g = $_.Graphics
  $g.SmoothingMode = 'AntiAlias'
  $r = New-Object Drawing.Rectangle(6, 6, 60, 60)
  $b = New-Object Drawing.SolidBrush($Green); $g.FillEllipse($b, $r); $b.Dispose()
  $p = New-Object Drawing.Pen([Drawing.Color]::White, 6); $p.StartCap = 'Round'; $p.EndCap = 'Round'
  $g.DrawLines($p, [Drawing.Point[]]@((New-Object Drawing.Point(22, 37)), (New-Object Drawing.Point(32, 47)), (New-Object Drawing.Point(51, 27))))
  $p.Dispose()
})

function Get-LanAddress {
  # the address the server itself reported in data\server.log (the one other computers should use)
  try {
    $line = Get-Content (Join-Path $Dir 'data\server.log') -Tail 50 -ErrorAction Stop | Where-Object { $_ -match 'Other computers on the network: http://([\d.]+):' } | Select-Object -Last 1
    if ($line -match 'http://([\d.]+):') { return $Matches[1] }
  } catch {}
  try { (Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred -ErrorAction Stop | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress } catch { $null }
}
function Set-ReadyText {
  $ip = Get-LanAddress
  $title.Text = 'The HelpDesk is ready'
  $body.Text = "It has opened in your browser.`n`nOn this PC:  $Url" + $(if ($ip) { "`nOther computers and phones:  http://${ip}:3000" } else { '' })
}
function Show-Ready {
  Start-Process $Url
  Set-ReadyText
  $form.Show(); $form.Activate()
  $closeTimer = New-Object Windows.Forms.Timer                # closes by itself after 2 seconds
  $closeTimer.Interval = 2000
  $closeTimer.Add_Tick({ $this.Stop(); $form.Close() })
  $closeTimer.Start()
}
function Write-NoAnswer {   # no message on screen; just a note in the log
  try { Add-Content (Join-Path $Dir 'data\server.log') ("[{0:yyyy-MM-dd HH:mm:ss}] Start check: the HelpDesk did not answer within {1} seconds" -f (Get-Date), $MaxWait) } catch {}
  $ctx.ExitThread()
}

# ---------- Start the server, then wait quietly until it answers ----------
$client = New-Object Net.Http.HttpClient
$client.Timeout = [TimeSpan]::FromSeconds(3)
$script:phase = 'launch'; $script:pending = $null; $script:t0 = $null

$checkTimer = New-Object Windows.Forms.Timer
$checkTimer.Interval = 1000
$checkTimer.Add_Tick({
  if ($script:phase -eq 'launch') {
    $script:phase = 'wait'
    # stop any copy already running (keep-running.js first, or it starts the server again)
    foreach ($f in 'keep-running.js', 'server.js') {
      Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*Helpdesk*$f*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    Start-Process wscript.exe -ArgumentList "`"$Dir\Helpdesk-Server.vbs`""
    $script:t0 = Get-Date
    return
  }
  if ($script:pending) {
    if (-not $script:pending.IsCompleted) { return }
    $done = $script:pending; $script:pending = $null
    if ($done.Status -eq 'RanToCompletion' -and [int]$done.Result.StatusCode -eq 200) { $checkTimer.Stop(); Show-Ready; return }
  }
  if (((Get-Date) - $script:t0).TotalSeconds -gt $MaxWait) { $checkTimer.Stop(); Write-NoAnswer; return }
  $script:pending = $client.GetAsync("$Url/login")
})

if ($env:HD_START_WINDOW_PREVIEW) {   # used only to take a picture of the message
  Set-ReadyText
  $form.Show(); [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300; [Windows.Forms.Application]::DoEvents()
  $bmp = New-Object Drawing.Bitmap($form.Width, $form.Height); $form.DrawToBitmap($bmp, (New-Object Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
  $bmp.Save($env:HD_START_WINDOW_PREVIEW_FILE); $form.Close(); return
}

$ctx = New-Object Windows.Forms.ApplicationContext            # runs with no window until a message is needed
$form.Add_FormClosed({ $ctx.ExitThread() })
$checkTimer.Start()
[Windows.Forms.Application]::Run($ctx)
$client.Dispose()
