# 校园数字人计划 · 需求规格说明书与设计说明书（合并）

> 课程：《软件工程》期末大作业 · 选题类别：AI 应用（数字人内容生产）
> 项目：NEXA-Platform / 校园数字人计划
> 文档版本：v1.0 ｜ 编写日期：2026-12-09 ｜ 编写：架构文档组（docs-arch）
> 代码基线：`server-web.mjs`（1579 行）、`public-web/index.html`（2587 行），行号以当前仓库代码为准

---

## 目录

1. 引言 ……………………………………………………………………………… 1.1 编写目的｜1.2 项目背景｜1.3 文档范围｜1.4 术语与缩略语｜1.5 参考资料
2. 可行性分析 ……………………………………………………………………… 2.1 技术可行性｜2.2 经济可行性｜2.3 操作可行性｜2.4 法律与合规可行性｜2.5 结论
3. 需求分析 ………………………………………………………………………… 3.1 用户角色｜3.2 功能需求｜3.3 数据流图与数据字典｜3.4 ER 图与数据实体｜3.5 非功能需求
4. 总体设计 ………………………………………………………………………… 4.1 系统架构｜4.2 模块划分｜4.3 接口设计｜4.4 数据设计｜4.5 部署运行｜4.6 AI 模型组件封装
5. 详细设计 ………………………………………………………………………… 5.1 模板渲染｜5.2 问答脚本生成｜5.3 合规检查与审核｜5.4 分享创建与校验｜5.5 生成任务｜5.6 类图与依赖｜5.7 错误码
6. 与现有实现的映射 ……………………………………………………………… 6.1 页面映射｜6.2 接口映射｜6.3 数据文件映射｜6.4 一致性说明
7. 验收标准与测试要点 …………………………………………………………… 7.1 验收标准｜7.2 测试要点｜7.3 验收清单｜7.4 风险与后续
附录 A 实现索引（速查）

---

## 1 引言

### 1.1 编写目的

本文档是「校园数字人计划」课程大作业的**需求规格说明书**与**设计说明书**合并版，面向三类读者：

| 读者 | 使用方式 |
| --- | --- |
| 课程评阅教师 | 核对选题价值、需求完整性、结构化分析与设计方法的运用（DFD 三层、ER、时序/状态图） |
| 项目开发与测试同学 | 作为实现与测试的唯一依据：接口路径、字段名、错误码、状态机均与代码一一对应 |
| 后续维护者 | 通过第 6 章「实现映射」从文档直接定位到 `server-web.mjs` / `index.html` 的具体行号 |

文档同时承担两个可验证目标：① 需求条目可被第 7 章验收清单逐条检验；② 每条设计决策都能回溯到真实代码，不写“纸面架构”。

### 1.2 项目背景

高校宣传与招生工作存在一个结构性矛盾：**出镜内容需求量大，但真人拍摄成本高**。招生办每学期要产出开放日欢迎词、专业介绍、报考提醒、社团招新、安全通知等数十条短视频；每条都要约老师、约场地、写稿、拍摄、剪辑，单条耗时 2–4 小时。数字人技术把“出镜”变成一次性资产：真人录 1 段 15–30 秒的正面视频与一段声音样本，之后所有口播都由该数字人形象合成，文稿改动只需重新生成视频，无需再次出镜。

NEXA-Platform 原本是面向个人创作者的数字人短视频 Web 应用（数字人资产库 + 视频生成 + 声音克隆）。本项目在其之上扩展出**校园场景**：新增「角色库 / 模板播报 / 问答脚本 / 合规留痕 / 分享管理」五个能力，把“生成一条视频”升级为“机构可复用的内容生产线”。其中合规留痕是本项目的差异化重点——校园内容一旦涉及招生承诺、升学率、考试纪律，错误表述的代价远高于普通自媒体内容。

### 1.3 文档范围

**本文档覆盖（范围内）：**

- 校园工作台五个功能域的完整需求：角色库、模板播报、问答脚本、合规留痕、分享管理；
- 支撑上述功能所必需的数字人资产、视频生成、TTS、媒体访问、文件上传等基础能力（仅描述校园场景用到的部分）；
- 前后端接口契约、JSON 数据文件模型、状态机、校验规则、错误码；
- 与课程要求对应的非功能需求（性能、安全、合规、可用性）。

**不在本文档范围（范围外）：**

- 直播推流、多平台分发、多租户与计费系统；
- 移动端 App、小程序；
- 大模型自由对话式脚本创作（当前问答脚本为**模板拼装**，不调用 LLM）；
- 云端对象存储替代方案、集群化部署（当前为单进程 + 本地 JSON 文件）。

### 1.4 术语与缩略语

| 术语 | 含义（与代码一致的表述） |
| --- | --- |
| 数字人（human） | 一条数字人资产记录，`workspace.json` 中 `humans[]` 的元素，含形象、声音、稿件、生成状态 |
| S2V | 图片 + 音频驱动视频合成（DashScope `wan2.2-s2v` 系列模型） |
| TTS | 文本转语音（`cosyvoice-v3-flash`），把口播稿转成配音 |
| 口播稿 / 稿件 | 数字人要念的文本，字段名 `script` |
| 模板（template） | 带 `{{变量}}` 占位符的话术骨架，字段 `script`，变量清单字段 `placeholders` |
| 占位符 | 形如 `{{date}}`、`{{place}}` 的变量，正则 `/\{\{\s*([a-zA-Z0-9_]{1,30})\s*\}\}/g` |
| 问答脚本（qa script） | 由若干 FAQ 的“问 + 答”拼装成的一段口播稿，含开场白与结束语 |
| 留痕（audit） | 每一次生成/分享/脚本/角色/模板/问答动作写入 `audit.json` 的一条不可变记录 |
| 合规检查 | 用 10 个敏感词表扫描文本，返回 `{passed, hits, checkedAt, terms}` |
| 分享（share） | 一条可对外分发的播放页记录，含 token、可选口令、有效期、访问计数 |
| token | 分享链接中的随机串，`/s/${token}`，18 字节随机数的 base64url |
| passcode | 4–24 位字母数字口令，正则 `^[A-Za-z0-9]{4,24}$` |
| 幂等键 | `idempotencyKey`，同一键重复提交分享时返回原链接而不新建 |
| 墓碑（tombstone） | `tombstones.json` 记录已删除实体 id，防止旧客户端把记录“复活” |
| DFD / ER | 数据流图 / 实体联系图 |
| 内置（builtin） | 种子数据标记 `builtin:true`；内置角色/模板**不可删除**，只可修改 |

### 1.5 参考资料

- [R1] `.nexa/pdf-spec.txt`《软件工程期末大作业》要求：文档 ≥12 页（小四）、DFD ≥3 层、基本加工 ≥4、模块 ≥4、含用例/类图/顺序图/状态图。
- [R2] `docs/research-campus.md` 校园数字人调研报告：用户画像、痛点、合规来源 [S4][S5][S13]、P0 功能点与价格测算。
- [R3] `server-web.mjs`（1579 行）：HTTP 服务、API 路由 709–1529、数据模型与持久化。
- [R4] `public-web/index.html`（2587 行）：单文件前端，校园工作台 2037–2541 行。
- [R5] `docs/test-run-log.md`：58 个用例 / 160 条断言的接口测试记录（2026-12-09）。
- [R6] 合规依据：《人工智能生成合成内容标识办法》（2025-09-01 施行）、招生宣传“十严禁 / 30 个不得”、《民法典》第 1019/1023 条（肖像权、声音权参照肖像权保护）。
- [R7] 阿里云百炼 DashScope 异步视频合成 / 语音合成 API 文档（模型名与参数以代码为准）。

## 2 可行性分析

### 2.1 技术可行性

| 维度 | 现状（基于真实代码） | 判断 |
| --- | --- | --- |
| 运行环境 | Node.js 原生 `http`、`fs`、`crypto`（`server-web.mjs` 1–18 行），无 Express、无数据库驱动、无构建工具 | 依赖面极小，`node server-web.mjs` 即可运行 |
| 前端 | `public-web/index.html` 单文件 2587 行，原生 DOM + `fetch`，无框架、无打包 | 改一行即可生效，适合课程周期内迭代 |
| 持久化 | 全部为 JSON 文件：`workspace.json`、`roles.json`、`templates.json`、`faqs.json`、`shares.json`、`audit.json`、`compliance-terms.json`、`tombstones.json`、`tasks.json` | 单机、单用户场景足够；无需 DBA |
| AI 能力 | DashScope 异步视频合成（提交→轮询→下载）、TTS、声音克隆，全部为 HTTPS + JSON | 已有 58 用例验证端到端可用 |
| 关键算法 | 占位符正则替换、敏感词 `indexOf` 扫描、SHA-256 加盐口令哈希、状态机 | 均为线性复杂度，无性能风险 |
| 已验证性 | `docs/test-run-log.md`：2026-12-09 实跑 58 用例 / 160 断言，58 通过、0 失败 | 技术方案已被证明可落地 |

结论：**技术可行**。系统复杂度集中在“状态与并发一致性”（生成任务续跑、分享口令锁定、墓碑防复活），而非框架或算法，适合作为软件工程课程的完整案例。

### 2.2 经济可行性

数字人视频的成本结构与传统拍摄完全不同：传统拍摄的成本主要是**人力与场地**（约老师、约教室、拍摄、剪辑，单条 2–4 小时，校外制作报价常见 2000–5000 元/条）；数字人方案的成本主要是**算力**，且**一次拍摄、长期复用**。

按调研报告的官方刊例价测算（[R2]）：

| 项目 | 单价 | 60 秒视频成本 | 说明 |
| --- | --- | --- | --- |
| 720P 合成 | $0.129018 / 秒 | ≈ $7.74（约 ¥55） | 校园正式宣传片建议档位 |
| 480P 合成 | $0.071677 / 秒 | ≈ $4.30（约 ¥31） | 内部通知、社团短内容 |
| TTS 配音 | 按字符计费，量级可忽略 | < ¥0.5 | 一条 500 字稿 |
| 声音克隆 | 一次性 | 可忽略 | 每位出镜人一次 |

以“招生办每学期 30 条、每条 60 秒、720P”估算，生成成本约 ¥1,650；同等数量传统拍摄至少 30 × 2,000 = ¥60,000，且不含反复改稿的重拍成本。数字人方案下，改一句文案只需重新生成，边际成本仅为一次合成费用。

此外，平台零服务器采购（单机运行）、零第三方 SaaS 订阅、零数据库授权，课程作业场景的现金投入仅为 API 充值。结论：**经济可行**。

### 2.3 操作可行性

- **入口单一**：校园页只有一个页面、五个 tab（`public-web/index.html` 811–815 行），无需培训即可上手。
- **表单即用**：新增角色/模板/问答均为页面内表单，字段带 `maxlength` 与占位提示（如模板话术 4000 字、变量 `{{date}}` 提示），提交失败时错误信息定位到具体字段。
- **出稿路径短**：选模板 → 填变量 → 生成 → 一键“填入当前数字人” → 生成视频，最短 5 次点击；问答路径为“勾选 FAQ → 生成脚本”，无需写作能力。
- **分享零门槛**：生成分享链接后直接复制 `/s/<token>` 发给学生或家长，对方在手机浏览器打开即可播放，无需登录。
- **异常可恢复**：生成任务落盘 `tasks.json`，服务重启后 `resumePendingOnStartup` 自动续跑，用户不需要重新排队。

结论：**操作可行**，且明显降低了非技术岗位（招生办、社团）的使用门槛。

### 2.4 法律与合规可行性

校园数字人的风险不在技术，而在“谁的脸、谁的声音、说了什么”。本项目在三个层面做约束：

