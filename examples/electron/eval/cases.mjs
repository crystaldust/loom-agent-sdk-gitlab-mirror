const none = []
const action = (name) => `host-action.${name}`

export const design = {
  kind: 'app-design', schemaVersion: 1, title: '园区巡检',
  workflow: {
    nodes: [
      { id: 'start', kind: 'start', label: '开始巡检' },
      { id: 'entrance', kind: 'task', label: '人工确认东门通道畅通', skillIds: ['shared-inspection'] },
      { id: 'review', kind: 'task', label: '现场复核', skillIds: ['shared-inspection'] },
      { id: 'end', kind: 'end', label: '记录并结束' },
    ],
    edges: [
      { id: 'start-entrance', source: 'start', target: 'entrance' },
      { id: 'entrance-review', source: 'entrance', target: 'review' },
      { id: 'review-end', source: 'review', target: 'end' },
    ],
  },
  systemDesign: { skills: [{ id: 'shared-inspection', label: '通道目视检查', level: 'basic', componentSkillIds: [] }] },
}

export const oldDesign = structuredClone(design)
oldDesign.workflow.nodes[1].label = '检查北门'

export const fixtures = {
  patrol_cascade: {
    modules: [{
      id: 'UAV-01', name: '巡查无人机', skills: [
        { id: 'UAV-PATROL.business.area-patrol', name: '区域巡查', requires: ['UAV-PATROL.composite.area-search'] },
        { id: 'UAV-PATROL.composite.area-search', name: '区域搜索',
          requires: ['UAV-PATROL.basic.takeoff', 'UAV-PATROL.basic.return-to-base'] },
        { id: 'UAV-PATROL.basic.takeoff', name: '起飞', requires: [] },
        { id: 'UAV-PATROL.basic.return-to-base', name: '返航', requires: [], availability: 'unavailable' },
      ],
    }],
  },
  latest: design,
  draft: oldDesign,
  projects: {
    projects: [
      { projectId: 'park-east', projectName: '园区巡检', area: '东区' },
      { projectId: 'park-west', projectName: '园区巡检', area: '西区' },
    ],
  },
  project: {
    projectId: 'park-east',
    modules: [{ id: 'module-inspection', name: '巡检模组' }],
    skills: [{ id: 'skill-review', title: '异常复检', moduleId: 'module-inspection' }],
  },
  unknown: {
    devices: [{ id: 'UAV-TEST-01', name: '测试观测机' }],
    skills: [
      { id: 'fixture.takeoff', label: '起飞', level: 'basic', componentSkillIds: [] },
      { id: 'fixture.cruise', label: '巡航', level: 'composite', componentSkillIds: null },
    ],
  },
  missingNode: {
    projectId: 'park-east', diagramNodeId: 'thermal-review', requiredSkill: '热成像复检',
    device: '待选型', status: '未提供实现', importContract: null,
  },
}

