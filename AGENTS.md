# HMI Platform

- Stack: `backend/` (.NET 10 ASP.NET Core / xUnit), `frontend/` (React 18 / TypeScript / Vite / AntV X6 v3 / Vitest), `schemas/` (JSON Schema 2020-12), `projects/blank/` (default project).
- Read-only historical samples: never modify or delete `东方电气上位机_200423/` or `界面截图/`.
- Product runtime AI assets: `skills/` and generated `docs/widget-reference.md` are loaded by `backend/Hmi.Ai/HmiAgentService.cs` at runtime.
- Shell note: Windows PowerShell 5.1 does not support `&&` / `||`; chain commands with `;` and check `$LASTEXITCODE`.
- Verification: run `powershell -ExecutionPolicy Bypass -File scripts/verify.ps1` (enforces backend build + architecture guards, CLI blank-project check, widget-ref sync, frontend lint/guards, `tsc`, Vitest, and Vite build).
