# ChenXi · Sacred Dawn（破晓星殿）

一套以 **「晨曦云海 · 暮光神殿 · 星夜银河」** 为视觉意境的轻量全栈 Web 设计系统与交互架构示例（`FastAPI + SQLite + 零框架原生 HTML / CSS / JS`）。

项目聚焦于 **极简光影美学、60fps 丝滑微交互、状态流转与前后端联调工程实践**，内置纯本地内存模拟引擎（Mock Provider），无需任何外部依赖或第三方配置，克隆即可在本地一键运行完整前后端流程。

---

## 一、快速启动（1 分钟运行）

### 1. 拉取代码并安装依赖（推荐 Python 3.11+）

```bash
git clone https://github.com/zouming0301/chenxi-sacred-dawn-ui.git
cd chenxi-sacred-dawn-ui
pip install -r requirements.txt
```

### 2. 启动本地服务

- **Windows (PowerShell)**：
  ```powershell
  .\start_local.ps1
  ```
- **macOS / Linux**：
  ```bash
  bash start_local.sh
  ```
- **或直接运行 Uvicorn**：
  ```bash
  python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
  ```

启动后访问：
- **主界面预览**：http://127.0.0.1:8000
- **交互式接口文档（Swagger UI）**：http://127.0.0.1:8000/docs

---

## 二、视觉亮点与本地联调体验

默认开启内置模拟引擎（`PROVIDER_MODE=mock`），按以下流程即可体验完整的前后端联调与动效细节：

### 1. 三境天色与空间光影
- 点击右上角天色胶囊，体验 **晨曦（浅色）→ 暮光（紫金晚霞）→ 星夜（星夜银河）** 的 View Transitions 圆形光晕扩散切换。
- 点击旁边的风铃小图标，可按需开启 **纯 WebAudio 合成的水晶微泛音**（默认静音，零音频文件请求）。
- 切换分类筛选胶囊，观察背景天幕的 **光谱共鸣变奏**，以及首排 **三垣阶序布局 + 3D 全息棱镜图腾卡**。

### 2. 基础单据创建与控制台核验流
1. 在首页任选示例条目点击交互按钮，留空快捷凭证直接提交，生成待处理单据（返回编号与 8 位查询码）。
2. 进入顶部 **「管理后台」**，首次访问设置任意 6 位本地演示密码即可登录（后台脚本经 Cookie 鉴权后按需下发）。
3. 在控制台列表中点击确认操作，模拟引擎将自动流转状态并生成演示回执，回到查询页即可查看展开的 **鎏金凭据卡与星尘绽放动效**。

### 3. 快捷凭证自动流转体验
1. 在控制台的凭证管理页批量生成测试凭证（`CXV-...`）并复制。
2. 回到首页下单弹窗粘贴该凭证提交：前端自动触发 `2.5s` 静默轮询，约 1~2 秒后原地平滑切换为已完成态。

### 4. 异步任务提交与星环实时感应
1. 切换到自助核验页，输入任意示例字符串（如 `DEMO-CARD-8888`），观察右侧 **双层星环 SVG** 随输入长度实时感应点亮。
2. 提交后自动经历 `Ⅰ 预检 → Ⅱ 提交 → Ⅲ 异步轮询完成` 全状态机演示（输入含 `INVALID` 或 `BAD-` 前缀可预览异常态分支）。

---

## 三、目录结构与核心模块

```text
chenxi-sacred-dawn-ui/
├── app/
│   ├── config.py          # 环境变量与 .env 读取（默认 Mock 模式）
│   ├── provider.py        # 可插拔业务提供方抽象接口 + 内置 MockFulfillmentProvider
│   ├── db.py              # SQLite 线程连接池、WAL、5s TTL 读缓存、HMAC-CTR 静态加密与在线热备
│   ├── service.py         # 核心业务编排（幂等流转、凭证预占回滚、查询冷却保护）
│   ├── main.py            # FastAPI 路由、首屏 Zero-RTT SSR 内联注入、CSP/CSRF/滑动窗口限流
│   └── admin_panel.js     # 鉴权后动态下发的控制台前端模块
├── static/
│   ├── index.html         # 破晓星殿页面结构（浑天星仪、星环互动区、弹窗与移动端悬浮胶囊）
│   ├── styles.css         # 三境 Design Tokens、丁达尔体积光、全息棱镜与全端响应式样式
│   ├── app.js             # 原生零依赖交互层与 /api/* 客户端
│   ├── favicon.svg        # 「晨曦星冕」矢量徽标及多端图标套装
│   └── ...
├── tests/
│   └── test_fullstack.py  # 端到端全链路集成测试
├── requirements.txt       # 最小依赖（FastAPI / Uvicorn / Pydantic / HTTPX）
├── .env.example           # 本地配置模板
├── start_local.ps1        # Windows 一键启动脚本
└── start_local.sh         # macOS / Linux 一键启动脚本
```

---

## 四、主要接口速览

### 公开交互接口
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/` | 首屏 HTML（内联预注入初始化数据，减少首屏往返请求） |
| `GET` | `/api/health` | 服务健康检查 |
| `GET` | `/api/bootstrap` | 获取公开配置、示例目录与当前会话态 |
| `POST` | `/api/shop/orders` | 创建示例单据（支持普通提交与快捷凭证自动流转） |
| `GET` | `/api/shop/orders/{order_id}?query_code=...&refresh=true` | 凭编号与查询码拉取及刷新状态 |
| `POST` | `/api/redeem/precheck` | 凭证预检 |
| `POST` | `/api/redeem/card-status` | 凭证状态查询 |
| `POST` | `/api/redeem/submit` | 提交异步任务并返回轮询 `token` |
| `POST` | `/api/redeem/status` | 轮询异步任务进度 |
| `POST` | `/api/redeem/action` | 提交任务补充交互指令 |

### 控制台受保护接口（Cookie 鉴权 + 同源 CSRF 校验）
| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/admin/setup` / `login` / `logout` | 密码初始化 / 登录（含防爆破锁定）/ 登出全端失效 |
| `GET` | `/api/admin/panel.js` | 鉴权后动态下发控制台脚本 |
| `GET` | `/api/admin/dashboard` | 获取概览统计、单据、目录、凭证与审计日志 |
| `POST` | `/api/admin/orders/{order_id}/confirm-fulfill` | 确认并触发履约流转 |
| `POST` | `/api/admin/orders/{order_id}/sync` | 手动同步单据最新状态 |
| `PATCH` | `/api/admin/skus/{sku_id}` | 调整示例目录项价格、上下架与主推状态 |
| `POST` | `/api/admin/vouchers` | 批量生成快捷凭证 |
| `POST` | `/api/admin/vouchers/{code}/revoke` | 作废未使用凭证 |
| `PATCH` | `/api/admin/settings` | 更新站点标题、公告与说明文本 |
| `GET` | `/api/admin/backup` | 在线导出 SQLite 热备快照 |

---

## 五、二次定制与测试

- **替换业务引擎**：继承 `app/provider.py` 中的 `FulfillmentProvider` 实现自有接口，在 `app/main.py` 注入 `StoreService` 即可，前端与数据层无需改动。
- **自定义主题色板**：编辑 `static/styles.css` 顶部的 `:root`（晨曦）、`html[data-theme="twilight"]`（暮光）与 `html[data-theme="dark"]`（星夜）CSS 变量。
- **运行自动化测试**：
  ```bash
  python -m unittest discover -s tests -v
  ```
