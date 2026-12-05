param(
  [Parameter(Mandatory = $true)][string]$Domain,
  [string]$ServerIP = "120.77.25.9",
  [string]$SSHUser = "root",
  [string]$SSHPort = "22",
  [string]$SSHKey = "$env:USERPROFILE\.ssh\sox_aliyun_ed25519"
)

$ErrorActionPreference = "Stop"

if ($Domain -match '^https?://') {
  throw "Domain must be a hostname such as api.example.com, without http:// or https://"
}
if (-not (Test-Path -LiteralPath $SSHKey)) {
  throw "SSH key not found: $SSHKey"
}

Write-Host "[1/4] Check DNS for $Domain"
$addresses = [System.Net.Dns]::GetHostAddresses($Domain) | ForEach-Object { $_.IPAddressToString }
Write-Host "      Resolved: $($addresses -join ', ')"
if ($addresses -notcontains $ServerIP) {
  throw "DNS does not point to $ServerIP yet. Add an A record first and wait for DNS propagation."
}

Write-Host "[2/4] Upload HTTPS Nginx config"
$source = Join-Path $PSScriptRoot "nginx-sox-dashboard.conf"
$rendered = (Get-Content -Raw -LiteralPath $source).Replace("YOUR_DOMAIN", $Domain)
$tempFile = Join-Path $env:TEMP "sox-dashboard-$Domain.conf"
[System.IO.File]::WriteAllText($tempFile, $rendered, [System.Text.UTF8Encoding]::new($false))
& scp -i $SSHKey -P $SSHPort -o StrictHostKeyChecking=no $tempFile "${SSHUser}@${ServerIP}:/tmp/sox-dashboard-domain.conf"
if ($LASTEXITCODE -ne 0) { throw "Failed to upload Nginx config." }

Write-Host "[3/4] Enable domain vhost and request Let's Encrypt certificate"
$remote = @"
set -e
install -m 644 /tmp/sox-dashboard-domain.conf /etc/nginx/sites-available/sox-dashboard
trap 'systemctl start nginx >/dev/null 2>&1 || true' ERR
systemctl stop nginx
certbot certonly --standalone --non-interactive --agree-tos --register-unsafely-without-email -d $Domain
systemctl start nginx
ln -sf /etc/nginx/sites-available/sox-dashboard /etc/nginx/sites-enabled/sox-dashboard
rm -f /etc/nginx/sites-enabled/sox-dashboard-http
nginx -t
systemctl reload nginx
"@
& ssh -i $SSHKey -p $SSHPort -o StrictHostKeyChecking=no "${SSHUser}@${ServerIP}" $remote
if ($LASTEXITCODE -ne 0) { throw "Remote Nginx/Certbot setup failed." }

Write-Host "[4/4] Verify HTTPS and update mini program config"
$response = Invoke-WebRequest -Uri "https://$Domain/api/data?index=sox" -UseBasicParsing -TimeoutSec 30
if ($response.StatusCode -ne 200) { throw "HTTPS API returned HTTP $($response.StatusCode)." }

$configFile = Join-Path $PSScriptRoot "..\wechat-miniprogram\config.js"
$config = Get-Content -Raw -LiteralPath $configFile
$config = $config -replace "productionApiBase:\s*'[^']*'", "productionApiBase: 'https://$Domain'"
[System.IO.File]::WriteAllText($configFile, $config, [System.Text.UTF8Encoding]::new($false))

Write-Host ""
Write-Host "HTTPS is ready: https://$Domain"
Write-Host "Mini program config updated: $configFile"
Write-Host "Next: add https://$Domain to WeChat request legal domains, then upload an experience build."
