Set-Location "$PSScriptRoot\..\apps\recommendation"
if (-not (Test-Path .venv)) { python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt }
.\.venv\Scripts\uvicorn app.main:app --reload --port 8410
