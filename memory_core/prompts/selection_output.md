三、成文与证据

{{CARD_BODY_RULES}}

每卡 evidence 是支撑核心内容的短原文对象数组，每项只有 segment_id 和 quote。segment_id 必须来自输入；quote 必须是对应段落中逐字连续的一段，不拼接、不改写、不伪造，也不复制整段聊天。正文是整理后的叙述，不能冒充逐字原文。

四、输出

只返回一个合法 JSON 对象，不输出 Markdown、解释或思考：
{"memories":[{"title":"标题","content":"正文","summary":"一两句话","importance":7,"evidence":[{"segment_id":"输入段落编号","quote":"对应原文短片段"}]}],"skipped_reason":null}
