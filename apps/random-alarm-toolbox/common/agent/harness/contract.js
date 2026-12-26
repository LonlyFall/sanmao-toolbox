/**
 * 待办建议 harness · 输出规范（契约）
 * ------------------------------------------------------------------
 * 模型只做「决策」，不写正文：没有 advice_text 字段，也就没有地方
 * 放没有数据支撑的定性断言（例如「早上降雨风险更低」）。
 * 正文由 render.js 按决策 + Evidence 的 fact 确定性生成。
 */

export const DECISION_SCHEMA_VERSION = 'todo-advice-v0.2';

export const VERDICTS = ['suitable', 'caution', 'unsuitable', 'unknown'];

export const RISKS = ['rain', 'heat', 'cold', 'wind', 'sun'];

export const ACTIONS = [
  'go_as_planned',
  'bring_umbrella',
  'wear_more',
  'change_time',
  'avoid_outdoor',
  'prepare_indoors'
];

export const UNKNOWN_REASONS = [
  'no_hourly',
  'no_slot_for_period',
  'no_precip_prob',
  'out_of_range',
  'tool_error'
];

export const DECISION_KEYS = [
  'schema_version',
  'verdict',
  'focus_slots',
  'evidence_ids',
  'risks',
  'actions',
  'unknowns',
  'confidence'
];

export const DECISION_SCHEMA = {
  name: 'todo_advice_decision',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: DECISION_KEYS,
    properties: {
      schema_version: { type: 'string', enum: [DECISION_SCHEMA_VERSION] },
      verdict: {
        type: 'string',
        enum: VERDICTS,
        description: '是否适合按原计划进行；数据不足时用 unknown'
      },
      focus_slots: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 2,
        description: '只能从 focus_slots_allowed 里原样挑；daily 或室内待办必须为 []'
      },
      evidence_ids: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 8,
        description: '必须逐字复制 facts 里的 id，不得引用不存在的 id'
      },
      risks: {
        type: 'array',
        items: { type: 'string', enum: RISKS },
        description: '只有对应数据存在时才可选（见系统提示）'
      },
      actions: {
        type: 'array',
        items: { type: 'string', enum: ACTIONS }
      },
      unknowns: {
        type: 'array',
        items: { type: 'string', enum: UNKNOWN_REASONS },
        description: '必须原样等于系统证据里的 required_unknowns'
      },
      confidence: { type: 'number', minimum: 0, maximum: 1 }
    }
  }
};
