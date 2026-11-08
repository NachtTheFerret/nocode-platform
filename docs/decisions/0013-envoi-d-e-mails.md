# 0013 — Envoi d'e-mails

- Date : 6 novembre 2026
- Statut : acceptée

## Contexte

L'authentification (ADR 0014) envoie des e-mails : vérification de
l'adresse, mot de passe oublié. D'autres usages viendront (notifications). Un projet sans
e-mail ne doit rien avoir à configurer pour eux.

## Décision

- **Une fonctionnalité `email`**, sans dépendance, avec un package `@repo/email` réservé à Node :
  `createMailer(env).send({ to, subject, text })`.
- **SMTP par nodemailer**, configuré par deux variables : `SMTP_URL` (`smtp://` ou `smtps://`,
  identifiants compris) et `EMAIL_FROM`. Tous les fournisseurs (Brevo, Postmark, Resend, Amazon
  SES, celui de l'hébergeur…) parlent SMTP : on en change par une variable.
- **Mailpit 1.33 en dev et en CI**, dans `docker/compose.yaml` : il reçoit tout sur le port
  1025 et l'affiche sur <http://localhost:8025>. Rien ne sort de la machine, et les tests lisent
  les messages reçus par son API.
- **Texte brut** : lisible partout, sans moteur de templates. Un projet qui veut du HTML
  ajoutera React Email ou MJML.
- **Envoi direct**, sans passer par la file : l'auth n'attend pas la fin de l'envoi (sinon le
  temps de réponse dirait si un compte existe), et journalise les échecs.

## Options écartées

- **L'API HTTP d'un fournisseur** (Resend, Postmark) : plus de fonctions (suivi, webhooks),
  mais un SDK par fournisseur et un changement de code pour en changer.
- **L'envoi par un job BullMQ** : des tentatives automatiques, mais l'e-mail dépendrait de la
  fonctionnalité `queue`. Un projet qui l'a peut y faire passer ses envois.
- **Des e-mails HTML dès maintenant** : une dépendance et un rendu à tester pour deux messages
  d'une ligne.

## Conséquences

- Un service de plus en dev, Mailpit ; `pnpm bootstrap` pointe `SMTP_URL` vers lui.
- En production, il faut un fournisseur SMTP et, sur le domaine, les enregistrements SPF, DKIM
  et DMARC qu'il indique, sans quoi les messages finissent en spam.
- Un envoi qui échoue n'est pas retenté : l'utilisateur redemande l'e-mail.
