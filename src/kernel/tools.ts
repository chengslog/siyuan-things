/**
 * Unified tool registry shared by:
 * 1. SiYuan native Agent Capabilities (siyuan.agent.registerCapability)
 * 2. MCP Streamable HTTP endpoint (POST /plugin/private/siyuan-things/mcp)
 * 3. REST API discovery metadata (/status)
 */

import type { ThingsAgentService } from './thingsService.ts';

export interface ThingsToolDefinition {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  inputSchema: Record<string, any>;
  execute(service: ThingsAgentService, args: Record<string, any>): Promise<any>;
}

const stringField = {type:'string', minLength:1};
const draftSchema = {
      type: 'object',
      properties: {
        projectId: stringField, headingId: stringField, stageId: stringField,
        revision: stringField, requestId: stringField, suggestedDate: {type:['string','number']},
        title: { type: 'string', description: '任务标题（必填）' },
        notes: { type: 'string', description: '任务备注（纯文本或 Markdown）' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: '优先级（默认 none）' },
        startDate: { type: ['string', 'number'], description: '开始日期，如 "2026-12-17"、"2026-12-17 15:00"、"today"、"tomorrow" 或毫秒时间戳' },
        deadline: { type: ['string', 'number'], description: '截止日期，格式同 startDate' },
        someday: { type: 'boolean', description: '是否放入「某天」（不能与 startDate 同时为真）' },
        repeatRule: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'], description: '重复规则' },
        project: { type: 'string', description: '所属项目名称或 ID' },
        area: { type: 'string', description: '直属区域名称或 ID（仅当未指定 project 时生效）' },
        heading: { type: 'string', description: '项目内标题分组名称或 ID（需同时指定 project）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签名称或 ID 列表' },
        status: { type: 'string', enum: ['todo'], description: '初始状态（默认 todo）' },
        checklist: {
          type: 'array',
          description: '子任务列表，可为字符串数组或 { title, done? } 对象数组',
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  done: { type: 'boolean' },
                },
                required: ['title'],
              },
            ],
          },
        },
        blockId: { type: 'string', description: '可选关联的思源笔记块 ID' },
      },
      required: ['title'],
      additionalProperties: false,
    };
const schema = (properties:Record<string,unknown>,required:string[] = []) =>
  ({ type:'object',properties,required,additionalProperties:false });
const review = '只生成待确认草稿。分阶段计划必须在 Things 今天页的待确认计划中按阶段多选，默认空选，明确确认仅保存当前阶段所选项。可以、按之前计划加到目标里、确认目标、关联阶段均不授权批量。禁止拆单绕过。';

