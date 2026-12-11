param(
    [int]$Port = 8000
)

Write-Host "正在启动 ChenXi Sacred Dawn 全栈联调服务: http://127.0.0.1:$Port" -ForegroundColor Cyan
Write-Host "内置 Mock 履约引擎已开启，可直接体验：选购下单 -> 提货码秒发 -> 卡密兑换 -> 管理后台核销" -ForegroundColor Green
python -m uvicorn app.main:app --host 127.0.0.1 --port $Port --reload
