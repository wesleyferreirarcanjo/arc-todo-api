import { QaEnvironment } from '../qa-runs/environment.entity';
import { ConfigService } from '@nestjs/config';
import { DataSourceOptions } from 'typeorm';
import { BoardCycle } from '../board-cycles/board-cycle.entity';
import { BoardCycleHistoryEntry } from '../board-cycles/board-cycle-history-entry.entity';
import { Conversation } from '../conversations/conversation.entity';
import { ConversationMessage } from '../conversations/conversation-message.entity';
import { ConversationTaskContext } from '../conversations/conversation-task-context.entity';
import { ChatbotSetting } from '../chatbot-settings/chatbot-setting.entity';
import { QaFinding } from '../qa-runs/finding.entity';
import { ProjectDiagram } from '../diagrams/project-diagram.entity';
import { RunEvent } from '../qa-runs/run-event.entity';
import { FixtureLedger } from '../qa-runs/fixture-ledger.entity';
import { ProjectQaProfile } from '../qa-info/project-qa-profile.entity';
import { TestLogin } from '../qa-info/test-login.entity';
import { ProjectWireframe } from '../wireframes/project-wireframe.entity';
import { ProjectDesign } from '../design/project-design.entity';
import { ProjectDesignAsset } from '../design/project-design-asset.entity';
import { ProjectDesignPage } from '../design/project-design-page.entity';
import { ProjectDesignComponent } from '../design/project-design-component.entity';
import { ProjectDesignPageComment } from '../design/project-design-page-comment.entity';
import { ProjectDesignVersion } from '../design/project-design-version.entity';
import { ProjectDesignPageView } from '../design/project-design-page-view.entity';
import { ProjectDesignReview } from '../design/design-review.entity';
import { ProjectDesignReviewSession } from '../design/design-review-session.entity';
import { ProjectDesignPresentation } from '../design/design-presentation.entity';
import { ProjectDesignPresentationLink } from '../design/design-presentation-link.entity';
import { ProjectNameSession } from '../name-sessions/project-name-session.entity';
import { ProductRecord, ProjectProduct } from '../product/product-record.entity';
import { NameCandidateFeedback } from '../name-sessions/name-candidate-feedback.entity';
import { McpToolSetting } from '../mcp-tools/mcp-tool-setting.entity';
import { OrganizationMember } from '../organizations/organization-member.entity';
import { Organization } from '../organizations/organization.entity';
import { ProjectMember } from '../projects/project-member.entity';
import { Project } from '../projects/project.entity';
import { PushPreference } from '../push/push-preference.entity';
import { PushSubscription } from '../push/push-subscription.entity';
import { TaskComment } from '../tasks/task-comment.entity';
import { TaskEvidence } from '../tasks/task-evidence.entity';
import { TaskHistoryEntry } from '../tasks/task-history-entry.entity';
import { TaskLog } from '../tasks/task-log.entity';
import { QaQueueItem } from '../qa-queue/qa-queue-item.entity';
import { SkillEntry, SkillSnapshotState } from '../skill-library/skill-entry.entity';
import { SkillComment } from '../skill-library/skill-comment.entity';
import { AgentRun } from '../agent-runs/agent-run.entity';
import { TaskBugFlagDossier } from '../analytics/task-bug-flag-dossier.entity';
import { Task } from '../tasks/task.entity';
import { ProjectSystem } from '../goals/project-system.entity';
import { GoalLine } from '../goals/goal-line.entity';
import { GoalNeed } from '../goals/goal-need.entity';
import { SystemRule } from '../goals/system-rule.entity';
import { GoalNote } from '../goals/goal-note.entity';
import { GoalBatch } from '../goals/goal-batch.entity';
import { GoalImport, GoalImportItem } from '../goals/import/goal-import.entity';
import { GoalTip } from '../goals/goal-tip.entity';
import { DesignPageTask, GoalLinkRow } from '../goals/goal-link.entity';
import { ProjectDiscussion } from '../discussions/discussion.entity';
import { ProjectIdea, ProjectIdeaLink, ProjectIdeaTurn } from '../ideas/idea.entity';
import { NewsEntry } from '../news/news-entry.entity';
import { NewsVisit } from '../news/news-visit.entity';
import { DesktopAuthSession } from '../auth/desktop-auth-session.entity';
import { User } from '../users/user.entity';
import { UserActivity } from '../user-activity/user-activity.entity';
import { ProjectSeoAuditPage } from '../seo/project-seo-audit-page.entity';
import { ProjectSeoAuditRun } from '../seo/project-seo-audit-run.entity';
import { ProjectSeoGscRow } from '../seo/project-seo-gsc-row.entity';
import { ProjectSeoLighthouseRun } from '../seo/project-seo-lighthouse-run.entity';
import { ProjectSeoSite } from '../seo/project-seo-site.entity';
import { SeoSetting } from '../seo/seo-setting.entity';
import { QaRun } from '../qa-runs/qa-run.entity';
import { Machine } from '../control/machine.entity';
import { RefreshJob } from '../skill-library/refresh-job.entity';
import { MachineConnectSession } from '../control/machine-connect-session.entity';
import { ControlSession } from '../control/control-session.entity';
import { ControlToolCall } from '../control/control-tool-call.entity';
import { TokenUsage } from '../control/token-usage.entity';
import { Impact, ImpactReview } from '../workflows/impact.entity';
import { Workflow, WorkflowProject, WorkflowRevision, WorkflowScreenVersion } from '../workflows/workflow.entity';
import { ProjectVideo } from '../videos/project-video.entity';