1. **授权层**：数字人形象与声音来自真人样本（`/api/photo`、`/api/voice/clone`），使用前须取得出镜人书面授权；声音权益参照《民法典》第 1023 条肖像权保护规则。
2. **内容层**：内置 10 个高风险词（“包过、保过、代考、替考、答案出售、内部指标、稳赚不赔、绝对安全、百分百通过、无需到场”），任何生成、模板渲染、问答拼装、分享标题/备注都会先扫描；命中即置为 `pending`，必须经人工 `/api/audit/:id/review` 复核通过后才可继续。这直接对应招生宣传“十严禁 / 30 个不得”的红线。
3. **标识层**：按《人工智能生成合成内容标识办法》（2025-09-01 施行），分享页与导出内容须带 AI 生成标识；当前分享页在 `sendHtml` 中输出“本页面由 NEXA 校园数字人计划生成”的说明，导出视频的显式标识需在发布环节补充（列入 7.4 后续项）。

风险与缓解：敏感词表可配置（`compliance-terms.json` 可由 `NEXA_COMPLIANCE_TERMS` 覆盖）；`audit.json` 保留操作者、时间、对象与扫描结果，出现争议时可追溯；分享支持口令与有效期，避免未审核内容外泄。结论：**合规可行，但必须坚持“先审后发”流程**。

### 2.5 可行性结论

技术、经济、操作、合规四个维度均可行，且已有可运行实现与测试证据。项目风险主要集中在第三方 AI 服务的可用性与计费波动、以及合规审查的人工投入，均已在本设计中给出降级与流程对策。

---

## 3 需求分析

### 3.1 用户角色

校园场景的使用者不是“一个用户”，而是五类诉求差异很大的角色；系统用“角色库 + 模板 + 问答”三种语气来源覆盖他们，而不是让每个人从零写稿。

| 编号 | 角色 | 典型身份 | 使用频次 | 核心诉求 | 主要功能 |
| --- | --- | --- | --- | --- | --- |
| U1 | 招生办老师 | 招生宣传岗、院系招生秘书 | 高（每周 3–10 条） | 口径统一、承诺不越线、快速出多条 | 模板播报、合规留痕、分享管理 |
| U2 | 专业课教师 | 专业负责人、实验室教师 | 中（每学期 5–15 条） | 讲清专业与课程，少花时间在拍摄 | 模板播报、问答脚本、角色库 |
| U3 | 在校学生 | 学生记者、班级宣传委员 | 高（活动期集中） | 用自己的数字人做活动播报，风格活泼 | 角色库、问答脚本、分享 |
| U4 | 社团负责人 | 社团社长、指导老师 | 中（招新/活动期） | 招新文案与活动通知快速产出 | 模板播报、分享管理 |
| U5 | 访客 / 家长 | 考生家长、开放日来访者 | 低（被动消费） | 打开链接就能看，手机可播，内容可信 | 分享页（只读） |
| U6 | 宣传审核员 | 宣传部/招生办复核岗 | 中（按条审核） | 一眼看到风险点，能通过/驳回并留痕 | 合规留痕（审核） |
| U7 | 系统管理员 | 信息中心/项目维护者 | 低 | 配置 API Key、数据备份、故障恢复 | 设置页、任务续跑 |

**角色关系与权限边界**：U1–U4 为内容生产者，通过同一套页面操作，权限差异由“内置角色是否可删/改”和“审核结果”体现；U5 只能通过带 token 的分享页只读访问，不接触任何 API 数据；U6 的审核动作写入 `audit.json` 的 `reviewer/note/reviewedAt` 字段；U7 管理 `credentials.json` 与数据目录。

**关键用户故事（节选）**：

- US-1（U1）：作为招生办老师，我希望用“招生咨询老师”角色 + 开学典礼模板，在 3 分钟内生成一条欢迎视频，避免约拍摄。
- US-2（U2）：作为专业课教师，我希望勾选 5 条专业常见问题，自动拼成一段问答口播稿，不用自己写串词。
- US-3（U4）：作为社团负责人，我希望生成带口令的分享链接，只发给已报名的同学。
- US-4（U6）：作为审核员，我希望看到每条内容的敏感词命中详情，并一键通过或驳回。
- US-5（U5）：作为家长，我希望点开链接直接播放，不需要注册或安装。

### 3.2 功能需求

功能编号规则：`FR-域-序号`；优先级 P0 = 课程验收必须演示，P1 = 完整但可降级，P2 = 后续增强。

#### 3.2.1 FR-01 角色库（P0）

**目的**：把“谁在说话”沉淀为可复用资产，避免每条稿子重写语气提示。

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-01-1 | 查询角色列表 | `GET /api/roles` → `{ok, roles}`；内置 6 条（专业课教师、辅导员、招生咨询老师、校园讲解员、社团负责人、在校学生），字段含 `id/name/title/tone/stylePrompt/presetScript/tags/builtin` |
| FR-01-2 | 新增角色 | `POST /api/roles`；`name` 必填 ≤40 字；可选 `title≤60`、`tone≤40`、`stylePrompt≤500`、`presetScript≤2000`、`tags`（≤8 个、每个 ≤16 字）；`id = role-<uuid8>`；`builtin:false`；插入数组头部；写 `audit`（type=role, action=create） |
| FR-01-3 | 修改角色 | `PUT /api/roles/:id`；仅更新请求中出现的字段；不存在返回 404；内置角色**允许修改**，用于校本化语气 |
| FR-01-4 | 删除角色 | `DELETE /api/roles/:id`；`builtin===true` 返回 400「内置角色不可删除，可以修改」；删除后历史记录中引用该 id 的 `roleId` 可能悬空，前端以“角色是否存在”兜底显示（不级联改写，以代码为准） |
| FR-01-5 | 角色绑定数字人 | 前端 `assign-role` 动作把 `roleId` 写入当前 human；卡片显示「当前角色」徽标 |
| FR-01-6 | 预置稿复用 | 角色可带 `presetScript`，前端一键填入数字人稿件，作为该角色的默认口吻样例 |

**验收要点**：内置角色删除被拒且提示中文可读；新建角色后立即出现在列表；修改只影响目标字段。

#### 3.2.2 FR-02 模板播报（P0）

**目的**：把高频、结构固定的稿件（通知、致辞、招新、安全提醒）变成“填空即出稿”。

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-02-1 | 模板列表 | `GET /api/templates` → `{ok, templates}`；服务端为每条追加 `placeholders`（由 `script` 正则解析，去重保序） |
| FR-02-2 | 内置 5 模板 | 开学典礼致辞、校园通知、社团招新、安全提醒、课程介绍；`builtin:true` 不可删除 |
| FR-02-3 | 新建模板 | `POST /api/templates`；`title≤60`、`script≤4000`；可选 `category`、`durationHint`、`tags`；服务端解析占位符并保存 |
| FR-02-4 | 修改 / 删除 | `PUT` 时**重新解析** `placeholders`（避免变量清单与话术不一致）；`DELETE` 对 builtin 返回 400 |
| FR-02-5 | 渲染出稿 | `POST /api/templates/:id/render`，请求 `{values:{变量:值}}`；缺失变量返回 400 且 `missing:[...]`；成功返回 `{script, used, compliance, template:{id,title}}` |
| FR-02-6 | 渲染即留痕 | 每次渲染调用 `scanCompliance(script)`；命中→`audit.status='pending'`，未命中→`'recorded'`；返回体带 `compliance` 供前端展示 |
| FR-02-7 | 页面交互 | 变量表单按 `placeholders` 动态生成（`name="v_<key>"`）；预览区显示字数与「填入当前数字人 / 复制 / 收起」 |

**验收要点**：`{{date}}`/`{{place}}` 均被替换；缺变量报错且不产生半成品；恶意变量名（含空格、超长）不解析。

#### 3.2.3 FR-03 问答脚本（P0）

**目的**：校园内容中大量是“家长/学生反复问的同一批问题”。系统把这些问答做成可勾选素材，一键拼成有开场、有串场、有收尾的口播稿。

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-03-1 | FAQ 维护 | `GET/POST/PUT/DELETE /api/faqs`；`question≤200`、`answer≤1000`；内置 5 条（地址、报到、宿舍、图书馆、奖助学金） |
| FR-03-2 | 多选生成 | `POST /api/scripts/qa`，`faqIds[]`（或内联 `faqs[]`），**至少 1 条**，否则 400「至少选择一条问答」 |
| FR-03-3 | 角色语气 | 可选 `roleId`；解析为 `role:{id,name}` 回传；用于开场白自称与前端预览标签 |
| FR-03-4 | 开场 / 结束语 | `intro` 缺省 `大家好，我是<角色名>。下面用 N 个常见问题，带大家快速了解。`；`outro` 缺省 `以上就是今天的问答内容，如需进一步了解，欢迎到校参观。`；均可自定义（长度上限以代码为准） |
| FR-03-5 | 段落结构 | `segments[]` 依次为：开场、每条 FAQ 的“问 + 答”、结束语；`script = segments.join('\n')` |
| FR-03-6 | 字数统计 | `charCount` = 去掉空白字符后的长度，供“是否超过口播时长”判断 |
| FR-03-7 | 合规与留痕 | 对整段 `script` 扫描；命中→pending 并返回 `hits/terms`；写 `audit`（type=script）；标题缺省 `问答播报（N 问）` |

**验收要点**：4 条 FAQ 生成 6 段（1 开场 + 4×2 + 1 结束）；空选择被拒；角色名出现在开场白；`compliance.passed` 与敏感词一致。

#### 3.2.4 FR-04 合规留痕（P0，差异化重点）

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-04-1 | 词表查询 | `GET /api/compliance/terms` → `{ok, terms, count}`；默认 10 词，可由 `NEXA_COMPLIANCE_TERMS` 覆盖 |
| FR-04-2 | 文本检查 | `POST /api/compliance/check`，`text≤4000`；返回 `{ok, text:<前 200 字>, compliance}`，前端高亮命中词 |
| FR-04-3 | 留痕列表 | `GET /api/audit?limit=50`（最大值 200），可按 `type/status/targetId` 过滤；返回 `{ok, audit, total}`，倒序 |
| FR-04-4 | 待审队列 | 命中敏感词的生成/分享/脚本记录 `status='pending'`；未命中为 `'recorded'`；`approved`/`rejected` 只能由审核动作产生 |
| FR-04-5 | 人工复核 | `POST /api/audit/:id/review`，`decision ∈ {approved, rejected}`；写入 `reviewer`、`note`、`reviewedAt`；若记录 `type==='share'`，同步把分享状态改为 `active` / `rejected` 并返回最新 `publicShare` |
| FR-04-6 | 页面呈现 | 留痕表列「时间/类型/对象/状态/合规/处理」；pending 行显示「通过 / 驳回」按钮；检查面板展示命中词条 |

**验收要点**：含“包过”的文本 `passed:false` 且 `hits>0`；审核后状态与分享状态同步；留痕不可删除（只追加 + 上限裁剪 2000 条）。

#### 3.2.5 FR-05 分享管理（P0）

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-05-1 | 创建分享 | `POST /api/shares`；`humanId≤64` 且数字人必须存在；`videoPath` 指向的文件必须真实存在（在 `DATA_DIR` 或 `UPLOAD_DIR`）；`title` 缺省「<数字人名> 的播报视频」；`note≤300` |
| FR-05-2 | 口令保护 | 可选 `passcode`，正则 `^[A-Za-z0-9]{4,24}$`；存储 `passcodeSalt`（8 字节 hex）与 `passcodeHash = sha256(id:passcode:salt)`；对外输出**剥离**盐与哈希，只暴露 `passcodeProtected:true` |
| FR-05-3 | 有效期 | `expiresInHours ∈ 1..720`，缺省长期有效；服务端换算 `expiresAt`（毫秒时间戳） |
| FR-05-4 | 幂等创建 | 携带 `idempotencyKey` 时，若同键记录存在则直接返回原 `{share,url}`，不新建 token |
| FR-05-5 | 状态与合规 | 对 `title+note` 先扫描；命中则 `status='pending'`，否则 `'active'`；`pending` 分享在 verify 时返回 409 |
| FR-05-6 | 访问校验 | `POST /api/shares/:token/verify`；无口令直接返回播放信息；有口令时校验口令，失败 401 并计数，连续 5 次锁定 10 分钟（429） |
| FR-05-7 | 列表 / 撤销 | `GET /api/shares?humanId=` 返回脱敏列表；`DELETE /api/shares/:id` 置 `status='revoked'`，链接立即失效（verify 返回 410） |
| FR-05-8 | 页面交互 | 创建表单的视频下拉来自当前数字人 `videos[]`；卡片展示状态徽标、访问次数、有效期、口令保护标记；提供「复制链接 / 打开 / 停止分享」 |

