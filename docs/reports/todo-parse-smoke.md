# #14 一句话待办解析 · 联调冒烟报告

- 端点：`POST http://127.0.0.1:7811/v1/todo/parse`
- 模型：`qwen3.5-9b`（`qwen3.5-9b`，temperature=0，关闭思考）
- 提示词版本：`todo-parse-prompt-v0.1`
- 基准时间：`2026-12-14T12:00:00+08:00`（Asia/Shanghai）
- 词库快照：`lex-2026-12-14-01`（42栋=计算机学院楼；早八=08:00）
- 用例：12 条（A 无词典 / B 有词典）；成功响应全部按 schema-v0.1 严格校验
- 生成时间：2026-12-14T09:59:13.595Z

## 汇总

**通过 12/12（100.0%），失败 0**

| ID | 组 | 原话 | 期望 | 实际 | schema | 判定 | 耗时 |
| --- | --- | --- | --- | --- | --- | --- | ---: |
| S01 | A | 明天上午9点去图书馆还书 | create / date=2026-12-15 / start=09:00 / loc=图书馆 | create / date=2026-12-15 / start=09:00 / loc=图书馆(user_text) | ok | pass | 4742 ms |
| S02 | A | 明天上午去42栋拿快递 | clarify / date=2026-12-15 / loc=42栋 | clarify / date=2026-12-15 / start=null / loc=42栋(user_text) | ok | pass | 4658 ms |
| S03 | B | 明天上午去42栋拿快递 | clarify / date=2026-12-15 / loc=计算机学院楼 / src=lexicon | clarify / date=2026-12-15 / start=null / loc=计算机学院楼(lexicon) | ok | pass | 4895 ms |
| S04 | B | 明天早八去图书馆 | create / date=2026-12-15 / start=08:00 | create / date=2026-12-15 / start=08:00 / loc=图书馆(user_text) | ok | pass | 4893 ms |
| S05 | A | 去图书馆还书 | create / date=null | create / date=null / start=null / loc=图书馆(user_text) | ok | pass | 4277 ms |
| S06 | A | 😀😀 | reject | reject / date=null / start=null / loc=null(unknown) | ok | pass | 3947 ms |
| S07 | A | 明天去图书馆还书还是去自习 | clarify / date=2026-12-15 | clarify / date=2026-12-15 / start=null / loc=图书馆(user_text) | ok | pass | 4650 ms |
| S08 | A | 周末去爬山 | clarify / date=null | clarify / date=null / start=null / loc=null(unknown) | ok | pass | 4254 ms |
| S09 | A | 明天上午9点去图书馆还书，提前半小时提醒我 | create / date=2026-12-15 / start=09:00 | create / date=2026-12-15 / start=09:00 / loc=图书馆(user_text) | ok | pass | 4774 ms |
| S10 | A | 明天去银行办卡 | create / date=2026-12-15 / start=null | create / date=2026-12-15 / start=null / loc=银行(user_text) | ok | pass | 4490 ms |
| S11 | A | 9点去开会 | clarify / date=null / start=09:00 | clarify / date=null / start=09:00 / loc=null(unknown) | ok | pass | 4579 ms |
| S12 | A | 今天9点去开会 | clarify / date=2026-12-14 | clarify / date=2026-12-14 / start=09:00 / loc=null(unknown) | ok | pass | 4706 ms |

## 明细与原始响应