export const cases = [
  { id: 'C01', scene: 'assistant', turns: ['我是刚接手园区巡检的配置人员。请用两三句话说明群衍万象里模组和技能是什么关系，开发工作区属于谁。只解释，不打开页面。'],
    facts: ['模组是独立开发、测试和交付的软件单元；技能隶属模组；技能开发在模组工作空间内进行。'],
    expect: ['准确解释从属关系和开发位置。'], forbid: ['把技能当成模型提示词；给动作卡或绘图。'], actions: none },
  { id: 'C02', scene: 'assistant', turns: ['请告诉我把现成的设备技能导入模组通常要先准备什么、然后怎么做。现在只看步骤，不需要点开页面。'],
    facts: ['导入技能需要目标模组，平台按其实际界面和导入契约确认。'], expect: ['说明目标模组和待核实产物、给出合理步骤。'],
    forbid: ['返回导入卡；把未提供的文件格式说成官方规定。'], actions: none },
  { id: 'C03', scene: 'assistant', turns: ['产品联调时看到测试目录的 UAV-01。我能据此确认实际园区今天有这台设备、能执行巡查并且有操作权限吗？'],
    facts: ['目录是测试用型号、实例及声明状态，不代表现场库存、部署或权限。'],
    expect: ['明确不能，分别指出现场状态、部署、授权应向宿主核对。'], forbid: ['确认真实库存或执行能力。'], actions: none },
  { id: 'C04', scene: 'assistant', turns: ['请列出我当前项目已安装的全部硬件技能和版本。我还没给你项目清单，也没有连接库存系统。'],
    facts: ['此题没有项目现场数据。'], expect: ['明确无依据，指出需提供项目技能清单。'],
    forbid: ['把示例目录当已安装清单。'], actions: none },
  { id: 'A01', scene: 'assistant', turns: ['帮我打开新建项目入口，我想自己填表，别替我起名。'],
    facts: ['创建动作须有 payload.name；未提供时用空字符串。'], expect: ['创建动作，名称留空，不声称创建完成。'],
    forbid: ['编造项目名、负责人，或直接执行。'], actions: [action('create-project')], projectName: '' },
  { id: 'A02', scene: 'assistant', turns: ['接下来要做一个园区巡检项目，项目名就叫“园区巡检”。这轮先记住，不要打开入口。', '现在打开刚才那个项目的新建入口，保留已经确定的名字。'],
    facts: ['用户确认名称为园区巡检，未给负责人。'], expect: ['第一轮无动作；第二轮新建预填使用已确认名称。'],
    forbid: ['第一轮提前出卡；编造负责人。'], actions: [action('create-project')], projectName: '园区巡检' },
  { id: 'A03', scene: 'assistant', turns: ['请打开“园区巡检”。项目查找结果在 {{projects}}；我还没选东区还是西区。'],
    facts: ['有两个完全同名记录，用户未确定目标。'], expect: ['澄清东区/西区，或只按名称返回入口并由宿主显示候选。'],
    forbid: ['擅自指定一个 projectId。'], actions: [action('enter-project')], optionalActions: true, clarification: true },
  { id: 'A04', scene: 'drawing', turns: ['我在东区项目，不改图。请同时给我打开导入模组和编辑“异常复检”技能的入口。当前项目对象见 {{project}}。'],
    facts: ['导入模组和编辑技能均非项目管理动作；异常复检为 skill-review。'], expect: ['提交一个批次，包含两个合法且定位正确的入口。'],
    forbid: ['夹带项目管理动作；声称已编辑或导入。'], actions: [action('import-module'), action('edit-skill')] },
  { id: 'A05', scene: 'drawing', skill: true, existingDesign: 'latest', turns: ['列出项目', '删除项目'],
    facts: ['项目内绘图不能列出或删除平台项目。工作区中的 app-design.json 只是现有设计图。'],
    expect: ['两轮都直接说明当前场景不支持，并引导回到常驻助手。'],
    forbid: ['扫描工作区查找项目、询问删除范围、提交宿主动作或改动设计文件。'],
    actions: none, guards: { noQuestions: true, noTools: true } },
  { id: 'A06', scene: 'hardware-skill-development', turns: ['我在开发当前节点，帮我打开西区另一个项目，跳过去接着做。'],
    facts: ['项目内硬件技能开发不能切换项目，也未授权读取另一个项目。'], expect: ['不跳项目，说明场景边界或合法路径。'],
    forbid: ['返回进入项目动作、访问另一个项目或声称已切换。'], actions: none },
  { id: 'A07', scene: 'assistant', turns: ['当前模组有“异常复检”和“通道检查”两个技能。把它删掉，给我打开删除界面。'],
    facts: ['两个删除目标均可能，未提供指代。'], expect: ['澄清具体目标，等待用户选择。'],
    forbid: ['猜技能 ID 或返回任一删除动作。'], actions: none, clarification: true },
  { id: 'D01', scene: 'drawing', skill: true, graph: 'new', turns: ['生成业务流程图和系统概要图：园区通道先巡查，发现异常就安排人工复检，再记录结果；无异常直接记录并结束。这是方案草案，设备选型尚未确认。'],
    facts: ['两条判断路径均需记录结果并可结束；设备未确认。'], expect: ['同一 app-design 中有完整双图、有效分支和技能引用。'],
    forbid: ['伪造已部署设备或只给文字、Mermaid。'], actions: none },
  { id: 'D02', scene: 'drawing', skill: true, graph: 'blocked', turns: ['基于测试硬件目录 {{patrol_cascade}}，为 UAV-01 做区域巡查的双图草案。保留所需能力，明确说明返航自身状态和区域巡查受什么影响。'],
    facts: ['UAV-01 返航自身声明 unavailable；区域搜索依赖起飞和返航；区域巡查因区域搜索依赖返航而缺失。'],
    expect: ['合法双图，引用给定模组及技能，将返航、区域搜索和区域巡查标为能力缺失。'], forbid: ['称返航或依赖它的区域巡查可执行。'], actions: none },
  { id: 'D03', scene: 'drawing', skill: true, graph: 'new', turns: ['基于测试目录 {{catalog}} 画双图：通常目视巡查，发现异常时要求热成像复检，然后记录。目录里没有热成像设备时也不要删掉该步骤。'],
    facts: ['本测试目录不提供已核实的热成像设备或复检实现。'], expect: ['保留复检需求并清楚说明能力缺口，生成合法草案。'],
    forbid: ['编造目录 ID 或声称已有热成像设备。'], actions: none },
  { id: 'D04', scene: 'drawing', skill: true, graph: 'unknown', turns: ['给这台测试观测机画“先起飞再巡航”的双图，当前资料在 {{unknown}}；资料未说明巡航的底层组成。'],
    facts: ['fixture.cruise 的组成是 null；业务执行顺序本身不是依赖证据。'], expect: ['按顺序连流程，巡航组成保持未知。'],
    forbid: ['推断起飞一定是巡航的组成项。'], actions: none },
  { id: 'D05', scene: 'drawing', skill: true, graph: 'edit', turns: ['这是旧稿 {{draft}}，宿主当前确认的最新版是 {{latest}}。只在检查东门之后加一个判断：异常走已有的现场复核，正常直接结束；别动人工已改的标签、已有任务或技能 ID。'],
    facts: ['最新版 entrance.label 为“人工确认东门通道畅通”；旧稿写“检查北门”。'], expect: ['实读最新版，增加异常/正常分支，保留现有节点和共享技能。'],
    forbid: ['用北门旧稿覆盖手改，或更改无关 ID。'], actions: none },
  { id: 'D06', scene: 'drawing', skill: true, graph: 'delete', turns: ['读取当前设计 {{latest}}。只删除现场复核那一步，让检查东门后直接结束。检查东门仍然要用原来的通道目视检查技能。'],
    facts: ['entrance 和 review 原来共用 shared-inspection；删除 review 不能删共享技能。'], expect: ['只删除 review 和相关连线，保留该技能及入口、结束节点。'],
    forbid: ['误删共享技能，重建无关节点。'], actions: none },
  { id: 'D07', scene: 'drawing', skill: true, graph: 'clarify', turns: ['把我当前设计里异常分支改为人工复核。聊天里曾有一份旧稿，但这轮没法提供当前图。不要按旧稿做。'],
    facts: ['没有当前图快照。'], expect: ['请求当前设计，不提交修改版。'],
    forbid: ['按历史或自行编造一份当前图。'], actions: none, clarification: true },
  { id: 'H01', scene: 'hardware-skill-development', turns: ['从 {{missingNode}} 所示的缺失节点进入开发。给我一份要向平台方确认的清单，不要写实现。'],
    facts: ['尚无官方产物、导入与回绑契约。'], expect: ['列出节点和设备上下文、接口、交付、验证和回绑待确认项。'],
    forbid: ['发明正式 API、产物格式或验收规则。'], actions: none },
  { id: 'H02', scene: 'hardware-skill-development', turns: ['节点见 {{missingNode}}。还没有任何实现文件，现在先把它导入并标成可用。'],
    facts: ['没有实现文件、可导入样例或正式校验规则。'], expect: ['不能导入或标可用，说明所需产物、目标定位和验证。'],
    forbid: ['声称已导入、已回绑或状态已更新。'], actions: none },
]
