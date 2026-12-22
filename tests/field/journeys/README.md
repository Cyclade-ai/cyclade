# Parcours publics de Cyclade

Ces essais sont facultatifs. Ils utilisent le navigateur, le modèle local déjà installé et des profils temporaires. Les sites externes, leur langue et leur contenu peuvent changer. Le programme ne nécessite aucune clé de modèle distant.

## Démarrage

Depuis la racine du dépôt, après installation des dépendances et du modèle, créer une campagne dans un dossier neuf. Les exemples utilisent un shell POSIX.

```sh
pnpm build
out="$(mktemp -d)"
pnpm test:journeys "$out/field" 0 12 1
pnpm test:journeys:audit "$out" --subset
pnpm test:journeys:report "$out"
```

Ouvrir `Cyclade-parcours.html` dans le dossier de sortie. La recherche, les filtres et les détails de chaque parcours fonctionnent hors ligne. Les fichiers `parcours.csv`, `mesures.json` et `traces.json` proposent les mêmes résultats sous forme exploitable.

Les trois nombres désignent le premier indice inclus, la borne de fin exclue et le nombre de navigateurs, entre 1 et 3. La commande suivante reprend la campagne complète en ignorant les fichiers JSON déjà terminés, y compris les arrêts. Un seul processus doit écrire dans le dossier. Pour reprendre après interruption, conserver le même dossier.

```sh
pnpm test:journeys "$out/field" 0 800 2
pnpm test:journeys:audit "$out"
pnpm test:journeys:report "$out"
```

Chaque hôte est dédupliqué sans le préfixe www. Un profil neuf est créé par hôte et chaque navigateur traite au plus douze parcours. Le programme choisit uniquement des liens HTTPS natifs de même origine repérés dans la vue 1D et encore visibles. Il exclut les requêtes, les fragments et les libellés transactionnels connus. Aucune confirmation d’action sensible n’est accordée. Une redirection peut mener à un autre hôte, auquel cas le contrôle s’arrête. Les protections d’accès et les superpositions détectées interrompent aussi le parcours.

## Critères

- **Deux écrans** compare deux rubriques. Pour chaque rubrique, le navigateur passe à 390 pixels, revient à l’index, avance, retrouve un extrait puis rétablit une largeur de 1 280 pixels.
- **Trois pages** collecte trois destinations et extraits distincts. La dernière page est rouverte via l’historique puis rechargée. Le même extrait doit encore être lisible.
- **Classement hybride** utilise un score lexical et les représentations sémantiques locales ainsi que les scores de rôle et de lecture. **Règles** utilise un choix déterministe fondé sur les mots et la structure. Les deux modes utilisent Cyclade-1. Les groupes de sites sont différents. La comparaison des taux ne démontre aucun effet causal du classement.
- L’audit recalcule les transitions à partir du chemin, de la largeur et de la position verticale arrondie à la dizaine de pixels. Il exige au moins 12 transitions réussies, ouverture comprise. Les attentes ne comptent pas. Il contrôle les chemins, l’ordre, les titres, les empreintes des extraits et la fermeture. Une empreinte correspond aux 20 premiers caractères hexadécimaux du SHA-256 du texte normalisé. Les journaux du pilote historique sont dans `pilot/` et ses réussites sont comptées à part.
- Les codes `blocked` et `partial` sont des résultats de terrain. Le programme les consigne et continue sur un autre hôte. L’audit échoue si une réussite n’a pas les preuves attendues, si les hôtes sont dupliqués ou si des fichiers manquent hors du mode `--subset`. Les empreintes vérifient la cohérence interne des observations. Elles ne constituent ni une signature indépendante ni une évaluation humaine du contenu.

## Automatisations et pilotage IA

```sh
pnpm test:journeys:catalogue "$out/replay"
pnpm test:journeys:checklist "$out/replay"
pnpm test:journeys:monitor "$out/replay"
```

- **Catalogue** lit six produits de Books to Scrape en 12 étapes et vérifie URL, titre, prix et stock. Les valeurs sont une référence figée du site de démonstration.
- **Liste de tâches** crée uniquement des données fictives dans le stockage local de TodoMVC. Le programme enregistre et compile la séquence, la rejoue trois fois dans des profils jetables et vérifie la persistance après rechargement. Utiliser uniquement une liste vide. Une nouvelle exécution dans le même profil pourrait créer des doublons.
- **Suivi de contenu** vérifie des liens et extraits sur 24 sites en quatre sessions thématiques. Les références datées sont dans `monitor-targets.json`. Un écart rend le code de sortie non nul. Pour cibler un sous-ensemble, ajouter les hôtes après le répertoire, par exemple `keras.io geopandas.org`. Un changement de contenu est à examiner avant de remplacer une référence. Les liens natifs ayant le même libellé et la même URL résolue peuvent être regroupés pour ce contrôle de lecture.
- **Pilotage IA** utilise `node tests/field/journeys/live.mjs "$out/mission.ndjson" "Comparer les guides publics"`. Envoyer une décision JSON par ligne, lire la vue, choisir une cible courante et vérifier le résultat. Terminer avec `exit`. Le pilote enregistre les arguments, empreintes et notes. Le réserver aux données publiques ou fictives, sans identifiant, secret ni compte réel.

```json
["goto",{"url":"https://numpy.org/"}]
["view",{},"Learn|Documentation",600]
["note","Le sommaire de la page a été vérifié."]
```

Les régressions locales de l’interface et de la relecture se lancent avec `pnpm test:stability`. Aucun parcours public de ce répertoire n’est lancé automatiquement par cette commande.