**验收要点**：同一 `idempotencyKey` 两次请求返回同一 token；错误口令 5 次后 429；撤销后分享页 410；口令与盐不出现在任何 GET 响应中。

#### 3.2.6 FR-06 数字人与生成（P1，支撑功能）

| 编号 | 需求 | 约束 / 规则 |
| --- | --- | --- |
| FR-06-1 | 工作区读写 | `GET/PUT /api/workspace`；PUT 校验 `humans` 为数组；`deletedIds` 写入 `tombstones.json`；`replaceAll` 全量替换；`mergeOne` 保护 `generating` 生命周期字段不被旧快照覆盖 |
| FR-06-2 | 形象与声音 | `POST /api/photo`（≤20MB，dataUrl）；`POST /api/voice/clone`（≤25MB、≥8KB，创建 DashScope 音色并回写 `voiceId/voiceStatus`） |
| FR-06-3 | 视频生成 | `POST /api/generate`；优先 `photoName` 或 `image_url`；`script` 触发 TTS；`mode` 支持 `full/half`；返回 `taskId` |
| FR-06-4 | 任务查询 | `GET /api/tasks/:id`、`GET /api/tasks`；进度语义 15/35/90/100；最多轮询 180 次 × 10 秒（30 分钟） |
| FR-06-5 | 媒体访问 | `GET /api/media/<file>` 支持 Range（视频拖动）；`/api/upload` 走 OSS 直传策略 |
| FR-06-6 | 断点续跑 | 启动时 `backfillHistories` + `resumePendingOnStartup`；未完成任务从 `tasks.json` 恢复轮询，不重复计费 |

#### 3.2.7 功能优先级与用例索引

| 优先级 | 功能 | 课程演示价值 |
| --- | --- | --- |
| P0 | FR-01~FR-05（角色库/模板/问答/合规/分享） | 完整覆盖“需求→设计→实现→测试”闭环 |
| P1 | FR-06（生成与资产） | 提供真实视频产物，分享页可播放 |
| P2 | 审核队列批量操作、导出带标识水印、定时发布、多语言 | 后续增强，本文只列不实现 |

**核心用例（主成功场景 / 异常）**：

| 用例 | 参与者 | 主流程 | 异常流 |
| --- | --- | --- | --- |
| UC-01 模板出稿 | U1/U2 | 选模板 → 填变量 → 渲染 → 合规结果 → 填入数字人 | 缺变量 400；命中敏感词 pending |
| UC-02 问答出稿 | U2/U4 | 勾选 FAQ → 选角色 → 生成 → 预览 → 填入数字人 | 未勾选 400；含敏感词 pending |
| UC-03 创建分享 | U1/U4 | 选视频 → 填标题/备注 → 设口令/有效期 → 生成链接 | 视频不存在 400；标题命中→pending |
| UC-04 审核 | U6 | 打开留痕 → 看命中词 → 通过/驳回 | 记录不存在 404；decision 非法 400 |
| UC-05 生成视频 | U1/U3 | 填稿 → 提交 → 轮询进度 → 播放 → 分享 | 无 Key 500；超时失败并留错误信息 |

### 3.3 数据流图与数据字典

DFD 采用三层分解：顶层（系统边界）→ 0 层（6 个基本加工）→ 1 层（对加工 2「模板播报」和加工 5「分享分发」再分解），满足课程“DFD ≥3 层、基本加工 ≥4”的要求。图中括号编号即数据字典编号。

#### 3.3.1 顶层数据流图（DFD-0）

```mermaid
flowchart LR
  E1["内容生产者<br/>招生办/教师/学生/社团"]
  E2["宣传审核员"]
  E3["访客 / 家长"]
  E4["DashScope 云服务"]
  P0(("0<br/>校园数字人平台"))

  E1 -- "F1 稿件/模板变量/FAQ 勾选" --> P0
  E1 -- "F2 形象照片/声音样本" --> P0
  E1 -- "F6 分享参数（口令/有效期）" --> P0
  P0 -- "F3 播放链接 /s/token" --> E1
  P0 -- "F4 待审留痕" --> E2
  E2 -- "F5 审核结论（通过/驳回）" --> P0
  E3 -- "F7 打开链接 + 口令" --> P0
  P0 -- "F8 播放页/视频流" --> E3
  P0 -- "F9 合成任务（图片+音频）" --> E4
  E4 -- "F10 视频地址/任务状态" --> P0
```

#### 3.3.2 0 层数据流图（DFD-1）

```mermaid
flowchart LR
  E1["内容生产者"]
  E2["宣传审核员"]
  E3["访客/家长"]
  E4["DashScope"]

  P1["1 角色管理"]
  P2["2 模板播报"]
  P3["3 问答脚本"]
  P4["4 合规审核"]
  P5["5 分享分发"]
  P6["6 数字人生成"]

  D1[("D1 workspace.json<br/>humans/deployments")]
  D2[("D2 roles.json")]
  D3[("D3 templates.json")]
  D4[("D4 faqs.json")]
  D5[("D5 audit.json")]
  D6[("D6 shares.json")]
  D7[("D7 tasks.json / uploads")]

  E1 -- "角色/语气提示" --> P1
  P1 -- "角色记录" --> D2
  D2 -- "角色列表" --> P2
  E1 -- "模板话术 + 变量值" --> P2
  P2 -- "模板记录/占位符" --> D3
  D3 -- "模板与变量" --> P2
  E1 -- "FAQ 勾选 + 开场/结束语" --> P3
  P3 -- "FAQ 查询" --> D4
  D4 -- "问答条目" --> P3
  P2 -- "待检稿件 F11" --> P4
  P3 -- "待检稿件 F11" --> P4
  P4 -- "命中词/检查结果 F12" --> D5
  P4 -- "已检稿件 F13" --> P2
  P2 -- "稿件回填" --> D1
  P3 -- "稿件回填" --> D1
  E1 -- "选择视频/口令/有效期" --> P5
  P5 -- "分享记录" --> D6
  E2 -- "审核结论" --> P4
  P4 -- "分享状态更新" --> D6
  P5 -- "分享链接/播放信息" --> E1
  E3 -- "token + 口令" --> P5
  P5 -- "播放页/视频" --> E3
  E1 -- "照片/声音/稿件" --> P6
  P6 -- "媒体文件" --> D7
  P6 -- "合成请求" --> E4
  E4 -- "任务结果" --> P6
  P6 -- "数字人状态/视频列表" --> D1
  P1 -- "审计记录" --> D5
```

#### 3.3.3 1 层数据流图（加工 2 展开，DFD-2a）

```mermaid
flowchart LR
  E1["内容生产者"]
  D3[("D3 templates.json")]
  D1[("D1 workspace.json")]
  D5[("D5 audit.json")]

  P21["2.1 选模板<br/>读 placeholders"]
  P22["2.2 变量校验<br/>与渲染"]
  P23["2.3 合规扫描<br/>scanCompliance"]
  P24["2.4 写留痕<br/>appendAudit"]
  P25["2.5 回填稿件<br/>script"]

  E1 -- "F14 模板 id + values" --> P21
  D3 -- "F15 script/placeholders" --> P21
  P21 -- "F16 模板骨架" --> P22
  E1 -- "F17 变量值" --> P22
  P22 -- "F18 missing 列表" --> E1
  P22 -- "F19 渲染后稿件" --> P23
  P23 -- "F20 命中词 hits/terms" --> P24
  P23 -- "F21 稿件（未命中则 recorded）" --> P25
  P24 -- "F22 审计记录" --> D5
  P25 -- "F23 稿件写入" --> D1
  P25 -- "F24 预览/字数" --> E1
```

#### 3.3.4 1 层数据流图（加工 5 展开，DFD-2b）

```mermaid
flowchart LR
  E1["内容生产者"]
  E3["访客/家长"]
  D1[("D1 humans/videos")]
  D5[("D5 audit.json")]
  D6[("D6 shares.json")]

  P51["5.1 创建分享<br/>校验视频存在"]
  P52["5.2 生成 token<br/>口令哈希/有效期"]
  P53["5.3 访问校验<br/>token/口令/状态"]
  P54["5.4 撤销/过期<br/>与计数"]

  D1 -- "F25 视频清单" --> P51
  E1 -- "F26 标题/备注/口令/时长" --> P51
  P51 -- "F27 草稿记录" --> P52
  P52 -- "F28 share(token,hash,expiresAt)" --> D6
  P52 -- "F29 分享链接 /s/token" --> E1
  P52 -- "F30 审计记录" --> D5
  E3 -- "F31 token + 口令" --> P53
  D6 -- "F32 记录（不含哈希）" --> P53
  P53 -- "F33 口令失败计数/锁定" --> D6
  P53 -- "F34 播放页/视频 URL" --> E3
  E1 -- "F35 撤销请求" --> P54
  P54 -- "F36 status=revoked" --> D6
  P54 -- "F37 410 已失效" --> E3
```

#### 3.3.5 数据字典

**（1）主要数据流**

| 编号 | 名称 | 来源 → 去向 | 组成 |
| --- | --- | --- | --- |
| F1 | 稿件素材 | 生产者 → P2/P3 | 模板 id、变量键值、`faqIds[]`、`roleId`、`intro`、`outro` |
| F6 | 分享参数 | 生产者 → P5 | `humanId`、`videoPath`、`videoName`、`title`、`note`、`passcode`、`expiresInHours`、`idempotencyKey` |
| F11 | 待检稿件 | P2/P3 → P4 | `text`（≤4000）、`sourceType`（template/script/generate/share）、`targetId` |
| F12 | 检查结果 | P4 → D5 | `{passed, hits[{term,index,length}], checkedAt, terms[]}` |
| F19 | 渲染后稿件 | P22 → P23 | 纯文本，占位符已替换 |
| F22 | 审计记录 | P24 → D5 | `id/createdAt/type/action/targetId/targetName/status/detail/compliance` |
| F28 | 分享记录 | P52 → D6 | `id/token/title/note/status/expiresAt/passcodeSalt/passcodeHash/views/failCount/lockedUntil` |
| F31 | 访问请求 | 访客 → P53 | `token`（路径参数）、`passcode`（可选，body） |

> 说明：3.3.3 与 3.3.4 子图中的 F14–F24、F25–F37 为**分解后的内部数据流**，其组成均复用上表数据项定义（如 F19 即渲染后的 `script`，F28 即一条分享记录），不重复列条；数据存储 D1–D9 与表（2）一一对应。

**（2）数据存储（与真实文件一一对应）**

| 编号 | 文件 | 关键字段 | 写入者 | 约束 |
| --- | --- | --- | --- | --- |
| D1 | `data/workspace.json` | `{humans:[], deployments:[]}` | `/api/workspace` PUT、生成流程 | 单文件全量读写；生成中字段由服务端保护 |
| D2 | `data/roles.json` | `id,name,title,tone,stylePrompt,presetScript,tags,builtin,createdAt,updatedAt` | `/api/roles` 四个方法 | 首次访问以 `DEFAULT_ROLES`（6 条）落盘 |
| D3 | `data/templates.json` | `id,title,category,script,placeholders,durationHint,tags,builtin,...` | `/api/templates` | `placeholders` 始终由 `script` 推导，不信任客户端 |
| D4 | `data/faqs.json` | `id,question,answer,category,tags,builtin,...` | `/api/faqs` | 内置 5 条；删除无保护（允许清理） |
| D5 | `data/audit.json` | `id,createdAt,type,action,targetId,targetName,status,detail,compliance,reviewer,note,reviewedAt,actor,requestId` | `appendAudit`、`/review` | 只追加；超 2000 条裁剪（`slice(0,2000)`）；审核回写仅改状态字段 |
| D6 | `data/shares.json` | `id,token,humanId,humanName,videoPath,videoName,title,note,status,expiresAt,passcodeSalt,passcodeHash,idempotencyKey,views,failCount,lockedUntil,createdAt,updatedAt,lastViewedAt` | `/api/shares` | 哈希与盐不出现在任何对外响应 |
| D7 | `data/tasks.json`、`data/uploads/*` | 任务快照；媒体文件 | `upsertTaskRecord`、`/api/upload`、`/api/tts` | 任务用于重启续跑；上传文件名白名单化 |
| D8 | `data/compliance-terms.json` | `[{term,level,note}]` 或字符串数组 | `/api/compliance/terms` 首次落盘 | 10 词；可用环境变量覆盖 |
| D9 | `data/tombstones.json` | `[{id,at}]` 或 `[id]` | `/api/workspace` PUT | 仅保留最近 2000 条，防止旧快照复活已删记录 |

