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
- **Parité fonctionnelle d'abord**, refonte UX ensuite. Les tests Haxe existants servent de spécification.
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

- [ ] Logique métier dans un service NestJS, exposée en GraphQL
- [ ] Écran(s) React équivalents
- [ ] Tests unitaires/e2e couvrant les cas des tests Haxe d'origine
- [ ] Route basculée vers TS dans le reverse proxy
- [ ] Code Haxe (contrôleur, service, templates, entité si plus utilisée) supprimé de `legacy/camap-hx`
