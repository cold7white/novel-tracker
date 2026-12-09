@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo  novel-tracker 本地启动
echo  前提：已连接校园网，或在 MotionPro VPN 下
echo ============================================
echo.

echo [1/3] 启动 AI 代理（端口 5174）...
start "AI 代理 dev-api" cmd /k "node dev-api.mjs"
timeout /t 3 >nul

echo [2/3] 启动前端（端口 5173）...
start "前端 vite" cmd /k "npm run dev"
timeout /t 5 >nul

echo [3/3] 打开浏览器...
start "" "http://localhost:5173"

echo.
echo 已全部启动。关闭那两个黑色窗口即可停止服务。
timeout /t 3 >nul
exit