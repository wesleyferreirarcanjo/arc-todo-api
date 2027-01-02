import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentRunsModule } from './agent-runs/agent-runs.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuthModule } from './auth/auth.module';
import { getDatabaseConfig } from './database/database.config';
import { AppExceptionFilter } from './errors/app-exception.filter';
import { BoardCyclesModule } from './board-cycles/board-cycles.module';
import { DiagramsModule } from './diagrams/diagrams.module';
import { DiscussionsModule } from './discussions/discussions.module';
import { IdeasModule } from './ideas/ideas.module';
import { NewsModule } from './news/news.module';
import { QaInfoModule } from './qa-info/qa-info.module';
import { QaQueueModule } from './qa-queue/qa-queue.module';
import { VideosModule } from './videos/videos.module';
import { DesignModule } from './design/design.module';
import { WireframesModule } from './wireframes/wireframes.module';
import { NameSessionsModule } from './name-sessions/name-sessions.module';
import { ProductModule } from './product/product.module';
import { GenerationModule } from './generation/generation.module';
import { GoalsModule } from './goals/goals.module';
import { HealthModule } from './health/health.module';
import { ConversationsModule } from './conversations/conversations.module';
import { ChatbotSettingsModule } from './chatbot-settings/chatbot-settings.module';
import { McpToolsModule } from './mcp-tools/mcp-tools.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { ProjectsModule } from './projects/projects.module';
import { PushModule } from './push/push.module';
import { DeviceControlModule } from './device-control/device-control.module';
import { CloudModule } from './cloud/cloud.module';
import { ControlModule } from './control/control.module';
import { DevicesModule } from './devices/devices.module';
import { MetricsModule } from './metrics/metrics.module';
import { ObserverModule } from './observer/observer.module';
import { ScopeResolverModule } from './scope-resolver/scope-resolver.module';
import { QaRunsModule } from './qa-runs/qa-runs.module';
import { SeoModule } from './seo/seo.module';
import { SkillLibraryModule } from './skill-library/skill-library.module';
import { StorageModule } from './storage/storage.module';
import { TasksModule } from './tasks/tasks.module';
import { UserActivityModule } from './user-activity/user-activity.module';
import { WorkflowsModule } from './workflows/workflows.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        getDatabaseConfig(configService),
    }),
    HealthModule,
    GenerationModule,
    AnalyticsModule,
    UsersModule,
    AuthModule,
    OrganizationsModule,
    ProjectsModule,
    ScopeResolverModule,
    TasksModule,
    GoalsModule,
    BoardCyclesModule,
    StorageModule,
    SkillLibraryModule,
    DiagramsModule,
    DiscussionsModule,
    IdeasModule,
    NewsModule,
    QaInfoModule,
    QaQueueModule,
    WireframesModule,
    DesignModule,
    VideosModule,
    NameSessionsModule,
    ProductModule,
    QaRunsModule,
    SeoModule,
    McpToolsModule,
    ChatbotSettingsModule,
    ConversationsModule,
    UserActivityModule,
    PushModule,
    DeviceControlModule,
    MetricsModule,
    ObserverModule,
    CloudModule,
    ControlModule,
    DevicesModule,
    WorkflowsModule,
    AgentRunsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: AppExceptionFilter }],
})
export class AppModule {}
