# 赛前深度情报 v1.2
复用网站登录状态作为前端展示条件，不作为服务端身份认证。现有接口 GET /functions/v1/ninety-engine4-vip-intel-v1?sale_day=YYYY-MM-DD[&match_id=...] 无用户 JWT。商业授权与独立开关必须同时开启；关闭返回 403 MODULE_DISABLED，限频返回 429。开放后接口可直接访问，不能宣称仅登录用户能够读取。返回 ok,sale_day,match_count,count,matches,used_in_model:false,quality；每场 match_id,match_no,sale_day,home_team,away_team,league,kickoff_at,count,captured_at,items,used_in_model:false；每条 side,category,title,body,captured_at。仅真实文本，不生成缺失结构化指标。旧管理员入口及权限保持不变。默认关闭，不携带会员邮箱或凭证。

生产 v1.2：后台两个开关保持 false。全站共享每自然分钟最多300次成功准入（服务端限流，非单用户配额），超限429；直接数据库RPC仅 service_role 可执行。旧管理员入口在正式开放前保留。页面可以显示关闭提示，不返回正文。结构化栏目仅在服务端提供已过滤真实数据时渲染。

展示精简：逐条保留标题、正文、分类、实际采集更新时间及简短来源署名；第三方、未独立核实及未参与正式预测的说明集中在模块顶部。尚无免署名授权证据，来源署名暂保留，不改变后台来源、采集记录、授权开关或登录条件。确认协议允许免署名后方可移除来源署名。

展示调整 v12c：赛事卡片与逐条情报不再显示采集时间，模块赛事说明统一为「赛前情报来源互联网，仅供参考。」；后台 captured_at 字段、校验与来源记录不变。简短署名仍保留，直至确认免署名许可。

展示调整 v12d：每条情报统一显示「来源：互联网」，供应商署名合并到模块底部，仅展示一次；无情报时不显示署名。未确认免署名许可前保留该署名，后台记录、商业授权闸门及会员条件不变。