import { GenerationJob, GenerationUnit } from '../generation/generation.entity';
import { Edition } from '../generation/documentation.entity';

export const entities = [
  GenerationJob,
  GenerationUnit,
  Edition,
  QaEnvironment,
  User,
  DesktopAuthSession,
  Organization,
  OrganizationMember,
  Project,
  ProjectMember,
  Task,
  ProjectSystem,
  GoalLine,
  GoalNeed,
  SystemRule,
  ProjectDiscussion,
  ProjectIdea,
  ProjectIdeaTurn,
  ProjectIdeaLink,
  NewsEntry,
  NewsVisit,
  GoalNote,
  GoalBatch,
  GoalImport,
  GoalImportItem,
  GoalTip,
  GoalLinkRow,
  DesignPageTask,
  TaskBugFlagDossier,
  TaskComment,
  TaskEvidence,
  TaskHistoryEntry,
  TaskLog,
  QaQueueItem,
  BoardCycle,
  BoardCycleHistoryEntry,
  ProjectDiagram,
  RunEvent,
  FixtureLedger,
  ProjectQaProfile,
  TestLogin,
  ProjectWireframe,
  ProjectDesign,
  ProjectDesignPage,
  ProjectDesignAsset,
  ProjectDesignComponent,
  ProjectDesignPageComment,
  ProjectDesignVersion,
  ProjectDesignPageView,
  ProjectDesignReview,
  ProjectDesignReviewSession,
  ProjectDesignPresentation,
  ProjectDesignPresentationLink,
  ProjectNameSession,
  NameCandidateFeedback,
  ProjectProduct,
  ProductRecord,
  McpToolSetting,
  ChatbotSetting,
  Conversation,
  ConversationMessage,
  ConversationTaskContext,
  UserActivity,
  PushSubscription,
  PushPreference,
  ProjectSeoSite,
  ProjectSeoAuditRun,
  ProjectSeoAuditPage,
  ProjectSeoLighthouseRun,
  ProjectSeoGscRow,
  SeoSetting,
  QaRun,
  Machine,
  RefreshJob,
  MachineConnectSession,
  ControlSession,
  ControlToolCall,
  TokenUsage,
  ProjectVideo,
  Impact,
  ImpactReview,
  Workflow,
  WorkflowProject,
  WorkflowRevision,
  WorkflowScreenVersion,
  QaFinding,
  AgentRun,
  SkillEntry,
  SkillSnapshotState,
  SkillComment,
];

export function getDatabaseConfig(
  configService: ConfigService,
): DataSourceOptions {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const synchronize =
    nodeEnv !== 'production' &&
    configService.get<string>('DB_SYNCHRONIZE') === 'true';
  const migrationsRun =
    configService.get<string>('DB_MIGRATE_ON_START') === 'true';

  return {
    type: 'postgres',
    host: configService.get<string>('DB_HOST', 'localhost'),
    port: configService.get<number>('DB_PORT', 5432),
    username: configService.get<string>('DB_USERNAME', 'postgres'),
    password: configService.get<string>('DB_PASSWORD', 'postgres'),
    database: configService.get<string>('DB_DATABASE', 'arc_todo'),
    entities,
    synchronize,
    migrations: [__dirname + '/../migrations/*.js'],
    migrationsRun,
    // Without a limit, requests that block each other over connections wait forever.
    connectTimeoutMS: 10000,
  };
}

export function getCliDatabaseConfig(): DataSourceOptions {
  return {
    type: 'postgres',
    host: process.env.DB_HOST ?? 'localhost',
    port: parseInt(process.env.DB_PORT ?? '5432', 10),
    username: process.env.DB_USERNAME ?? 'postgres',
    password: process.env.DB_PASSWORD ?? 'postgres',
    database: process.env.DB_DATABASE ?? 'arc_todo',
    entities: ['dist/**/*.entity.js'],
    migrations: ['dist/migrations/*.js'],
    synchronize: false,
  };
}