**（3）关键数据项定义**

| 数据项 | 类型 / 约束 | 说明 |
| --- | --- | --- |
| `human.id` | string，`h_<uuid>` 风格 | 数字人主键 |
| `human.name` | string ≤40 | 出镜人/数字人名称，分享标题默认引用 |
| `human.roleId` | string \| null | 逻辑外键 → `roles.id`，可为空 |
| `human.script` | string ≤4000（前端限制） | 口播稿，可由模板/问答回填 |
| `human.status` | `ready` \| `generating` \| `published` | 生成中禁止被旧快照覆盖 |
| `human.videos[]` | 数组，最多 20 条 | 元素 `{path, dsTaskId, createdAt, script, model, mode, voice}` |
| `role.builtin` | boolean | 为 true 时 DELETE 返回 400 |
| `template.placeholders` | string[] | 去重、保序、形如 `date` |
| `faq.question/answer` | ≤200 / ≤1000 | 问答对 |
| `share.token` | base64url，18 字节随机 | 分享链接 `/s/<token>` |
| `share.status` | `active` \| `pending` \| `rejected` \| `revoked` | 另由 `expiresAt` 派生“已过期” |
| `share.expiresAt` | number（ms）\| null | null = 长期 |
| `audit.status` | `recorded` \| `pending` \| `approved` \| `rejected` | 与前端状态文案一一对应 |
| `task.status` | `submitted` \| `polling` \| `downloading` \| `succeeded` \| `failed` | 进度 15/35/90/100 |

**（4）加工说明（IPO 摘要）**

| 加工 | 输入 | 处理 | 输出 |
| --- | --- | --- | --- |
| 1 角色管理 | 角色字段 | 校验长度 → 组 id → 落盘 → 审记 | 角色列表 |
| 2 模板播报 | 模板 id、变量值 | 解析占位符 → 校验缺失 → 替换 → 扫描 → 留痕 | 稿件、缺失列表、合规结果 |
| 3 问答脚本 | FAQ 勾选、角色、开场/结束语 | 取 FAQ → 拼 segments → 统计字数 → 扫描 → 留痕 | 稿件、字数、合规结果 |
| 4 合规审核 | 文本、审核结论 | `indexOf` 扫描 → 置 pending/recorded → 人工复核 → 同步分享状态 | 命中词、审核后状态 |
| 5 分享分发 | 视频、口令、有效期 | 校验视频存在 → 生成 token/盐/哈希 → 脱敏 → 访问/锁定/撤销 | 链接、播放页、状态 |
| 6 数字人生成 | 图片+音频 | 提交 DashScope → 轮询 → 下载 → 更新 human | 视频、任务进度 |

### 3.4 ER 图与数据实体

#### 3.4.1 实体联系图

系统采用“JSON 文件即表”的实现方式，实体关系在逻辑层成立、在存储层为**弱外键**（字段名约定，无数据库约束）。ER 图如下：

```mermaid
erDiagram
  ROLE ||--o{ HUMAN : "roleId 绑定语气"
  HUMAN ||--o{ DEPLOYMENT : "部署记录"
  HUMAN ||--o{ SHARE : "视频分享"
  HUMAN ||--o{ TASK : "生成任务"
  AUDIT }o--o| HUMAN : "targetId 多态引用"
  AUDIT }o--o| TEMPLATE : "targetId 多态引用"
  AUDIT }o--o| SHARE : "targetId 多态引用"
  TEMPLATE ||--o{ AUDIT : "渲染留痕"
  FAQ }o--o{ AUDIT : "脚本留痕"

  HUMAN {
    string id PK
    string name
    string roleId FK
    string script
    string status
    string voiceId
    number createdAt
  }
  DEPLOYMENT {
    string id PK
    string humanId FK
    string kind
    string path
    number createdAt
  }
  ROLE {
    string id PK
    string name
    string tone
    string stylePrompt
    string presetScript
    boolean builtin
  }
  TEMPLATE {
    string id PK
    string title
    string script
    boolean builtin
  }
  FAQ {
    string id PK
    string question
    string answer
    string category
  }
  SHARE {
    string id PK
    string token UK
    string humanId FK
    string status
    number expiresAt
    number views
  }
  AUDIT {
    string id PK
    string type
    string targetId
    string status
    string reviewer
  }
  TASK {
    string id PK
    string humanId FK
    string status
    number progress
  }
```

#### 3.4.2 实体说明

| 实体 | 存储 | 主键 | 生命周期 | 说明 |
| --- | --- | --- | --- | --- |
| HUMAN 数字人 | `workspace.json` | `id` | 创建→生成中→就绪/已发布；可删除（写墓碑） | 一条记录同时承载形象、声音、稿件与历史视频 |
| DEPLOYMENT 部署 | `workspace.json` | `id`（`dep-<时间戳>`） | 只增 | 记录 mp4/html/iframe 三种导出形态 |
| ROLE 角色 | `roles.json` | `id`（`role-<uuid8>`） | 内置 6 条不可删；自定义可增删改 | 语气资产的源头 |
| TEMPLATE 模板 | `templates.json` | `id`（`tpl-*`） | 内置 5 条不可删 | 占位符由代码解析，不允许客户端直传 |
| FAQ 问答 | `faqs.json` | `id`（`faq-*`） | 可增删改 | 问答脚本的素材库 |
| SHARE 分享 | `shares.json` | `id`（uuid） | active→（pending→active/rejected）→revoked/expired | `token` 唯一；`humanName/videoName` 冗余快照，防数字人改名后历史失真 |
| AUDIT 留痕 | `audit.json` | `id`（uuid） | 只追加，最多 2000 条 | 通过 `type+targetId` 多态指向被操作对象 |
| TASK 任务 | `tasks.json` | `taskId` | submitted→polling→downloading→succeeded/failed | 用于重启续跑与进度展示 |

#### 3.4.3 关系与完整性规则

1. **角色—数字人（1:N）**：`human.roleId` 可为空；角色删除时前端将相关 human 的 `roleId` 置空，历史稿件不受影响（与删除确认文案“已填进数字人的稿件不受影响”一致）。
2. **数字人—分享（1:N）**：分享只引用视频文件路径，不复制视频；若文件被清理，verify 仍返回链接但播放失败，属于已知边界（以代码为准）。
3. **留痕的多态引用**：`audit.type ∈ {generate, share, script, role, template, faq}`，`targetId` 指向对应实体 id；删除实体**不级联删除**留痕，保证审计链完整。
4. **弱外键与一致性**：所有写入为“读文件 → 改数组 → 写回”，无事务；冲突窗口极小（单进程 + 单用户），并通过墓碑（删除防复活）与幂等键（分享防重复）补偿。

### 3.5 非功能需求

#### 3.5.1 性能

| 编号 | 指标 | 目标 | 依据 |
| --- | --- | --- | --- |
| NFR-P1 | 本地 API 响应 | P95 < 200 ms（常规 CRUD） | 数据量 ≤ 数千条 JSON，`readFile`+`JSON.parse` 毫秒级 |
| NFR-P2 | 合规扫描 | 4000 字 × 10 词 < 10 ms | `indexOf` 线性扫描，无正则回溯 |
| NFR-P3 | 首屏可交互 | < 1 s（本地） | 单文件前端，无打包、无外部 JS 依赖 |
| NFR-P4 | 视频生成 | 5–15 分钟；轮询间隔 10 s；上限 180 次（30 分钟） | `runGeneration` 的 `maxAttempts=180` |
| NFR-P5 | 留痕/列表查询 | 单次返回 ≤ 200 条，全表 ≤ 2000 条 | `limit` 上限与 `slice(0,2000)` |
| NFR-P6 | 媒体播放 | 支持 Range 拖动，首帧 < 2 s（局域网） | `serveStatic` 处理 `Accept-Ranges` |

#### 3.5.2 安全

| 编号 | 要求 | 实现要点 |
| --- | --- | --- |
| NFR-S1 | API Key 不落前端、不回显 | Key 存 `credentials.json`（本机）；`GET /api/config` 只返回 `keyMasked` |
| NFR-S2 | 防路径穿越 | 静态文件解析后必须 `resolved.startsWith(PUBLIC)`，否则 403；媒体文件名白名单化 |
| NFR-S3 | 请求体与文件大小限制 | `readBody` 上限 5 MB；照片 ≤20 MB；声音 ≤25 MB 且 ≥8 KB |
| NFR-S4 | 分享口令安全 | 不存明文；`sha256(id:passcode:salt)`；连续失败 5 次锁定 10 分钟；对外响应剥离 `passcodeHash/passcodeSalt/failCount/lockedUntil` |
| NFR-S5 | 可追溯 | 每个请求生成/透传 `X-Request-Id`，并写入留痕 `requestId` |
| NFR-S6 | 跨域最小化 | API 统一 CORS 头，仅开放课程演示所需方法（GET/POST/PUT/DELETE/OPTIONS） |

#### 3.5.3 合规

| 编号 | 要求 | 实现要点 |
| --- | --- | --- |
| NFR-C1 | 生成/分享/脚本/模板/角色/问答全程留痕 | 六类动作均调用 `appendAudit` |
| NFR-C2 | 命中高风险词不得直接发布 | 置 `pending`；分享 verify 返回 409；须人工复核 |
| NFR-C3 | AI 生成内容标识 | 分享页脚注“本页面由 NEXA 校园数字人计划生成”；导出视频显式标识列为后续项 |
| NFR-C4 | 真人授权 | 形象/声音上传前由使用者签署授权；系统保留样本与克隆记录 |
| NFR-C5 | 未成年人保护 | 涉及未成年学生的稿件须经审核员复核；口令分享用于限定范围 |

#### 3.5.4 可用性与可维护性

| 编号 | 要求 | 实现要点 |
| --- | --- | --- |
| NFR-U1 | 单页应用可直接刷新子路径 | 非 API/非 `/s/` 路径回退 `index.html`；未知 API 返回 404 中文提示 |
| NFR-U2 | 服务重启不丢任务 | 启动时 `backfillHistories` + `resumePendingOnStartup`，任务从 `tasks.json` 续跑 |
| NFR-U3 | 旧客户端不复活已删数据 | `tombstones.json` 记录删除 id，PUT 时过滤 |
| NFR-U4 | 重复提交不产生重复分享 | `idempotencyKey` 命中即返回原记录 |
| NFR-U5 | 错误可定位 | 400 响应带 `field` 或 `missing`；前端把错误挂到对应表单字段 |
| NFR-M1 | 可读可维护 | 后端单文件分层（配置/模型/存储/业务/路由）；函数命名语义化，注释中文 |
| NFR-M2 | 可测试 | 提供 `tests/api-smoke.mjs`，可指定 `PORT` 与 `NEXA_DATA_DIR` 隔离数据 |

#### 3.5.5 兼容性与数据规模

