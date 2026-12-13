import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { addDays, subDays, subMinutes } from 'date-fns';
import { Repository } from 'typeorm';
import { DailyCronService } from '../src/crons/daily-cron.service';
import { DigestType } from '../src/crons/email-digest.service';
import { DatasetGenerators } from '../src/dev/dataset-generator';
import { FilesService } from '../src/files/file.service';
import { MailsService } from '../src/mails/mails.service';
import { NotificationMailEntity } from '../src/mails/models/notification-mail.entity';
import { EntityFileEntity } from '../src/tools/models/entity-file.entity';
import { ErrorEntity } from '../src/tools/models/error.entity';
import { FileEntity } from '../src/tools/models/file.entity';
import { SessionEntity } from '../src/tools/models/session.entity';
import { closeTestApp, initTestApp, TestContextHelper } from './utils';

/**
 * Tests de caractérisation du cron quotidien, porté depuis
 * legacy/camap-hx/src/controller/Cron.hx (doDaily) et
 * sugoi.db.Session.clean() (CAMAP-APP/sugoi).
 *
 * Chaque cas décrit le comportement Haxe d'origine : un écart volontaire
 * est signalé par "ÉCART VOLONTAIRE".
 */
describe('Cron quotidien (port de Cron.doDaily)', () => {
  const WEBMASTER = 'webmaster@camap.test';
  // "now" fixe : 2026-03-15 00:15, heure de lancement du cron Haxe (15 0 * * *)
  const NOW = new Date(2026, 2, 15, 0, 15, 0);

  let helper: TestContextHelper;
  let generators: DatasetGenerators;
  let cron: DailyCronService;
  let mails: MailsService;
  let filesService: FilesService;
  let sessionRepo: Repository<SessionEntity>;
  let errorRepo: Repository<ErrorEntity>;
  let fileRepo: Repository<FileEntity>;
  let entityFileRepo: Repository<EntityFileEntity>;
  let notifRepo: Repository<NotificationMailEntity>;
  let mailSpy: jest.SpyInstance;

  beforeAll(async () => {
    process.env.WEBMASTER_EMAIL = WEBMASTER;
    helper = await initTestApp();
    generators = await helper.getGenerators();
    cron = helper.app.get(DailyCronService);
    mails = helper.app.get(MailsService);
    filesService = helper.app.get(FilesService);
    sessionRepo = helper.app.get(getRepositoryToken(SessionEntity));
    errorRepo = helper.app.get(getRepositoryToken(ErrorEntity));
    fileRepo = helper.app.get(getRepositoryToken(FileEntity));
    entityFileRepo = helper.app.get(getRepositoryToken(EntityFileEntity));
    notifRepo = helper.app.get(getRepositoryToken(NotificationMailEntity));
  });

  afterAll(async () => {
    delete process.env.WEBMASTER_EMAIL;
    if (helper) await closeTestApp(helper);
  });

  beforeEach(() => {
    mailSpy = jest
      .spyOn(mails, 'createBufferedJsonMail')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    mailSpy.mockRestore();
  });

  /**
   * sugoi.db.Session.clean()
   *  - sessions connectées : supprimées après 30 jours d'inactivité
   *  - sessions anonymes (uid null) : supprimées après 3 jours
   */
  describe('cleanOldSessions', () => {
    const genSession = async (sid: string, uid: number | null, lastTime: Date) =>
      sessionRepo.save({
        sid,
        uid,
        lastTime,
        createTime: lastTime,
        sdata: Buffer.from(''),
        messages: Buffer.from(''),
        lang: 'fr',
        ip: '127.0.0.1',
      });

    it('supprime les sessions inactives selon les règles de Sugoï', async () => {
      const user = await generators.genUser({});
      await genSession('logged-recent', user.id, subDays(NOW, 10));
      await genSession('logged-old', user.id, subDays(NOW, 31));
      await genSession('anon-recent', null, subDays(NOW, 2));
      await genSession('anon-old', null, subDays(NOW, 4));

      await cron.cleanOldSessions(NOW);

      const remaining = (await sessionRepo.find()).map((s) => s.sid).sort();
      expect(remaining).toEqual(['anon-recent', 'logged-recent']);
    });
  });

  /**
   * "Delete old documents" : documents (EntityFile documentType='document')
   * des catalogues dont la fin date de 18 mois (18 x 30 jours), sur une
   * fenêtre d'un jour : [now - 541 j, now - 540 j[.
   */
  describe('deleteOldCatalogDocuments', () => {
    const genCatalogWithDocument = async (endDate: Date, documentType = 'document') => {
      const group = await generators.genGroup({});
      const vendor = await generators.genVendor({});
      const catalog = await generators.genCatalog({
        groupIdOrdEntity: group,
        vendorIdOrdEntity: vendor,
        startDate: subDays(endDate, 365),
        endDate,
      });
      const file = await filesService.createFromBytes(Buffer.from('pdf'), 'contrat.pdf');
      await entityFileRepo.save({
        entityType: 'catalog',
        entityId: catalog.id,
        documentType,
        fileId: file.id,
      });
      return { catalog, file };
    };

    const eighteenMonthsAgo = subDays(NOW, 540);

    it('supprime les documents des catalogues terminés il y a 18 mois (fenêtre d\'un jour)', async () => {
      const inWindow = await genCatalogWithDocument(subMinutes(eighteenMonthsAgo, 60));
      const tooOld = await genCatalogWithDocument(subDays(eighteenMonthsAgo, 5));
      const tooRecent = await genCatalogWithDocument(addDays(eighteenMonthsAgo, 1));
      const otherType = await genCatalogWithDocument(subMinutes(eighteenMonthsAgo, 60), 'image');

      await cron.deleteOldCatalogDocuments(NOW);

      expect(await fileRepo.findOne(inWindow.file.id)).toBeUndefined();
      expect(await entityFileRepo.count({ entityId: inWindow.catalog.id, entityType: 'catalog' })).toBe(0);

      // Hors fenêtre : conservés (comportement Haxe : un jour manqué = documents jamais purgés)
      expect(await fileRepo.findOne(tooOld.file.id)).toBeDefined();
      expect(await fileRepo.findOne(tooRecent.file.id)).toBeDefined();
      // Autres types de fichiers : conservés
      expect(await fileRepo.findOne(otherType.file.id)).toBeDefined();
    });
  });

  /**
   * "Send errors to admin by email" : erreurs de la veille (bornes exclues :
   * date > hier 00:00 et date < aujourd'hui 00:00), un seul mail au webmaster.
   */
  describe('sendErrorsReport', () => {
    const midnight = new Date(2026, 2, 15, 0, 0, 0);
    const genError = (date: Date, error: string, url = '/p/1', uid: number | null = null) =>
      errorRepo.save({ date, error, url, ip: '10.0.0.1', uid, userAgent: null });

    beforeEach(async () => {
      await errorRepo.clear();
    });

    it("envoie au webmaster les erreurs de la veille uniquement", async () => {
      await genError(new Date(2026, 2, 14, 10, 0, 0), 'Erreur de la veille', '/contractAdmin/1');
      await genError(new Date(2026, 2, 13, 10, 0, 0), 'Erreur avant-hier');
      await genError(new Date(2026, 2, 15, 0, 5, 0), "Erreur d'aujourd'hui");
      await genError(subDays(midnight, 1), 'Erreur pile à minuit hier (exclue)');

      await cron.sendErrorsReport(NOW);

      expect(mailSpy).toHaveBeenCalledTimes(1);
      const [template, params, subject, recipients] = mailSpy.mock.calls[0];
      expect(template).toBe('errorsReport.twig');
      expect(subject).toMatch(/ Errors$/);
      expect(recipients).toEqual([{ email: WEBMASTER }]);
      expect(params.errors).toHaveLength(1);
      expect(params.errors[0]).toMatchObject({
        error: 'Erreur de la veille',
        url: '/contractAdmin/1',
        ip: '10.0.0.1',
        user: 'none',
      });
    });

    it("formate l'utilisateur comme User.toString() en Haxe : NOM Prénom [id]", async () => {
      const user = await generators.genUser({ firstName: 'jeanne', lastName: 'Martin' });
      await genError(new Date(2026, 2, 14, 9, 0, 0), 'Erreur connectée', '/member', user.id);

      await cron.sendErrorsReport(NOW);

      const [, params] = mailSpy.mock.calls[0];
      expect(params.errors[0].user).toBe(`MARTIN Jeanne [${user.id}]`);
    });

    it("n'envoie rien sans WEBMASTER_EMAIL", async () => {
      await genError(new Date(2026, 2, 14, 10, 0, 0), 'Erreur de la veille');
      const configService = helper.app.get(ConfigService);
      const getSpy = jest.spyOn(configService, 'get').mockReturnValue(undefined);

      await cron.sendErrorsReport(NOW);

      expect(mailSpy).not.toHaveBeenCalled();
      getSpy.mockRestore();
    });

    it("n'envoie rien s'il n'y a pas d'erreur la veille", async () => {
      await genError(new Date(2026, 2, 13, 10, 0, 0), 'Erreur avant-hier');

      await cron.sendErrorsReport(NOW);

      expect(mailSpy).not.toHaveBeenCalled();
    });
  });

  /**
   * sendEmailDigest(digest) : regroupe les NotificationMail par destinataire
   * puis par groupe, ne garde que la plus récente pour un même "subject",
   * supprime toutes les notifications du digest traité et envoie un mail
   * par couple (destinataire, groupe).
   */
  describe('sendEmailDigest', () => {
    const genNotif = (
      recipientId: number,
      groupId: number,
      digest: DigestType,
      subject: string,
      htmlBody: string,
      cdate: Date,
    ) =>
      notifRepo.save({
        recipient: recipientId as any,
        groupId,
        digest,
        subject,
        htmlBody,
        textBody: htmlBody,
        cdate,
      });

    beforeEach(async () => {
      await notifRepo.clear();
    });

    it('envoie un digest par destinataire et par groupe, dédoublonné par sujet', async () => {
      const alice = await generators.genUser({ firstName: 'Alice', lastName: 'Martin' });
      const bob = await generators.genUser({ firstName: 'Bob', lastName: 'Durand' });
      const g1 = await generators.genGroup({ name: 'AMAP des Lilas' });
      const g2 = await generators.genGroup({ name: 'AMAP du Port' });

      await genNotif(alice.id, g1.id, DigestType.DAILY, 'SUBSCRIPTION(1)', 'ancienne version', subDays(NOW, 1));
      await genNotif(alice.id, g1.id, DigestType.DAILY, 'SUBSCRIPTION(1)', 'nouvelle version', subMinutes(NOW, 30));
      await genNotif(alice.id, g1.id, DigestType.DAILY, 'DEFAULT_ORDER(2)', 'commande par défaut', subMinutes(NOW, 20));
      await genNotif(alice.id, g2.id, DigestType.DAILY, 'SUBSCRIPTION(3)', 'autre groupe', subMinutes(NOW, 10));
      await genNotif(bob.id, g1.id, DigestType.DAILY, 'SUBSCRIPTION(4)', 'pour bob', subMinutes(NOW, 10));
      // Digest horaire : ne doit pas être touché par le digest quotidien
      await genNotif(bob.id, g1.id, DigestType.HOURLY, 'SUBSCRIPTION(5)', 'horaire', subMinutes(NOW, 10));

      await cron.emailDigest.send(DigestType.DAILY);

      expect(mailSpy).toHaveBeenCalledTimes(3);
      const calls = mailSpy.mock.calls.map(([template, params, subject, recipients]) => ({
        template,
        subject,
        recipients,
        groupName: params.groupName,
        notifications: params.notifications,
        firstName: params.firstName,
      }));

      const aliceG1 = calls.find((c) => c.recipients[0].id === alice.id && c.groupName === 'AMAP des Lilas');
      expect(aliceG1).toMatchObject({
        template: 'digest.twig',
        subject: 'Votre activité dans le groupe AMAP des Lilas',
        firstName: 'Alice',
      });
      expect(aliceG1.recipients).toEqual([
        expect.objectContaining({ email: alice.email, firstName: 'Alice', lastName: 'Martin', id: alice.id }),
      ]);
      expect(aliceG1.notifications).toEqual(['nouvelle version', 'commande par défaut']);

      expect(calls.find((c) => c.recipients[0].id === alice.id && c.groupName === 'AMAP du Port').notifications).toEqual([
        'autre groupe',
      ]);
      expect(calls.find((c) => c.recipients[0].id === bob.id).notifications).toEqual(['pour bob']);

      const remaining = await notifRepo.find();
      expect(remaining.map((n) => n.digest)).toEqual([DigestType.HOURLY]);
    });

    it('utilise le template et le sujet coordinateur pour les digests coordinateur', async () => {
      const coord = await generators.genUser({ firstName: 'Claire' });
      const g = await generators.genGroup({ name: 'AMAP des Lilas' });
      await genNotif(coord.id, g.id, DigestType.COORDINATOR_DAILY, 'SUBSCRIPTION(1)', 'nouvelle souscription', NOW);

      await cron.emailDigest.send(DigestType.COORDINATOR_DAILY);

      expect(mailSpy).toHaveBeenCalledTimes(1);
      const [template, , subject] = mailSpy.mock.calls[0];
      expect(template).toBe('digest-coordinator.twig');
      // ÉCART VOLONTAIRE : le sujet Haxe n'était pas traduit ("Notifications in group ...")
      expect(subject).toBe('Notifications dans le groupe AMAP des Lilas');
      expect(await notifRepo.count()).toBe(0);
    });
  });

  describe('run', () => {
    it('enchaîne toutes les tâches et continue si une tâche échoue', async () => {
      const calls: string[] = [];
      const spies = [
        jest.spyOn(cron.emailDigest, 'send').mockImplementation(async (d) => {
          calls.push(`digest:${d}`);
          if (d === DigestType.DAILY) throw new Error('boom');
        }),
        jest.spyOn(cron, 'sendErrorsReport').mockImplementation(async () => {
          calls.push('errors');
        }),
        jest.spyOn(cron, 'cleanOldSessions').mockImplementation(async () => {
          calls.push('sessions');
        }),
        jest.spyOn(cron, 'deleteOldCatalogDocuments').mockImplementation(async () => {
          calls.push('documents');
        }),
      ];

      await cron.run(NOW);

      expect(calls).toEqual([
        `digest:${DigestType.DAILY}`,
        `digest:${DigestType.COORDINATOR_DAILY}`,
        'errors',
        'sessions',
        'documents',
      ]);
      spies.forEach((s) => s.mockRestore());
    });
  });
});

