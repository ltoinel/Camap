import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { GroupEntity } from '../groups/entities/group.entity';
import { MailsService } from '../mails/mails.service';
import { DigestType, NotificationMailEntity } from '../mails/models/notification-mail.entity';
import { UserEntity } from '../users/models/user.entity';

export { DigestType };

const COORDINATOR_DIGESTS = [DigestType.COORDINATOR_HOURLY, DigestType.COORDINATOR_DAILY];

/**
 * Envoi des digests de notifications (table NotificationMail).
 *
 * Port de Cron.sendEmailDigest (legacy/camap-hx/src/controller/Cron.hx) :
 * - regroupe les notifications par destinataire puis par groupe ;
 * - pour un même "subject", ne garde que la notification la plus récente ;
 * - supprime toutes les notifications du digest traité ;
 * - envoie un mail par couple (destinataire, groupe).
 */
@Injectable()
export class EmailDigestService {
  private readonly logger = new Logger(EmailDigestService.name);

  constructor(
    @InjectRepository(NotificationMailEntity)
    private readonly notificationRepo: Repository<NotificationMailEntity>,
    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,
    @InjectRepository(GroupEntity)
    private readonly groupRepo: Repository<GroupEntity>,
    private readonly mailsService: MailsService,
  ) {}

  async send(digest: DigestType): Promise<void> {
    const notifications = await this.notificationRepo.find({
      where: { digest },
      order: { cdate: 'ASC', id: 'ASC' },
    });
    if (notifications.length === 0) return;

    // recipientId -> groupId -> subject -> htmlBody (le plus récent gagne)
    const perRecipient = new Map<number, Map<number, Map<string, string>>>();
    for (const notification of notifications) {
      const recipientId = notification.recipient as unknown as number;
      if (!perRecipient.has(recipientId)) perRecipient.set(recipientId, new Map());
      const perGroup = perRecipient.get(recipientId);
      if (!perGroup.has(notification.groupId)) perGroup.set(notification.groupId, new Map());
      perGroup.get(notification.groupId).set(notification.subject, notification.htmlBody);
    }

    // Comme en Haxe : les notifications sont supprimées avant l'envoi
    await this.notificationRepo.delete({ id: In(notifications.map((n) => n.id)) });

    const users = await this.userRepo.findByIds([...perRecipient.keys()]);
    const groupIds = [...new Set(notifications.map((n) => n.groupId))];
    const groups = await this.groupRepo.findByIds(groupIds);
    const isCoordinator = COORDINATOR_DIGESTS.includes(digest);

    for (const [recipientId, perGroup] of perRecipient) {
      const user = users.find((u) => u.id === recipientId);
      if (!user) continue;
      for (const [groupId, bySubject] of perGroup) {
        const group = groups.find((g) => g.id === groupId);
        if (!group) continue;
        try {
          await this.mailsService.createBufferedJsonMail(
            isCoordinator ? 'digest-coordinator.twig' : 'digest.twig',
            {
              firstName: user.firstName,
              groupName: group.name,
              groupId: group.id,
              quitGroupLink: this.mailsService.getQuitGroupLink(group.id),
              notifications: [...bySubject.values()],
            },
            isCoordinator
              ? `Notifications dans le groupe ${group.name}`
              : `Votre activité dans le groupe ${group.name}`,
            [{ email: user.email, firstName: user.firstName, lastName: user.lastName, id: user.id }],
          );
        } catch (error) {
          this.logger.error(`Digest ${digest} non envoyé à l'utilisateur ${user.id} : ${error}`);
        }
      }
    }
  }
}