- 浏览器：Chrome/Edge 最近两个大版本、Safari iOS 15+、微信内置浏览器（分享页只读场景）。
- 数据规模假设：数字人 ≤ 200、模板 ≤ 100、FAQ ≤ 500、分享 ≤ 5000、留痕 ≤ 2000（超出按上限裁剪）。
- 单机并发假设：≤ 10 个同时在线（校园内部工具），生成任务串行排队由云端承担。

## 4 总体设计

### 4.1 系统架构

系统采用**单进程、无框架、文件即数据库**的分层架构：前端一个 HTML 文件，后端一个 Node 脚本，两者通过 JSON over HTTP 通信，媒体与数据全部落在本机目录。选择该架构的核心理由是：校园场景的真实约束是“内容安全 + 快速上线 + 可审计”，而不是高并发；单机能显著降低部署与排障成本，也让课程设计可以把注意力放在流程与状态正确性上。

```mermaid
flowchart TB
  subgraph L1["表现层 · public-web/index.html（2587 行）"]
    A["数字人资产库 / 详情 / 设置 / 教程"]
    B["校园工作台（2037–2541）<br/>角色库 · 模板播报 · 问答脚本 · 合规留痕 · 分享管理"]
    C["分享页 /s/:token（服务端渲染 601–704）"]
  end

  subgraph L2["接入层 · HTTP Server（1537–1577）"]
    R["路由分发<br/>/api/* → handleApi ｜ /s/* → handleSharePage ｜ 静态资源 → public-web"]
  end

  subgraph L3["应用层 · handleApi（709–1532）"]
    A1["工作区 / 配置 / 模型目录"]
    A2["照片 · TTS · 声音克隆 · 上传 · 媒体"]
    A3["角色 · 模板 · 问答脚本"]
    A4["合规检查 · 留痕 · 人工复核"]
    A5["分享创建 · 访问校验 · 撤销"]
    A6["视频生成任务"]
  end

  subgraph L4["领域服务与适配层"]
    S1["DashScope 适配（163–458）"]
    S2["模板渲染（533–550）"]
    S3["合规扫描（551–572）"]
    S4["口令与脱敏（573–586）"]
    S5["任务状态机（277–369）"]
  end

  subgraph L5["数据层"]
    F1["JSON 数据（data/*.json）"]
    F2["媒体文件（data/uploads、data/media）"]
    F3["凭据（credentials.json，本机）"]
    F4["部署快照（tombstones.json）"]
  end

  X["DashScope 云服务<br/>视频合成 / TTS / 声音克隆 / OSS"]

  B -->|fetch JSON| R
  C -->|播放/校验| R
  R --> A1 & A2 & A3 & A4 & A5 & A6
  A3 --> S2
  A4 --> S3
  A5 --> S4 & S3
  A6 --> S5
  A2 & A6 --> S1
  A1 --> F3
  A3 & A4 & A5 --> F1
  A6 --> F2 & F1
  A1 --> F1 & F4
  S1 <--> X
```

**架构约束（设计原则）**：

1. **单一写入口**：所有数据修改都经过 `handleApi` 的路由分支，前端从不直写文件，保证校验与留痕集中。
2. **派生数据不落库**：`templates.placeholders` 每次由 `script` 推导；`passcodeProtected` 由是否存在哈希派生；避免两处真相。
3. **服务端渲染的分享页**：`handleSharePage` 直接返回 HTML（601–704），访客无需加载主应用，减少攻击面与首屏成本。
4. **失败不污染状态**：口令错误只递增 `failCount`，不改变 `status`；生成失败保留 `error` 字段并允许重试。

### 4.2 模块划分

模块按“校园功能域”切分，前端 5 个 tab 与后端 6 个业务路由组一一对应，另设 3 个基础模块。共 10 个模块（≥4，满足课程要求）。

| 模块 | 名称 | 职责 | 关键实现（行号） | 依赖 |
| --- | --- | --- | --- | --- |
| M1 | 配置与模型目录 | API Key 存取、模型/音色清单、连通性 | `CONFIG_DEFAULTS` 36–58；`getModels` 60–98；`/api/config` 867–891；`/api/models` 733–792 | L5 凭据 |
| M2 | 工作区与资产 | 数字人增删改查、视频历史、墓碑合并、生成续跑 | `readWorkspace` 100–118；`backfillHistories`/`resume` 371–431；`/api/workspace` 795–864 | M1、M3 |
| M3 | 生成与媒体 | 照片/声音上传、TTS、S2V 提交轮询下载、媒体访问 | DashScope 163–458；`/api/generate` 981–1045；`/api/tasks` 1048–1058；`/api/media` 1061–1072；`/api/upload` 1079–1126 | 云服务 |
| M4 | 角色库 | 6 内置角色 + 自定义 CRUD + 内置保护 | `DEFAULT_ROLES` 473–480；路由 1132–1188 | 存储、审计 |
| M5 | 模板播报 | 模板 CRUD、占位符解析、变量校验、渲染出稿 | `DEFAULT_TEMPLATES` 482–488；`placeholdersOf`/`renderTemplateVars` 533–550；路由 1190–1268 | M7 |
| M6 | 问答脚本 | FAQ CRUD、多选拼装、开场/结束语、字数统计 | `DEFAULT_FAQS` 490–496；路由 1270–1360 | M4、M7 |
| M7 | 合规与留痕 | 词表、扫描、审计写入、人工复核、分享状态联动 | `DEFAULT_TERMS` 498–500；`scanCompliance` 551–564；`appendAudit` 565–572；路由 1362–1408 | 存储 |
| M8 | 分享管理 | 创建/幂等/口令/有效期/访问校验/撤销/脱敏 | `publicShare`/`shareActive` 573–586；分享页 601–704；路由 1410–1528 | M2、M7 |
| M9 | 前端校园工作台 | 5 tab 渲染、表单校验、预览、复制/打开/撤销 | `campusState` 2039–2046；`campusApi` 2055–2070；渲染 2095–2339；提交 2371–2432；交互 2433–2538 | M4–M8 |
| M10 | 前端基础页面 | 资产库、详情、设置、教程、生成进度 | 页面 700–931；`loadWorkspace` 973–1004；`deployAction` 1804–1827 | M2、M3 |

**模块依赖图**：

```mermaid
flowchart LR
  M9 --> M4 & M5 & M6 & M7 & M8
  M8 --> M2 & M7
  M5 --> M7
  M6 --> M4 & M7
  M4 --> M7
  M2 --> M3
  M10 --> M2 & M3
  M1 --> M3
```

**模块间契约**：M4–M8 只通过 HTTP 暴露给 M9，不互相直接调用；共享的只有三类基础能力——`readExt/writeExt`（存储）、`scanCompliance`（合规）、`appendAudit`（留痕）。这样任何校园功能下线都不会破坏其他模块。

### 4.3 接口设计

**统一约定**：所有 API 返回 JSON，成功为 `{ok:true, ...}`，失败为 `{ok:false, error:"<中文提示>"}`；失败时按需附加 `field`（定位表单字段）或 `missing`（缺失变量）。响应头带 `X-Request-Id`，同时写入留痕的 `requestId`。

| # | 方法 | 路径 | 请求要点 | 成功响应要点 | 主要错误 |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/api/health` | 无 | `{ok, service:'nexa-web', hasKey}` | — |
| 2 | GET | `/api/models` | 无 | `{video[], tts[], voices[]}`（无 Key 时用内置清单兜底） | — |
| 3 | GET | `/api/workspace` | 无 | `{humans[], deployments[]}` | — |
| 4 | PUT | `/api/workspace` | `{humans[], deployments[], deletedIds[], replaceAll?, mergeOne?}` | `{humans[], ids[]}` | 400 `humans 必须是数组` |
| 5 | GET | `/api/config` | 无 | `{keyMasked, baseUrl, videoModel, ttsModel}` | — |
| 6 | PUT | `/api/config` | `{apiKey?, baseUrl?}` | `{ok, keyMasked}` | 400 Base URL 非法 |
| 7 | POST | `/api/tts` | `{text≤500, voice?, model?}` | `{audioUrl, ...}`（本地缓存音频） | 400 文本为空/过长；500 云端失败 |
| 8 | POST | `/api/photo` | `{dataUrl}`（base64，≤20MB） | `{photoName}` | 400 格式不支持/过大 |
| 9 | POST | `/api/voice/clone` | `{humanId, dataUrl}`（≤25MB、≥8KB） | `{voiceId, voiceStatus, voiceSample}` | 400 音频过短/过大；500 克隆失败 |
| 10 | POST | `/api/generate` | `{humanId, photoName?, script?, image_url?, audio_url?, mode?, voice?, resolution?}` | `{taskId, videoModel, resolution, ttsModel, voice, mode}` | 400 缺素材；500 未配置 Key |
| 11 | GET | `/api/tasks/:id` | 路径参数 | `{task:{status, progress, videoUrl?, error?}}` | 404 任务不存在 |
| 12 | GET | `/api/tasks` | 无 | `{tasks[]}` | — |
| 13 | GET | `/api/media/<file>` | Range 可选 | 视频/音频流（206） | 404 文件不存在 |
| 14 | POST | `/api/upload` | 原始二进制或表单 | `{ossUrl}` / 本地兜底 | 400 无内容；500 策略失败 |
| 15 | GET | `/api/roles` | 无 | `{roles[]}` | — |
| 16 | POST | `/api/roles` | `{name*, title?, tone?, stylePrompt?, presetScript?, tags?}` | `{role}` | 400 名称为空/超长 |
| 17 | PUT | `/api/roles/:id` | 同上（部分字段） | `{role}` | 404 不存在 |
| 18 | DELETE | `/api/roles/:id` | 无 | `{ok, id}` | 400 内置不可删；404 |
| 19 | GET | `/api/templates` | 无 | `{templates[]}`（含 `placeholders`） | — |
| 20 | POST | `/api/templates` | `{title*, script*, category?, durationHint?, tags?}` | `{template}` | 400 标题/话术为空或超长 |
| 21 | PUT | `/api/templates/:id` | 部分字段 | `{template}`（重算占位符） | 404 |
| 22 | DELETE | `/api/templates/:id` | 无 | `{ok, id}` | 400 内置不可删 |
| 23 | POST | `/api/templates/:id/render` | `{values:{k:v}}` | `{script, used, compliance, template:{id,title}}` | 400 + `missing[]`；404 |
| 24 | GET | `/api/faqs` | 无 | `{faqs[]}` | — |
| 25 | POST | `/api/faqs` | `{question*, answer*, category?, tags?}` | `{faq}` | 400 超长 |
| 26 | PUT | `/api/faqs/:id` | 部分字段 | `{faq}` | 404 |
| 27 | DELETE | `/api/faqs/:id` | 无 | `{ok, id}` | 404 |
| 28 | POST | `/api/scripts/qa` | `{faqIds[] 或 faqs[], roleId?, intro?, outro?}` | `{script, segments[], charCount, compliance, role}` | 400 未选择问答 |
| 29 | GET | `/api/compliance/terms` | 无 | `{terms[], count}` | — |
| 30 | POST | `/api/compliance/check` | `{text≤4000}` | `{text:前200字, compliance}` | 400 文本为空 |
| 31 | GET | `/api/audit?limit&type&status&targetId` | 查询参数 | `{audit[], total}` | — |
| 32 | POST | `/api/audit/:id/review` | `{decision:'approved'\|'rejected', note?}` | `{record, share?}` | 400 结论非法；404 |
| 33 | POST | `/api/shares` | `{humanId*, videoPath*, title?, note?, passcode?, expiresInHours?, idempotencyKey?}` | 201 `{share, url}` | 400 视频不存在/口令格式；404 数字人不存在 |
| 34 | GET | `/api/shares?humanId=` | 查询参数 | `{shares[]}`（脱敏） | — |
| 35 | DELETE | `/api/shares/:id` | 无 | `{share}`（status=revoked） | 404 |
| 36 | POST | `/api/shares/:token/verify` | `{passcode?}` | `{title, note, humanName, videoUrl, views, expiresAt, createdAt}` | 401 口令错误；409 待审核；410 已撤销/过期；429 锁定；404 |
| 37 | GET | `/s/:token` | 路径参数 | 分享 HTML 页面（含口令表单） | 410/409/404 错误页 |