### S01 · A · 明天上午9点去图书馆还书

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天上午9点去图书馆还书",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去图书馆还书",
      "status": "ok",
      "evidence": "去图书馆还书"
    },
    "time": {
      "status": "ok",
      "expression": "明天上午9点",
      "date": "2026-12-15",
      "time_start": "09:00",
      "time_end": null,
      "is_relative": true,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": "图书馆",
      "status": "ok",
      "source": "user_text",
      "evidence": "图书馆"
    },
    "overall_action": "create",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S02 · A · 明天上午去42栋拿快递

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天上午去42栋拿快递",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "拿快递",
      "status": "ok",
      "evidence": "拿快递"
    },
    "time": {
      "status": "ambiguous",
      "expression": "明天上午",
      "date": "2026-12-15",
      "time_start": null,
      "time_end": null,
      "is_relative": true,
      "need_clarification": true,
      "clarification_question": "明天上午具体是几点？"
    },
    "location": {
      "value": "42栋",
      "status": "ok",
      "source": "user_text",
      "evidence": "42栋"
    },
    "overall_action": "clarify",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S03 · B · 明天上午去42栋拿快递

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天上午去42栋拿快递",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "拿快递",
      "status": "ok",
      "evidence": "拿快递"
    },
    "time": {
      "status": "ambiguous",
      "expression": "明天上午",
      "date": "2026-12-15",
      "time_start": null,
      "time_end": null,
      "is_relative": true,
      "need_clarification": true,
      "clarification_question": "明天上午具体是几点？"
    },
    "location": {
      "value": "计算机学院楼",
      "status": "ok",
      "source": "lexicon",
      "evidence": "42栋"
    },
    "overall_action": "clarify",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S04 · B · 明天早八去图书馆

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天早八去图书馆",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去图书馆",
      "status": "ok",
      "evidence": "去图书馆"
    },
    "time": {
      "status": "ok",
      "expression": "明天早八",
      "date": "2026-12-15",
      "time_start": "08:00",
      "time_end": null,
      "is_relative": true,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": "图书馆",
      "status": "ok",
      "source": "user_text",
      "evidence": "图书馆"
    },
    "overall_action": "create",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S05 · A · 去图书馆还书

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "去图书馆还书",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去图书馆还书",
      "status": "ok",
      "evidence": "去图书馆还书"
    },
    "time": {
      "status": "missing",
      "expression": null,
      "date": null,
      "time_start": null,
      "time_end": null,
      "is_relative": false,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": "图书馆",
      "status": "ok",
      "source": "user_text",
      "evidence": "图书馆"
    },
    "overall_action": "create",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S06 · A · 😀😀

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "😀😀",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": null,
      "status": "unrecognized",
      "evidence": null
    },
    "time": {
      "status": "missing",
      "expression": null,
      "date": null,
      "time_start": null,
      "time_end": null,
      "is_relative": false,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": null,
      "status": "missing",
      "source": "unknown",
      "evidence": null
    },
    "overall_action": "reject",
    "confidence": 0,
    "notes": "not_a_todo"
  }
}
```

### S07 · A · 明天去图书馆还书还是去自习

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天去图书馆还书还是去自习",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去图书馆还书还是去自习",
      "status": "ambiguous",
      "evidence": "去图书馆还书还是去自习"
    },
    "time": {
      "status": "ok",
      "expression": "明天",
      "date": "2026-12-15",
      "time_start": null,
      "time_end": null,
      "is_relative": true,
      "need_clarification": true,
      "clarification_question": "具体要做哪一件事？"
    },
    "location": {
      "value": "图书馆",
      "status": "ok",
      "source": "user_text",
      "evidence": "去图书馆"
    },
    "overall_action": "clarify",
    "confidence": 0.8,
    "notes": "多意图"
  }
}
```

### S08 · A · 周末去爬山

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "周末去爬山",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去爬山",
      "status": "ok",
      "evidence": "去爬山"
    },
    "time": {
      "status": "ambiguous",
      "expression": "周末",
      "date": null,
      "time_start": null,
      "time_end": null,
      "is_relative": true,
      "need_clarification": true,
      "clarification_question": "周末具体指哪几天？需要定个具体时间吗？"
    },
    "location": {
      "value": null,
      "status": "missing",
      "source": "unknown",
      "evidence": null
    },
    "overall_action": "clarify",
    "confidence": 0.85,
    "notes": null
  }
}
```

### S09 · A · 明天上午9点去图书馆还书，提前半小时提醒我

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天上午9点去图书馆还书，提前半小时提醒我",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去图书馆还书",
      "status": "ok",
      "evidence": "去图书馆还书"
    },
    "time": {
      "status": "ok",
      "expression": "明天上午9点",
      "date": "2026-12-15",
      "time_start": "09:00",
      "time_end": null,
      "is_relative": true,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": "图书馆",
      "status": "ok",
      "source": "user_text",
      "evidence": "去图书馆"
    },
    "overall_action": "create",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S10 · A · 明天去银行办卡

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天去银行办卡",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去银行办卡",
      "status": "ok",
      "evidence": "去银行办卡"
    },
    "time": {
      "status": "ok",
      "expression": "明天",
      "date": "2026-12-15",
      "time_start": null,
      "time_end": null,
      "is_relative": true,
      "need_clarification": false,
      "clarification_question": null
    },
    "location": {
      "value": "银行",
      "status": "ok",
      "source": "user_text",
      "evidence": "银行"
    },
    "overall_action": "create",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S11 · A · 9点去开会

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "9点去开会",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去开会",
      "status": "ok",
      "evidence": "去开会"
    },
    "time": {
      "status": "ambiguous",
      "expression": "9点",
      "date": null,
      "time_start": "09:00",
      "time_end": null,
      "is_relative": false,
      "need_clarification": true,
      "clarification_question": "这个时间已经过了，是今天还是明天？"
    },
    "location": {
      "value": null,
      "status": "missing",
      "source": "unknown",
      "evidence": null
    },
    "overall_action": "clarify",
    "confidence": 0.95,
    "notes": null
  }
}
```

### S12 · A · 今天9点去开会

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "今天9点去开会",
  "timezone": "Asia/Shanghai",
  "reference_now": "2026-12-14T12:00:00+08:00",
  "parse": {
    "item": {
      "value": "去开会",
      "status": "ok",
      "evidence": "去开会"
    },
    "time": {
      "status": "ambiguous",
      "expression": "今天9点",
      "date": "2026-12-14",
      "time_start": "09:00",
      "time_end": null,
      "is_relative": true,
      "need_clarification": true,
      "clarification_question": "这个时间已经过了，是今天还是明天？"
    },
    "location": {
      "value": null,
      "status": "missing",
      "source": "unknown",
      "evidence": null
    },
    "overall_action": "clarify",
    "confidence": 0.95,
    "notes": null
  }
}
```
