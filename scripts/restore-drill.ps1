# Backup -> restore validation against the private local PostgreSQL cluster (scripts/pg-local.ps1, port 5455).
# Proves a dump can be restored into an empty database and that row counts + invariants match the source.
param([string]$Source = "marketsphere", [string]$Scratch = "marketsphere_restore_drill")
$ErrorActionPreference = "Stop"
$bin = "C:\Program Files\PostgreSQL\18\bin"
$env:PGPASSWORD = (Get-Content "$PSScriptRoot\..\.env" | Where-Object { $_ -like "DATABASE_URL=*" }) -replace '.*://[^:]+:([^@]+)@.*', '$1'
$pgArgs = @("-h", "127.0.0.1", "-p", "5455", "-U", "marketsphere")
$dump = Join-Path $env:TEMP "ms-drill.sql"

& "$bin\pg_dump.exe" @pgArgs --no-owner --format=plain -f $dump $Source
$size = [math]::Round((Get-Item $dump).Length / 1KB)
& "$bin\psql.exe" @pgArgs -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $Scratch" -c "CREATE DATABASE $Scratch" | Out-Null
& "$bin\psql.exe" @pgArgs -d $Scratch -v ON_ERROR_STOP=1 -q -f $dump | Out-Null

$q = "SELECT 'users', count(*) FROM users UNION ALL SELECT 'products', count(*) FROM products UNION ALL SELECT 'orders', count(*) FROM orders UNION ALL SELECT 'stock_ledger', count(*) FROM stock_ledger UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs UNION ALL SELECT 'payments_sum', COALESCE(sum(amount_cents),0) FROM payments ORDER BY 1"
$a = & "$bin\psql.exe" @pgArgs -d $Source -At -F "," -c $q
$b = & "$bin\psql.exe" @pgArgs -d $Scratch -At -F "," -c $q
$inv = & "$bin\psql.exe" @pgArgs -d $Scratch -At -c "SELECT count(*) FROM inventory WHERE reserved > on_hand OR on_hand < 0 OR reserved < 0"
"dump size: $size KB"
"--- source ---"; $a
"--- restored ---"; $b
$ok = (($a -join "|") -eq ($b -join "|")) -and ($inv -eq "0")
"inventory invariant violations after restore: $inv"
& "$bin\psql.exe" @pgArgs -d postgres -c "DROP DATABASE $Scratch" | Out-Null
Remove-Item $dump
if ($ok) { "RESTORE DRILL: PASS (counts identical, invariants hold)" } else { "RESTORE DRILL: FAIL"; exit 1 }