**接口契约示例（渲染出稿）**：

```json
// POST /api/templates/tpl-ceremony/render  {"values":{"date":"9 月 1 日","place":"中心广场"}}
{"ok":true,
 "script":"各位新同学，大家好！今天是 9 月 1 日，我们在中心广场……",
 "used":["date","place"],
 "compliance":{"passed":true,"hits":[],"checkedAt":1733731200000,"terms":["包过","保过"]},
 "template":{"id":"tpl-ceremony","title":"开学典礼致辞"}}
```

### 4.4 数据设计

**目录布局**（`NEXA_DATA_DIR` 可整体迁移，Windows 缺省为项目内 `.nexa`）：

```text
<NEXA_DATA_DIR>/
├── data/
│   ├── workspace.json          # humans + deployments
│   ├── roles.json              # 角色库（6 内置 + 自定义）
│   ├── templates.json          # 模板（5 内置 + 自定义）
│   ├── faqs.json               # 问答库（5 内置 + 自定义）
│   ├── shares.json             # 分享记录（含哈希与计数）
│   ├── audit.json              # 留痕（≤2000）
│   ├── compliance-terms.json   # 敏感词表
│   ├── tasks.json              # 生成任务快照（续跑）
│   ├── tombstones.json         # 删除墓碑（≤2000）
│   ├── uploads/                # 照片、声音、上传文件
│   └── media/                  # 合成视频（/api/media 暴露）
└── credentials.json            # API Key（仅本机，权限 600 语义）
```

**存储策略**：

| 策略 | 做法 | 目的 |
| --- | --- | --- |
| 首次落盘 | `readExt` 在文件缺失时用默认种子写入 | 保证空目录开箱可用，且种子可被用户修改 |
| 读改写 | 每次请求整体读数组→修改→整体写回 | 实现简单、可人工修复；单进程下无并发写冲突 |
| 上限裁剪 | 留痕 2000、墓碑 2000、视频历史 20 | 防止单文件无限膨胀 |
| 脱敏输出 | `publicShare` 剔除哈希/盐/失败计数/幂等键 | 防离线爆破与信息泄露 |
| 快照冗余 | 分享保存 `humanName/videoName` | 数字人改名/删除后分享页仍可读 |
| 幂等 | `idempotencyKey` 去重 | 表单重复提交不产生多条 token |

**数据一致性边界**：JSON 文件不是事务性存储，若进程在写回中途被杀，可能留下半写文件（真实风险）。缓解：写入前 `JSON.stringify(..., null, 2)` 一次性生成字符串；关键数据（workspace/tasks）在服务启动时可被 `backfillHistories` 修复历史视频列表；课程演示环境建议每日备份 `data/`。

### 4.5 部署与运行

| 项 | 值 |
| --- | --- |
| 启动命令 | `node server-web.mjs`（无需 npm install） |
| 端口 | `PORT` 环境变量，缺省 8787（以代码为准） |
| 监听地址 | `HOST`，缺省 `0.0.0.0`（局域网内手机可访问分享页） |
| 数据目录 | `NEXA_DATA_DIR`；未设置时 Windows 用项目内 `.nexa`，其他平台用临时目录 |
| 配置 | `credentials.json` 或设置页写入 `apiKey/baseUrl` |
| 反向代理 | 可选；需保留 `X-Request-Id` 与 Range 头 |
| 备份 | 备份 `data/` 与 `credentials.json`；媒体文件可单独归档 |
| 运行自检 | 访问 `/api/health` 看 `hasKey`；无 Key 时生成接口返回 500，其余校园功能仍可用 |

### 4.6 AI 模型组件封装

课程要求 AI 类项目说明“模型与数据组件如何封装、数据来源与隐私合规”，本节对应说明：

1. **封装边界**：所有云端 AI 调用集中在 `server-web.mjs` 163–458 的适配函数（`dashscopeSubmit`、`dashscopePoll`、`downloadTo`、`dashscopeTts`、`cloneVoiceAndWait`），业务路由只依赖这些函数的返回值，不感知 HTTP 细节。更换模型只需改 `CONFIG_DEFAULTS` 的模型名或适配层。
2. **异步任务封装**：S2V 是长任务，适配层把“提交 → 轮询 → 下载”封装为 `runGeneration` 状态机（submitted→polling→downloading→succeeded/failed），并把进度映射为 15/35/90/100，前端只轮询 `/api/tasks/:id`。
3. **降级**：`/api/models` 在无 Key 或云端不可用时返回内置模型/音色清单（733–792），保证设置页可操作；生成类接口明确报“未配置 API Key”，不静默失败。
4. **数据来源**：形象照片与声音样本由使用者上传（真实出镜人，需授权）；模板话术、FAQ、敏感词表由项目组编写并标注来源（[R2][R6]）；不抓取学生个人信息，不把校内外个人数据送入模型训练。
5. **隐私与最小化**：样本仅存本机 `uploads/`，云端仅接收本次合成所需的图片/音频 URL；密钥仅存本机且接口只回显掩码；分享页不暴露上传者与原始文件名以外的元数据。
6. **生成内容的可核查性**：模板与问答脚本采用**确定性拼装**（非 LLM 自由生成），同一输入必得同一输出，便于逐字审核与复现；这是校园场景相较“AI 自由写作”的关键设计取舍。

## 5 详细设计

本章对四条关键流程（模板渲染、问答生成、合规检查、分享创建/校验）给出时序与状态设计，并补充生成任务状态机、类图与错误码规范。所有时序图中的参与名与代码模块编号（M1–M10）对应。

### 5.1 模板渲染流程

**触发**：M9 在「模板播报」tab 中填完变量后提交；对应 `POST /api/templates/:id/render`（1254–1268 行）。

```mermaid
sequenceDiagram
  autonumber
  actor T as 教师(U2)
  participant W as 校园工作台 M9
  participant A as API M5
  participant S as 存储(读 templates.json)
  participant C as 合规扫描 M7
  participant U as 留痕 M7

  T->>W: 选择模板 + 填写 {{变量}}
  W->>A: POST /api/templates/:id/render {values}
  A->>S: readExt(templates.json) 查找 tpl
  alt 模板不存在
    A-->>W: 404 模板不存在
  else 模板存在
    A->>A: placeholdersOf(script) → 变量清单
    A->>A: 遍历 values：缺失记入 missing，命中替换
    alt missing 非空
      A-->>W: 400 {error:"缺少变量", missing:[...]}
    else 变量齐全
      A->>C: scanCompliance(script)
      C-->>A: {passed, hits, terms}
      A->>U: appendAudit(type=template, status=pending/recorded)
      A-->>W: {script, used, compliance, template}
      W->>W: 预览 + 字数徽标
      T->>W: 点击「填入当前数字人」
      W->>W: human.script = script → PUT /api/workspace
    end
  end
```

**渲染算法（示意，细节以代码为准）**：

```text
输入: tpl.script（≤4000 字），values（键值对，键仅 [A-Za-z0-9_]{1,30}）
输出: {script, used[], missing[]}

1. 用正则 /\{\{\s*([A-Za-z0-9_]{1,30})\s*\}\}/g 扫描骨架
2. 每个匹配 k：
   a. value = values[k]
   b. 若 value 为 undefined/null/空串 → missing.push(k)，保留原占位符
   c. 否则 used.push(k)，用 String(value) 替换
3. script = 替换后的整段文本
4. 复杂度 O(L + Σ|value|)，L 为骨架长度；单次渲染 < 1 ms
```

**设计要点**：

- **变量名白名单**：正则只接受字母、数字、下划线且 ≤30 字符，避免注入 HTML/模板指令；渲染结果一律按纯文本处理（前端 `escapeHtml` 后再展示）。
- **缺失即失败**：不做“空值替换为空白”，避免出现“各位同学，大家好，今天是 ，我们在 举行……”这类半成品被误发布。
- **只渲染不落库**：渲染结果不写回 template，模板保持骨架可复用；回填数字人是显式动作（用户点击），防止覆盖手工稿。
- **合规前置**：渲染即扫描，命中即 `pending`，前端在预览区直接显示命中词，用户可改稿后重渲染。

### 5.2 问答脚本生成流程

**触发**：M9 勾选 FAQ 后点击「生成播报脚本」；对应 `POST /api/scripts/qa`（1327–1360 行）。

```mermaid
sequenceDiagram
  autonumber
  actor T as 社团负责人(U4)
  participant W as 校园工作台 M9
  participant A as API M6
  participant F as faqs.json
  participant R as roles.json
  participant C as 合规 M7
  participant U as 留痕 M7

  T->>W: 勾选 4 条 FAQ + 选角色 + 编辑开场/结束语
  W->>A: POST /api/scripts/qa {faqIds, roleId, intro, outro}
  A->>A: 校验 faqIds 非空（否则 400 至少选择一条问答）
  A->>F: 按 id 取 FAQ，保持勾选顺序
  A->>R: roleId 存在时取角色名
  A->>A: intro = 自定义 || 缺省（含角色名与 N）
  A->>A: segments = [intro] + 每条[问, 答] + [outro]
  A->>A: script = segments.join('\n')
  A->>A: charCount = script 去空白后的长度
  A->>C: scanCompliance(script)
  A->>U: appendAudit(type=script, title=问答播报（N 问）)
  A-->>W: {script, segments, charCount, compliance, role}
  W->>W: 预览 → 填入当前数字人 / 复制
```

**段落结构（`segments[]`）**：

| 序号 | 内容 | 来源 |
| --- | --- | --- |
| 0 | 开场白 | `intro` 或缺省串（角色名、问题数） |
| 1..2N | 第 i 条 FAQ 的「问」与「答」 | `faqs[i].question/answer` |
| 2N+1 | 结束语 | `outro` 或缺省串 |

**关键规则**：

- 只接受 `faqIds` 或内联 `faqs[]` 两种输入，**至少一条**；不存在的 id 被跳过（不报错），避免前端状态过期导致整单失败。
- 开场白缺省模板中含 `N`（问题数），角色名缺省为“老师/学长”等中性称谓；结束语缺省为“欢迎到校参观”。
- `charCount` 是“可播字数”，按去空白计算；以 4 字/秒估算，150 字约 40 秒，前端据此提示时长。
- 与模板流程一致，问答脚本也**不调用 LLM**：答案全部来自 FAQ 原文，保证口径统一、可逐字审计。

### 5.3 合规检查与审核流程

**扫描算法**（`scanCompliance`，551–564 行）：对每个敏感词执行 `indexOf` 循环，记录 `{term, index}`，最多保留 50 个命中；返回 `{passed: hits.length===0, hits, checkedAt, terms}`。复杂度 O(T×L)，4000 字 × 10 词实测 < 10 ms。

```text
for term in terms:
    idx = text.indexOf(term)
    while idx >= 0 and hits.length < 50:
        hits.push({term, index: idx})
        idx = text.indexOf(term, idx + term.length)
passed = hits.length == 0
```

**留痕状态机**（`audit.status`）：

```mermaid
stateDiagram-v2
  [*] --> recorded: 扫描未命中
  [*] --> pending: 扫描命中
  pending --> approved: 审核员通过
  pending --> rejected: 审核员驳回
  recorded --> approved: 补审（可选）
  recorded --> rejected: 补审（可选）
  approved --> [*]
  rejected --> [*]
```

**分享状态联动**（审核动作对 `share` 类型记录的副作用）：

```mermaid
stateDiagram-v2
  [*] --> pending: 创建时命中敏感词
  [*] --> active: 创建时未命中
  pending --> active: 审核通过
  pending --> rejected: 审核驳回
  active --> revoked: 创建者撤销
  active --> expired: 超过 expiresAt
  revoked --> [*]
  rejected --> [*]
  expired --> [*]
```

**设计要点**：

