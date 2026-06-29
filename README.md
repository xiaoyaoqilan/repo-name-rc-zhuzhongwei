# 🔔 RC Notification Center - 企业级可靠通知投递服务

一个轻量、零数据库、可插拔的企业内部 HTTP 通知投递中心。专为解决企业内部多个业务系统调用外部第三方 API 时的可靠性痛点而设计。

## 🌟 1. 项目背景与问题理解

### 业务痛点
在复杂的微服务架构中，订单、CRM、营销等多个业务系统常常需要调用外部供应商的 HTTP API 来同步关键业务状态（如：广告引流注册、库存变更、CRM 状态更新）。
然而，直接在业务系统中同步调用这些外部 API 存在以下问题：
1.  **强耦合**：业务系统需要处理各种供应商的接口格式差异（Header/Body）。
2.  **可靠性差**：外部 API 可能会超时、宕机或返回错误，导致主业务流程阻塞或数据不一致。
3.  **职责不清**：业务系统不应被"如何可靠送达"这类基础设施问题所困扰。

### 解决方案
构建一个统一的 **通知投递中心（Notification Center）**。业务系统只需将通知请求（URL + Payload）丢给本服务，即可立即返回成功，无需关心外部供应商的响应。本服务负责**异步、可靠**地将通知送达，并提供状态追踪与重试机制。

---

## 🏗️ 2. 系统设计与架构

### 整体架构
```mermaid
graph TD
    subgraph " 业务系统 (Business Systems) "
        A[订单服务]
        B[CRM系统]
        C[库存系统]
    end

    subgraph " 通知中心 (Notification Center) "
        direction LR
        API[API 网关] -- "接收请求，返回 202 Accepted" --> Queue[(待处理队列)]
        Queue -- "异步消费" --> Worker[Worker 投递引擎]
        Worker -- "成功/失败" --> Storage[状态存储 JSONL]
        Storage -- "状态查询" --> API
    end

    subgraph " 外部供应商 (External Vendors) "
        D[广告系统 API]
        E[CRM 供应商 API]
        F[第三方库存 API]
    end

    A & B & C -- "POST /api/notifications" --> API
    Worker -- "1. HTTP POST" --> D
    Worker -- "2. HTTP POST" --> E
    Worker -- "3. HTTP POST" --> F
```

### 核心特性
*   **异步非阻塞**：业务系统提交请求后立即获得 `202 Accepted` 响应，不会因外部网络波动而阻塞主业务。
*   **多态适配**：支持任意 URL、任意 Header、任意 JSON Body 的透传，实现对所有供应商的兼容。
*   **可靠投递**：采用**至少一次（At-Least-Once）**投递语义，配合自动重试机制。

---

## ⚙️ 3. 核心设计与关键决策

### 3.1 系统边界 (System Boundary)

为了控制系统复杂度，我们明确了服务的边界：

**✅ 本系统解决的问题（In Scope）**
*   *接收与存储*：接收业务系统的通知请求并持久化。
*   *异步投递*：后台 Worker 异步发起 HTTP 请求。
*   *自动重试*：网络超时、5xx 错误时的指数退避重试。
*   *死信处理*：重试耗尽的任务进入 Dead-Letter 状态，支持人工干预。

**❌ 本系统不解决的问题（Out of Scope）**
*   *业务幂等性*：**Exactly-Once** 语义依赖供应商端支持（如 `Idempotency-Key`），本系统只保证 At-Least-Once。业务方需自行保证幂等。
*   *鉴权与安全*：不处理业务系统的身份验证（OAuth2/API Key），这是业务系统的责任。
*   *复杂路由*：不根据业务类型自动路由到特定供应商，业务方必须提供完整的 URL。
*   *高可用集群*：MVP 版本单机运行，不做分布式集群（后续演进）。

### 3.2 可靠性与失败处理 (Reliability)

**投递语义**：**至少一次 (At-Least-Once)**

