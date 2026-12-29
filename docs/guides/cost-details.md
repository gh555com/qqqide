# 查看费用明细

![](https://www.gh555.com/static/docs/57/img_e2b43c33.png)



![](https://www.gh555.com/static/docs/57/img_2ade9652.png)



▲ **all.txt**：项目 `_qqq/quests/q{n}.{title}/f{n}.{question}/all.txt` 中也包含完整的计费明细（见 [家目录：_qqq](#docs/home-qqq)）
▲ 1ge 锚定 ¥1.00 
▲ 1ge = 10000 wge

## 明细里看什么

- **每层楼卡片里的 ge 数字**：点击展开本层计费明细表——House / type / 工具数 / AI Lv / 时间消耗 / wge / 缓存命中率 / prompt tokens / compl tokens / total tokens / 查账凭据。
- **思考也明写**：compl tokens 一列会标出 `497（思考 266）`——上游回了思考 token 才有这一句；老楼层或没回传的只显数字。
- **有折扣**：楼层 ge 数字变暗金，悬停展开「原价 / 省 / 实付」三行；无折扣只显示实付一个数。

> 延伸阅读：档位与费用 [选择 AI 等级](#docs/ai-tier) · 压缩为什么省钱 [qqqide 滴上下文背包操作](#docs/qqqide-backpack-ops) · 自带 Key 对话零 ge [接入自定义模型](#docs/custom-model)
