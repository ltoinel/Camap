import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { formatUserName } from 'camap-common';
import { In, IsNull, LessThan, Raw, Repository } from 'typeorm';
import { MailsService } from '../mails/mails.service';
import { EntityFileEntity } from '../tools/models/entity-file.entity';
import { ErrorEntity } from '../tools/models/error.entity';
import { FileEntity } from '../tools/models/file.entity';
import { SessionEntity } from '../tools/models/session.entity';
import { VariableService } from '../tools/variable.service';
import { CatalogEntity } from '../vendors/entities/catalog.entity';
import { DigestType, EmailDigestService } from './email-digest.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Cron quotidien, port de Cron.doDaily (legacy/camap-hx/src/controller/Cron.hx).
 * Lancé à 00:15 comme la crontab Haxe d'origine (15 0 * * *).
 *
 * Les dates sont calculées comme en Haxe : durées fixes en millisecondes
 * (30 jours = 30 x 24 h) sur l'heure du serveur.
 */
@Injectable()
export class DailyCronService {
  private readonly logger = new Logger(DailyCronService.name);

  constructor(
    readonly emailDigest: EmailDigestService,
    private readonly mailsService: MailsService,
    private readonly variableService: VariableService,
    private readonly configService: ConfigService,
    @InjectRepository(SessionEntity)
    private readonly sessionRepo: Repository<SessionEntity>,
    @InjectRepository(ErrorEntity)
    private readonly errorRepo: Repository<ErrorEntity>,
    @InjectRepository(CatalogEntity)
    private readonly catalogRepo: Repository<CatalogEntity>,
    @InjectRepository(EntityFileEntity)
    private readonly entityFileRepo: Repository<EntityFileEntity>,
    @InjectRepository(FileEntity)
    private readonly fileRepo: Repository<FileEntity>,
  ) {}

  @Cron('15 0 * * *')
  async scheduled() {
    if (process.env.NODE_ENV === 'test') return;
    await this.run(new Date());
  }

  /**
   * Chaque tâche est isolée : un échec est journalisé et n'empêche pas
   * les suivantes (équivalent des TransactionWrappedTask Haxe).
   */
  async run(now: Date): Promise<void> {
    const tasks: [string, () => Promise<unknown>][] = [
      ['Email digest (daily)', () => this.emailDigest.send(DigestType.DAILY)],
      ['Email digest (coordinator daily)', () => this.emailDigest.send(DigestType.COORDINATOR_DAILY)],
      ['Send errors to admin by email', () => this.sendErrorsReport(now)],
      ['Old sessions cleaning', () => this.cleanOldSessions(now)],
      ['Delete old documents', () => this.deleteOldCatalogDocuments(now)],
    ];
    for (const [name, task] of tasks) {
      try {
        await task();
        this.logger.log(`${name} : ok`);
      } catch (error) {
        this.logger.error(`${name} : ${error}`, (error as Error)?.stack);
      }
    }
  }

  /**
   * sugoi.db.Session.clean() : sessions connectées inactives depuis 30 jours,
   * sessions anonymes inactives depuis 3 jours.
   */
  async cleanOldSessions(now: Date): Promise<void> {
    await this.sessionRepo.delete({ lastTime: LessThan(new Date(now.getTime() - 30 * DAY_MS)) });
    await this.sessionRepo.delete({
      lastTime: LessThan(new Date(now.getTime() - 3 * DAY_MS)),
      uid: IsNull(),
    });
  }

  /**
   * Supprime les documents des catalogues terminés il y a 18 mois (18 x 30 jours),
   * fenêtre d'un jour [now - 541 j, now - 540 j[ comme en Haxe.
   */
  async deleteOldCatalogDocuments(now: Date): Promise<void> {
    const eighteenMonthsAgo = new Date(now.getTime() - 30 * 18 * DAY_MS);
    const oneDayBefore = new Date(eighteenMonthsAgo.getTime() - DAY_MS);

    const catalogs = await this.catalogRepo.find({
      select: ['id'],
      where: {
        endDate: Raw((col) => `${col} >= :from AND ${col} < :to`, {
          from: oneDayBefore,
          to: eighteenMonthsAgo,
        }),
      },
    });
    if (catalogs.length === 0) return;

    const documents = await this.entityFileRepo.find({
      where: {
        entityType: 'catalog',
        documentType: 'document',
        entityId: In(catalogs.map((c) => c.id)),
      },
    });
    if (documents.length === 0) return;

    await this.entityFileRepo.delete({ id: In(documents.map((d) => d.id)) });
    await this.fileRepo.delete({ id: In(documents.map((d) => d.fileId)) });
    this.logger.log(`${documents.length} document(s) supprimé(s)`);
  }

  /**
   * Envoie au webmaster les erreurs enregistrées la veille
   * (date > hier 00:00 et date < aujourd'hui 00:00, bornes exclues comme en Haxe).
   */
  async sendErrorsReport(now: Date): Promise<void> {
    const webmaster = this.configService.get<string>('WEBMASTER_EMAIL');
    if (!webmaster) return;

    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const yesterday = new Date(today.getTime() - DAY_MS);

    const errors = await this.errorRepo.find({
      where: {
        date: Raw((col) => `${col} > :from AND ${col} < :to`, { from: yesterday, to: today }),
      },
      relations: ['u'],
      order: { date: 'ASC', id: 'ASC' },
    });
    if (errors.length === 0) return;

    const theme = await this.variableService.getTheme();
    await this.mailsService.createBufferedJsonMail(
      'errorsReport.twig',
      {
        errors: errors.map((e) => ({
          error: e.error,
          url: e.url,
          ip: e.ip,
          user: e.u ? `${formatUserName(e.u)} [${e.u.id}]` : 'none',
        })),
      },
      `${theme.name} Errors`,
      [{ email: webmaster }],
    );
  }
}
