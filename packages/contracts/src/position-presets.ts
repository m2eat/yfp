import type { PositionInput } from './index.js';

/** Common software-team positions an organization can add in one step instead of typing each one. */
export const softwarePositionPresets: readonly PositionInput[] = [
  { name: '产品经理', description: '负责需求定义、优先级与验收。', defaultDuties: ['acceptor'], skills: ['需求分析', '原型设计', 'PRD', '数据分析'], sortOrder: 10 },
  { name: '项目经理', description: '负责排期、进度与风险跟踪。', defaultDuties: ['acceptor'], skills: ['项目管理', '排期', '风险管理', '跨团队协调'], sortOrder: 20 },
  { name: 'UI/UX 设计师', description: '负责交互与视觉设计。', defaultDuties: ['executor', 'reviewer'], skills: ['Figma', '交互设计', '视觉设计', '设计规范'], sortOrder: 30 },
  { name: '架构师', description: '负责技术方案与关键设计评审。', defaultDuties: ['reviewer'], skills: ['系统设计', '技术选型', '性能优化', '代码评审'], sortOrder: 40 },
  { name: '前端工程师', description: '负责 Web 前端开发。', defaultDuties: ['executor', 'reviewer'], skills: ['React', 'TypeScript', 'CSS', '前端工程化'], sortOrder: 50 },
  { name: '后端工程师', description: '负责服务端接口与数据开发。', defaultDuties: ['executor', 'reviewer'], skills: ['Java', 'Go', 'Node.js', 'SQL', '接口设计'], sortOrder: 60 },
  { name: '全栈工程师', description: '前后端均可独立交付。', defaultDuties: ['executor', 'reviewer'], skills: ['TypeScript', 'React', 'Node.js', 'SQL'], sortOrder: 70 },
  { name: '移动端工程师', description: '负责 iOS、Android 或跨端应用开发。', defaultDuties: ['executor', 'reviewer'], skills: ['iOS', 'Android', 'Flutter', 'React Native'], sortOrder: 80 },
  { name: '测试工程师', description: '负责测试用例、功能与回归测试。', defaultDuties: ['tester'], skills: ['测试用例设计', '功能测试', '接口测试', '自动化测试'], sortOrder: 90 },
  { name: '运维工程师', description: '负责部署、发布与线上稳定性。', defaultDuties: ['releaser'], skills: ['Linux', 'Docker', 'Kubernetes', 'CI/CD', '监控告警'], sortOrder: 100 },
  { name: '数据工程师', description: '负责数据管道、数仓与报表。', defaultDuties: ['executor'], skills: ['SQL', 'Python', 'Spark', 'ETL'], sortOrder: 110 },
  { name: '算法工程师', description: '负责模型与算法研发。', defaultDuties: ['executor'], skills: ['Python', '机器学习', 'LLM', 'PyTorch'], sortOrder: 120 },
  { name: '安全工程师', description: '负责安全评审与漏洞治理。', defaultDuties: ['reviewer'], skills: ['安全评审', '渗透测试', '漏洞修复'], sortOrder: 130 },
  { name: '技术支持', description: '负责客户问题排查与反馈。', defaultDuties: ['executor'], skills: ['问题排查', '客户沟通', '文档编写'], sortOrder: 140 },
];