- **命中不阻断创建**：创建分享时若标题/备注命中，记录仍会生成（`status=pending`），但访问时返回 409“待审核”，防止“先发后审”。
- **审核只改状态**：`review` 路由不重算扫描结果，保留原始 `compliance` 快照，保证“审核时看到的就是当时命中的词”。
- **分享状态与留痕一致性**：`review` 对 `type==='share'` 的记录同步更新 `shares.json`，并在响应中回传最新 `publicShare`，前端无需二次请求。
- **不可删除**：留痕无 DELETE 接口，只能追加与被裁剪，符合审计要求。

### 5.4 分享创建与校验流程

#### 5.4.1 创建（`POST /api/shares`，1411–1476 行）

```mermaid
sequenceDiagram
  autonumber
  actor T as 招生办老师(U1)
  participant W as 校园工作台 M9
  participant A as API M8
  participant S as 存储 M2
  participant C as 合规 M7
  participant U as 留痕 M7

  T->>W: 选视频 + 标题/备注 + 口令 + 有效期
  W->>A: POST /api/shares {humanId, videoPath, ...}
  A->>S: 校验 human 存在 & 视频文件存在
  alt 数字人或视频不存在
    A-->>W: 400/404 对应中文错误
  else 校验通过
    A->>A: 幂等键命中？→ 直接返回原 share
    A->>C: scanCompliance(title + note)
    A->>A: status = 命中 ? pending : active
    A->>A: token = randomBytes(18).base64url
    A->>A: salt = randomBytes(8).hex
    A->>A: passcodeHash = sha256(id:passcode:salt)
    A->>S: unshift 分享记录（views=0, failCount=0）
    A->>U: appendAudit(type=share)
    A-->>W: 201 {share（脱敏）, url:"/s/token"}
    W->>W: 卡片显示 + 复制/打开
  end
```

**字段与校验规则**：

| 字段 | 规则 | 失败表现 |
| --- | --- | --- |
| `humanId` | 必填，≤64 字符，必须存在于 `workspace.humans` | 404 数字人不存在 |
| `videoPath` | 必填，文件必须真实存在于 `DATA_DIR` 或 `UPLOAD_DIR` | 400 视频不存在 |
| `title` | 缺省「<数字人名> 的播报视频」 | — |
| `note` | ≤300 字 | 400 备注过长 |
| `passcode` | 可选，`^[A-Za-z0-9]{4,24}$` | 400 口令格式错误 |
| `expiresInHours` | `1..720`；空串/缺省 = 长期 | 400 有效期非法 |
| `idempotencyKey` | 可选，同键返回原记录 | — |

#### 5.4.2 访问校验（`POST /api/shares/:token/verify`，1494–1528 行）

```mermaid
sequenceDiagram
  autonumber
  actor P as 家长/访客(U5)
  participant H as 分享页 /s/:token
  participant A as API M8
  participant S as shares.json

  P->>H: 打开链接
  H->>A: GET /s/:token（服务端渲染）
  A->>S: 按 token 查找
  alt 不存在
    A-->>P: 404 页面
  else 存在
    A->>A: shareActive() 判定 revoked/pending/expired
    A-->>P: 口令表单 或 播放页
    P->>A: POST verify {passcode}
    A->>S: 读记录
    alt lockedUntil > now
      A-->>P: 429 尝试次数过多，请 10 分钟后再试
    else 未锁定
      A->>A: sha256(id:passcode:salt) 比对
      alt 不匹配
        A->>S: failCount++；达 5 次则 lockedUntil=now+10min
        A-->>P: 401 口令错误
      else 匹配
        A->>S: failCount=0, views++, lastViewedAt
        A-->>P: {title, note, humanName, videoUrl, views, expiresAt}
        P->>P: 播放 /api/media/<videoName>
      end
    end
  end
```

**状态与错误映射**：

| 条件 | HTTP | 页面表现 |
| --- | --- | --- |
| token 不存在 | 404 | 链接无效 |
| `status='revoked'` | 410 | 已停止分享 |
| `status='rejected'` | 410 | 未通过审核 |
| `status='pending'` | 409 | 待审核，暂不可访问 |
| `expiresAt` 已过 | 410 | 链接已过期 |
| 口令错误 | 401 | 提示重试 |
| 错误口令且仍在锁定窗口内 | 429 | 锁定 10 分钟 |

**设计取舍**：

- **口令哈希而非明文**：即使 `shares.json` 泄露，也无法直接得到口令；盐与 id 绑定，避免彩虹表跨记录复用。
- **计数落盘**：`failCount/lockedUntil` 与记录同文件，重启后锁定仍有效（进程内 Map 会在重启后失效，这里刻意选择持久化）。
- **`publicShare` 白名单式脱敏**：任何列表/创建响应都走同一函数，避免某个新路由忘记脱敏。

### 5.5 视频生成任务状态机

```mermaid
stateDiagram-v2
  [*] --> submitted: POST /api/generate 返回 taskId（progress 15）
  submitted --> polling: 首次查询 DashScope
  polling --> polling: 未完成，每 10s 轮询
  polling --> downloading: 云端返回视频地址
  downloading --> succeeded: 下载到 data/media，写 videos[]（progress 100）
  polling --> failed: 超时（180 次）或云端报错
  downloading --> failed: 下载失败
  submitted --> failed: 提交阶段异常
  failed --> [*]: 保留 error，可重新发起
```

**实现要点**：`runningTasks` 为进程内 Map 去重；任务快照写入 `tasks.json`；服务启动时 `resumePendingOnStartup` 把未完成任务重新挂起轮询，避免重启丢单；成功时 `human.status='ready'`、`hasGenerated=true`、`lastVideo=path`，并向 `videos[]` 头部插入一条记录（最多 20 条）。

### 5.6 类图与模块依赖

```mermaid
classDiagram
  class HttpServer {
    +createServer()
    +dispatch(req,res)
  }
  class CampusApi {
    +roles()
    +templates()
    +renderTemplate()
    +faqs()
    +buildQaScript()
    +complianceCheck()
    +auditList()
    +reviewAudit()
    +shares()
    +verifyShare()
  }
  class Store {
    +readWorkspace()
    +writeWorkspace()
    +readExt(name,fallback)
    +writeExt(name,data)
    +appendTombstones(ids)
  }
  class ComplianceScanner {
    +scan(text)
  }
  class ShareGuard {
    +create(input)
    +publicView(share)
    +active(share)
    +verify(token,passcode)
  }
  class DashScopeAdapter {
    +submit(payload)
    +poll(taskId)
    +download(url,file)
    +tts(text,voice)
    +cloneVoice(sample)
  }
  class Human {
    +id
    +name
    +roleId
    +script
    +status
    +videos
  }
  class Role {
    +id
    +name
    +stylePrompt
    +presetScript
    +builtin
  }
  class Template {
    +id
    +title
    +script
    +placeholders
  }
  class Faq {
    +id
    +question
    +answer
  }
  class Share {
    +id
    +token
    +status
    +expiresAt
    +passcodeHash
    +views
  }
  class AuditRecord {
    +id
    +type
    +targetId
    +status
    +compliance
  }

  HttpServer --> CampusApi
  CampusApi --> Store
  CampusApi --> ComplianceScanner
  CampusApi --> ShareGuard
  CampusApi --> DashScopeAdapter
  Store --> Human : 持久化
  Store --> Role
  Store --> Template
  Store --> Faq
  Store --> Share
  Store --> AuditRecord
  ShareGuard --> ComplianceScanner
```

**模块依赖规则**：`CampusApi` 是唯一依赖 Store 的层；`ShareGuard` 不反向依赖路由层；`DashScopeAdapter` 只被生成/语音相关路由调用。前端不参与任何数据持久化决策。

### 5.7 错误码与消息规范

| 码 | 语义 | 典型消息（与代码一致） | 前端处理 |
| --- | --- | --- | --- |
| 400 | 参数校验失败 | `缺少变量：date`、`至少选择一条问答`、`内置角色不可删除，可以修改`、`口令格式错误` | 挂到对应字段并 toast |
| 401 | 未授权/口令错误 | `口令错误，请重试` | 保留输入框，提示剩余次数 |
| 403 | 越权访问静态文件 | `禁止访问` | 忽略 |
| 404 | 资源不存在 | `未找到路由 GET /api/xxx`、`模板不存在` | 回退列表并刷新 |
| 409 | 状态冲突 | `该分享待审核，暂不可访问` | 显示待审核说明 |
| 410 | 已失效 | `分享已停止`、`分享已过期` | 隐藏播放器 |
| 429 | 限流/锁定 | `尝试次数过多，请 10 分钟后再试` | 倒计时 |
| 500 | 服务端/云端异常 | `未配置 DashScope API Key`、`语音合成失败` | 引导到设置页 |

**规范**：错误消息一律中文、可执行（“去哪里改”），不返回堆栈；服务端日志保留 `requestId`，便于用留痕里的 `requestId` 对齐一次具体操作。

## 6 与现有实现的映射

本章回答一个验收时最常被问的问题：“文档里的每一条，代码里到底在哪？”下表行号均以当前仓库代码为准；若与 `docs/test-run-log.md` 或调研报告中的旧行号不一致，以代码为准。

### 6.1 页面映射（校园工作台 5 个 tab）

| tab | 页面元素（`public-web/index.html`） | 渲染/绑定函数 | 调用接口 | 数据文件 |
| --- | --- | --- | --- | --- |
| 角色库 `roles` | 角色卡片：名称、内置徽标、当前角色徽标、风格提示、预置稿；表单：名称/头衔/语气/风格提示/预置稿/标签 | `campusRolesHtml` 2151–2190；`assign-role`/`use-role-script`/`del-role` 在 `campusClick` 2454–2498 | GET/POST/PUT/DELETE `/api/roles` | `roles.json`、`workspace.json`（roleId） |
| 模板播报 `templates` | 模板卡片：标题/分类/时长/变量/话术；变量表单 `v_<key>`；预览 | `campusTemplatesHtml` 2191–2234；`template-vars` 提交在 `campusSubmit` 2371–2432 | GET/POST/PUT/DELETE `/api/templates`、POST `/render` | `templates.json`、`workspace.json` |
| 问答脚本 `qa` | FAQ 多选列表、角色下拉、开场/结束语输入、生成按钮 | `campusQaHtml` 2235–2271；`campusSubmit` 的 `qa` 分支 | GET/POST/PUT/DELETE `/api/faqs`、POST `/api/scripts/qa` | `faqs.json`、`roles.json` |
| 合规留痕 `audit` | 检查表单（文本→命中词）、留痕表（时间/类型/对象/状态/合规/处理）、通过/驳回按钮 | `campusAuditHtml` 2272–2303；`review` 在 `campusClick` | POST `/api/compliance/check`、GET `/api/audit`、POST `/api/audit/:id/review` | `audit.json`、`compliance-terms.json` |
| 分享管理 `shares` | 创建表单（视频下拉/标题/备注/有效期/口令）、分享卡片（状态/访问数/有效期/口令标记）、复制/打开/停止分享 | `campusSharesHtml` 2304–2339；`campusSubmit` 的 `share` 分支 | GET/POST/DELETE `/api/shares`、POST `/api/shares/:token/verify` | `shares.json`、`workspace.json` |
| 公共 | 顶部工具条：目标数字人下拉、当前稿预览、字数徽标、填入/复制/收起 | `campusToolbarHtml` 2113–2128、`campusPreviewHtml` 2137–2149 | GET `/api/workspace`、PUT `/api/workspace` | `workspace.json` |

**入口链路**：设置页/资产库的「分享」按钮 → `campusShareVideo(i)`（2507–2516 行）→ 切到 campus 页并预置视频 → `campusOpen('shares')`（2499–2506 行）→ `renderCampus`（2095–2108 行）。

### 6.2 接口与代码行号映射