export const THINGS_AGENT_TOOLS: readonly ThingsToolDefinition[] = [
  {
    name: 'things_get_context',
    title: '获取 Things 工作区概览',
    description: '读取当前日期、各视图待办数量，以及全部区域（areas）、项目（projects，含标题分组 headings）和标签（tags）列表。创建或筛选任务前建议先调用此工具以准确匹配已有项目、区域和标签。',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: (service) => service.getContext(),
  },
  {
    name: 'things_list_tasks',
    title: '查询 Things 任务列表',
    description: '按视图（inbox/today/upcoming/anytime/someday/logbook/all）、项目、区域、标签、状态、优先级或关键词查询任务，默认附带子任务清单（checklist）。',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['inbox', 'today', 'upcoming', 'anytime', 'someday', 'logbook', 'all'],
          description: '视图过滤，默认 all。inbox=收件箱，today=今天，upcoming=计划，anytime=随时，someday=某天，logbook=日志。',
        },
        status: {
          type: 'string',
          enum: ['todo', 'done', 'canceled', 'all'],
          description: '任务状态过滤；logbook 视图默认 all，其余视图默认 todo。',
        },
        project: { type: 'string', description: '按项目名称或项目 ID 筛选' },
        area: { type: 'string', description: '按区域名称或区域 ID 筛选（包含区域下项目任务）' },
        tag: { type: 'string', description: '按标签名称或标签 ID 筛选' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: '按优先级筛选' },
        query: { type: 'string', description: '按标题、备注或子任务关键词搜索' },
        includeSubtasks: { type: 'boolean', description: '是否附带子任务清单（默认 true）' },
        includeArchived: { type: 'boolean', description: '是否包含已归档任务（默认 false，logbook 视图自动包含）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '最多返回条数（默认 50，最大 200）' },
      },
      additionalProperties: false,
    },
    execute: (service, args) => service.listTasks(args),
  },
  {
    name: 'things_get_task',
    title: '读取单个 Things 任务详情',
    description: '按任务 ID 获取完整任务信息，包含完整备注与子任务清单。',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务 ID' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: (service, args) => service.getTask(String(args.id || '')),
  },
  {
    name: 'things_create_task',
    title: '提交 Things 单条待办草稿',
    description: review + '单条直接录入可保留指定排期和截止日，待本人点击确认。计划用 things_propose_plan。',
    readOnly: false,
    inputSchema: draftSchema,
    execute: (service, args) => service.propose(args,true),
  },
  {
    name: 'things_update_task',
    title: '修改 Things 任务',
    description: '修改已有任务的任意字段（不支持删除任务）。传 null 可清空 startDate/deadline/repeatRule/project/area/heading/blockId；支持 appendNotes 追加备注、addTags/removeTags 增删标签、addChecklist 新增子任务及 toggleChecklist 勾选子任务。',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要修改的任务 ID（必填）' },
        title: { type: 'string', description: '新标题' },
        notes: { type: 'string', description: '覆盖备注（若原备注含图片附件会被安全拦截）' },
        appendNotes: { type: 'string', description: '在原有备注末尾追加一行新内容' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: '新优先级' },
        status: { type: 'string', enum: ['todo', 'done', 'canceled'], description: '新状态' },
        completedDate: { type: ['string', 'number', 'null'], description: '完成时间，传 null 清空' },
        startDate: { type: ['string', 'number', 'null'], description: '新开始日期，传 null 清空' },
        deadline: { type: ['string', 'number', 'null'], description: '新截止日期，传 null 清空' },
        someday: { type: 'boolean', description: '是否放入「某天」' },
        repeatRule: { type: ['string', 'null'], enum: ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', null], description: '重复规则，传 null 清空' },
        project: { type: ['string', 'null'], description: '归属项目名称或 ID，传 null 移出项目' },
        area: { type: ['string', 'null'], description: '归属区域名称或 ID，传 null 移出区域' },
        heading: { type: ['string', 'null'], description: '项目内标题分组名称或 ID，传 null 移出分组' },
        tags: { type: 'array', items: { type: 'string' }, description: '完整替换标签列表（名称或 ID）' },
        addTags: { type: 'array', items: { type: 'string' }, description: '追加标签（名称或 ID）' },
        removeTags: { type: 'array', items: { type: 'string' }, description: '移除标签（名称或 ID）' },
        addChecklist: {
          type: 'array',
          description: '新增子任务列表，可为字符串或 { title, done? } 对象',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  done: { type: 'boolean' },
                },
                required: ['title'],
              },
            ],
          },
        },
        toggleChecklist: {
          type: 'array',
          description: '勾选或取消勾选子任务',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              done: { type: 'boolean' },
            },
            required: ['done'],
          },
        },
        blockId: { type: ['string', 'null'], description: '关联的思源块 ID，传 null 清空' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: (service, args) => service.updateTask(args),
  },
  {
    name: 'things_complete_task',
    title: '完成或重新打开 Things 任务',
    description: '将指定任务标记为已完成（done），或传 reopen=true 恢复为待办（todo）。可选同时勾选全部子任务。',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务 ID（必填）' },
        reopen: { type: 'boolean', description: '传 true 时将已完成任务重新打开为 todo（默认 false）' },
        completedDate: { type: ['string', 'number'], description: '可选完成时间，默认当前时间' },
        completeSubtasks: { type: 'boolean', description: '传 true 时同时完成该任务下所有未完成子任务' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: (service, args) => service.completeTask(args),
  },
  {
    name: 'things_create_project',
    title: '创建 Things 项目',
    description: '在思源 Things 中新建一个项目（可选归属区域、备注与截止日期）。',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '项目名称（必填）' },
        area: { type: 'string', description: '所属区域名称或 ID' },
        notes: { type: 'string', description: '项目备注' },
        deadline: { type: ['string', 'number'], description: '项目截止日期' },
        status: { type: 'string', enum: ['active', 'onhold', 'completed', 'canceled'], description: '项目状态（默认 active）' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    execute: (service, args) => service.createProject(args),
  },
  {
    name: 'things_create_tag',
    title: '创建 Things 标签',
    description: '在思源 Things 中新建一个标签（若同名标签已存在则直接返回已有标签，不会重复创建）。',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '标签名称（必填）' },
        parent: { type: 'string', description: '父标签名称或 ID' },
        color: { type: 'string', description: '可选十六进制颜色，如 "#3B82F6"' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    execute: (service, args) => service.createTag(args),
  },
  {
    name:'things_get_project_goal',title:'读取项目目标',readOnly:true,
    description:'分类即阶段。返回 revision、同一正文 notes 和 title、当前阶段、done/total/percent、各阶段、未分组待办及历史记录。非空阶段全部勾选自动完成，取消即回退。',
    inputSchema:schema({projectId:stringField},['projectId']),
    execute:(s,a)=>s.getGoal(a.projectId),
  },
  {
    name:'things_update_project_goal',title:'更新项目目标',readOnly:false,
    description:'需最新 revision。notes 替换项目正文（目标即备注，空串清空，兼容 title），stage 提供 name 新增阶段。已有分类请在项目内编辑。进度由待办计算，无需关联或确认。',
    inputSchema:schema({projectId:stringField,revision:stringField,action:{type:'string',enum:['title','notes','stage','link','unlink']},notes:{type:'string'},title:{type:'string'},name:stringField,condition:stringField,stageId:stringField,taskId:stringField,result:stringField},['projectId','revision','action']),
    execute:(s,a)=>s.updateGoal(a),
  },
  {
    name:'things_schedule_stage',title:'阶段待办加入今天',readOnly:false,
    description:'只移动已关联原任务。传 taskId 仅处理单条。先 preview 展示加入和跳过，再经用户确认 apply 传 preview。override 仅明确覆盖其他排期时启用。undo 传 undoId。',
    inputSchema:schema({projectId:stringField,stageId:stringField,taskId:stringField,action:{type:'string',enum:['preview','apply','undo']},preview:stringField,override:{type:'boolean'},undoId:stringField},['projectId','stageId','action']),
    execute:(s,a)=>s.scheduleStage(a),
  },
  {
    name:'things_propose_plan',title:'预览待确认计划',readOnly:false,
    description:review+' 保持 requestId 重试。阶段计划提供 projectId、revision 和每项 stageId，分组用 headingId，建议日期用 suggestedDate。',
    inputSchema:schema({requestId:stringField,projectId:stringField,revision:stringField,items:{type:'array',minItems:1,maxItems:500,items:draftSchema}},['requestId','items']),
    execute:(s,a)=>s.propose(a),
  },
  {
    name:'things_list_drafts',title:'回读待确认计划',readOnly:true,
    description:'返回草稿版本、过期时间、待办 ID 和 savedIds。以实际任务回读为准。',
    inputSchema:schema({id:stringField}),execute:(s,a)=>s.drafts(a.id),
  },
];

export function findThingsTool(name: string): ThingsToolDefinition | undefined {
  return THINGS_AGENT_TOOLS.find(tool => tool.name === name);
}
