# EyAy Desktop

Application Rust avec backend de licences, proxy IA et dashboard d'administration déployés sur Vercel.

## URLs configurées

- Site : https://eyay-desktop.vercel.app
- Dashboard : https://eyay-desktop.vercel.app/admin
- API : https://eyay-desktop.vercel.app/api/validate

## Créer une première licence

1. Ouvrir le dashboard et entrer le secret administrateur.
2. Dans « Licences », créer une clé.
3. Renseigner la clé API OpenAI, ou `ADMIN` pour utiliser la clé globale configurée sur Vercel.
4. Copier la licence générée dans la fenêtre d'activation de l'application.

La licence est liée au premier appareil qui l'utilise. Le dashboard permet de réinitialiser cette liaison, prolonger l'accès, appliquer des créneaux, suivre l'usage et gérer les prompts.

## Variables Vercel

À configurer dans les variables d'environnement Vercel :

```dotenv
DATABASE_URL=...
ADMIN_SECRET=...
OPENAI_API_KEY=...
```

Ne jamais commiter ces valeurs dans le dépôt. Le backend utilise exclusivement OpenAI avec le modèle `gpt-6-sol`.

## Compiler le client

Installer Rust, puis exécuter à la racine :

```powershell
cargo build --release
```

Le binaire sera produit dans `target/release/eyay.exe` sous Windows.

## Créer l'installateur Windows

Après la compilation release, ouvrir `installer/eyay.iss` avec Inno Setup puis compiler le script. L'installateur sera généré dans `dist/`.

## Raccourcis

| Raccourci | Action |
|---|---|
| Alt + P | Ouvre la saisie d'un prompt |
| Alt + I | Envoie le texte sélectionné à l'IA |
| Alt + N | Démarre, met en pause ou reprend la frappe humaine |

## Déploiement

Lier le dossier `vercel/` au projet Vercel avant le premier déploiement :

```powershell
cd vercel
npx vercel@latest link
npx vercel@latest deploy --prod
```
