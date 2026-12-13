# Migration de camap-hx vers TypeScript

Objectif : ne plus avoir qu'**un seul projet** (ce dépôt), en portant en TypeScript tout ce qui reste dans l'application Haxe/Neko, puis en supprimant `legacy/camap-hx`.

Le code Haxe a été importé avec son historique dans [`legacy/camap-hx`](../legacy/camap-hx) (via `git subtree`). Il sert de **référence fonctionnelle** : chaque fonctionnalité portée en TS doit être supprimée de ce dossier dans la même PR.

Voir aussi : [future.md](./future.md) (dette technique déjà identifiée).

## 1. État des lieux

| | camap-hx (Haxe 4 / Neko / Sugoï) | camap-ts (NestJS + GraphQL / React) |
|---|---|---|
| Volume | ~25 000 lignes Haxe, 116 templates `.mtt`, 137 actions `@tpl` | ~26 000 lignes API, ~39 000 lignes front |
| Rôle | Application principale : routage, pages HTML serveur, logique métier, crons | API GraphQL, envoi des mails, 22 "neo modules" React injectés dans les pages Haxe |
| BDD | 22 entités (record-macros) | 29 entités TypeORM, la plupart doublonnées avec Haxe |

### Couplages entre les deux applis

- **Haxe → TS** : `BridgeService.hx` (jetons d'auth, logout, manifest des neo modules).
- **TS → Haxe (crons)** : `tools/crontab.service.ts` appelle en HTTP `/cron/minute`, `/cron/hour`, `/cron/daily` côté Haxe.
- **TS → Haxe (REST)** : le front React appelle l'API Haxe `/api/*` :
  - `/api/subscription`, `/api/subscription/updateOrders`, `/api/subscription/updateDefaultOrder`, `/api/subscription/checkDefaultOrder/:catalogId`
  - `/api/catalog/:id`, `/api/catalog/catalogAbsences/:id`, `/api/catalog/stocksPerProductDistribution/:id`, `/api/catalog/subscriptionAbsences/:id`
  - `/api/distributions/volunteerRolesCalendar`, `/api/distributions/unsubscribeFromRole/:distribId/:roleId`
- **Mails** : Haxe écrit dans `BufferedJsonMail`, TS envoie (`mails.service.ts`).
- **Liens** : le front TS pointe vers des pages Haxe (`/contractAdmin/products/:id`, `/member/view/:id`, `/history/*`, `/user/choose`, `/vendor/view/:id`…).

### Déjà en TypeScript

Auth (login, inscription, loginAs), profil utilisateur et suppression de compte, membres (import, invitations, listes, liste d'attente), adhésions, messagerie, producteurs (profil, claim, fusion, images), produits (import/export CSV, images), lieux, carte des groupes, documents/fichiers, PDF de contrat de souscription, envoi des mails.
Les distributions, souscriptions et commandes sont **en lecture seule** côté TS (aucune écriture dans `shop/`).

## 2. Ce qui reste à porter (uniquement en Haxe)

| Domaine | Sources Haxe principales |
|---|---|
| Gestion des contrats / catalogues | `src/controller/ContractAdmin.hx` (33 actions, 28 templates), `Contract.hx`, `CatalogService.hx` |
| Souscriptions | `src/service/SubscriptionService.hx`, `controller/SubscriptionAdmin.hx`, `controller/Subscriptions.hx`, `controller/api/Subscription.hx`, `AbsencesService.hx` |
| Distributions | `controller/Distribution.hx`, `service/DistributionService.hx`, `db/MultiDistrib.hx`, `db/DistributionCycle.hx` |
| Commandes | `service/OrderService.hx`, `controller/api/Order.hx`, `js/react/order/*` (OrderBox Redux) |
| Paiements / comptabilité | `service/PaymentService.hx`, `src/payment/*`, `controller/Transaction.hx`, solde/facture dans `Member.hx` |
| Bénévoles / permanences | `service/VolunteerService.hx`, `controller/amapadmin/Volunteers.hx`, `controller/api/Distributions.hx` |
| Crons | `controller/Cron.hx` (notifs distribution, ouverture commandes, listes producteurs, digest, purge documents) |
| Rapports / exports | `service/ReportService.hx`, exports CSV/XLS de `ContractAdmin.hx` |
| Stocks | `tools/StockTool.hx`, `form/StockTrackingPerDistribForm.hx`, `db/ProductDistributionStock.hx` |
| Admin AMAP | `controller/AmapAdmin.hx` (droits, TVA, devise, paiements, médias, documents) |
| Super-admin | `controller/admin/*`, `controller/Scripts.hx` |
| Pages membres | `Member.hx`, `History.hx`, `Account.hx`, `Main.hx` (home), `Group.hx`, `Place.hx`, `Vendor.hx` |
| Installation | `controller/Install.hx` |
| Templates de mails | `lang/master/tpl/mail/*.mtt` (12) |
| Front JS Haxe | `js/App.hx`, thème Bootstrap 3 + Sass/Less (`www/theme`) |
| Tests | `src/test/*` (~2 000 lignes) à reprendre en Jest |

## 3. Verrous techniques

1. **Dates** : Haxe stocke en heure de Paris, TS en UTC → migration de données vers UTC quand plus aucun code Haxe n'écrit de date.
2. **Encodage** : BDD en `latin1_swedish_ci` contenant de l'UTF-8 → migration `utf8mb4` possible seulement sans Haxe.
3. **MySQL** : le driver Neko impose `mysql_native_password` → bloque la montée au-delà de MySQL 8.0.
4. **Schéma doublonné** : TypeORM + migrations deviennent l'unique source de vérité ; suppression des colonnes mortes.
5. **Routage / session** : prévoir une coquille React (router) côté TS et un basculement progressif route par route via le reverse proxy (Traefik).
6. **TypeORM 0.2 / NestJS 9** : à monter **avant** la migration massive pour ne pas porter le code deux fois.

## 4. Stratégie

- **Strangler fig** : on remplace les fonctionnalités Haxe une par une ; le reverse proxy route chaque URL vers Haxe ou TS. Les deux applis cohabitent jusqu'au dernier lot.
- **Une PR = une fonctionnalité portée + tests + suppression du code Haxe correspondant** dans `legacy/camap-hx`.
- **Parité fonctionnelle d'abord**, refonte UX ensuite.
- **Tests de caractérisation avant tout portage** (voir §7).
- Chaque évolution de schéma passe par une migration TypeORM (`packages/api-core/src/migrations`).

## 5. Lots

Chaque lot correspond à un milestone GitHub.

| # | Lot | Contenu | Pourquoi dans cet ordre |
|---|---|---|---|
| 0 | Fondations | TypeORM 0.3, NestJS ≥10, tests e2e, coquille de routage React, routage Traefik Haxe/TS | Prérequis |
| 1 | Crons & mails | Portage de `Cron.hx` et des 12 templates de mails | Peu d'UI, supprime l'appel HTTP TS → Haxe |
| 2 | API REST → GraphQL | Remplacement des endpoints `/api/*` utilisés par le front | Plus aucun appel du front vers Haxe |
| 3 | Souscriptions, commandes, paiements | Services métier + écrans + portage des tests Haxe | Cœur métier, risque élevé |
| 4 | Distributions & bénévoles | Distributions, cycles, permanences, listes d'émargement | |
| 5 | Contrats / catalogues | ContractAdmin, produits, stocks, exports | Plus gros volume d'UI |
| 6 | Pages restantes | Membres, historique, compte, accueil, admin AMAP, super-admin, installation | Fin des templates `.mtt` |
| 7 | Décommissionnement | Arrêt Neko/Apache, migration UTC + utf8mb4, nettoyage schéma, nouveau thème, suppression de `legacy/` | Après retrait complet de Haxe |

Estimation : ~20 000 lignes de Haxe serveur + 116 templates ; les lots 3 à 5 représentent environ 60 % de l'effort.

## 6. Définition de "terminé" pour une fonctionnalité

- [ ] Tests de caractérisation écrits **avant** le code TS, à partir du code Haxe (voir §7)
- [ ] Logique métier dans un service NestJS, exposée en GraphQL
- [ ] Écran(s) React équivalents
- [ ] Tests unitaires/e2e couvrant les cas des tests Haxe d'origine
- [ ] Route basculée vers TS dans le reverse proxy
- [ ] Code Haxe (contrôleur, service, templates, entité si plus utilisée) supprimé de `legacy/camap-hx`

## 7. Tests avant migration

Les tests Haxe (`legacy/camap-hx/src/test/*`) ne sont plus maintenus et ne peuvent pas tourner sans Haxe/Neko. Ils ne couvrent d'ailleurs qu'une petite partie du code (27 tests). On ne peut donc pas s'appuyer sur eux pour détecter les régressions.

Règle : **aucune fonctionnalité n'est portée sans tests qui décrivent d'abord son comportement Haxe.**

1. Lire le code Haxe (contrôleur, service, entité, et Sugoï si besoin) et en déduire les cas : nominal, limites (bornes de dates, valeurs nulles), erreurs.
2. Écrire ces cas en tests Jest, en e2e (`packages/api-core/test/*.e2e-spec.ts`, vraie base MySQL) dès que des requêtes SQL ou des dates sont en jeu, en unitaire sinon. Reprendre aussi les cas des tests Haxe existants.
3. Commenter chaque test avec la source Haxe d'origine. Un écart de comportement volontaire (bug corrigé, texte traduit…) est signalé par `ÉCART VOLONTAIRE` dans le test et mentionné dans la PR.
4. Porter le code jusqu'à ce que les tests passent, puis lancer toute la suite (`docker compose -f docker-compose.test.yml run --rm tests`).

Exemple : `packages/api-core/test/cron-daily.e2e-spec.ts` (port de `Cron.doDaily`).

## 8. Avancement

| Lot | Élément | État |
| --- | --- | --- |
| 1 | Cron quotidien (`Cron.doDaily`) | Porté : `src/crons/daily-cron.service.ts` |
| 1 | Cron horaire (`Cron.doHour` : consignes bénévoles, rôles vacants, notifs distribution, ouverture des commandes, listes producteurs) | À faire |
| 1 | Cron minute (`Cron.doMinute`) | À faire |
| 1 | Templates de mails `.mtt` restants (`orderNotif`, `orderSummaryForMember`, `ordersByProduct`, `ordersForGroupContact`, `volunteerUnsuscribed`, `forgottenPassword`, `newPasswordConfirmed`, `notifications/*`) | À faire |

### Point de reprise (13/12/2026)

- Branches : `migration/init-haxe-legacy` (import subtree + ce plan) → `migration/lot1-cron-daily` (cron quotidien). Les deux sont poussées, **aucune PR ouverte** pour l'instant.
- Le commit du cron quotidien contient `Closes #8` par erreur (#8 est une ancienne PR « Doc » déjà mergée) : à corriger dans la description de la PR.
- Prochaine étape : ouvrir la PR du lot 1 (cron quotidien), puis porter `Cron.doHour` sur une nouvelle branche `migration/lot1-cron-hour`, en suivant §7 (tests de caractérisation e2e d'abord).
- Lancer les tests : `docker compose -f docker-compose.test.yml run --rm tests`.
