# Crons

## En Haxe

Les taĉhes de cron sont rassemblées dans le controller `Cron.hx` et sont rassemblées en 3 groupes :

-   les taches quotidiennes, habituellement executées la nuit (_daily cron_)
-   les tâches qui s'exécutent toutes les heures (_hourly cron_)
-   les tâches qui s'éxécutent toutes les minutes

Comme pour les app en PHP, il est nécéssaire de programmer la `crontab` sur le serveur :

```
* * * * * cd /var/vhosts/camap/www/ && /usr/local/bin/neko index.n cron/minute >> /dev/null 2>&1
0 * * * * cd /var/vhosts/camap/www/ && /usr/local/bin/neko index.n cron/hour >> /dev/null 2>&1
```

`cron/daily` est désormais vide côté Haxe : le cron quotidien est porté en TS (voir ci-dessous). La ligne `cron/daily` peut être retirée des crontabs.

Chaque tâche est wrappée dans un `TransactionWrappedTask()` afin d'éxécuter chaque tâche dans une [transaction](https://dev.mysql.com/doc/refman/8.0/en/glossary.html#glos_transaction) séparée, ainsi, si une tâche échoue, ça n'affectera pas le déroulement des autres tâches.

## En Ts

En Node JS, les crons sont gérés directement par Node.

Le [framework Nest propose des décorateurs](https://docs.nestjs.com/techniques/task-scheduling) pour transformer des méthodes de services en crons :

```TS
  @Cron(CronExpression.EVERY_MINUTE)
  async sendEmailsFromBuffer() {
    ...
  }
```

### Crons portés depuis Haxe (`src/crons/`)

| Service | Planification | Tâches | Origine Haxe |
| --- | --- | --- | --- |
| `DailyCronService` | `15 0 * * *` | digest quotidien et digest coordinateur quotidien, rapport des erreurs de la veille au webmaster (`WEBMASTER_EMAIL`), purge des sessions (connectées : 30 j, anonymes : 3 j), suppression des documents des catalogues terminés depuis 18 mois | `Cron.doDaily`, `Session.clean` (Sugoï) |
| `EmailDigestService` | appelé par les crons | envoi des digests de la table `NotificationMail` | `Cron.sendEmailDigest` |

Chaque tâche est isolée : une erreur est journalisée et n'empêche pas les tâches suivantes. Les tests de caractérisation sont dans `packages/api-core/test/cron-daily.e2e-spec.ts`.

Les crons `cron/minute` et `cron/hour` restent en Haxe, déclenchés par `CrontabService` quand `HX_TRIGGER_CRONS` est défini.
