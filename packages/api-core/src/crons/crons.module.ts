import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GroupEntity } from '../groups/entities/group.entity';
import { MailsModule } from '../mails/mails.module';
import { NotificationMailEntity } from '../mails/models/notification-mail.entity';
import { EntityFileEntity } from '../tools/models/entity-file.entity';
import { ErrorEntity } from '../tools/models/error.entity';
import { FileEntity } from '../tools/models/file.entity';
import { SessionEntity } from '../tools/models/session.entity';
import { ToolsModule } from '../tools/tools.module';
import { UserEntity } from '../users/models/user.entity';
import { CatalogEntity } from '../vendors/entities/catalog.entity';
import { DailyCronService } from './daily-cron.service';
import { EmailDigestService } from './email-digest.service';

/**
 * Tâches planifiées portées depuis legacy/camap-hx/src/controller/Cron.hx.
 * Voir docs/crons.md.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      NotificationMailEntity,
      UserEntity,
      GroupEntity,
      SessionEntity,
      ErrorEntity,
      CatalogEntity,
      EntityFileEntity,
      FileEntity,
    ]),
    MailsModule,
    ToolsModule,
  ],
  providers: [EmailDigestService, DailyCronService],
  exports: [EmailDigestService],
})
export class CronsModule {}