**处理策略**：
1.  **指数退避重试 (Exponential Backoff)**：
    *   第一次失败：等待 2 秒
    *   第二次失败：等待 4 秒
    *   第三次失败：等待 8 秒
    *   ...以此类推，最大等待 5 分钟
2.  **最大重试次数**：默认 5 次。若供应商持续不可用，超过 5 次重试后任务进入 `dead` 状态。
3.  **死信队列 (Dead-Letter Queue)**：
    *   任务进入 `dead` 状态后，不再自动重试。
    *   业务方可通过 API 查询失败原因（`last_error`）并手动触发重试 (`retry` 接口)。
4.  **服务重启**：所有任务状态持久化在 `data/state.json` 中，服务重启后 Worker 会自动恢复未完成的任务。

---

## 🛠️ 4. 技术选型与实现

### 技术栈
*   **Node.js** + **Express**：轻量、高性能的 IO 密集型处理，非常适合处理大量 HTTP 请求。
*   **JSONL + State File**：零数据库依赖，使用追加日志（Event Sourcing 思想）+ 状态快照的方式持久化数据。
*   **原生 `http` 模块**：无需第三方 HTTP client（如 axios），减少依赖体积。

### 数据模型 (Job State)
每个通知任务的生命周期如下：
`pending` (待投递) → `delivering` (投递中) → `succeeded` (成功) / `failed` (失败重试) → `dead` (终态，需人工介入)

---

## 🚀 5. 快速开始

### 环境要求
*   Node.js >= 14.x

### 安装与运行
```bash
# 1. 进入项目目录
cd rc_notification

# 2. 安装依赖
npm install

# 3. 启动服务
npm start
```
服务默认运行在 `http://localhost:3000`。

### API 使用示例

#### 1. 提交通知 (业务方调用)
业务系统只需发送 POST 请求，即可立即获得受理。
```bash
curl -X POST http://localhost:3000/api/notifications \
  -H "Content-Type: application/json" \
  -d '{
    "targetUrl": "https://api.vendor.com/v1/track",
    "method": "POST",
    "headers": { "X-API-Key": "your-api-key" },
    "body": { "user_id": "12345", "event": "register" },
    "businessId": "order-service-abc"
  }'
```
**响应 (立即返回)**:
```json
{
  "code": 202,
  "msg": "accepted for async delivery",
  "data": {
    "jobId": "nj_a1b2c3...",
    "status": "pending"
  }
}
```

#### 2. 查询通知状态
```bash
curl http://localhost:3000/api/notifications/nj_a1b2c3...
```

#### 3. 手动重试失败任务
```bash
curl -X POST http://localhost:3000/api/notifications/nj_a1b2c3.../retry
```

---

## 🧪 6. 测试验证

项目包含单元测试和集成测试，确保核心逻辑的正确性。

### 单元测试
覆盖存储层和重试算法等核心逻辑。
```bash
npm run test:unit
```
*(结果：18/18 Passed)*

### 集成测试
模拟了真实的异步投递场景，包含成功、Flaky（偶发失败）、死信（持续失败）等测试用例。
```bash
npm run test:integration
```
*(结果：23/23 Passed)*

---

## 📈 7. 演进路线 (Evolution Roadmap)

如果系统流量或复杂度显著增长，可以按以下路径演进：

1.  **引入消息队列 (MQ)**：替换文件存储为 Redis + BullMQ 或 Kafka，支持横向扩展和分布式消费。
2.  **供应商配置化**：建立供应商管理模块，存储预定义的 URL 和 Header 模板，业务方只需传 `vendorId`。
3.  **监控告警**：对接 Prometheus/Grafana 监控任务堆积率和成功率，死信任务自动触发告警。
4.  **链路追踪**：集成 OpenTelemetry，将通知链路接入公司级分布式追踪系统。

---

## 📄 8. AI 使用说明

本项目的工程决策、代码实现和文档编写均在 AI 辅助下完成。详细说明请参见 [AI_USAGE.md](./AI_USAGE.md)。
