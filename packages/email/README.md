# @repo/email

Envoi d'e-mails en texte brut par SMTP ([ADR 0013](../../docs/decisions/0013-envoi-d-e-mails.md)).

- `emailEnv()` : `SMTP_URL` (`smtp://` ou `smtps://`, identifiants compris) et `EMAIL_FROM`.
- `createMailer(env)` : `send({ to, subject, text })`, qui échoue en quelques secondes quand
  le serveur ne répond pas, et `close()`.
- `@repo/email/testing`, pour les tests : `waitForEmail(to)`, le dernier e-mail que Mailpit a
  reçu pour cette adresse, et `linkOf(email)`, le lien qu'il contient.

En dev, Mailpit (`docker/compose.yaml`) reçoit tout sur le port 1025 et l'affiche sur
http://localhost:8025. Une app bundlée qui utilise ce package déclare aussi `nodemailer`.
