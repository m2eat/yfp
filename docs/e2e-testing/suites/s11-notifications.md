# S11 通知

站内通知收件箱、个人通知设置、出站 Webhook。出站 Webhook 的接收端用 `https://webhook.site` 一类公网服务不可取（会把业务数据发到外部），只用本机：在结果目录起一个临时 HTTP 接收端（见 I05），测完关闭。

人员：DEV，PM，ADMIN。

人工前置：DEV、PM、ADMIN 已登录；I03、I06 需要有人查看 DEV 的飞书。I06 的送达确认可攒到末尾，I03 的免打扰确认要分两次（免打扰期间、结束后）。

## I01 收件箱 [窄屏]

人员：DEV

打开“通知”。

期望：按时间倒序列出；未读有标记；点击跳转到对应对象；标为已读后未读数减少，刷新后保持。

## I02 触发一条通知

人员：PM，DEV

PM 在项目 A 新建任务 `E2E-<RUN_ID>-I02`，在评论中 `@DEV`。

期望：DEV 一分钟内在收件箱看到，内容含任务编号与标题；点击打开该评论。

## I03 通知设置与免打扰 [人工]

人员：DEV，PM

1. DEV 在“设置”→“通知设置”查看：是否接收飞书、免打扰时段、按类型屏蔽飞书。把免打扰设为从现在起 10 分钟（结束时间取整到下一个 5 分钟）并保存。
2. PM 在 I02 的任务评论中再 `@DEV` 一次，内容 `E2E-<RUN_ID>-I03`。
3. 立即发飞书客户端请求：DEV 的飞书是否收到 I03 的消息。
4. 免打扰结束 3 分钟后再发一次同样的请求。
5. 清除免打扰。

期望：设置保存后刷新保持；站内通知立即到达；第 3 步飞书**未**收到，第 4 步已收到（免打扰只延后飞书副本）。

## I06 飞书送达 [人工]

人员：DEV，前置：DEV 的通知设置接收飞书

确认 I02 的 @ 通知是否同时发到了 DEV 的飞书（套件末尾请人确认，附消息原文）。

期望：飞书消息含任务编号、标题与打开详情的链接；链接打开的是被测环境的该任务。

## I04 出站 Webhook 只读守卫

人员：DEV

直接访问 `/admin?tab=outbound-webhooks`。

期望：无权访问提示。

## I05 出站 Webhook 投递与重放

人员：ADMIN

1. 用 Bash 在本机起接收端，把收到的请求写入结果目录：

   ```bash
   node -e 'require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("fs").appendFileSync(process.argv[1],JSON.stringify({h:q.headers,b})+"\n");s.end("ok")})}).listen(47399,"127.0.0.1")' "/Volumes/WorkSpace/Projects/Idea/yfp/test-results/e2e/<RUN_ID>/s11-notifications/webhook.jsonl"
   ```

   在后台运行，测完结束进程。被测环境是本机 Docker 部署时，地址用 `http://host.docker.internal:47399`；被测环境在别的机器上时，接收端需要部署方提供，发外部平台类请求向人要一个地址。若被出站地址策略拒绝，记为阻塞（环境）并写明提示原文。
2. 在 `/admin?tab=outbound-webhooks` 添加 Webhook `E2E-<RUN_ID>-I05`，订阅工作项事件，范围项目 A。
3. 在项目 A 新建任务 `E2E-<RUN_ID>-I05`。
4. 查看投递记录，对一条记录手动重放。
5. 删除或停用该 Webhook。

期望：接收端收到请求，带签名头；界面投递记录显示状态码与时间；重放产生第二条投递且接收端再收到一次。