describe('Templates de mails du cron quotidien', () => {
  let helper: TestContextHelper;
  let mails: MailsService;

  beforeAll(async () => {
    helper = await initTestApp(false);
    mails = helper.app.get(MailsService);
  });

  afterAll(async () => {
    if (helper) await closeTestApp(helper);
  });

  it('digest.twig affiche le prénom, le groupe et les notifications HTML', async () => {
    const html = await mails.renderTwing('digest.twig', {
      firstName: 'Alice',
      groupName: 'AMAP des Lilas',
      groupId: 1,
      notifications: ['<p class="n">Souscription validée</p>'],
      theme: { name: 'CAMAP' },
    });
    expect(html).toContain('Alice, voici le résumé de vos actions dans le groupe AMAP des Lilas');
    // HTML non échappé ; le CSS est intégré (inline-css ajoute un attribut style)
    expect(html).toMatch(/<p class="n"[^>]*>Souscription validée<\/p>/);
  });

  it('digest-coordinator.twig affiche le groupe et les notifications HTML', async () => {
    const html = await mails.renderTwing('digest-coordinator.twig', {
      groupName: 'AMAP des Lilas',
      groupId: 1,
      notifications: ['<b>Nouvelle souscription</b>'],
      theme: { name: 'CAMAP' },
    });
    expect(html).toContain('Notifications dans le groupe AMAP des Lilas');
    expect(html).toContain('<b>Nouvelle souscription</b>');
  });

  // ÉCART VOLONTAIRE : le template Haxe insérait le texte des erreurs sans échappement HTML
  it('errorsReport.twig échappe le contenu des erreurs', async () => {
    const html = await mails.renderTwing('errorsReport.twig', {
      errors: [{ error: '<script>x</script>', url: '/p', user: 'none', ip: '1.2.3.4' }],
      theme: { name: 'CAMAP' },
    });
    expect(html).toContain('CAMAP : ERRORS');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('at URL /p ( user : none, IP : 1.2.3.4)');
  });
});
