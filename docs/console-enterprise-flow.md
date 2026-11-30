# 企业工作区产品逻辑流程图

[方案与接口](console-enterprise-organizations.md) · [验收规则](console-enterprise-acceptance.md) · [产品总览 PNG](console-enterprise-flow.png) · [额度生命周期 PNG](console-enterprise-expiry-flow.png)

## 开通、分配与调用

```mermaid
---
config:
  theme: base
  themeVariables:
    fontFamily: PingFang SC, Noto Sans CJK SC, sans-serif
    fontSize: 15px
    lineColor: '#566477'
  flowchart:
    htmlLabels: true
    nodeSpacing: 22
    rankSpacing: 28
    wrappingWidth: 180
    curve: linear
---
flowchart LR
  subgraph OPEN["企业开通"]
    direction TB
    C["客户提交企业申请"] --> R{"平台审核"}
    R -- "驳回" --> N["查看原因<br/>可重新申请"]
    R -- "通过" --> A["开通企业工作区<br/>建立首个 OWNER"]
    P["平台管理员代开"] --> E{"OWNER 已激活？"}
    E -- "是" --> A
    E -- "否" --> M["发邮件邀请<br/>等待激活和确认"]
    M --> A
    H["平台可直接建号<br/>先登记为待激活"] --> I0["发激活邮件<br/>用户设置密码后可登录"]
  end
  subgraph MONEY["企业入账与成员额度"]
    direction TB
    T["平台确认付款并入账"] --> X["OWNER 分配积分<br/>填写数额及有效期"]
    J["OWNER 按邮箱<br/>发出成员邀请"] --> L["受邀人登录确认<br/>成员资格生效"]
    L -- "已加入" --> X
    X --> Q["成员调用模型<br/>使用企业 Key"]
    Q --> K{"成员有效额度<br/>满足本次预扣？"}
    K -- "否" --> D["拒绝调用<br/>联系管理员或切回个人"]
    K -- "是" --> U["预扣后调用模型<br/>记入企业成员账单"]
  end
  subgraph VIEWS["工作区与账单"]
    direction TB
    S["同一账号切换<br/>个人或不同企业"]
    S --> I["个人 Key 和个人账单"]
    S --> B["企业额度和企业账单"]
    B --> V["成员查本人明细<br/>OWNER 查汇总<br/>按请求 ID 对账"]
  end
  OPEN -- "开通后" --> MONEY
  MONEY -- "用量入账" --> VIEWS
  classDef entry fill:#e8f1ff,stroke:#4976bd,color:#152e52,stroke-width:1px
  classDef money fill:#e7f5ec,stroke:#447b5a,color:#183b2a,stroke-width:1px
  classDef decision fill:#fff2d6,stroke:#a87924,color:#563b12,stroke-width:1px
  classDef stop fill:#fae9e7,stroke:#b16b64,color:#542824,stroke-width:1px
  class C,P,A,M,H,I0,S,I,B,V entry
  class T,J,L,X,Q,U money
  class R,E,K decision
  class N,D stop
  style OPEN fill:#f7faff,stroke:#cad7ea
  style MONEY fill:#f6fbf8,stroke:#bfd9c9
  style VIEWS fill:#f8f9fc,stroke:#d3dbe7
```

企业入账和成员邀请可以分别进行。只有成员资格生效且企业余额充足，`OWNER` 才能分配积分。

## 到期、回收与退款

```mermaid
---
config:
  theme: base
  themeVariables:
    fontFamily: PingFang SC, Noto Sans CJK SC, sans-serif
    fontSize: 15px
    lineColor: '#566477'
  flowchart:
    htmlLabels: true
    nodeSpacing: 22
    rankSpacing: 28
    wrappingWidth: 185
    curve: linear
---
flowchart TD
  A["企业入账后有可分配余额"] --> B["给已加入的成员分配<br/>截止到整分钟，或永久"]
  B --> C{"新请求到达<br/>成员有效且额度足够？"}
  C -- "是" --> D["按最早到期优先预扣<br/>永久额度最后使用"]
  C -- "否" --> E["拒绝新预扣"]
  D --> F["原请求结算或释放"]
  B --> G["到期、手动回收或移除成员"]
  G --> H["关闭新预扣<br/>未占用金额回企业"]
  H --> I["已占用金额等待原请求终态"]
  I --> F
  F --> J{"原分配仍有效？"}
  K["对原账单退款"] --> J
  J -- "是" --> L["释放额或退款<br/>回原额度"]
  J -- "否" --> M["释放额或退款<br/>回企业余额"]
  classDef money fill:#e7f5ec,stroke:#447b5a,color:#183b2a
  classDef decision fill:#fff2d6,stroke:#a87924,color:#563b12
  classDef stop fill:#fae9e7,stroke:#b16b64,color:#542824
  class A,B,D,F,L,M money
  class C,J decision
  class E stop
```

上图的「已关闭」适用于限时额度和永久额度。一个成员可以同时有多笔额度。某笔到期后，下一次请求仍可用该成员其他有效分配。
