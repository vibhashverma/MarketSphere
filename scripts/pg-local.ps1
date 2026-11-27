# Private dev PostgreSQL cluster (port 5455, data in .pgdata) — independent of any system Postgres
param([ValidateSet("start","stop","status")]$Action="start")
$bin="C:\Program Files\PostgreSQL\18\bin"; $d="$PSScriptRoot\..\.pgdata"
& "$bin\pg_ctl.exe" -D $d -o "-p 5455" -l "$d.log" $Action