| 接口组 | 路由行号（`server-web.mjs`） | 处理要点 |
| --- | --- | --- |
| 健康检查/模型 | 728–730、733–792 | `hasKey`；模型清单缓存 10 分钟，无 Key 兜底 |
| 工作区 | 795–864 | `deletedIds`→墓碑；`mergeOne` 保护生成中字段 |
| 配置 | 867–891 | 只回显 `keyMasked` |
| TTS/照片/克隆 | 897–974 | 文本 ≤500；照片 ≤20MB；声音 ≤25MB |
| 生成/任务/媒体/上传 | 981–1126 | 异步 S2V；任务查询；Range 媒体；OSS 直传 |
| 角色 | 1132–1188 | 内置删除 400 |
| 模板 | 1190–1268 | 解析占位符；渲染先校验缺失 |
| FAQ / 问答脚本 | 1270–1360 | 至少一条；segments 拼装 |
| 合规 / 留痕 / 复核 | 1362–1408 | 扫描、只追加、审核联动分享 |
| 分享 | 1410–1528 | 创建/列表/撤销/校验；锁定与脱敏 |
| 分享页 | 601–704 | 服务端渲染 HTML + 口令表单 |
| 路由兜底 | 1530–1531 | 404 中文 |
| 启动 | 1537–1577 | 静态资源、SPA 回退、续跑 |

### 6.3 数据文件映射

| 文件 | 写入位置 | 读取位置 | 页面可见位置 |
| --- | --- | --- | --- |
| `workspace.json` | `PUT /api/workspace`、`finalizeSuccess`、`setHumanFields` | `GET /api/workspace`、分享创建校验 | 资产库、校园工具条“目标数字人” |
| `roles.json` | 角色四个路由；首次 `readExt` 种子 | 角色列表、问答脚本、设置页 | 角色库 tab、问答角色下拉 |
| `templates.json` | 模板四个路由 + 渲染只读 | 模板列表、渲染 | 模板播报 tab |
| `faqs.json` | FAQ 四个路由 | 问答脚本、问答 tab | 问答脚本 tab |
| `shares.json` | 分享创建/撤销/verify 计数/审核联动 | 分享列表、分享页验证 | 分享管理 tab、`/s/:token` |
| `audit.json` | `appendAudit`、`review` | 留痕列表、审核 | 合规留痕 tab |
| `compliance-terms.json` | 首次读取时落盘 | 扫描、词表接口 | 合规检查面板 |
| `tasks.json` | 任务状态更新 | 任务查询、启动续跑 | 生成进度条 |
| `tombstones.json` | `PUT /api/workspace` | 同左（过滤旧快照） | 不可见（内部） |

### 6.4 一致性说明（差异与“以代码为准”标注）

| 项 | 调研/日志记录 | 当前代码实测 | 处理 |
| --- | --- | --- | --- |
| `server-web.mjs` 行数 | 1576 行（测试日志，修复 BUG-01 前） | **1579 行**（修复后新增 shareId 与相关行） | 本文行号基于 1579 行版本 |
| `index.html` 行数 | 2571 行（调研报告） | **2587 行** | 本文行号基于 2587 行版本 |
| 缺省端口 | 8787 | 8787（`PORT` 可覆盖，以代码为准） | 部署时以启动日志为准 |
| 分享页文案 | “本页面由 NEXA 校园数字人计划生成” | 同左（601–704 行） | 合规标识已具备 |
| 模型名/音色名 | 调研报告列出多种 | 以 `CONFIG_DEFAULTS` 与 `/api/models` 实际返回为准 | 云端模型会迭代，接口层做兜底 |

**结论**：文档中的需求编号、接口路径、字段名均能在代码中检索到；凡涉及云端模型清单、默认音色、UI 文案细节，均以运行时实际值为准，文档不复制易变常量。

---

## 7 验收标准与测试要点

### 7.1 验收标准

| 类别 | 标准 | 验证方式 |
| --- | --- | --- |
| 功能完整性 | FR-01~FR-05 全部可演示；FR-06 至少完成一次真实生成 | 按 7.3 清单逐项点检 |
| 需求可追溯 | 每条 FR 都能在 6.1/6.2 找到页面与接口 | 抽查 5 条 |
| 设计完整性 | 本文含 DFD 顶层/0 层/1 层、ER、时序图 ×4、状态图 ×3、类图 ×1、接口清单 37 条 | 文档评审 |
| 代码一致性 | 接口路径、字段名、错误码与代码一致；行号可定位 | 用 grep 核对路径 |
| 测试证据 | `tests/api-smoke.mjs` 58 用例 / 160 断言全部通过 | `node tests/api-smoke.mjs` |
| 合规闭环 | 命中敏感词的内容必须 pending，审核后才可分享；留痕可查 | 演示“包过”→pending→通过→可访问 |
| 文档规范 | 中文、≥12 页当量、图表可渲染、术语统一 | 导出 PDF 检查 |

### 7.2 测试要点

**测试环境**（与 `docs/test-run-log.md` 一致）：Windows + Node v26.13.0；`PORT=8790`、`NEXA_DATA_DIR=tests/.tmp-data` 隔离数据；测试脚本内置起服务、等健康检查、跑完清理。

**覆盖矩阵**：

| 测试域 | 关注点 | 关键断言 |
| --- | --- | --- |
| 角色 | 列表/新增/修改/删除 | 内置角色 DELETE 返回 400；新增后 name 出现在列表 |
| 模板 | CRUD/占位符/渲染 | 缺变量返回 400 且带 `missing`；渲染结果不含 `{{` |
| FAQ/问答 | CRUD/多选/段落 | 空选择 400；4 条 FAQ 生成 6 段；`charCount` 为正 |
| 合规 | 词表/检查 | 含“包过”文本 `passed:false`、`hits.length>0` |
| 留痕 | 列表/审核 | 审核后 `status` 变更；share 类型联动分享状态 |
| 分享 | 创建/幂等/校验/撤销 | 同幂等键返回同 token；错误口令 401；5 次后 429；撤销后 410 |
| 工作区 | 读写/墓碑 | 删除 id 后旧快照 PUT 不复活 |
| 基础 | 404/非法 JSON/无 Key | 未知路由 404；坏 JSON 400；`/api/models` 仍 200 |

**边界与异常测试要点**：

1. 超长输入：名称 41 字、模板 4001 字、检查文本 4001 字均被拒。
2. 类型错误：`values` 非对象、`faqIds` 非数组、`humans` 非数组 → 400 且消息可读。
3. 状态冲突：pending 分享 verify → 409；已过期 → 410；锁定期间正确口令 → 429。
4. 并发与重复：同 `idempotencyKey` 并发两次只产生一条分享。
5. 重启恢复：生成中杀进程 → 重启后任务继续轮询（观察 `tasks.json` 状态变化）。
6. 路径安全：`/api/media/../../credentials.json` 被拒；静态路径穿越 403。

### 7.3 验收清单

| # | 检查项 | 通过标准 |
| --- | --- | --- |
| 1 | 启动服务，打开校园页 | 5 个 tab 均可切换，无控制台报错 |
| 2 | 角色库展示 6 个内置角色 | 内置徽标正确，删除被拒且提示中文 |
| 3 | 新增角色并设为当前 | 当前角色徽标出现，稿件可套用预置稿 |
| 4 | 模板播报：选“开学典礼致辞” | 变量表单按 `placeholders` 生成 |
| 5 | 缺一个变量提交 | 400，字段级错误提示，预览不产生半成品 |
| 6 | 填全变量渲染 | 预览无 `{{}}`，显示字数与合规结果 |
| 7 | 问答脚本：勾选 4 条 FAQ | 生成 6 段，含开场/结束语 |
| 8 | 问答脚本选角色 | 开场白出现角色名 |
| 9 | 合规检查：“包过”文本 | `passed:false`，命中词显示 |
| 10 | 留痕列表 | 出现 pending 记录，可“通过/驳回” |
| 11 | 审核通过后创建分享 | 公开可访问；未通过前 409 |
| 12 | 分享设置口令与 24 小时有效期 | 打开需口令，卡片显示有效期 |
| 13 | 错误口令 5 次 | 第 6 次返回 429 并提示 10 分钟 |
| 14 | 停止分享 | 链接 410，列表状态为 revoked |
| 15 | 生成一条 60 秒视频并分享 | 进度 15→100，视频可播放 |
| 16 | 接口回归 | 58/58 用例通过，0 失败 |
| 17 | 文档 | 本文件可导出 PDF，图表渲染正常，≥12 页 |

### 7.4 风险与后续工作

| 类型 | 风险/缺口 | 影响 | 对策 |
| --- | --- | --- | --- |
| 技术 | JSON 单文件无事务，进程写入中断可能损坏文件 | 数据丢失 | 每日备份；写入前完整序列化；关键文件启动自检 |
| 技术 | 单进程内存 Map（`runningTasks`）重启丢失 | 任务需重新挂起 | 已用 `tasks.json` + `resumePendingOnStartup` 补偿 |
| 外部 | DashScope 限流/涨价/模型下线 | 生成失败或成本上升 | 模型名配置化；失败保留 error 可重试；预算告警 |
| 合规 | 敏感词表覆盖不足 | 漏检风险 | 词表可配置 + 人工审核兜底；定期依据新规更新 |
| 合规 | 导出视频缺少显式 AI 标识 | 不符合标识办法 | 后续在导出/合成阶段叠加水印与片头声明（P2） |
| 产品 | 审核为逐条操作，量大时效率低 | 审核积压 | 后续做批量审核与按类型筛选（P2） |
| 安全 | 分享链接可被转发 | 范围失控 | 口令 + 有效期 + 撤销；敏感内容强制 pending |
| 文档 | 云端模型清单易变 | 文档过时 | 第 6.4 节已声明“以代码为准” |

**后续路线（P2，不在本次验收范围）**：① 视频显式 AI 标识与水印；② 审核队列批量操作与站内通知；③ 分享页移动端播放与全屏优化；④ 模板变量类型（日期/地点）与预览示例值；⑤ 多语言口播稿与字幕导出；⑥ 数据导出/导入（JSON 备份包）；⑦ 角色语气与稿件风格的自动建议（可引入 LLM，但需保留人工审核闸门）。

---

## 附录 A 实现索引（速查）

**A.1 `server-web.mjs`（1579 行）**

| 区块 | 行号 | 内容 |
| --- | --- | --- |
| 常量与工具 | 1–34 | ROOT/PUBLIC/DATA_DIR/CONFIG；sendJSON/sendErr/readBody/MIME |
| 配置与模型 | 36–98 | `CONFIG_DEFAULTS`、`getModels` |
| 存储 | 100–118 | workspace/tombstones/tasks 读写 |
| DashScope 适配 | 163–458 | submit/poll/download/tts/clone/policy/runGeneration |
| 校园种子与工具 | 464–586 | EXT_FILES、DEFAULT_*、placeholders、scan、audit、share 帮助函数 |
| 分享页 | 601–704 | `sharePageHtml`、`handleSharePage` |
| API 路由 | 709–1532 | 37 条接口（见 4.3） |
| 启动 | 1537–1577 | 静态服务、SPA 回退、续跑 |

**A.2 `public-web/index.html`（2587 行）**

| 区块 | 行号 | 内容 |
| --- | --- | --- |
| 校园页骨架 | 803–818 | kicker、5 tab、`#campus-body` |
| 校园状态与请求 | 2039–2094 | `campusState`、`campusApi`、`campusLoad` |
| 渲染分发 | 2095–2149 | `renderCampus`、toolbar、preview |
| 5 个 tab 渲染 | 2151–2339 | roles/templates/qa/audit/shares |
| 表单提交 | 2371–2432 | role/template/template-vars/qa/faq/check/share |
| 交互动作 | 2454–2538 | 删除、审核、复制、打开、切 tab |

**A.3 数据文件速查**：`workspace.json`（humans/deployments）、`roles.json`、`templates.json`、`faqs.json`、`shares.json`、`audit.json`、`tasks.json`、`tombstones.json`、`compliance-terms.json`、`uploads/`、`media/`。

---

*文档结束。本文档与 `server-web.mjs`（1579 行）、`public-web/index.html`（2587 行）及 `docs/test-run-log.md` 相互印证；实现细节若与文档冲突，以代码为准，并在第 6.4 节记录差异。*